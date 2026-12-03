/**
 * TASER 7 WebXR, Gyroscope & AR Manager
 * Handles immersive-ar sessions, floor hit-tests, scenario behavior, and mobile sensors.
 */

import * as THREE from 'three';

export class TaserXR {
  constructor(taserScene, callbacks = {}) {
    this.taserScene = taserScene;
    this.callbacks = callbacks;

    this.xrSession = null;
    this.xrHitTestSource = null;
    this.xrRefSpace = null;
    this.hitTestSourceRequested = false;

    this.scenario = 'static'; // 'static', 'moving', 'charging'
    this.isPlacing = false;
    this.placeMode = false;
    this.figureLocked = true;
    this.targetPausedUntil = 0;
    this.targetSurrendered = false;

    // Camera video feed fallback
    this.useCamera = false;
    this.videoStream = null;

    // Mobile Gyroscope aim & tilt (3D Quaternion calibrated orientation)
    this.gyroEnabled = false;
    this.hasLiveGyroData = false;
    this.calibAlpha = null;
    this.calibBeta = null;
    this.calibYawDeg = null;
    this.calibPitchDeg = null;
    this.calibRollDeg = null;
    this.currentYawDeg = 0;
    this.currentPitchDeg = 0;
    this.currentRollDeg = 0;
    this._lastRawRollDeg = 0;
    this.lastTiltTime = 0;
    this.tiltState = 'neutral'; // 'neutral' | 'left' | 'right'
    this.onPhysicalTilt = null;
    this.onContinuousTilt = null;
    this._hasMotionAccel = false;

    this._gyroEuler = new THREE.Euler();
    this._gyroQuat = new THREE.Quaternion();
    this._gyroQ1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90° kring X
    this._gyroQScreen = new THREE.Quaternion();
    this._gyroZAxis = new THREE.Vector3(0, 0, 1);
    this._gyroWorldUp = new THREE.Vector3(0, 1, 0);
    this._gyroFwd = new THREE.Vector3();
    this._gyroUp = new THREE.Vector3();
    this._gyroRight = new THREE.Vector3();
    this._gyroHorizRight = new THREE.Vector3();
    this._gyroHorizUp = new THREE.Vector3();

    this._xrRightVec = new THREE.Vector3();
    this._xrAimDir = new THREE.Vector3();
    this._xrReticleTarget = new THREE.Vector3();
    this._reticleInitialized = false;
    this.lastKnownFloorY = null;
    this._boundRefSpace = null;
    this.latestEnvHit = null;
    this._envHitPos = new THREE.Vector3();
    this._envHitNormal = new THREE.Vector3();
    this._envHitQuat = new THREE.Quaternion();
    this._latestEnvHitObj = {
      point: this._envHitPos,
      normal: this._envHitNormal,
      distance: 3.0,
      timestamp: 0
    };
    this._lastEnvHitQueryMs = 0;
    this._markersHiddenInXR = false;
    this.lastCameraPos = new THREE.Vector3(0, 1.4, 0);
    this.lastCameraQuat = new THREE.Quaternion();
    this.hasValidCameraPose = false;

    // Pre-cache WebXR immersive-ar support asynchronously to avoid blocking gesture turn
    this.xrSupported = null;
    this._hadCameraBeforeXR = false;
    this._endingSession = false;
    this._boundOnSessionEnded = this.onSessionEnded.bind(this);
    if (this.isWebXRSupported() && typeof navigator.xr.isSessionSupported === 'function') {
      try {
        navigator.xr.isSessionSupported('immersive-ar')
          .then((supported) => {
            this.xrSupported = !!supported;
          })
          .catch(() => {
            this.xrSupported = false;
          });
      } catch (_) {
        this.xrSupported = false;
      }
    } else {
      this.xrSupported = false;
    }
  }

  isWebXRSupported() {
    return typeof navigator !== 'undefined' && !!navigator.xr && typeof navigator.xr.requestSession === 'function';
  }

  async checkXRSupport() {
    if (!this.isWebXRSupported() || typeof navigator.xr.isSessionSupported !== 'function') {
      this.xrSupported = false;
      return false;
    }
    if (this.xrSupported !== null) return this.xrSupported;
    try {
      this.xrSupported = !!(await navigator.xr.isSessionSupported('immersive-ar'));
      return this.xrSupported;
    } catch (e) {
      this.xrSupported = false;
      return false;
    }
  }

  releaseCameraAndMediaPipe() {
    if (this.taserScene && this.taserScene.aiPose) {
      try {
        if (this.taserScene.aiPose.isActive) {
          this.taserScene.aiPose.stop();
        }
        this.taserScene.aiPose.isDetecting = false;
      } catch (_) {}
    }

    if (typeof window !== 'undefined') {
      if (typeof window.stopHandTracking === 'function') {
        try { window.stopHandTracking(); } catch (_) {}
      }
      if (typeof window.stopCameraPassThrough === 'function') {
        try { window.stopCameraPassThrough(); } catch (_) {}
      }
    }

    if (typeof document !== 'undefined') {
      ['camera-feed-left', 'camera-feed-right', 'camera-feed'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        const stream = el.srcObject;
        if (stream && typeof stream.getTracks === 'function') {
          stream.getTracks().forEach((track) => {
            try { track.stop(); } catch (_) {}
          });
        }
        if (stream && typeof stream._cleanup === 'function') {
          try { stream._cleanup(); } catch (_) {}
        }
        try { el.pause(); } catch (_) {}
        try { el.srcObject = null; } catch (_) {}
        try { el.removeAttribute('src'); } catch (_) {}
      });

      document.body.classList.remove('live-ai-active', 'live-ar-active', 'camera-active');
      document.documentElement.classList.remove('live-ai-active', 'live-ar-active', 'camera-active');
      const mc = document.getElementById('main-container');
      if (mc) mc.classList.remove('live-ar-active');
      const sc = document.querySelector('.sim-controls');
      if (sc) sc.classList.remove('live-ar-active');
      const liveTargetEl = document.getElementById('live-target-overlay');
      if (liveTargetEl) liveTargetEl.style.display = 'none';
      const camContainer = document.getElementById('camera-container');
      if (camContainer) camContainer.style.display = 'none';
    }

    if (this.videoStream) {
      if (typeof this.videoStream.getTracks === 'function') {
        this.videoStream.getTracks().forEach((track) => {
          try { track.stop(); } catch (_) {}
        });
      }
      if (typeof this.videoStream._cleanup === 'function') {
        try { this.videoStream._cleanup(); } catch (_) {}
      }
      this.videoStream = null;
    }
    this.useCamera = false;
    this.isSimulatedCamera = false;
  }

  async startXR(scenario = 'static') {
    this.scenario = scenario;
    this.resetScenarioState();

    const hadActiveCamera = !!(
      this.useCamera ||
      (this.taserScene && this.taserScene.aiPose && this.taserScene.aiPose.isActive) ||
      (typeof document !== 'undefined' && (
        document.body.classList.contains('live-ai-active') ||
        document.body.classList.contains('live-ar-active')
      ))
    );
    this._hadCameraBeforeXR = hadActiveCamera;

    try {
      if (!this.isWebXRSupported()) {
        console.info('[WEBXR INFO] WebXR AR saknas på denna enhet/webbläsare.');
        return { success: false, fallback: true, scenario, reason: 'not-supported' };
      }

      if (this.xrSupported === false) {
        console.info('[WEBXR INFO] WebXR Immersive-AR stöds inte på denna enhet.');
        return { success: false, fallback: true, scenario, reason: 'not-supported' };
      }

      if (this.xrSupported === null && typeof navigator.xr.isSessionSupported === 'function') {
        const supported = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
        this.xrSupported = !!supported;
        if (!supported) {
          return { success: false, fallback: true, scenario, reason: 'not-supported' };
        }
      }

      // Stop active getUserMedia stream & MediaPipe/Pose loops synchronously before requestSession to free camera HAL
      this.releaseCameraAndMediaPipe();

      // End existing session safely if active
      if (this.xrHitTestSource && typeof this.xrHitTestSource.cancel === 'function') {
        try { this.xrHitTestSource.cancel(); } catch (_) {}
      }
      this.xrHitTestSource = null;
      this.hitTestSourceRequested = false;

      if (this.xrSession) {
        try {
          this.xrSession.end().catch(() => {});
        } catch (_) {}
        this.xrSession = null;
      }

      const buildSessionOptions = (withDomOverlay) => {
        const optionalFeatures = ['hit-test', 'local-floor', 'local'];
        const opts = { optionalFeatures };
        if (withDomOverlay && typeof document !== 'undefined' && document.body) {
          optionalFeatures.push('dom-overlay');
          opts.domOverlay = { root: document.body };
        }
        return opts;
      };

      let session = null;
      try {
        session = await navigator.xr.requestSession('immersive-ar', buildSessionOptions(true));
      } catch (errWithOverlay) {
        // Fallback if browser rejects dom-overlay configuration
        try {
          session = await navigator.xr.requestSession('immersive-ar', buildSessionOptions(false));
        } catch (errNoOverlay) {
          throw errNoOverlay || errWithOverlay;
        }
      }

      if (!session) {
        return { success: false, fallback: true, scenario: this.scenario, reason: 'session-null' };
      }

      this.xrSession = session;
      this._endingSession = false;
      this.hitTestSourceRequested = false;
      this.hasHitTestPose = false;
      this.lastKnownFloorY = null;
      this._reticleInitialized = false;
      this._boundRefSpace = null;
      this.latestEnvHit = null;
      this._markersHiddenInXR = false;
      this.hasValidCameraPose = false;

      // Ensure Three.js WebGL context is transparent and clearColor is 0x000000 with alpha 0
      if (this.taserScene) {
        this.taserScene.enableARMode();
      }

      const renderer = this.taserScene && this.taserScene.renderer;
      if (!renderer || !renderer.xr) {
        try { await session.end(); } catch (_) {}
        this.xrSession = null;
        return { success: false, fallback: true, scenario: this.scenario, reason: 'renderer-missing' };
      }

      renderer.xr.enabled = true;
      // Keep native 1.0 framebuffer scale factor: non-1.0 scaling on Chrome Android ARCore
      // XRProjectionLayer + dom-overlay can crash the GPU compositor when revealing complex meshes.
      let boundRefSpace = null;
      let bindErr = null;
      for (const refType of ['local-floor', 'local', 'viewer']) {
        try {
          renderer.xr.setReferenceSpaceType(refType);
          await renderer.xr.setSession(session);
          boundRefSpace = refType;
          break;
        } catch (e) {
          bindErr = e;
        }
      }

      if (!boundRefSpace) {
        try { await session.end(); } catch (_) {}
        this.xrSession = null;
        renderer.xr.enabled = false;
        throw bindErr || new Error('Kunde inte binda WebXR-referensrymd');
      }

      this._boundRefSpace = boundRefSpace;
      session.addEventListener('end', this._boundOnSessionEnded, { once: true });

      if (typeof this.callbacks.onSessionStart === 'function') {
        this.callbacks.onSessionStart(session, this.scenario);
      }

      console.log(`[WEBXR] Immersive-AR session startad (${boundRefSpace}) i scenario:`, this.scenario);
      return { success: true, session, scenario: this.scenario, refSpace: boundRefSpace };
    } catch (err) {
      console.warn('[WEBXR NOTICE] Misslyckades att initiera WebXR-session, växlar till standardläge:', err?.message || err);
      this.xrSession = null;
      this.xrHitTestSource = null;
      this.hitTestSourceRequested = false;
      this.latestEnvHit = null;
      const renderer = this.taserScene && this.taserScene.renderer;
      if (renderer && renderer.xr) {
        try { renderer.xr.setSession(null); } catch (_) {}
        renderer.xr.enabled = false;
      }
      if (this.taserScene) {
        this.taserScene.disableARMode();
      }
      return { success: false, fallback: true, scenario: this.scenario, reason: err?.message || err?.name || 'request-failed', error: err };
    }
  }

  async endXRSession() {
    if (this.xrSession) {
      try {
        await this.xrSession.end();
      } catch (err) {
        console.warn('[WEBXR WARNING] Fel vid avslutande av XR-session:', err);
        this.onSessionEnded();
      }
    } else {
      this.onSessionEnded();
    }
  }

  onSessionEnded() {
    if (this._endingSession) return;
    this._endingSession = true;

    if (this.xrHitTestSource && typeof this.xrHitTestSource.cancel === 'function') {
      try { this.xrHitTestSource.cancel(); } catch (_) {}
    }

    this.xrSession = null;
    this.hitTestSourceRequested = false;
    this.hasHitTestPose = false;
    this.lastKnownFloorY = null;
    this._reticleInitialized = false;
    this._boundRefSpace = null;
    this.xrHitTestSource = null;
    this.xrRefSpace = null;
    this.latestEnvHit = null;
    this.isPlacing = false;
    this.placeMode = false;
    this._markersHiddenInXR = false;
    this.hasValidCameraPose = false;

    if (this.taserScene) {
      if (typeof this.taserScene.hideAllPlacementMarkers === 'function') {
        this.taserScene.hideAllPlacementMarkers();
      } else {
        if (this.taserScene.placementMarker) {
          this.taserScene.placementMarker.visible = false;
        }
        if (this.taserScene.reticle) {
          this.taserScene.reticle.visible = false;
        }
      }
      this.taserScene.disableARMode();
    }

    const renderer = this.taserScene && this.taserScene.renderer;
    if (renderer && renderer.xr) {
      try { renderer.xr.setSession(null); } catch (_) {}
      renderer.xr.enabled = false;
    }

    if (typeof this.callbacks.onSessionEnd === 'function') {
      try {
        this.callbacks.onSessionEnd();
      } catch (err) {
        console.warn('[WEBXR WARNING] Fel i onSessionEnd callback:', err);
      }
    }

    this._endingSession = false;
  }

  cancelHitTestSource() {
    if (this.xrHitTestSource && typeof this.xrHitTestSource.cancel === 'function') {
      try { this.xrHitTestSource.cancel(); } catch (_) {}
    }
    this.xrHitTestSource = null;
    this.hitTestSourceRequested = false;
    this.hasHitTestPose = false;
    this.latestEnvHit = null;
  }

  handleXRFrame(timestamp, frame, activeCamera) {
    if (!this.xrSession || !frame) return;

    if (
      activeCamera &&
      activeCamera.position &&
      Number.isFinite(activeCamera.position.x) &&
      Number.isFinite(activeCamera.position.y) &&
      Number.isFinite(activeCamera.position.z)
    ) {
      this.lastCameraPos.copy(activeCamera.position);
      if (
        activeCamera.quaternion &&
        Number.isFinite(activeCamera.quaternion.x) &&
        Number.isFinite(activeCamera.quaternion.y) &&
        Number.isFinite(activeCamera.quaternion.z) &&
        Number.isFinite(activeCamera.quaternion.w)
      ) {
        this.lastCameraQuat.copy(activeCamera.quaternion);
      }
      this.hasValidCameraPose = true;
    }

    const isActivelyPlacing = !!(this.isPlacing && this.placeMode);
    const xrReticle = this.taserScene && (this.taserScene.xrReticle || this.taserScene.placementMarker);

    if (isActivelyPlacing) {
      let referenceSpace = null;
      try {
        referenceSpace = this.taserScene?.renderer?.xr?.getReferenceSpace() || null;
      } catch (_) {
        referenceSpace = null;
      }

      // Begär WebXR hit-test source ENDAST medan användaren aktivt placerar/flyttar figuren
      if (!this.hitTestSourceRequested) {
        this.hitTestSourceRequested = true;
        this.hasHitTestPose = false;
        const activeSession = this.xrSession;
        if (typeof activeSession.requestReferenceSpace === 'function' && typeof activeSession.requestHitTestSource === 'function') {
          activeSession.requestReferenceSpace('viewer')
            .then((viewerSpace) => {
              if (this.xrSession !== activeSession || !this.isPlacing || !this.placeMode) return null;
              return activeSession.requestHitTestSource({ space: viewerSpace });
            })
            .then((source) => {
              if (source && this.xrSession === activeSession && this.isPlacing && this.placeMode) {
                this.xrHitTestSource = source;
              } else if (source && typeof source.cancel === 'function') {
                try { source.cancel(); } catch (_) {}
              }
            })
            .catch((err) => {
              console.warn('[WEBXR HIT-TEST] Hit-test ej tillgänglig (använder manuell placering):', err?.message || err);
              this.xrHitTestSource = null;
              this.hasHitTestPose = false;
            });
        }
      }

      const nowMsFrame = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let hitPose = null;
      if (this.xrHitTestSource && referenceSpace && (nowMsFrame - this._lastEnvHitQueryMs >= 32)) {
        this._lastEnvHitQueryMs = nowMsFrame;
        try {
          const hitTestResults = frame.getHitTestResults(this.xrHitTestSource);
          if (hitTestResults && hitTestResults.length > 0) {
            hitPose = hitTestResults[0].getPose(referenceSpace);
            if (hitPose) {
              this.hasHitTestPose = true;
              this._envHitPos.set(
                hitPose.transform.position.x,
                hitPose.transform.position.y,
                hitPose.transform.position.z
              );
              this._envHitQuat.set(
                hitPose.transform.orientation.x,
                hitPose.transform.orientation.y,
                hitPose.transform.orientation.z,
                hitPose.transform.orientation.w
              );
              this._envHitNormal.set(0, 1, 0).applyQuaternion(this._envHitQuat).normalize();
              const hitDist = activeCamera ? activeCamera.position.distanceTo(this._envHitPos) : 3.0;
              this._latestEnvHitObj.distance = hitDist;
              this._latestEnvHitObj.timestamp = nowMsFrame;
              this.latestEnvHit = this._latestEnvHitObj;
            }
          }
        } catch (_) {
          this.xrHitTestSource = null;
          this.hasHitTestPose = false;
        }
      }

      if (xrReticle) {
        this._markersHiddenInXR = false;
        let hasTarget = false;

        if (hitPose) {
          const hitX = hitPose.transform.position.x;
          const hitY = hitPose.transform.position.y;
          const hitZ = hitPose.transform.position.z;
          this.lastKnownFloorY = hitY;
          this._xrReticleTarget.set(hitX, hitY + 0.01, hitZ);
          hasTarget = true;
        } else if (this.hasHitTestPose && this.latestEnvHit && (nowMsFrame - this.latestEnvHit.timestamp < 250)) {
          this._xrReticleTarget.set(this._envHitPos.x, this._envHitPos.y + 0.01, this._envHitPos.z);
          hasTarget = true;
        } else if (activeCamera) {
          // 100% följsam golvprojektion även när hit-test tappar ytan (t.ex. mörka mattor/golv)
          const floorY = (typeof this.lastKnownFloorY === 'number' && Number.isFinite(this.lastKnownFloorY))
            ? this.lastKnownFloorY
            : ((this._boundRefSpace === 'local-floor' && activeCamera.position.y > 0.6) ? 0 : (activeCamera.position.y - 1.4));

          activeCamera.getWorldDirection(this._xrAimDir);
          const horizX = this._xrAimDir.x;
          const horizZ = this._xrAimDir.z;
          const horizNorm = Math.hypot(horizX, horizZ);
          const dirX = horizNorm > 0.001 ? (horizX / horizNorm) : 0;
          const dirZ = horizNorm > 0.001 ? (horizZ / horizNorm) : -1;

          let horizDist = 3.0;
          if (this._xrAimDir.y < -0.05) {
            const t = (floorY - activeCamera.position.y) / this._xrAimDir.y;
            if (Number.isFinite(t) && t > 0) {
              horizDist = Math.hypot(this._xrAimDir.x * t, this._xrAimDir.z * t);
            }
          }
          horizDist = Math.max(1.0, Math.min(6.0, horizDist));

          this._xrReticleTarget.set(
            activeCamera.position.x + dirX * horizDist,
            floorY + 0.01,
            activeCamera.position.z + dirZ * horizDist
          );
          hasTarget = true;
        }

        if (hasTarget) {
          if (typeof this.taserScene.showPlacementMarker === 'function') {
            this.taserScene.showPlacementMarker();
          } else {
            xrReticle.visible = true;
          }
          if (!this._reticleInitialized) {
            xrReticle.position.copy(this._xrReticleTarget);
            this._reticleInitialized = true;
          } else {
            xrReticle.position.lerp(this._xrReticleTarget, 0.35);
          }
          xrReticle.rotation.set(0, 0, 0);
          xrReticle.quaternion.identity();
          xrReticle.updateMatrix();
          xrReticle.updateMatrixWorld(true);
        }
      }
    } else {
      // Placering klar: stäng av ARCore hit-test helt för mjuk bildfrekvens och koppla bort gröna ringen från scenen
      this._reticleInitialized = false;
      if (this.xrHitTestSource || this.hitTestSourceRequested) {
        this.cancelHitTestSource();
      }
      const markerStillActive = !!(xrReticle && (xrReticle.visible || xrReticle.parent));
      if ((!this._markersHiddenInXR || markerStillActive) && this.taserScene) {
        this._markersHiddenInXR = true;
        if (typeof this.taserScene.hideAllPlacementMarkers === 'function') {
          this.taserScene.hideAllPlacementMarkers();
        } else {
          if (this.taserScene.placementMarker) {
            this.taserScene.placementMarker.visible = false;
            if (this.taserScene.placementMarker.parent) {
              this.taserScene.placementMarker.parent.remove(this.taserScene.placementMarker);
            }
          }
          if (this.taserScene.reticle) this.taserScene.reticle.visible = false;
          if (this.taserScene.xrReticle) this.taserScene.xrReticle.visible = false;
        }
      }
    }

    // Live Target Dynamic Scenarios (yield to app.js randomized CHARGE/CIRCLE/STRAIGHT when active attack >= 3)
    const target = this.taserScene.taserGroup;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const isScenarioHalted = this.targetSurrendered || this.taserScene.isTased || this.taserScene.figureFallen;
    const isScenarioPaused = nowMs < (this.targetPausedUntil || 0);
    const appDrivenAttack = (typeof window !== 'undefined') &&
      window.taserApp &&
      window.taserApp.isScenarioActive &&
      (window.threatLevel >= 3);

    if (target && target.visible && !this.taserScene.figureFallen && !appDrivenAttack) {
      if (isScenarioHalted || isScenarioPaused) {
        if (this.taserScene.actions && this.taserScene.activeAction === this.taserScene.actions['Walk']) {
          this.taserScene.setAnimation('Idle', 0.35);
        }
      } else if (this.scenario === 'moving') {
        const startX = target.userData.startPos ? target.userData.startPos.x : 0;
        target.position.x = startX + Math.sin(timestamp * 0.001) * 1.2;
        this.taserScene.setAnimation('Walk', 0.8);
      } else if (this.scenario === 'charging') {
        this.taserScene.setAnimation('Walk', 0.8);
        const dir = this.taserScene._v1.subVectors(activeCamera.position, target.position);
        dir.y = 0;
        if (dir.length() > 1.2) {
          dir.normalize();
          const walkWeight = (this.taserScene.actions && this.taserScene.actions['Walk'])
            ? this.taserScene.actions['Walk'].getEffectiveWeight()
            : 1.0;
          target.position.addScaledVector(dir, 0.014 * walkWeight);
        }
      }
    }

    // WebXR Physical Phone Tilt/Flick Detection (via camera quaternion roll, helt fri från gimbal-lock)
    if (!this.isPlacing && !this.placeMode && activeCamera && typeof this.onPhysicalTilt === 'function') {
      const rightVec = this._xrRightVec.set(1, 0, 0).applyQuaternion(activeCamera.quaternion);
      const xrRollDeg = THREE.MathUtils.radToDeg(Math.asin(Math.max(-1, Math.min(1, -rightVec.y))));
      const now = Date.now();
      const XR_TILT_THRESHOLD = 40;
      const XR_NEUTRAL_THRESHOLD = 18;
      const XR_COOLDOWN_MS = 600;

      if (Math.abs(xrRollDeg) < XR_NEUTRAL_THRESHOLD) {
        this.tiltState = 'neutral';
      } else if (Math.abs(xrRollDeg) >= XR_TILT_THRESHOLD && (now - this.lastTiltTime > XR_COOLDOWN_MS)) {
        const dir = xrRollDeg > 0 ? 'right' : 'left';
        if (this.tiltState === 'neutral' || this.tiltState !== dir) {
          this.triggerPhysicalTilt(dir, xrRollDeg, now);
        }
      }
    }
  }

  resetScenarioState() {
    this.targetPausedUntil = 0;
    this.targetSurrendered = false;
  }

  pauseScenario(durationMs = 3000) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.targetPausedUntil = Math.max(this.targetPausedUntil || 0, nowMs + durationMs);
  }

  surrenderScenario() {
    this.targetSurrendered = true;
    this.targetPausedUntil = 0;
  }

  retreatTarget(meters = 0.75) {
    if (!this.taserScene || !this.taserScene.taserGroup) return false;
    const target = this.taserScene.taserGroup;
    const renderer = this.taserScene.renderer;
    const cam = (renderer && renderer.xr && renderer.xr.isPresenting)
      ? renderer.xr.getCamera(this.taserScene.camera)
      : this.taserScene.camera;
    if (!cam) return false;
    const away = this.taserScene._v1.subVectors(target.position, cam.position);
    away.y = 0;
    if (away.lengthSq() < 0.001) away.set(0, 0, -1);
    away.normalize();
    target.position.addScaledVector(away, meters);
    this.pauseScenario(3200);
    return true;
  }

  // --- Fallback Camera AR (WebRTC Mixed Reality) ---
  async toggleCameraAR(videoElement, viewportElement) {
    // If WebXR is running, end it first and allow mobile camera HAL to unbind
    if (this.xrSession) {
      console.log('[CAMERA PREP] Avslutar pågående WebXR-session före kameraåtkomst...');
      await this.endXRSession();
      await new Promise((r) => setTimeout(r, 250));
    }

    if (!this.useCamera) {
      let stream = (videoElement && videoElement.srcObject && videoElement.srcObject.active)
        ? videoElement.srcObject
        : null;
      this.isSimulatedCamera = false;

      if (!stream) {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          try {
            console.log('[CAMERA] Begär åtkomst till bakre miljö-kamera...');
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: 'environment'
              },
              audio: false
            });
          } catch (errEnv) {
            console.warn('[CAMERA WARNING] Bakre kamera nekades, försöker med generell videokamera:', errEnv);
            try {
              stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            } catch (errAny) {
              console.warn('[CAMERA INFO] Fysisk kamerabehörighet nekades eller blockeras av webbläsarens säkerhetspolicy (t.ex. iframe). Startar simulerad AI-kameraström.');
              this.isSimulatedCamera = true;
              stream = this.createSyntheticCameraStream();
            }
          }
        } else {
          console.warn('[CAMERA INFO] navigator.mediaDevices saknas i denna miljö. Startar simulerad AI-kameraström.');
          this.isSimulatedCamera = true;
          stream = this.createSyntheticCameraStream();
        }
      }

      this.videoStream = stream;
      if (stream && videoElement.srcObject !== stream) {
        videoElement.srcObject = stream;
      }
      videoElement.style.display = 'block';

      // Robustly await video playback and first valid frame buffer
      await new Promise((resolve) => {
        let resolved = false;
        const checkReady = () => {
          if (resolved) return;
          if (videoElement.readyState >= 2 && videoElement.videoWidth > 0) {
            resolved = true;
            videoElement.removeEventListener('loadeddata', checkReady);
            videoElement.removeEventListener('playing', checkReady);
            resolve();
          }
        };

        videoElement.addEventListener('loadeddata', checkReady);
        videoElement.addEventListener('playing', checkReady);

        videoElement.play().then(checkReady).catch((playErr) => {
          console.warn('[CAMERA WARNING] video.play() väntar på användarinteraktion:', playErr);
        });

        setTimeout(() => {
          if (!resolved) {
            resolved = true;
            resolve();
          }
        }, 1500);
      });

      viewportElement.style.backgroundColor = 'transparent';
      this.useCamera = true;
      this.taserScene.set3DVisibility(false);
      const camType = this.isSimulatedCamera ? 'Simulerad AI-kamera' : 'Fysisk kamera';
      console.log(`[CAMERA] ${camType} aktiv (${videoElement.videoWidth || 640}x${videoElement.videoHeight || 480}) med transparent 3D-overlay.`);
      return true;
    } else {
      if (this.videoStream) {
        if (typeof this.videoStream._cleanup === 'function') {
          this.videoStream._cleanup();
        }
        this.videoStream = null;
      }
      viewportElement.style.backgroundColor = 'transparent';
      this.useCamera = false;
      this.isSimulatedCamera = false;
      this.taserScene.set3DVisibility(true);
      console.log('[CAMERA] Live AI avstängd. Återställt 3D-scen.');
      return false;
    }
  }

  createSyntheticCameraStream(width = 640, height = 480) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    let frame = 0;
    const draw = () => {
      frame++;
      // Dark tactical camera view
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, width, height);

      // Grid
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      for (let x = 0; x < width; x += 40) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
      }
      for (let y = 0; y < height; y += 40) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
      }

      const t = frame * 0.04;
      const cx = width / 2 + Math.sin(t) * 20;
      const cy = height / 2 + 10;

      // Humanoid silhouette with natural skin/clothing contrast
      ctx.fillStyle = '#e2b170'; // Head
      ctx.beginPath();
      ctx.arc(cx, cy - 110, 24, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#334155'; // Torso jacket
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(cx - 32, cy - 82, 64, 88, 8);
      } else {
        ctx.rect(cx - 32, cy - 82, 64, 88);
      }
      ctx.fill();

      // Arms & Legs
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 12;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 32, cy - 70); ctx.lineTo(cx - 50, cy - 10); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + 32, cy - 70); ctx.lineTo(cx + 50, cy - 10); ctx.stroke();

      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 14;
      ctx.beginPath(); ctx.moveTo(cx - 16, cy + 6); ctx.lineTo(cx - 20, cy + 120); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + 16, cy + 6); ctx.lineTo(cx + 20, cy + 120); ctx.stroke();

      // Watermark HUD
      ctx.fillStyle = '#2ecc71';
      ctx.font = 'bold 12px monospace';
      ctx.fillText('● LIVE AI KAMERA (SIMULERAD TESTPERSON)', 16, 26);
    };

    const interval = setInterval(draw, 33);
    draw();

    try {
      if (typeof canvas.captureStream === 'function') {
        const stream = canvas.captureStream(30);
        stream._cleanup = () => clearInterval(interval);
        return stream;
      }
    } catch (e) {
      console.warn('[CAMERA] canvas.captureStream ej tillgänglig:', e);
    }
    return null;
  }

  triggerPhysicalTilt(dir, angleDeg, now = Date.now()) {
    this.tiltState = dir;
    this.lastTiltTime = now;
    if (typeof this.onPhysicalTilt === 'function') {
      this.onPhysicalTilt(dir, typeof angleDeg === 'number' && !isNaN(angleDeg) ? angleDeg : 0);
    }
  }

  // --- Gyroscope Orientation & Tilt ---
  async initGyro(onOrientationChange, onPhysicalTilt, onContinuousTilt) {
    if (typeof onPhysicalTilt === 'function') {
      this.onPhysicalTilt = onPhysicalTilt;
    }
    if (typeof onContinuousTilt === 'function') {
      this.onContinuousTilt = onContinuousTilt;
    }

    if (this.gyroEnabled) {
      this.recalibrateGyro();
      return { success: true, alreadyEnabled: true };
    }

    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const permPromises = [DeviceOrientationEvent.requestPermission()];
        if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
          permPromises.push(DeviceMotionEvent.requestPermission().catch(() => 'denied'));
        }
        const [permission] = await Promise.all(permPromises);
        if (permission === 'granted') {
          this.enableGyro(onOrientationChange, onPhysicalTilt, onContinuousTilt);
          return { success: true, permission: 'granted' };
        } else {
          return { success: false, permission: 'denied' };
        }
      } catch (e) {
        console.warn('[TaserXR] Gyro permission request error:', e);
        return { success: false, error: e };
      }
    } else if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
      // Standard Android Chrome / mobile browser without permission barrier
      this.enableGyro(onOrientationChange, onPhysicalTilt, onContinuousTilt);
      return { success: true, permission: 'granted' };
    } else {
      return { success: false, permission: 'unsupported' };
    }
  }

  getScreenOrientationDeg() {
    if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') {
      return screen.orientation.angle || 0;
    }
    if (typeof window !== 'undefined' && typeof window.orientation === 'number') {
      return window.orientation || 0;
    }
    return 0;
  }

  wrapAngleDeg180(deg) {
    let a = Number(deg) || 0;
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
  }

  evaluateDeviceOrientationSample(rawAlpha, rawBeta, rawGamma, screenOrientDeg = null) {
    const orientDeg = screenOrientDeg === null ? this.getScreenOrientationDeg() : Number(screenOrientDeg) || 0;
    const alphaRad = THREE.MathUtils.degToRad(rawAlpha);
    const betaRad = THREE.MathUtils.degToRad(rawBeta);
    const gammaRad = THREE.MathUtils.degToRad(rawGamma);
    const orientRad = THREE.MathUtils.degToRad(orientDeg);

    // W3C DeviceOrientation ('ZXY' enhet -> Three.js Y-up världsrymd via 'YXZ' + RotX(-90°) + skärmvinkel)
    this._gyroEuler.set(betaRad, alphaRad, -gammaRad, 'YXZ');
    this._gyroQuat.setFromEuler(this._gyroEuler);
    this._gyroQuat.multiply(this._gyroQ1);
    this._gyroQScreen.setFromAxisAngle(this._gyroZAxis, -orientRad);
    this._gyroQuat.multiply(this._gyroQScreen);

    this._gyroFwd.set(0, 0, -1).applyQuaternion(this._gyroQuat).normalize();
    this._gyroUp.set(0, 1, 0).applyQuaternion(this._gyroQuat).normalize();
    this._gyroRight.set(1, 0, 0).applyQuaternion(this._gyroQuat).normalize();

    // 1. Pitch (-180..+90°): kontinuerlig även vid plant grepp rakt mot marken (beta ≈ 0°)
    let rawPitchDeg = THREE.MathUtils.radToDeg(
      Math.asin(Math.max(-1, Math.min(1, this._gyroFwd.y)))
    );
    if (this._gyroUp.y < 0 && this._gyroFwd.y < -0.5) {
      rawPitchDeg = -180 - rawPitchDeg;
    }

    // 2. Yaw: singularitetsfri horisontell riktning oavsett om telefonen pekar mot marken eller rakt fram
    const absFwdY = Math.abs(this._gyroFwd.y);
    const poleBlend = THREE.MathUtils.smoothstep(absFwdY, 0.78, 0.98);
    const upSign = this._gyroFwd.y <= 0 ? 1 : -1;
    const hx = this._gyroFwd.x + this._gyroUp.x * upSign * poleBlend;
    const hz = this._gyroFwd.z + this._gyroUp.z * upSign * poleBlend;
    const rawYawDeg = THREE.MathUtils.radToDeg(Math.atan2(-hx, -hz));

    // 3. Horizon-stabiliserad handleds-roll (påverkas inte av att lyfta/sänka armen mellan marken & horisonten)
    let rawRollDeg = this._lastRawRollDeg || 0;
    if (absFwdY < 0.92) {
      this._gyroHorizRight.crossVectors(this._gyroFwd, this._gyroWorldUp);
      if (this._gyroHorizRight.lengthSq() > 1e-5) {
        this._gyroHorizRight.normalize();
        this._gyroHorizUp.crossVectors(this._gyroHorizRight, this._gyroFwd).normalize();
        const rDotR = this._gyroRight.dot(this._gyroHorizRight);
        const rDotU = this._gyroRight.dot(this._gyroHorizUp);
        rawRollDeg = THREE.MathUtils.radToDeg(Math.atan2(-rDotU, rDotR));
      }
    }
    this._lastRawRollDeg = rawRollDeg;

    if (this.calibYawDeg === null || this.calibPitchDeg === null || this.calibRollDeg === null) {
      this.calibYawDeg = rawYawDeg;
      this.calibPitchDeg = rawPitchDeg;
      this.calibRollDeg = rawRollDeg;
    }

    const relYawDeg = this.wrapAngleDeg180(rawYawDeg - this.calibYawDeg);
    const relPitchDeg = Math.max(-82, Math.min(82, rawPitchDeg - this.calibPitchDeg));
    const relRollDeg = this.wrapAngleDeg180(rawRollDeg - this.calibRollDeg);

    this.hasLiveGyroData = true;
    this.currentYawDeg = relYawDeg;
    this.currentPitchDeg = relPitchDeg;
    this.currentRollDeg = relRollDeg;

    return {
      rawYawDeg,
      rawPitchDeg,
      rawRollDeg,
      relYawDeg,
      relPitchDeg,
      relRollDeg
    };
  }

  recalibrateGyro() {
    this.calibAlpha = null;
    this.calibBeta = null;
    this.calibYawDeg = null;
    this.calibPitchDeg = null;
    this.calibRollDeg = null;
    this.currentYawDeg = 0;
    this.currentPitchDeg = 0;
    this.currentRollDeg = 0;
    this.tiltState = 'neutral';
  }

  enableGyro(onOrientationChange, onPhysicalTilt, onContinuousTilt) {
    if (typeof onPhysicalTilt === 'function') {
      this.onPhysicalTilt = onPhysicalTilt;
    }
    if (typeof onContinuousTilt === 'function') {
      this.onContinuousTilt = onContinuousTilt;
    }
    if (this.gyroEnabled) return;
    this.calibAlpha = null;
    this.calibBeta = null;
    this.calibYawDeg = null;
    this.calibPitchDeg = null;
    this.calibRollDeg = null;
    this.hasLiveGyroData = false;
    this.currentYawDeg = 0;
    this.currentPitchDeg = 0;
    this.currentRollDeg = 0;
    this.lastTiltTime = 0;
    this.tiltState = 'neutral';
    this._hasMotionAccel = false;
    this.gyroEnabled = true;

    // Tactical Constants for Snärt / Wrist Tilt (TASER 7 Tilt Select)
    const ACCEL_TILT_THRESHOLD = 42;
    const ACCEL_NEUTRAL_THRESHOLD = 20;
    const ORIENT_TILT_THRESHOLD = 45;
    const ORIENT_NEUTRAL_THRESHOLD = 22;
    const FLICK_RATE_THRESHOLD = 165; // deg/s vid snabb handledssnärt
    const COOLDOWN_MS = 600;

    let lastGamma = null;

    const handleOrientation = (event) => {
      if (this.xrSession) return;
      const rawAlpha = typeof event.alpha === 'number' && !isNaN(event.alpha) ? event.alpha : null;
      const rawBeta = typeof event.beta === 'number' && !isNaN(event.beta) ? event.beta : null;
      const rawGamma = typeof event.gamma === 'number' && !isNaN(event.gamma) ? event.gamma : null;

      if (rawAlpha === null || rawBeta === null || rawGamma === null) {
        return;
      }

      const sample = this.evaluateDeviceOrientationSample(rawAlpha, rawBeta, rawGamma);
      lastGamma = sample.relRollDeg;

      // 1. Kontinuerlig kalibrerad handleds-lutning (Tilt / Cant) i 60 FPS utan skakningar
      if (!this.xrSession && typeof this.onContinuousTilt === 'function') {
        this.onContinuousTilt(Math.max(-135, Math.min(135, sample.relRollDeg)));
      }

      // 2. Physical Tilt Select via kalibrerad vinkel (triggning vid ±45° vridning från nollställt grepp)
      if (!this.xrSession && typeof this.onPhysicalTilt === 'function') {
        const now = Date.now();
        const absRoll = Math.abs(sample.relRollDeg);
        if (absRoll < ORIENT_NEUTRAL_THRESHOLD) {
          this.tiltState = 'neutral';
        } else if (absRoll >= ORIENT_TILT_THRESHOLD && (now - this.lastTiltTime > COOLDOWN_MS)) {
          const currentDir = sample.relRollDeg > 0 ? 'right' : 'left';
          if (this.tiltState === 'neutral' || this.tiltState !== currentDir) {
            this.triggerPhysicalTilt(currentDir, sample.relRollDeg, now);
          }
        }
      }

      // 3. Sighting / World-Space Aim Tracking (utan gimbal-låsning eller artificiella snäva kanter)
      if (this.xrSession) return;

      let aimX = 50 - sample.relYawDeg * 1.1;
      let aimY = 50 + sample.relPitchDeg * 1.1;
      if (isNaN(aimX) || !isFinite(aimX)) aimX = 50;
      if (isNaN(aimY) || !isFinite(aimY)) aimY = 50;
      aimX = Math.max(5, Math.min(95, aimX));
      aimY = Math.max(5, Math.min(95, aimY));

      if (typeof onOrientationChange === 'function') {
        onOrientationChange(aimX, aimY, sample);
      }
    };

    this._orientationHandler = handleOrientation;
    window.addEventListener('deviceorientation', this._orientationHandler);

    // Snärtavkänning via devicemotion (snabb handledssnärt + fallback om deviceorientation saknas)
    if (typeof window !== 'undefined' && ('DeviceMotionEvent' in window || 'ondevicemotion' in window)) {
      this._motionHandler = (e) => {
        if (!this.gyroEnabled || this.xrSession) return;
        const now = Date.now();

        const acc = e.accelerationIncludingGravity;
        let isUpright = false;
        let hasValidGravity = false;

        if (acc && typeof acc.x === 'number' && typeof acc.y === 'number' && typeof acc.z === 'number') {
          const ax = acc.x;
          const ay = acc.y;
          const az = acc.z;
          const gMag = Math.hypot(ax, ay, az);
          if (gMag > 6.0 && gMag < 14.0) {
            this._hasMotionAccel = true;
            hasValidGravity = true;
            isUpright = Math.abs(ay) > Math.abs(az);

            // Använd endast rå gravitations-roll som fallback om deviceorientation inte redan matar kalibrerad kvaternion-roll
            if (!this.hasLiveGyroData) {
              const gravRollDeg = (Math.asin(Math.max(-1, Math.min(1, -ax / gMag))) * 180) / Math.PI;
              if (typeof this.onContinuousTilt === 'function' && isFinite(gravRollDeg)) {
                this.onContinuousTilt(gravRollDeg);
              }
              if (typeof this.onPhysicalTilt === 'function') {
                if (Math.abs(gravRollDeg) < ACCEL_NEUTRAL_THRESHOLD) {
                  this.tiltState = 'neutral';
                } else if (Math.abs(gravRollDeg) >= ACCEL_TILT_THRESHOLD && (now - this.lastTiltTime > COOLDOWN_MS)) {
                  const dir = gravRollDeg > 0 ? 'right' : 'left';
                  if (this.tiltState === 'neutral' || this.tiltState !== dir) {
                    this.triggerPhysicalTilt(dir, gravRollDeg, now);
                    return;
                  }
                }
              }
            }
          }
        }

        if (e.rotationRate && typeof this.onPhysicalTilt === 'function') {
          const rotGamma = typeof e.rotationRate.gamma === 'number' && !isNaN(e.rotationRate.gamma) ? e.rotationRate.gamma : 0;
          const rotAlpha = typeof e.rotationRate.alpha === 'number' && !isNaN(e.rotationRate.alpha) ? e.rotationRate.alpha : 0;
          let primaryRate = rotGamma;
          if (hasValidGravity && isUpright) {
            primaryRate = Math.abs(rotAlpha) >= Math.abs(rotGamma) ? -rotAlpha : rotGamma;
          }
          if (Math.abs(primaryRate) >= FLICK_RATE_THRESHOLD && (now - this.lastTiltTime > COOLDOWN_MS)) {
            const dir = primaryRate > 0 ? 'right' : 'left';
            const angleHint = lastGamma !== null ? lastGamma : (dir === 'right' ? 50 : -50);
            this.triggerPhysicalTilt(dir, angleHint, now);
          }
        }
      };
      window.addEventListener('devicemotion', this._motionHandler, { passive: true });
    }
  }
}
