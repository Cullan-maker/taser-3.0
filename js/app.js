/**
 * TASER 7 Elite Tactical Simulator - Main Application Coordinator
 * High-performance mobile portrait layout, WebXR, Three.js, Media Session API & PWA.
 */

import * as THREE from 'three';
import { StereoEffect } from 'three/addons/effects/StereoEffect.js';
if (typeof window !== 'undefined') {
  window.THREE = THREE;
  window.StereoEffect = StereoEffect;
}
import { TaserFSM, ChamberState } from './fsm.js?v=13';
import { TaserAudio } from './audio.js?v=13';
import { TaserBallistics } from './ballistics.js?v=13';
import { TaserScene } from './scene.js?v=13';
import { TaserXR } from './xr.js?v=13';
import { TaserPWA } from './pwa.js?v=13';
import { TaserVoice } from './voice.js?v=13';
import { TaserAIPose } from './pose.js?v=13';
import { ModeLifecycleManager, AppMode } from './lifecycle.js?v=13';
import { installBeforeXRSelectGuards, bindTactileButton, resolveEventElement } from './tactile-input.js?v=13';

export class TaserApp {
  constructor() {
    if (typeof window !== 'undefined') window.taserApp = this;
    this.isStereoVR = false;
    this.stereoEffect = null;

    this.fsm = new TaserFSM();
    this.audio = new TaserAudio(this.fsm);
    this.ballistics = new TaserBallistics();

    const viewportEl = document.getElementById('three-canvas');
    this.scene = new TaserScene(viewportEl);

    this._webglContextLost = false;
    this._isBackgroundPaused = false;
    this._wasLiveAIBeforeBackground = false;
    this._webglHandlersBound = false;
    this._resumeCameraAfterXR = false;
    this._suppressNextXRCameraResume = false;
    this._liveAISessionGen = 0;
    this._renderTick = null;
    this.setupWebGLContextHandlers();

    this.lifecycle = new ModeLifecycleManager({
      initialMode: AppMode.STANDARD,
      onBackground: () => this.handleAppBackground(),
      onForeground: () => this.handleAppForeground(),
      onUnload: () => this.handleAppUnload()
    });

    this.xr = new TaserXR(this.scene, {
      onSessionStart: this.onXRSessionStart.bind(this),
      onSessionEnd: this.onXRSessionEnd.bind(this)
    });
    this.scene.xrManager = this.xr;

    this.pwa = new TaserPWA();

    // AI-Based Person Pose & Dynamic Hitbox Engine
    this.aiPose = new TaserAIPose(this.scene, this.scene.camera, {
      videoElement: document.getElementById('camera-feed-left') || document.getElementById('camera-feed'),
      onStatusChange: (detected, label) => {
        const tLabel = document.getElementById('target-label');
        const dLabel = document.getElementById('dist-label');
        if (tLabel && this.xr.useCamera) {
          tLabel.textContent = detected ? 'MÄNNISKA (AI LÅST: LIVE)' : 'SÖKER PERSON (AI)...';
          tLabel.classList.toggle('armed', detected);
        }
        if (dLabel && this.xr.useCamera && detected) {
          dLabel.textContent = `${this.aiPose.estimatedDistance.toFixed(1)} M (AI)`;
          this.currentDistance = this.aiPose.estimatedDistance;
          this.updateAimVisuals();
        }
      }
    });
    this.scene.aiPose = this.aiPose;

    // Voice Command Engine ('sv-SE')
    this._voiceToastShown = false;
    this.voiceLog = [];
    this._voiceLogFilter = 'all';
    this._momentStartTs = Date.now();
    this.voice = new TaserVoice({
      onCommand: this.handleVoiceCommand.bind(this),
      onTranscript: (entry) => this.recordVoiceTranscript(entry),
      onStatusChange: (active, label) => {
        const btn = document.getElementById('btn-voice');
        if (btn) {
          btn.innerHTML = active ? `🎙️ Röst: ${label}` : `🎙️ Röst: ${label}`;
          btn.classList.toggle('listening', active);
        }
        const voiceModal = document.getElementById('voice-log-modal');
        if (voiceModal && voiceModal.classList.contains('open')) {
          this.renderVoiceLogModal();
        }
        if (active && label === 'Lyssnar...') {
          if (!this._voiceToastShown) {
            this._voiceToastShown = true;
            this.showHudToast('🎙️ Röststyrning aktiv — t.ex. "El, el, el!", "Släpp kofoten!", "Ner på knä!"', '#4ade80', 2800);
          }
        } else {
          if (!active) this._voiceToastShown = false;
          if (!active && label === 'Nekad') {
            this.showHudToast('🔒 Mikrofon nekad — tillåt mikrofon eller öppna appen i egen flik', '#f59e0b', 3400);
          }
        }
      },
      onLog: (msg) => this.log(msg)
    });

    // Zero-GC render loop caches & placement guard
    this._placementConfirmedAt = 0;
    this._lastDisplayedXrDist = null;
    this._isDesktopEnv = false;
    this._vpWidth = 320;
    this._vpHeight = 320;
    this._sceneScenarioState = { isScenarioActive: false, threatLevel: 0, threatWeapon: 'KNIFE' };
    this._fpsWeaponState = {};
    this._boundCalcSpread = (d, ch) => this.ballistics.calculateSpread(d, ch);

    // Aim and Tracking State
    this.currentDistance = 3.0; // meters
    this.aimX = 50; // percentage
    this.aimY = 50; // percentage
    this.tilt = 0; // degrees (-90 to +90)
    this._gyroContinuousRoll = 0;
    this._hasGyroRoll = false;
    this._mobileGyroYawRad = 0;
    this._mobileGyroPitchRad = 0;
    this._mobileGyroYawTarget = 0;
    this._mobileGyroPitchTarget = 0;
    this._mobileFreeCamPos = new THREE.Vector3(0, 1.42, 3.0);
    this._mobileTouchYawRad = 0;
    this._mobileTouchPitchRad = -0.02;
    this._mobileMoveInput = { x: 0, y: 0, active: false, pointerId: null };
    this._mobileLookPointer = { active: false, pointerId: null, lastX: 0, lastY: 0 };
    this._hudVisualDropPx = null;
    this._hudTiltDeg = 0;
    this._lastModalOpenAt = 0;

    // Threat escalation & Verbal warnings
    this.threatLevel = 0;
    this.threatWeapon = 'KNIFE'; // 'KNIFE' | 'CROWBAR' | 'BASEBALL_BAT' | 'BATON' | 'HAMMER' | 'AXE' | 'FISTS'
    this.threatWeaponPreference = 'RANDOM';
    this.attackMovementPattern = 'STRAIGHT'; // 'CHARGE' | 'CIRCLE' | 'STRAIGHT'
    this._attackCircleDir = 1;
    this._attackStraightDir = new THREE.Vector3(0, 0, 1);
    this._attackPatternElapsed = 0;
    this.coercivePressure = 0;
    this.threatInterval = null;
    this.nmiTimer = null;
    this.warningGiven = false;
    this.isScenarioActive = false;
    this.isTased = false;
    this.isGameOver = false;
    this.isFiring = false;
    this.liveWires = [];
    this.liveARRoomCode = null;
    this._threatTimers = [];

    // Desktop Free-Walk (Quake FPS: Mouse + WASD) state
    this.desktopFreeWalk = false;
    this._freeWalkKeys = new Set();
    this._freeCamYaw = 0;
    this._freeCamPitch = -0.02;
    this._freeCamDragging = false;
    this._freeCamMouseLook = false;
    this._freeCamHasLast = false;
    this._freeCamEdgeTurn = 0;
    this._freeCamLastX = 0;
    this._freeCamLastY = 0;
    this._freeCamArcKeyHeld = false;
    this.consoleCollapsed = false;
    this.activeDrillId = null;
    this.activeDrillStep = 0;
    this.completedDrills = new Set();
    this._safeFirmwareTimer = null;

    this.initDOM();
    this.initFSMSubscriptions();
    this.initInputs();
    this.updateDesktopEnvClass();
    this.initDesktopFreeWalk();
    this.initMobileFreeWalk();
    this.initTrainingDrills();
    this.syncHardwareButtonsUI();
    this.updateDisplay();
    this.startRenderLoop();

    this.log("Simulator v7.47 (Tactical WebXR & PWA) startar... <span style='color:#f1c40f;'>Sätt i batteri &amp; kassett!</span>");
    this.stopScenario();
    this.initAutoStartVoice();
  }

  initAutoStartVoice() {
    if (!this.voice || !this.voice.isSupported) return;

    const cleanupGestureListeners = () => {
      if (!this._voiceAutoGestureHandler) return;
      window.removeEventListener('pointerdown', this._voiceAutoGestureHandler, true);
      window.removeEventListener('keydown', this._voiceAutoGestureHandler, true);
      this._voiceAutoGestureHandler = null;
    };

    this._voiceAutoGestureHandler = (ev) => {
      const target = ev && ev.target && ev.target.closest ? ev.target.closest('#btn-voice') : null;
      cleanupGestureListeners();
      if (target) return; // User clicked #btn-voice directly; let its own toggle handle it
      if (this.voice && !this.voice.isListening && !this.voice.userExplicitStop) {
        this.voice.start({ autoStart: false }).catch(() => {});
      }
    };

    window.addEventListener('pointerdown', this._voiceAutoGestureHandler, { capture: true, passive: true });
    window.addEventListener('keydown', this._voiceAutoGestureHandler, { capture: true, passive: true });

    // Försök aktivera mikrofonen direkt vid sidstart; om webbläsaren kräver användargest startar den automatiskt på första klick/tryck
    this.voice.start({ autoStart: true })
      .then((started) => {
        if (started && this.voice && this.voice.isListening) {
          cleanupGestureListeners();
        }
      })
      .catch(() => {});
  }

  log(msg) {
    const logBox = document.getElementById('log');
    if (!logBox) return;
    const entry = document.createElement('div');
    entry.className = 'log-entry';
    entry.innerHTML = `> ${msg}`;
    logBox.prepend(entry);
  }

  isLiveAIRunning() {
    return !!(
      (this.aiPose && this.aiPose.isActive) ||
      (typeof document !== 'undefined' && (
        document.body.classList.contains('live-ai-active') ||
        document.body.classList.contains('live-ar-active')
      ))
    );
  }

  setupWebGLContextHandlers() {
    const canvas = this.scene && this.scene.renderer && this.scene.renderer.domElement;
    if (!canvas || this._webglHandlersBound) return;
    this._webglHandlersBound = true;

    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this._webglContextLost = true;
      if (this.xr && this.xr.xrSession) {
        try {
          this.xr.onSessionEnded();
        } catch (_) {}
      }
      this.log("<span style='color:#e74c3c; font-weight:bold;'>⚠️ WebGL-kontext förlorad — försöker återställa 3D-vyn...</span>");
      this.showHudToast('⚠️ Grafikvy pausad – återställer 3D...', '#f1c40f', 3500);
    }, false);

    canvas.addEventListener('webglcontextrestored', () => {
      this._webglContextLost = false;
      if (this.scene) {
        const shouldBeTransparent = this.isLiveAIRunning() || !!(this.xr && (this.xr.xrSession || this.xr.useCamera));
        if (shouldBeTransparent) {
          this.scene.enableARMode();
        } else {
          this.scene.disableARMode();
        }
        if (typeof this.scene.onResize === 'function') {
          this.scene.onResize();
        }
      }
      if (typeof window !== 'undefined' && typeof window.syncWeaponOverlays === 'function') {
        window.syncWeaponOverlays(this.fsm);
      }
      if (typeof this.bindRenderLoop === 'function') {
        this.bindRenderLoop(true);
      }
      this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ WebGL-kontext återställd!</span>");
      this.showHudToast('✅ Grafikvy återställd', '#2ecc71', 2500);
    }, false);
  }

  handleAppBackground() {
    const isXRPresenting = !!(this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting);
    if (!isXRPresenting) {
      this._isBackgroundPaused = true;
    }
    this.stopWarningArcHaptics();
    if (this.threatInterval) {
      clearInterval(this.threatInterval);
      this.threatInterval = null;
    }
    this._wasLiveAIBeforeBackground = !!(this.aiPose && this.aiPose.isActive);
    if (this._wasLiveAIBeforeBackground && this.aiPose) {
      try { this.aiPose.stop(); } catch (_) {}
    }
    this._wasVoiceActiveBeforeBackground = !!(this.voice && this.voice.isListening && !this.voice.userExplicitStop);
    if (this._wasVoiceActiveBeforeBackground && typeof this.voice.stop === 'function') {
      try {
        this.voice.stop();
        this.voice.userExplicitStop = false;
      } catch (_) {}
    }
  }

  handleAppForeground() {
    this._isBackgroundPaused = false;
    if (this.scene && this.scene.clock) {
      this.scene.clock.getDelta();
    }
    if (this._wasLiveAIBeforeBackground && this.isLiveAIRunning() && this.aiPose) {
      const cameraFeed = document.getElementById('camera-feed-left') || document.getElementById('camera-feed');
      if (cameraFeed && cameraFeed.srcObject && cameraFeed.srcObject.active) {
        try { this.aiPose.start(cameraFeed); } catch (_) {}
      }
    }
    this._wasLiveAIBeforeBackground = false;
    if (this._wasVoiceActiveBeforeBackground && this.voice && !this.voice.isListening && !this.voice.userExplicitStop) {
      this.voice.start({ autoStart: true }).catch(() => {});
    }
    this._wasVoiceActiveBeforeBackground = false;
    if (typeof this.bindRenderLoop === 'function' && !this._webglContextLost) {
      this.bindRenderLoop(false);
    }
  }

  handleAppUnload() {
    this.stopWarningArcHaptics();
    if (this.threatInterval) {
      clearInterval(this.threatInterval);
      this.threatInterval = null;
    }
    if (this.nmiTimer) {
      clearTimeout(this.nmiTimer);
      this.nmiTimer = null;
    }
    if (this.aiPose) {
      try { this.aiPose.stop(); } catch (_) {}
    }
    if (this.xr) {
      try { this.xr.releaseCameraAndMediaPipe(); } catch (_) {}
      if (this.xr.xrSession) {
        try { this.xr.xrSession.end().catch(() => {}); } catch (_) {}
      }
    }
  }

  initDOM() {
    // Expose tactical methods to window for clean button handlers
    window.app = this;
    window.toggleBattery = () => {
      this.audio.init();
      if (typeof this.audio.playClickSound === 'function') {
        this.audio.playClickSound();
      }
      if (!this.fsm.isSafe) {
        this.showHudToast('🔒 Säkra vapnet innan batteribyte!', '#f1c40f');
        return false;
      }
      const res = this.fsm.toggleBattery();
      this.syncHardwareButtonsUI();
      this.updateDisplay();
      if (res) {
        this.showHudToast(
          this.fsm.hasBattery ? '🔋 Batteri isatt (100%)' : '🔋 Batteri urtaget — enhet släckt',
          this.fsm.hasBattery ? '#2ecc71' : '#94a3b8'
        );
      }
      return res;
    };
    window.toggleCassette = () => {
      this.audio.init();
      if (typeof this.audio.playClickSound === 'function') {
        this.audio.playClickSound();
      }
      const wasLoadedBoth = this.fsm.chamber1 === ChamberState.LOADED && this.fsm.chamber2 === ChamberState.LOADED;
      const res = this.fsm.toggleCassette();
      this.syncHardwareButtonsUI();
      this.updateDisplay();
      if (res) {
        if (!this.fsm.isSafe && wasLoadedBoth) {
          this.showHudToast(`🔄 Aktiv kammare: K${this.fsm.activeChamber} (${this.fsm.activeChamber === 1 ? '12°' : '3.5°'})`, '#38bdf8', 1800);
        } else {
          const loadedNow = this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED;
          this.showHudToast(
            loadedNow ? '📥 Kassetter laddade (2/2 redo)' : '⏏️ Kassetter utmatade',
            loadedNow ? '#2ecc71' : '#94a3b8'
          );
        }
      }
      return res;
    };
    window.toggleCartridge = () => this.toggleCartridge();
    window.toggleSafety = () => {
      if (!this.fsm.hasBattery) {
        this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
      }
      const res = this.fsm.toggleSafety();
      this.updateDisplay();
      if (res) {
        this.showHudToast(
          this.fsm.isSafe ? '🔒 SÄKRAD' : (this.fsm.functionCheckMode ? '⚠️ OSÄKRAD (FUNK. KONTROLL)' : '🔓 OSÄKRAD'),
          this.fsm.isSafe ? '#2ecc71' : '#f1c40f'
        );
      }
      return res;
    };
    window.toggleFunctionCheck = () => this.toggleFunctionCheck();
    window.activateStealth = () => this.fsm.activateStealth();
    window.toggleFlashlight = () => this.fsm.toggleFlashlight();
    window.toggleClothing = () => this.fsm.toggleClothing();
    window.toggleScenario = () => this.toggleScenario();
    window.startScenario = () => this.startScenario();
    window.stopScenario = () => this.stopScenario();
    window.pressSingleWarning = () => {
      this.animateWarningButtons();
      if (!this.fsm.hasBattery) {
        this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
      } else if (this.fsm.isSafe && !this.fsm.isFunkLocked && this.fsm.displayState !== 'FUNK_MODE') {
        this.showHudToast('🔓 Osäkra eller aktivera Funk. Kontroll först!', '#f1c40f');
      }
      return this.fsm.pressSingleWarning();
    };
    window.pressDualWarning = () => {
      this.animateWarningButtons();
      if (!this.fsm.hasBattery) {
        this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
      }
      return this.fsm.pressDualWarning();
    };
    window.pressTrigger = () => this.handleTrigger();
    window.performKontaktstot = () => this.handleDriveStun();
    window.openFiringLog = () => this.openFiringLog();
    window.openVoiceLog = () => this.openVoiceLog();
    window.resetSimulator = () => this.resetSimulator();

    window.toggleCamera = () => this.toggleCameraAR();
    window.startRealPersonAI = () => this.startRealPersonAI();
    window.openScenarioModal = () => this.openModal('scenario-modal');
    window.startXR = (type) => this.startWebXR(type);
    window.togglePlaceMode = () => this.togglePlaceMode();
    window.confirmPlacement = () => this.confirmPlacement();
    window.initGyro = () => this.initGyro();
    window.openModal = (id) => this.openModal(id);
    window.closeModal = (id) => this.closeModal(id);
    window.promptInstall = () => this.pwa.promptInstall();
    window.toggleVoice = () => this.voice.toggle();
    window.testVoiceCommand = (cmd) => this.voice.simulateCommand(cmd);
    window.updateUI = () => this.updateDisplay();
  }

  initFSMSubscriptions() {
    this.fsm.subscribe((event, fsm, payload) => {
      if (event === 'LOG') {
        this.log(payload.message);
      } else if (event === 'BATTERY_CHANGED') {
        this.syncHardwareButtonsUI();
        this.updateDisplay();
      } else if (event === 'CASSETTE_CHANGED') {
        this.syncHardwareButtonsUI();
        if (fsm.chamber1 === ChamberState.EMPTY || (fsm.chamber1 === ChamberState.LOADED && fsm.chamber2 === ChamberState.LOADED && fsm.shotsFired === 0)) {
          this.ballistics.resetProbes();
          this.liveWires = [];
          this.scene.clearWiresAndDarts();
          this.scene.resetTarget();
          this.stopScenario();
        }
        this.updateDisplay();
      } else if (event === 'SAFETY_CHANGED') {
        this.audio.playSafetyClick(fsm.isSafe);
        if (typeof window !== 'undefined' && window.state) {
          window.state.isSafe = !!fsm.isSafe;
        }
        const sSwitch = document.getElementById('safety-switch');
        const sLabel = document.getElementById('safety-label');
        const secControls = document.getElementById('secondary-controls');

        if (sSwitch) sSwitch.classList.toggle('unsafe', !fsm.isSafe);
        if (sLabel) sLabel.textContent = fsm.isSafe ? 'SÄKRAD' : 'OSÄKRAD';
        if (secControls) secControls.style.display = 'block';

        this.updateDisplay();
      } else if (event === 'LED_CHANGED') {
        const ledBtn = document.getElementById('btn-led');
        if (ledBtn) {
          ledBtn.textContent = fsm.ledEnabled ? 'LED: PÅ' : 'LED: AV';
          ledBtn.style.borderColor = fsm.ledEnabled ? '#facc15' : '';
        }
        this.updateProjectors();
      } else if (event === 'FUNCTION_CHECK_CHANGED') {
        if (typeof window !== 'undefined' && window.state) {
          window.state.functionCheckMode = !!fsm.functionCheckMode;
        }
        const warnBtn = document.getElementById('btn-warn');
        if (warnBtn) {
          warnBtn.classList.toggle('active-funk', !!fsm.functionCheckMode);
          warnBtn.style.borderColor = fsm.functionCheckMode ? '#facc15' : '';
          warnBtn.style.boxShadow = fsm.functionCheckMode ? '0 0 10px rgba(250, 204, 21, 0.45)' : '';
        }
        this.updateDisplay();
      } else if (event === 'CHAMBER_CHANGED') {
        this.isFiring = !!fsm.isFiring;
        if (typeof window !== 'undefined' && typeof window.syncWeaponOverlays === 'function') {
          window.syncWeaponOverlays(this.fsm);
        } else if (typeof window !== 'undefined' && typeof window.syncActiveCartridgeFromFSM === 'function') {
          window.syncActiveCartridgeFromFSM(this.fsm);
        }
        this.updateAimVisuals();
        this.updateDisplay();
      } else if (event === 'DISPLAY_CHANGED') {
        this.updateDisplay();
      } else if (event === 'STEALTH_CHANGED') {
        const stBox = document.getElementById('stat-stealth');
        if (stBox) stBox.style.display = fsm.stealthMode ? 'inline' : 'none';
        const stBtn = document.getElementById('btn-stealth');
        if (stBtn) {
          stBtn.classList.toggle('active-stealth', !!fsm.stealthMode);
          stBtn.setAttribute('aria-pressed', fsm.stealthMode ? 'true' : 'false');
        }
        this.updateDisplay();
      } else if (event === 'CLOTHING_CHANGED') {
        const cBtn = document.getElementById('btn-clothing');
        if (cBtn) {
          cBtn.textContent = fsm.heavyClothing ? 'Kläder: Tjocka' : 'Kläder: Normal';
          cBtn.style.borderColor = fsm.heavyClothing ? '#facc15' : '';
        }
      } else if (event === 'SCENARIO_CHANGED') {
        this.isScenarioActive = payload.isScenarioActive;
        const btn = document.getElementById('btn-scenario');
        if (btn) {
          btn.textContent = this.isScenarioActive ? 'Stoppa angrepp' : 'Starta angrepp';
          btn.classList.toggle('active-attack', this.isScenarioActive);
        }
      } else if (event === 'CYCLE_STARTED') {
        this.log(`<span style='color:#3498db'>${payload.message} ⚡</span>`);
        const canvas = document.getElementById('three-canvas');
        const isClosed = payload.circuitMode === 'closed';
        const isTargetDischarge = (payload.type === 'DARTS' || payload.type === 'DRIVE_STUN' || payload.type === 'RE_ENERGIZE') && isClosed;

        if (isTargetDischarge) {
          if (canvas) canvas.classList.add('flash');
          const lightning = document.getElementById('lightning');
          if (lightning) lightning.style.display = 'block';
        } else {
          // Open circuit (Warning Arc, Function Test, or Disconnect): loud air-arc visual + haptics
          this.scene.startWarningArc();
          this.startWarningArcHaptics();
        }
        this.audio.startElectricSound(payload.circuitMode || 'open');

        const dEl = document.getElementById('taser-display');
        if (dEl) {
          const isFunk = payload.isFunk && (this.fsm.isFunkLocked || this.fsm.displayState === 'FUNK_MODE') && !this.fsm.isSafe;
          if (isFunk) {
            dEl.classList.add('oled-inverted', 'funk-mode', 'inverted');
          } else {
            dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
          }
          if (typeof document !== 'undefined') {
            document.body.classList.toggle('function-check-active', !!isFunk);
            document.documentElement.classList.toggle('function-check-active', !!isFunk);
          }
          const tag = payload.crossConnect
            ? 'CROSS-CONN'
            : (payload.threePointContact ? '3-PT NMI' : (isFunk ? 'FUNK TEST' : (isClosed ? 'SLUTEN 22Hz' : 'ÖPPEN ARC')));
          this._activeCycleTag = tag;
          this._activeCycleExtended = false;
          dEl.innerHTML = `1 SEK<span class="cid-cycle-sub">${tag}</span>`;
        }
        this.sync3DCIDNow();
      } else if (event === 'CYCLE_TICK') {
        const dEl = document.getElementById('taser-display');
        const isClosed = payload.circuitMode === 'closed';
        const tag = payload.extended ? 'FÖRLÄNGD!' : (isClosed ? 'SLUTEN 22Hz' : 'ÖPPEN ARC');
        this._activeCycleTag = tag;
        this._activeCycleExtended = !!payload.extended;
        if (dEl) {
          const extCls = payload.extended ? 'cid-extended' : '';
          dEl.innerHTML = `<span class="${extCls}">${payload.count} SEK</span><span class="cid-cycle-sub ${extCls}">${tag}</span>`;
        }
        this.sync3DCIDNow();
      } else if (event === 'CYCLE_ENDED') {
        this._activeCycleTag = '';
        this._activeCycleExtended = false;
        const canvas = document.getElementById('three-canvas');
        if (canvas) canvas.classList.remove('flash');
        const lightning = document.getElementById('lightning');
        if (lightning) lightning.style.display = 'none';

        this.scene.stopWarningArc();
        this.stopWarningArcHaptics();

        this.audio.stopElectricSound();
        this.log('Strömcykel avslutad.');

        const dEl = document.getElementById('taser-display');
        if (dEl && (!this.fsm.isFunkLocked || this.fsm.isSafe)) {
          dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
        }

        this.updateDisplay();
        this.sync3DCIDNow();
      } else if (event === 'FIRING_LOG_UPDATED') {
        const logModal = document.getElementById('firing-log-modal');
        if (logModal && logModal.classList.contains('open')) {
          this.renderFiringLogModal();
        }
      } else if (event === 'RESET') {
        this.ballistics.resetProbes();
        const dEl = document.getElementById('taser-display');
        if (dEl) {
          dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
        }
        if (typeof document !== 'undefined') {
          document.body.classList.remove('function-check-active');
          document.documentElement.classList.remove('function-check-active');
        }
        if (typeof window !== 'undefined' && window.state) {
          window.state.functionCheckMode = false;
          window.state.isSafe = !!fsm.isSafe;
        }
        const warnBtn = document.getElementById('btn-warn');
        if (warnBtn) {
          warnBtn.classList.remove('active-funk');
          warnBtn.style.borderColor = '';
          warnBtn.style.boxShadow = '';
        }
        this.hideNMIOverlay();
        this.isFiring = false;
        this.scene.stopWarningArc();
        this.stopWarningArcHaptics();
        this.currentDistance = 3.0;
        this.aimX = 50;
        this.aimY = 50;
        this.setWeaponTilt(0);
        this.warningGiven = false;
        this.updateWarningUI();
        this._activeCycleTag = '';
        this._activeCycleExtended = false;
        this.scene.resetTarget();
        this.updateDisplay();
        this.sync3DCIDNow();
        this.stopScenario();
        if (typeof window !== 'undefined' && typeof window.syncWeaponOverlays === 'function') {
          window.syncWeaponOverlays(this.fsm);
        }
      }
      this.evaluateTrainingDrills(event, payload);
    });
  }

  initInputs() {
    if (this.xr) {
      this.xr.onPhysicalTilt = (dir, gamma) => this.handlePhysicalTilt(dir, gamma);
    }

    // Auto-engage gyro immediately on devices without explicit permission barrier
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission !== 'function' &&
      !this.xr.gyroEnabled
    ) {
      this.initGyro(true);
    }

    // Unlock AudioContext and silent MediaSession loop on first pointer interaction
    const unlockAudio = () => {
      this.audio.init();
      if (this.audio.silentAudioEl) {
        this.audio.silentAudioEl.play().catch(() => {});
      }
      if (
        !this.xr.gyroEnabled &&
        typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission !== 'function'
      ) {
        this.initGyro(true);
      }
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });

    // Hardware/Bluetooth VR-joystick keydown-lyssnare hanteras globalt i index.html

    // Live-AR Viewport Aiming via Touch (standard 3D-mobil har istället fritt rörelseläge + drag-sikte)
    const viewport = document.getElementById('viewport');
    if (viewport) {
      const handleLiveARTouchAim = (touch) => {
        const isLiveARMode = document.body.classList.contains('live-ar-active') || document.body.classList.contains('live-ai-active');
        if (!isLiveARMode || (this.xr.gyroEnabled && this.xr.hasLiveGyroData) || this.xr.placeMode || this.xr.xrSession) return;
        const rect = viewport.getBoundingClientRect();
        this.aimX = ((touch.clientX - rect.left) / rect.width) * 100;
        this.aimY = ((touch.clientY - rect.top) / rect.height) * 100;

        if (isNaN(this.aimX)) this.aimX = 50;
        if (isNaN(this.aimY)) this.aimY = 50;
        this.aimX = Math.max(0, Math.min(100, this.aimX));
        this.aimY = Math.max(0, Math.min(100, this.aimY));

        this.updateAimVisuals();
      };

      viewport.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches[0]) {
          handleLiveARTouchAim(e.touches[0]);
        }
      }, { passive: true });

      viewport.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches[0]) {
          handleLiveARTouchAim(e.touches[0]);
        }
      }, { passive: true });
    }

    // Touch- & pointer-optimized physical button bindings (0ms latency, haptics, mechanical depression)
    this.setupTactileButton('btn-trigger', () => this.handleTrigger());
    const triggerBtnEl = document.getElementById('btn-trigger');
    if (triggerBtnEl) {
      triggerBtnEl.addEventListener('pointerdown', () => this.fsm.setTriggerHeld(true));
      const releaseTrigger = () => this.fsm.setTriggerHeld(false);
      triggerBtnEl.addEventListener('pointerup', releaseTrigger);
      triggerBtnEl.addEventListener('pointercancel', releaseTrigger);
      triggerBtnEl.addEventListener('pointerleave', releaseTrigger);
    }

    this.setupTactileButton('btn-kontaktstot', () => this.handleDriveStun());
    this.setupTactileButton('btn-scenario', () => this.toggleScenario());
    this.setupTactileButton('btn-cassette', () => window.toggleCassette());
    this.setupTactileButton('btn-battery', () => window.toggleBattery());
    this.setupTactileButton('btn-stealth', () => this.fsm.activateStealth());
    this.setupTactileButton('btn-warn', () => this.toggleFunctionCheck());
    this.setupTactileButton('btn-reset', () => this.resetSimulator());
    this.setupTactileButton('btn-fail-reset', () => this.resetSimulator());
    this.setupTactileButton('btn-clothing', () => this.fsm.toggleClothing());
    this.setupTactileButton('btn-led', () => this.fsm.toggleFlashlight());
    this.setupTactileButton('btn-loadout', () => this.cycleCartridgeLoadout());
    this.setupTactileButton('btn-tilt-select', () => this.triggerTiltSelect());
    this.setupTactileButton('btn-threat-weapon', () => this.cycleThreatWeaponPreference());
    this.setupTactileButton('btn-voice', () => this.voice.toggle());
    ['btn-gyro', 'btn-mobile-calibrate-gyro'].forEach((gyroBtnId) => {
      const gBtn = document.getElementById(gyroBtnId);
      if (!gBtn) return;
      gBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      gBtn.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
      gBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.calibrateMobileGyro();
      });
    });
    this.setupTactileButton('btn-toggle-console', () => this.toggleConsoleCollapsed());
    const tiltSlider = document.getElementById('tilt-slider');
    if (tiltSlider) {
      tiltSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        this.setWeaponTilt(val, { allowTiltSelect: true, silent: true });
      });
    }
    document.querySelectorAll('.tilt-preset-btn[data-tilt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = parseFloat(btn.getAttribute('data-tilt'));
        this.setWeaponTilt(val, { allowTiltSelect: true });
      });
    });
    this.setupTactileButton('btn-firing-log', () => this.openFiringLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-firing-log-secondary', () => this.openFiringLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-firing-log-deck', () => this.openFiringLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-close-firing-log', () => this.closeModal('firing-log-modal'), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-clear-firing-log', () => {
      this.fsm.clearFiringLog();
      this.renderFiringLogModal();
    }, { preventDefaultOnDown: true });

    this.setupTactileButton('btn-voice-log', () => this.openVoiceLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-voice-log-secondary', () => this.openVoiceLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-voice-log-deck', () => this.openVoiceLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-close-voice-log', () => this.closeModal('voice-log-modal'), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-clear-voice-log', () => this.clearVoiceLog(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-copy-voice-log', () => this.copyVoiceLog(), { preventDefaultOnDown: true });
    document.querySelectorAll('.voice-log-filter-btn[data-voice-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._voiceLogFilter = btn.getAttribute('data-voice-filter') || 'all';
        document.querySelectorAll('.voice-log-filter-btn[data-voice-filter]').forEach((b) => {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        this.renderVoiceLogModal();
      });
    });

    // Segmenterad kontrolldäck-växlare (Vapen / Utbildning / Verktyg / Logg)
    const tabBtns = document.querySelectorAll('.deck-tab-btn[data-deck-tab]');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-deck-tab');
        tabBtns.forEach((b) => {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-selected', isAct ? 'true' : 'false');
        });
        document.querySelectorAll('.deck-panel').forEach((panel) => {
          panel.classList.toggle('active', panel.id === `deck-panel-${target}`);
        });
      });
    });

    // Håll 3D-canvasens proportioner skarpa vid byte mellan mobil/desktop-layout
    if (viewport && typeof ResizeObserver !== 'undefined') {
      this._viewportResizeObserver = new ResizeObserver(() => {
        if (this.scene && typeof this.scene.onResize === 'function') {
          this.scene.onResize();
        }
      });
      this._viewportResizeObserver.observe(viewport);
    }

    const toggleWebXRModalOrEnd = () => {
      if (this.xr && this.xr.xrSession) {
        this.xr.endXRSession();
      } else {
        this.openModal('scenario-modal');
      }
    };
    this.setupTactileButton('btn-webxr', toggleWebXRModalOrEnd, { preventDefaultOnDown: true });
    this.setupTactileButton('webxr-btn', toggleWebXRModalOrEnd, { preventDefaultOnDown: true });
    this.setupTactileButton('btn-place', () => this.togglePlaceMode(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-info', () => this.openModal('info-modal'), { preventDefaultOnDown: true });

    // Authentic TASER 7 Hold-to-Arc & Dual-ARC side buttons (warn-left & warn-right)
    // Supports touchstart + pointerdown + beforexrselect for 100% reliable WebXR DOM-Overlay response
    this._arcHeldSides = new Set();
    this._arcPressStartedAt = 0;
    this._arcMinBurstTimer = null;
    ['warn-left', 'warn-right'].forEach((sideId) => {
      const el = document.getElementById(sideId);
      if (!el) return;
      let lastSideDownTs = 0;

      if (!el.dataset.xrSelectGuarded) {
        el.dataset.xrSelectGuarded = '1';
        el.addEventListener('beforexrselect', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        });
      }

      const pressSide = (e) => {
        if (e.type === 'pointerdown' && e.button !== undefined && e.button !== 0) return;
        const nowTs = performance.now();
        if (this._arcHeldSides.has(sideId) && (nowTs - lastSideDownTs) < 250) return;
        lastSideDownTs = nowTs;

        if (e.type === 'pointerdown' && e.cancelable && !(this.xr && this.xr.xrSession)) {
          e.preventDefault();
        }
        e.stopPropagation();
        this.audio.init();
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          try { navigator.vibrate(14); } catch (_) {}
        }
        el.classList.add('active-press');
        this._arcHeldSides.add(sideId);
        if (this._arcMinBurstTimer) {
          clearTimeout(this._arcMinBurstTimer);
          this._arcMinBurstTimer = null;
        }

        if (!this.fsm.hasBattery) {
          this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
          return;
        }
        // Holding BOTH ARC buttons simultaneously triggers Dual-ARC Function Check (even while safe!)
        if (this._arcHeldSides.size >= 2) {
          this.fsm.pressDualWarning();
          this.showHudToast(
            this.fsm.isSafe ? '⚠️ FUNK. KONTROLL FÖRBEREDD — Osäkra!' : '⚡ FUNKTIONSKONTROLL AKTIV',
            '#FCBE00'
          );
          return;
        }
        if (this.fsm.isSafe && !this.fsm.isFunkLocked && this.fsm.displayState !== 'FUNK_MODE') {
          // Authentic Axon TASER 7: pressing ARC in SAFE briefly wakes CID with battery & firmware info
          const dEl = document.getElementById('taser-display');
          if (dEl) {
            const pct = Math.round(this.fsm.batteryLevel ?? this.fsm.batteryPercent ?? 100);
            const fw = this.fsm.firmwareVersion || '4.10';
            dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted', 'dimmed');
            dEl.innerHTML = `<span class="cid-sync-msg">FW ${fw} · ${pct}%</span>`;
            if (this._safeFirmwareTimer) clearTimeout(this._safeFirmwareTimer);
            this._safeFirmwareTimer = setTimeout(() => {
              this._safeFirmwareTimer = null;
              this.updateDisplay();
            }, 2200);
          }
          this.showHudToast('ℹ️ SAFE (FW 4.10) — Osäkra för ARC eller tryck Funk. test', '#38bdf8', 2200);
          return;
        }
        this._arcPressStartedAt = nowTs;
        this.fsm.startArcHold();
      };

      const releaseSide = () => {
        if (!this._arcHeldSides.has(sideId)) return;
        el.classList.remove('active-press');
        this._arcHeldSides.delete(sideId);
        if (this._arcHeldSides.size === 0 && this.fsm.isHoldArc) {
          const heldMs = performance.now() - (this._arcPressStartedAt || 0);
          if (heldMs < 260) {
            // Quick thumb tap on mobile/WebXR: let warning arc complete a crisp 520ms burst
            if (this._arcMinBurstTimer) clearTimeout(this._arcMinBurstTimer);
            this._arcMinBurstTimer = setTimeout(() => {
              this._arcMinBurstTimer = null;
              if (this._arcHeldSides.size === 0) {
                this.fsm.stopArcHold();
              }
            }, Math.max(180, 520 - heldMs));
          } else {
            this.fsm.stopArcHold();
          }
        }
      };

      el.addEventListener('touchstart', pressSide, { passive: true });
      el.addEventListener('pointerdown', pressSide);
      el.addEventListener('touchend', releaseSide);
      el.addEventListener('touchcancel', releaseSide);
      el.addEventListener('pointerup', releaseSide);
      el.addEventListener('pointercancel', releaseSide);
      el.addEventListener('pointerleave', releaseSide);
    });

    this.setupTactileButton('safety-switch', () => window.toggleSafety(), { preventDefaultOnDown: true });
    this.setupTactileButton('safety-label', () => window.toggleSafety(), { preventDefaultOnDown: true });
    const safetySwitchEl = document.getElementById('safety-switch');
    if (safetySwitchEl) {
      safetySwitchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          window.toggleSafety();
        }
      });
    }
    this.setupTactileButton('btn-place-xr', () => this.confirmPlacement(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-xr-move-target', () => this.togglePlaceMode(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-xr-exit', () => {
      if (this.xr && this.xr.xrSession) {
        this.xr.endXRSession();
      } else {
        this.onXRSessionEnd();
      }
    }, { preventDefaultOnDown: true });
    this.setupTactileButton('btn-live-ar-exit', () => this.stopRealPersonAI(), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-cancel-scenario', () => this.closeModal('scenario-modal'), { preventDefaultOnDown: true });
    this.setupTactileButton('btn-close-scenario', () => this.closeModal('scenario-modal'), { preventDefaultOnDown: true });

    // Scenario modal buttons - omedelbar visuell feedback ("⏳ STARTAR AR...") vid första touch + pålitlig aktivering för WebXR & kamera
    this.setupTactileButton('btn-start-real-person-xr', () => {
      this.startRealPersonAI();
    }, { xrAction: true, loadingText: '⏳ STARTAR LIVE AI...' });
    this.setupTactileButton('btn-xr-static', () => {
      this.startWebXR('static');
    }, { xrAction: true, loadingText: '⏳ STARTAR AR...' });
    this.setupTactileButton('btn-xr-moving', () => {
      this.startWebXR('moving');
    }, { xrAction: true, loadingText: '⏳ STARTAR AR...' });
    this.setupTactileButton('btn-xr-charging', () => {
      this.startWebXR('charging');
    }, { xrAction: true, loadingText: '⏳ STARTAR AR...' });

    // Stäng modal när man klickar på bakgrunden utanför modal-rutan (skyddad mot spökklick precis efter öppning)
    document.querySelectorAll('.modal-overlay').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (performance.now() - (this._lastModalOpenAt || 0) < 420) return;
          this.closeModal(modal.id);
        }
      });
    });

    // Reticle / floor placement tap in WebXR or Mobile Place mode
    const placementTarget = viewport || this.scene.renderer.domElement;
    if (placementTarget) {
      placementTarget.addEventListener('pointerdown', (e) => {
        if (!this.xr.isPlacing || !this.xr.placeMode) return;
        const targetEl = resolveEventElement(e.target);
        if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('button, #btn-place-xr, #btn-back-menu, #main-container, .modal-overlay')) {
          return;
        }

        if (this.xr.xrSession) {
          // I WebXR placeringsläge: tryck på skärmen låser måltavlan vid golvmarkören
          this.confirmPlacement();
        } else {
          const rect = viewport ? viewport.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
          const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
          const hits = this.scene.setPlacementFromScreen(x, y);
          if (hits.length > 0 && this.scene.placementMarker) {
            if (typeof this.scene.showPlacementMarker === 'function') {
              this.scene.showPlacementMarker();
            } else {
              this.scene.placementMarker.visible = true;
            }
            this.scene.placementMarker.position.copy(hits[0].point);
            this.scene.placementMarker.position.y += 0.01;
          }
        }
      });
    }

    // Hindra WebXR DOM-overlay från att fånga tryck på vapnets knappar som XR-scen-select
    installBeforeXRSelectGuards(document);
  }

  setupTactileButton(elementOrId, callback, options = {}) {
    return bindTactileButton(elementOrId, callback, {
      ...options,
      getAudio: () => this.audio,
      isXRPresenting: () => !!(this.xr && this.xr.xrSession)
    });
  }

  handleTrigger() {
    if (this.isFiring || this.fsm.isFiring || (typeof window !== 'undefined' && window.isFiring)) {
      return;
    }
    if (this.isGameOver) {
      this.audio.init();
      if (typeof this.audio.playClickSound === 'function') {
        this.audio.playClickSound();
      }
      this.showHudToast('⛔ Avtryckare spärrad — tryck Återställ', '#e74c3c');
      this.log("<span style='color:#e74c3c; font-weight:bold;'>AVTRYCKARE SPÄRRAD:</span> Angriparen har nått fram (< 0.8 m)! Tryck på Återställ för att börja om.");
      return;
    }
    if (!this.fsm.hasBattery) {
      this.audio.init();
      this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
      this.log("<span style='color:#e74c3c'>Sätt i batteri först!</span>");
      return;
    }
    if (this.fsm.isSafe) {
      this.audio.init();
      this.showHudToast('🔒 Osäkra vapnet före avfyring!', '#f1c40f');
      this.log("<span style='color:#e74c3c'>Vapnet är säkrat. Osäkra vapnet först!</span>");
      return;
    }
    const chState = this.fsm.activeChamber === 1 ? this.fsm.chamber1 : this.fsm.chamber2;
    if (chState === ChamberState.EMPTY && !this.fsm.functionCheckMode && !this.fsm.isFunkLocked) {
      this.audio.init();
      if (typeof this.audio.playClickSound === 'function') this.audio.playClickSound();
      this.showHudToast('⏏️ Ladda kassett först!', '#f1c40f');
    }
    this.audio.init();
    const result = this.fsm.pressTrigger((firedChamber) => {
      this.audio.playPopSound();
      if (this.scene && typeof this.scene.triggerWeaponRecoil === 'function') {
        this.scene.triggerWeaponRecoil();
      }
      if (typeof window !== 'undefined' && typeof window.onChamberFired === 'function') {
        window.onChamberFired(firedChamber, this.fsm);
      }

      const viewport = document.getElementById('viewport');
      const vHeight = viewport ? viewport.clientHeight : 320;
      const vWidth = viewport ? viewport.clientWidth : 320;
      const chamberAngle = typeof this.fsm.getChamberAngle === 'function' ? this.fsm.getChamberAngle(firedChamber) : null;
      const camFov = (this.scene && this.scene.camera && this.scene.camera.fov) ? this.scene.camera.fov : 50;
      const { ndc1, ndc2, spreadInfo } = this.ballistics.calculateNdcCoordinates(
        this.currentDistance,
        firedChamber,
        vHeight,
        this.getEffectiveTiltDeg(),
        vWidth,
        chamberAngle,
        camFov
      );

      const isLiveARActive = !!(
        (this.aiPose && typeof this.aiPose.isLiveARModeActive === 'function' && this.aiPose.isLiveARModeActive()) ||
        (typeof document !== 'undefined' && (
          document.body.classList.contains('live-ar-active') ||
          document.body.classList.contains('live-ai-active')
        ))
      );

      let hitResult;
      const effectiveDist = (isLiveARActive && this.aiPose && this.aiPose.isPersonDetected && typeof this.aiPose.estimatedDistance === 'number')
        ? this.aiPose.estimatedDistance
        : (this.currentDistance || 3.0);

      if (isLiveARActive) {
        const liveDropPx = this.ballistics.calculateLiveSpreadPx(effectiveDist, firedChamber, vHeight);
        const activeTiltDeg = this.getEffectiveTiltDeg();
        const liveHits = this.aiPose
          ? this.aiPose.checkScreenHit(this.aimX, this.aimY, liveDropPx, activeTiltDeg)
          : null;
        hitResult = liveHits || { hit1: null, hit2: null, hitWall1: true, hitWall2: true };
        this.spawnLiveARWires(firedChamber, hitResult, liveDropPx);
      } else {
        hitResult = this.scene.fireDarts({
          ndc1,
          ndc2,
          chamber: firedChamber,
          distance: effectiveDist,
          tiltDeg: this.getEffectiveTiltDeg(),
          angleDeg: chamberAngle
        });
      }

      // Evaluate NMI success including 7.6m max range & Adaptive Cross-Connect across Bay 1 & Bay 2
      const evalResult = this.ballistics.evaluateHit({
        hit1: hitResult.hit1,
        hit2: hitResult.hit2,
        hitWall1: hitResult.hitWall1,
        hitWall2: hitResult.hitWall2,
        currentDistance: effectiveDist,
        heavyClothing: this.fsm.heavyClothing,
        isLiveAR: isLiveARActive,
        ballisticSpreadCm: spreadInfo.spreadCm,
        chamber: firedChamber
      });

      if (evalResult.success) {
        this.isTased = true;
        const prefix = evalResult.crossConnect ? '⚡ ADAPTIVE CROSS-CONNECT! ' : 'NMI UPPNÅDD! ';
        this.log(`<span style='color:#2ecc71; font-weight:bold;'>${prefix}</span>${evalResult.reason}`);
        if (evalResult.crossConnect) {
          this.showHudToast('⚡ ADAPTIVE CROSS-CONNECT — NMI!', '#38bdf8', 2800);
        }
        this.showNMIOverlay(true, evalResult.reason, evalResult.spreadCm);
        this.fsm.startCycle(
          evalResult.crossConnect ? 'Adaptive Cross-Connect: Full NMI!' : 'NMI påbörjad (sluten krets)...',
          'DARTS',
          { circuitMode: 'closed', crossConnect: evalResult.crossConnect }
        );

        if (isLiveARActive && this.liveARRoomCode && typeof window !== 'undefined' && window.taserFirebase && typeof window.taserFirebase.reportLiveHit === 'function') {
          window.taserFirebase.reportLiveHit(this.liveARRoomCode).then((ok) => {
            if (ok) {
              this.log(`<span style='color:#2ecc71; font-weight:bold;'>📡 Markör-träff skickad (Kod ${this.liveARRoomCode})!</span>`);
            }
          });
          const badgeEl = document.getElementById('live-ar-room-badge');
          if (badgeEl) {
            badgeEl.classList.add('hit-sent');
            setTimeout(() => badgeEl.classList.remove('hit-sent'), 2500);
          }
        }

        this.clearThreatTimers();
        const sub = document.getElementById('subtitle-overlay');
        if (sub) sub.style.display = 'none';
        this.audio.suspectSpeak('Aaaargh!');

        this.scene.triggerNMI(() => {
          this.audio.playBodyFallSound();
        });
        this.evaluateTrainingDrills('NMI_ACHIEVED', { spreadCm: evalResult.spreadCm, chamber: firedChamber });
      } else {
        this.log(`<span style='color:#c0392b; font-weight:bold;'>NMI MISSLYCKADES!</span> ${evalResult.reason}`);
        this.showNMIOverlay(false, evalResult.reason, evalResult.spreadCm);
        if (evalResult.outOfRange) {
          this.showHudToast('⚠️ UTOM RÄCKVIDD (> 7.6 m / 25 ft)!', '#e74c3c', 2600);
        }

        // Authentic TASER 7: cartridge STILL runs a 5s cycle with audible open-circuit crackle (or closed if narrow spread)
        this.fsm.startCycle(
          evalResult.circuitClosed ? 'Sluten krets (smärtpåverkan)...' : 'Öppen krets / Disconnect — hör gnistan!',
          'DARTS',
          { circuitMode: evalResult.circuitClosed ? 'closed' : 'open' }
        );

        const canvas = document.getElementById('three-canvas');
        if (canvas) {
          canvas.classList.remove('fail-flash');
          void canvas.offsetWidth;
          canvas.classList.add('fail-flash');
        }
      }

      return evalResult;
    });

    if (result && result.reason === 'FUNC_CHECK_SPARK') {
      this.showHudToast('⚡ FUNKTIONSKONTROLL: 5s gnisttest (kassetter spärrade)', '#FCBE00', 2600);
    }

    this.isFiring = !!this.fsm.isFiring;
    this.updateDisplay();
    this.updateAimVisuals();
  }

  handleDriveStun() {
    this.audio.init();
    if (!this.fsm.hasBattery || this.fsm.isSafe) {
      this.showHudToast('🔒 Osäkra vapnet för Kontaktstöt!', '#f1c40f');
      return false;
    }
    const driveEval = this.ballistics.evaluateDriveStun();
    const started = this.fsm.performKontaktstot(driveEval);
    if (!started) return false;

    if (driveEval.threePointContact) {
      this.isTased = true;
      this.showHudToast('⚡ 3-PUNKTSKONTAKT — FULL NMI!', '#2ecc71', 2800);
      this.showNMIOverlay(true, driveEval.reason, null);
      this.clearThreatTimers();
      const sub = document.getElementById('subtitle-overlay');
      if (sub) sub.style.display = 'none';
      this.audio.suspectSpeak('Aaaargh!');
      this.scene.triggerNMI(() => {
        this.audio.playBodyFallSound();
      });
      this.evaluateTrainingDrills('NMI_ACHIEVED', { threePointContact: true });
    } else {
      this.showHudToast('⚡ Kontaktstöt (lokal smärtpåverkan)', '#e67e22', 2200);
    }
    return true;
  }

  syncHardwareButtonsUI() {
    if (typeof document === 'undefined' || !this.fsm) return;
    const hasBatt = !!this.fsm.hasBattery;
    const hasCass = this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED;

    const bEl = document.getElementById('stat-battery');
    if (bEl) {
      bEl.textContent = hasBatt ? 'Batteri i' : 'Batteri ur';
      bEl.classList.toggle('ok', hasBatt);
    }
    const btnBatt = document.getElementById('btn-battery');
    if (btnBatt) {
      btnBatt.textContent = 'Batteri';
      btnBatt.classList.toggle('loaded-ok', hasBatt);
      btnBatt.setAttribute('aria-pressed', hasBatt ? 'true' : 'false');
    }

    const cEl = document.getElementById('stat-cassette');
    if (cEl) {
      cEl.textContent = hasCass ? 'Kassetter i' : 'Kassetter ur';
      cEl.classList.toggle('ok', hasCass);
    }
    const btnCass = document.getElementById('btn-cassette');
    if (btnCass) {
      btnCass.textContent = 'Kassett';
      btnCass.classList.toggle('loaded-ok', hasCass);
      btnCass.setAttribute('aria-pressed', hasCass ? 'true' : 'false');
    }

    if (typeof window !== 'undefined') {
      window.activeCartridge = hasCass ? (this.fsm.activeChamber === 2 ? 2 : 1) : 0;
    }
  }

  toggleFunctionCheck() {
    this.audio.init();
    if (!this.fsm.hasBattery) {
      if (typeof this.audio.playClickSound === 'function') this.audio.playClickSound();
      this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
      this.log("<span style='color:#e74c3c'>Sätt i batteri innan Funktionskontroll!</span>");
      return false;
    }

    const active = this.fsm.toggleFunctionCheck();
    // Om batteri sitter i och vapnet är säkrat: osäkra automatiskt in i Funk. test så skärmen direkt blir gul
    if (active && this.fsm.isSafe) {
      this.fsm.toggleSafety();
    }
    if (typeof window !== 'undefined') {
      window.state = window.state || { tilt: 0, isSafe: !!this.fsm.isSafe, functionCheckMode: false };
      window.state.isSafe = !!this.fsm.isSafe;
      window.state.functionCheckMode = active;
    }
    this.updateDisplay();
    if (active) {
      this.showHudToast('⚡ FUNKTIONSKONTROLL AKTIV', '#FCBE00');
    } else {
      this.showHudToast('Funktionskontroll AV', '#bdc3c7');
    }
    return active;
  }

  showHudToast(message, accentColor = '#f1c40f', durationMs = 2200) {
    if (typeof document === 'undefined') return;
    const toast = document.getElementById('ar-hud-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.style.borderColor = accentColor;
    toast.style.color = accentColor;
    toast.style.display = 'inline-flex';
    if (this._hudToastTimer) clearTimeout(this._hudToastTimer);
    this._hudToastTimer = setTimeout(() => {
      toast.style.display = 'none';
    }, durationMs);
  }

  toggleCartridge() {
    if (this.fsm.chamber1 === ChamberState.EMPTY && this.fsm.chamber2 === ChamberState.EMPTY) {
      const loaded = this.fsm.toggleCassette();
      this.updateDisplay();
      return loaded;
    }
    const prevCh = this.fsm.activeChamber;
    const switched = this.fsm.toggleCartridge();
    if (switched && this.scene && typeof this.scene.triggerTiltSelectAnim === 'function') {
      this.scene.triggerTiltSelectAnim(prevCh === 1 ? 1 : -1);
    }
    if (typeof window !== 'undefined' && typeof window.syncActiveCartridgeFromFSM === 'function') {
      window.syncActiveCartridgeFromFSM(this.fsm);
    }
    this.updateAimVisuals();
    this.updateDisplay();
    return switched;
  }

  triggerTiltSelect() {
    this.audio.init();
    if (!this.fsm.hasBattery || this.fsm.isSafe) {
      this.showHudToast('🔒 Osäkra vapnet för Tilt Select', '#f1c40f', 1800);
      return false;
    }
    const ok = this.toggleCartridge();
    if (ok) {
      const lbl = typeof this.fsm.getChamberLabel === 'function' ? this.fsm.getChamberLabel(this.fsm.activeChamber) : `K${this.fsm.activeChamber}`;
      this.showHudToast(`🔄 Tilt Select → K${this.fsm.activeChamber} (${lbl})`, '#38bdf8', 1800);
    }
    return ok;
  }

  cycleCartridgeLoadout() {
    this.audio.init();
    const order = ['standard', 'dual_cq', 'halt'];
    const idx = order.indexOf(this.fsm.cartridgeLoadout || 'standard');
    const next = order[(idx + 1) % order.length];
    this.fsm.setCartridgeLoadout(next);
    const btn = document.getElementById('btn-loadout');
    const labels = {
      standard: 'Typ: 12° / 3.5°',
      dual_cq: 'Typ: Dual 12° CQ',
      halt: 'Typ: HALT (Blå)'
    };
    if (btn) btn.textContent = labels[next];
    this.updateAimVisuals();
    this.updateDisplay();
    this.showHudToast(`📦 ${labels[next]}`, '#38bdf8', 2000);
    return next;
  }

  toggleConsoleCollapsed(forceState = null) {
    const next = forceState === null ? !this.consoleCollapsed : !!forceState;
    this.consoleCollapsed = next;
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('fps-console-collapsed', next);
      const btn = document.getElementById('btn-toggle-console');
      if (btn) {
        btn.textContent = next ? 'Visa konsol (H)' : 'Fullskärm FPS (H)';
        btn.setAttribute('aria-pressed', next ? 'true' : 'false');
      }
    }
    if (this.scene && typeof this.scene.onResize === 'function') {
      setTimeout(() => this.scene.onResize(), 40);
    }
    return next;
  }

  initTrainingDrills() {
    this.trainingDrills = [
      {
        id: 'prep',
        title: '1. Laddning & Säkerhetskontroll',
        summary: 'Sätt i batteri, ladda kassetter, osäkra och säkra säkert.',
        steps: [
          { label: 'Sätt i batteripack (Batteri)', check: () => !!this.fsm.hasBattery },
          { label: 'Ladda kassettpaket i K1/K2 (Kassett)', check: () => this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED },
          { label: 'Osäkra TASER 7 (Säkring / F)', check: () => !this.fsm.isSafe },
          { label: 'Säkra vapnet och verifiera släckt CID', check: () => !!this.fsm.isSafe }
        ]
      },
      {
        id: 'func',
        title: '2. Funktionskontroll (Skiftstart)',
        summary: 'Utför godkänd 5s gnistkontroll med spärrade kassetter.',
        steps: [
          { label: 'Sätt i batteri och ladda kassetter', check: () => !!this.fsm.hasBattery && (this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED) },
          { label: 'Aktivera Funk. test (gul CID-skärm)', check: () => !!this.fsm.functionCheckMode || this.fsm.displayState === 'FUNK_MODE' },
          { label: 'Tryck Avfyra för 5s gnisttest', check: (ev, p) => ev === 'CYCLE_STARTED' && !!(p && p.isFunk) },
          { label: 'Säkra TASER 7 efter godkänd kontroll', check: () => !!this.fsm.isSafe }
        ]
      },
      {
        id: 'range',
        title: '3. Kassettval (CQ 12° / SO 3.5°)',
        summary: 'Växla kammare med Tilt Select och uppnå full NMI.',
        steps: [
          { label: 'Ladda batteri + kassetter och osäkra', check: () => !!this.fsm.hasBattery && !this.fsm.isSafe && this.fsm.chamber2 === ChamberState.LOADED },
          { label: 'Växla till Kammare 2 (Tilt Select / T / Q / Scroll)', check: () => this.fsm.activeChamber === 2 },
          { label: 'Avfyra och uppnå full NMI på målet', check: (ev) => ev === 'NMI_ACHIEVED' }
        ]
      },
      {
        id: 'arc',
        title: '4. Varningsbåge & De-eskalering',
        summary: 'Genomför kontrollerad ARC-varningsbåge utan att skjuta pilar.',
        steps: [
          { label: 'Ladda batteri + kassetter och osäkra', check: () => !!this.fsm.hasBattery && !this.fsm.isSafe },
          { label: 'Håll ARC-knapp (sidoknapp / högerklick / C)', check: (ev, p) => ev === 'CYCLE_STARTED' && p && p.type === 'WARNING' },
          { label: 'Säkra vapnet efter de-eskalering', check: () => !!this.fsm.isSafe }
        ]
      },
      {
        id: 'attack',
        title: '5. Skarpt Angrepp & NMI',
        summary: 'Stoppa anstormande angripare med full NMI innan 0,8 m.',
        steps: [
          { label: 'Ladda batteri + kassetter och osäkra', check: () => !!this.fsm.hasBattery && !this.fsm.isSafe && (this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED) },
          { label: 'Starta angreppet (Starta angrepp)', check: (ev) => ev === 'SCENARIO_STARTED' || this.isScenarioActive },
          { label: 'Stoppa angriparen med NMI innan 0,8 m', check: (ev) => ev === 'NMI_ACHIEVED' || this.isTased },
          { label: 'Säkra TASER 7 efter genomfört ingripande', check: () => !!this.fsm.isSafe }
        ]
      }
    ];

    if (typeof document !== 'undefined') {
      const stopBtn = document.getElementById('btn-stop-drill');
      if (stopBtn) {
        stopBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.stopTrainingDrill();
        });
      }
      this.renderTrainingUI();
    }
  }

  startTrainingDrill(drillId) {
    const drill = (this.trainingDrills || []).find((d) => d.id === drillId);
    if (!drill) return;
    this.activeDrillId = drill.id;
    this.activeDrillStep = 0;

    // Utvärdera direkt ifall steg 0 redan är uppfyllt (t.ex. om batteri redan sitter i)
    while (
      this.activeDrillStep < drill.steps.length &&
      drill.steps[this.activeDrillStep].check('INIT', null)
    ) {
      this.activeDrillStep++;
    }
    if (this.activeDrillStep >= drill.steps.length) {
      // Om alla steg råkade vara uppfyllda, återställ övningen till steg 0
      this.activeDrillStep = 0;
    }

    this.log(`<span style="color:#FCBE00; font-weight:bold;">🎓 ÖVNING STARTAD: ${drill.title}</span>`);
    this.showHudToast(`🎓 ${drill.title}`, '#FCBE00', 2200);
    this.renderTrainingUI();
  }

  stopTrainingDrill() {
    if (!this.activeDrillId) return;
    this.activeDrillId = null;
    this.activeDrillStep = 0;
    this.renderTrainingUI();
  }

  evaluateTrainingDrills(eventName = '', payload = null) {
    if (!this.activeDrillId || !Array.isArray(this.trainingDrills)) return;
    const drill = this.trainingDrills.find((d) => d.id === this.activeDrillId);
    if (!drill) return;

    let progressed = false;
    while (this.activeDrillStep < drill.steps.length) {
      const step = drill.steps[this.activeDrillStep];
      let matched = false;
      try {
        matched = !!step.check(eventName, payload);
      } catch (_) {
        matched = false;
      }
      if (matched) {
        this.activeDrillStep++;
        progressed = true;
      } else {
        break;
      }
    }

    if (this.activeDrillStep >= drill.steps.length) {
      this.completedDrills.add(drill.id);
      this.activeDrillId = null;
      this.activeDrillStep = 0;
      this.log(`<span style="color:#4ade80; font-weight:bold;">✅ GODKÄND ÖVNING: ${drill.title}</span>`);
      this.showHudToast(`✅ GODKÄND: ${drill.title}`, '#4ade80', 3000);
      this.renderTrainingUI();
      return;
    }

    if (progressed) {
      const nextStep = drill.steps[this.activeDrillStep];
      this.showHudToast(`✓ Nästa steg: ${nextStep.label}`, '#38bdf8', 2200);
      this.renderTrainingUI();
    }
  }

  renderTrainingUI() {
    if (typeof document === 'undefined' || !Array.isArray(this.trainingDrills)) return;

    const listEl = document.getElementById('training-drill-list');
    const progEl = document.getElementById('training-progress-count');
    if (progEl) {
      progEl.textContent = `${this.completedDrills.size}/${this.trainingDrills.length} godkända`;
    }

    if (listEl) {
      listEl.innerHTML = this.trainingDrills.map((d) => {
        const isActive = this.activeDrillId === d.id;
        const isDone = this.completedDrills.has(d.id);
        const statusText = isActive
          ? `Steg ${this.activeDrillStep + 1}/${d.steps.length}`
          : (isDone ? 'Godkänd' : 'Starta');
        const cls = `drill-card${isActive ? ' active' : ''}${isDone ? ' completed' : ''}`;
        return `
          <button type="button" class="${cls}" data-drill-id="${d.id}">
            <div class="drill-card-top">
              <span class="drill-card-title">${d.title}</span>
              <span class="drill-card-state">${statusText}</span>
            </div>
            <div class="drill-card-desc">${d.summary}</div>
          </button>
        `;
      }).join('');

      listEl.querySelectorAll('.drill-card[data-drill-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-drill-id');
          if (this.activeDrillId === id) {
            this.stopTrainingDrill();
          } else {
            this.startTrainingDrill(id);
          }
        });
      });
    }

    const barEl = document.getElementById('training-objective-bar');
    if (barEl) {
      const activeDrill = this.activeDrillId
        ? this.trainingDrills.find((d) => d.id === this.activeDrillId)
        : null;
      if (activeDrill) {
        const step = activeDrill.steps[this.activeDrillStep] || activeDrill.steps[activeDrill.steps.length - 1];
        const titleEl = document.getElementById('drill-bar-title');
        const stepEl = document.getElementById('drill-bar-step');
        const textEl = document.getElementById('drill-bar-text');
        if (titleEl) titleEl.textContent = activeDrill.title;
        if (stepEl) stepEl.textContent = `STEG ${this.activeDrillStep + 1}/${activeDrill.steps.length}`;
        if (textEl) textEl.textContent = step ? step.label : '';
        barEl.style.display = 'flex';
      } else {
        barEl.style.display = 'none';
      }
    }
  }

  getEffectiveTiltDeg() {
    const manualTilt = typeof this.tilt === 'number' && !isNaN(this.tilt) ? this.tilt : 0;
    const gyroRoll = (this._hasGyroRoll && typeof this._gyroContinuousRoll === 'number' && !isNaN(this._gyroContinuousRoll))
      ? this._gyroContinuousRoll
      : 0;
    let combined = manualTilt + gyroRoll;
    while (combined > 180) combined -= 360;
    while (combined < -180) combined += 360;
    return combined;
  }

  setWeaponTilt(deg, options = {}) {
    const prevTilt = typeof this.tilt === 'number' && !isNaN(this.tilt) ? this.tilt : 0;
    const clamped = Math.max(-90, Math.min(90, Math.round(Number(deg) || 0)));
    this.tilt = clamped;
    if (typeof window !== 'undefined') {
      window.state = window.state || { tilt: 0, isSafe: !!this.fsm.isSafe, functionCheckMode: false };
      window.state.tilt = clamped;
    }

    if (typeof document !== 'undefined') {
      const slider = document.getElementById('tilt-slider');
      if (slider && String(slider.value) !== String(clamped)) {
        slider.value = String(clamped);
      }
      const valEl = document.getElementById('tilt-val-label');
      if (valEl) {
        valEl.textContent = clamped > 0 ? `+${clamped}°` : `${clamped}°`;
      }
      document.querySelectorAll('.tilt-preset-btn[data-tilt]').forEach((btn) => {
        const preset = parseFloat(btn.getAttribute('data-tilt'));
        btn.classList.toggle('active', preset === clamped);
      });
    }

    // Autentisk Axon TASER 7 Tilt Select vid kraftig lutning (>60°) i osäkrat läge
    const now = performance.now();
    const crossedThreshold = Math.abs(prevTilt) < 60 && Math.abs(clamped) >= 60;
    if (
      options.allowTiltSelect &&
      crossedThreshold &&
      this.fsm.hasBattery &&
      !this.fsm.isSafe &&
      !this.fsm.isFiring &&
      (!this._lastDesktopTiltSelectAt || now - this._lastDesktopTiltSelectAt > 1200)
    ) {
      this._lastDesktopTiltSelectAt = now;
      const switched = this.toggleCartridge();
      if (switched) {
        const lbl = typeof this.fsm.getChamberLabel === 'function' ? this.fsm.getChamberLabel(this.fsm.activeChamber) : `K${this.fsm.activeChamber}`;
        this.showHudToast(`🔄 Tilt Select (${clamped > 0 ? '+' : ''}${clamped}°) → K${this.fsm.activeChamber} (${lbl})`, '#38bdf8', 2000);
      }
    } else if (!options.silent && clamped !== prevTilt) {
      this.showHudToast(`📐 Vapenvinkel: ${clamped > 0 ? '+' : ''}${clamped}°`, '#FCBE00', 1100);
    }

    this.updateAimVisuals();
    return clamped;
  }

  updateAimVisuals() {
    if (typeof document === 'undefined') return;
    const isXRPresenting = !!(this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting);
    const isLiveAR = !isXRPresenting && (
      document.body.classList.contains('live-ar-active') ||
      document.body.classList.contains('live-ai-active') ||
      !!(this.aiPose && this.aiPose.isActive)
    );
    const activeDist = (isLiveAR && this.aiPose && this.aiPose.isPersonDetected && typeof this.aiPose.estimatedDistance === 'number')
      ? this.aiPose.estimatedDistance
      : (this.currentDistance || 3.0);

    const activeCh = this.fsm.activeChamber || 1;
    const activeAngle = typeof this.fsm.getChamberAngle === 'function' ? this.fsm.getChamberAngle(activeCh) : (activeCh === 1 ? 12 : 3.5);
    const spreadData = this.ballistics.calculateSpread(activeDist, activeCh, activeAngle);

    if (!this._aimDom) {
      this._aimDom = {
        distLabel: document.getElementById('dist-label'),
        spreadLabel: document.getElementById('spread-label'),
        tiltLabel: document.getElementById('tilt-label'),
        laserRed: document.getElementById('laser-red'),
        viewport: document.getElementById('viewport')
      };
      this._aimCache = {};
    }
    const dom = this._aimDom;
    const cache = this._aimCache;

    if (dom.distLabel) {
      const nextDistText = spreadData.outOfRange
        ? `${spreadData.distanceMeters.toFixed(1)} M · UTOM RÄCKVIDD`
        : `${spreadData.distanceMeters.toFixed(1)} M`;
      if (cache.distText !== nextDistText) {
        cache.distText = nextDistText;
        dom.distLabel.textContent = nextDistText;
      }
      if (cache.outOfRange !== spreadData.outOfRange) {
        cache.outOfRange = spreadData.outOfRange;
        dom.distLabel.style.color = spreadData.outOfRange ? '#f87171' : '';
      }
    }
    if (dom.spreadLabel) {
      const bayTag = activeAngle >= 10 ? `K${activeCh} 12° CQ` : `K${activeCh} 3.5° SO`;
      const loadoutTag = this.fsm.cartridgeLoadout === 'halt' ? ' · HALT' : '';
      const nextSpreadText = `SPRIDNING ${spreadData.spreadCm.toFixed(0)} CM · ${bayTag}${loadoutTag}`;
      if (cache.spreadText !== nextSpreadText) {
        cache.spreadText = nextSpreadText;
        dom.spreadLabel.textContent = nextSpreadText;
      }
    }

    const tiltDeg = this.getEffectiveTiltDeg();
    if (dom.tiltLabel) {
      const roundedTilt = Math.round(tiltDeg);
      if (cache.roundedTilt !== roundedTilt) {
        cache.roundedTilt = roundedTilt;
        dom.tiltLabel.textContent = `LUTNING ${roundedTilt > 0 ? '+' : ''}${roundedTilt}°`;
        dom.tiltLabel.classList.toggle('tilted', Math.abs(roundedTilt) >= 5);
      }
    }

    // When 3D WebGL lasers render the dots (Desktop 3D, Mobile 3D, WebXR, VR), 2D #laser-red is hidden — skip DOM updates!
    const uses3DLasers = !isLiveAR && !!(this.scene && this.scene.laserDotTop && this.scene.laserDotBottom);
    if (isXRPresenting || uses3DLasers || !dom.laserRed) return;

    const tiltRad = (tiltDeg * Math.PI) / 180;
    const vH = (isLiveAR && dom.viewport && dom.viewport.clientHeight) || window.innerHeight || 760;
    const drop = isLiveAR
      ? this.ballistics.calculateLiveSpreadPx(activeDist, activeCh, vH, activeAngle)
      : spreadData.visualDropPx;
    const dxStr = (-Math.sin(tiltRad) * drop).toFixed(2);
    const dyStr = (Math.cos(tiltRad) * drop).toFixed(2);
    if (cache.dxStr !== dxStr) {
      cache.dxStr = dxStr;
      dom.laserRed.style.left = `calc(50% + ${dxStr}px)`;
    }
    if (cache.dyStr !== dyStr) {
      cache.dyStr = dyStr;
      dom.laserRed.style.top = `calc(50% + ${dyStr}px)`;
    }
    const isStandoff = activeAngle < 10;
    if (cache.isStandoff !== isStandoff) {
      cache.isStandoff = isStandoff;
      dom.laserRed.classList.toggle('standoff-pulse', isStandoff);
    }
  }

  spawnLiveARWires(chamber, hitResult, dropPx) {
    const hudCanvas = document.getElementById('hud-canvas');
    const vp = document.getElementById('viewport');
    const w = (hudCanvas && hudCanvas.clientWidth) || (vp && vp.clientWidth) || window.innerWidth || 360;
    const h = (hudCanvas && hudCanvas.clientHeight) || (vp && vp.clientHeight) || window.innerHeight || 640;

    const coords = hitResult && hitResult.screenCoords ? hitResult.screenCoords : null;
    const box = (coords && coords.box) || (this.aiPose && typeof this.aiPose.getCurrentScreenBox === 'function' ? this.aiPose.getCurrentScreenBox() : null);

    const d1X = coords ? coords.d1X : ((this.aimX / 100) * w);
    const d1Y = coords ? coords.d1Y : ((this.aimY / 100) * h);
    const tiltRad = (this.getEffectiveTiltDeg() * Math.PI) / 180;
    const d2X = coords ? coords.d2X : (d1X - Math.sin(tiltRad) * dropPx);
    const d2Y = coords ? coords.d2Y : (d1Y + Math.cos(tiltRad) * dropPx);

    const buildProbe = (px, py, hitObj, slot) => {
      const insideBox = !!(box && box.width > 0 && box.height > 0 &&
        px >= box.left && px <= box.left + box.width &&
        py >= box.top && py <= box.top + box.height);
      const attachedToBox = insideBox && !!(hitObj || (this.aiPose && this.aiPose.isPersonDetected));
      return {
        slot,
        chamber,
        attachedToBox,
        relX: attachedToBox ? Math.max(0.05, Math.min(0.95, (px - box.left) / box.width)) : 0.5,
        relY: attachedToBox ? Math.max(0.05, Math.min(0.95, (py - box.top) / box.height)) : 0.35,
        screenX: px,
        screenY: py,
        isHit: !!hitObj,
        isApproved: !!(hitObj && hitObj.isApproved),
        firedAt: performance.now()
      };
    };

    const probe1 = buildProbe(d1X, d1Y, hitResult ? hitResult.hit1 : null, 'top');
    const probe2 = buildProbe(d2X, d2Y, hitResult ? hitResult.hit2 : null, 'bottom');

    this.liveWires.push({
      chamber,
      firedAt: performance.now(),
      probes: [probe1, probe2]
    });
  }

  updateProjectors() {
    const flashlight = document.getElementById('flashlight');
    const laserGreen = document.getElementById('laser-green');
    const laserRed = document.getElementById('laser-red');

    const isLiveAR = typeof document !== 'undefined' && (
      document.body.classList.contains('live-ar-active') ||
      document.body.classList.contains('live-ai-active') ||
      !!(this.aiPose && this.aiPose.isActive)
    );
    const isXRPresenting = !!(this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting);
    const isVRMode = !isLiveAR && (typeof window !== 'undefined') && (window.appMode === 'vr' || document.body.classList.contains('vr-active'));

    const isPlacing = !!(this.xr && (this.xr.isPlacing || this.xr.placeMode)) ||
      (typeof document !== 'undefined' && document.body.classList.contains('xr-placing'));
    const hasCartridge = (this.fsm.chamber1 === ChamberState.LOADED || this.fsm.chamber2 === ChamberState.LOADED);
    const armedVisible = !this.fsm.isSafe && this.fsm.hasBattery && !this.fsm.stealthMode;
    const flashlightOn = armedVisible && this.fsm.ledEnabled;
    const shouldShow = isLiveAR ? armedVisible : (armedVisible && hasCartridge);

    const has3DLasers = !!(this.scene && this.scene.laserDotTop && this.scene.laserDotBottom);

    if (isPlacing) {
      if (flashlight) flashlight.style.display = 'none';
      if (laserGreen) laserGreen.style.display = 'none';
      if (laserRed) laserRed.style.display = 'none';
    } else if (isLiveAR && !isXRPresenting) {
      if (flashlight) flashlight.style.display = 'none';
      if (laserGreen) laserGreen.style.display = 'none';
      if (laserRed) laserRed.style.display = 'none';
    } else if (isVRMode || isXRPresenting || has3DLasers) {
      // 3D WebGL laser dots (laserDotTop/laserDotBottom) render the single true-angle green & red dots
      if (flashlight) flashlight.style.display = flashlightOn ? 'block' : 'none';
      if (laserGreen) laserGreen.style.display = 'none';
      if (laserRed) laserRed.style.display = 'none';
    } else {
      if (flashlight) flashlight.style.display = flashlightOn ? 'block' : 'none';
      if (laserGreen) laserGreen.style.display = shouldShow ? 'block' : 'none';
      if (laserRed) laserRed.style.display = shouldShow ? 'block' : 'none';
    }

    this.drawHudCanvas(!isPlacing && flashlightOn, !isPlacing && shouldShow);
  }

  drawHudCanvas(flashlightOn, lasersOn) {
    const isXRPresenting = !!(this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting);
    const isLiveAR = !isXRPresenting && typeof document !== 'undefined' && (
      document.body.classList.contains('live-ar-active') ||
      document.body.classList.contains('live-ai-active') ||
      !!(this.aiPose && this.aiPose.isActive)
    );
    const isPlacing = !!(this.xr && (this.xr.isPlacing || this.xr.placeMode)) ||
      (typeof document !== 'undefined' && document.body.classList.contains('xr-placing'));
    const hasWires = Array.isArray(this.liveWires) && this.liveWires.length > 0;
    const shouldDraw = !isXRPresenting && isLiveAR && !isPlacing && (flashlightOn || lasersOn || hasWires);

    if (!shouldDraw) {
      if (this._hudCanvasHasContent) {
        const hudCanvasClear = this._hudCanvasEl || document.getElementById('hud-canvas');
        if (hudCanvasClear) {
          this._hudCanvasEl = hudCanvasClear;
          const ctxClear = hudCanvasClear.getContext('2d');
          if (ctxClear) {
            ctxClear.setTransform(1, 0, 0, 1, 0, 0);
            ctxClear.clearRect(0, 0, hudCanvasClear.width, hudCanvasClear.height);
          }
        }
        this._hudCanvasHasContent = false;
      }
      return;
    }

    const hudCanvas = this._hudCanvasEl || document.getElementById('hud-canvas');
    if (!hudCanvas) return;
    this._hudCanvasEl = hudCanvas;
    const ctx = hudCanvas.getContext('2d');
    if (!ctx) return;

    const w = hudCanvas.clientWidth || window.innerWidth || 0;
    const h = hudCanvas.clientHeight || window.innerHeight || 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));

    if (hudCanvas.width !== targetW || hudCanvas.height !== targetH) {
      hudCanvas.width = targetW;
      hudCanvas.height = targetH;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);
    this._hudCanvasHasContent = true;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const aimPctX = (typeof this.aimX === 'number' && !isNaN(this.aimX)) ? this.aimX : 50;
    const aimPctY = (typeof this.aimY === 'number' && !isNaN(this.aimY)) ? this.aimY : 50;
    const cx = (aimPctX / 100) * w;
    const cy = (aimPctY / 100) * h;

    if (flashlightOn) {
      const beamRadius = Math.max(160, Math.min(w, h) * 0.44);
      const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, beamRadius);
      grad.addColorStop(0.0, 'rgba(255, 255, 240, 0.34)');
      grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.11)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      ctx.save();
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, beamRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (lasersOn) {
      const activeCh = this.fsm.activeChamber || 1;
      const liveDist = (this.aiPose && this.aiPose.isPersonDetected && typeof this.aiPose.estimatedDistance === 'number')
        ? this.aiPose.estimatedDistance
        : (this.currentDistance || 3.0);
      const targetDrop = this.ballistics.calculateLiveSpreadPx(liveDist, activeCh, h);
      if (this._hudVisualDropPx === null || isNaN(this._hudVisualDropPx)) {
        this._hudVisualDropPx = targetDrop;
      } else {
        this._hudVisualDropPx += (targetDrop - this._hudVisualDropPx) * 0.35;
      }

      const targetTiltDeg = this.getEffectiveTiltDeg();
      let tiltDiff = targetTiltDeg - (this._hudTiltDeg || 0);
      while (tiltDiff > 180) tiltDiff -= 360;
      while (tiltDiff < -180) tiltDiff += 360;
      this._hudTiltDeg = (this._hudTiltDeg || 0) + tiltDiff * 0.35;

      const tiltRad = (this._hudTiltDeg * Math.PI) / 180;
      const drop = this._hudVisualDropPx;
      const dx = -Math.sin(tiltRad) * drop;
      const dy = Math.cos(tiltRad) * drop;

      // Övre grön laserpunkt (#00ff00)
      ctx.save();
      ctx.shadowColor = '#00ff00';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(0, 255, 0, 0.42)';
      ctx.beginPath();
      ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#00ff00';
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Undre röd laserpunkt (#ff0000): fast vid K1 (12° CQB), tydligt pulserande vid K2 (3.5° Standoff)
      const pulse = activeCh === 2 ? (0.35 + 0.65 * Math.abs(Math.sin(performance.now() * 0.018))) : 1.0;
      const rx = cx + dx;
      const ry = cy + dy;

      ctx.save();
      ctx.shadowColor = '#ff0000';
      ctx.shadowBlur = 16;
      ctx.fillStyle = `rgba(255, 0, 0, ${(0.42 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(rx, ry, 9.5 * (0.9 + 0.15 * pulse), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(255, 24, 24, ${pulse.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(rx, ry, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2D-trådar, sonder och träffblixtar synkade mot AI:ns bounding box i Live-AR
    if (hasWires) {
      const now = performance.now();
      const canvasRect = hudCanvas.getBoundingClientRect();
      const taserSightEl = document.querySelector('.taser-device .sights') || document.querySelector('.taser-device');
      let muzzleBaseX = w * 0.5;
      let muzzleBaseY = h - 24;
      if (taserSightEl && canvasRect.width > 0) {
        const sr = taserSightEl.getBoundingClientRect();
        if (sr.width > 0 && sr.top > 0 && sr.top < canvasRect.bottom) {
          muzzleBaseX = (sr.left + sr.width * 0.5) - canvasRect.left;
          muzzleBaseY = Math.max(20, (sr.top - canvasRect.top) + 4);
        }
      }

      const liveBox = (this.aiPose && typeof this.aiPose.getCurrentScreenBox === 'function')
        ? this.aiPose.getCurrentScreenBox()
        : null;
      const cycleActive = !!this.fsm.cycleTimer;

      for (let wIdx = 0; wIdx < this.liveWires.length; wIdx++) {
        const wireSet = this.liveWires[wIdx];
        const ageMs = now - wireSet.firedAt;
        const resolvedPts = [];

        for (let pIdx = 0; pIdx < wireSet.probes.length; pIdx++) {
          const p = wireSet.probes[pIdx];
          let tx = p.screenX;
          let ty = p.screenY;

          if (p.attachedToBox && liveBox && liveBox.width > 0 && liveBox.height > 0) {
            tx = liveBox.left + p.relX * liveBox.width;
            ty = liveBox.top + p.relY * liveBox.height;
          }
          resolvedPts.push({ tx, ty, probe: p });

          const chamberOffX = wireSet.chamber === 1 ? -11 : 11;
          const slotOffY = p.slot === 'top' ? -4 : 4;
          const ox = muzzleBaseX + chamberOffX;
          const oy = muzzleBaseY + slotOffY;

          // Koppartråd från vapnets mynning längst ner till målpunkten
          const midX = (ox + tx) * 0.5 + (p.slot === 'top' ? -8 : 8);
          const midY = (oy + ty) * 0.5 + 22;

          ctx.save();
          ctx.lineWidth = 1.15;
          ctx.strokeStyle = 'rgba(217, 119, 54, 0.96)'; // Äkta tunn koppartråd (#D97736)
          ctx.shadowColor = 'rgba(184, 92, 31, 0.55)';
          ctx.shadowBlur = 1.5;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.quadraticCurveTo(midX, midY, tx, ty);
          ctx.stroke();

          // Blank metallisk kopparreflektion längs tråden
          ctx.shadowBlur = 0;
          ctx.lineWidth = 0.5;
          ctx.strokeStyle = 'rgba(255, 206, 152, 0.65)';
          ctx.beginPath();
          ctx.moveTo(ox, oy - 0.35);
          ctx.quadraticCurveTo(midX, midY - 0.35, tx, ty - 0.35);
          ctx.stroke();

          // Metallspets/sond på träffpunkten
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#e2e8f0';
          ctx.beginPath();
          ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1;
          ctx.stroke();

          // Initial träffblixt (impact flash) ~520 ms vid avfyrning
          if (ageMs < 520) {
            const flashAlpha = Math.max(0, 1 - ageMs / 520);
            const radius = 14 + (1 - flashAlpha) * 24;
            const flashGrad = ctx.createRadialGradient(tx, ty, 1, tx, ty, radius);
            if (p.isHit) {
              flashGrad.addColorStop(0.0, `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`);
              flashGrad.addColorStop(0.35, `rgba(112, 214, 255, ${(0.95 * flashAlpha).toFixed(3)})`);
              flashGrad.addColorStop(1.0, 'rgba(56, 189, 248, 0)');
            } else {
              flashGrad.addColorStop(0.0, `rgba(255, 245, 200, ${flashAlpha.toFixed(3)})`);
              flashGrad.addColorStop(0.4, `rgba(255, 170, 0, ${(0.85 * flashAlpha).toFixed(3)})`);
              flashGrad.addColorStop(1.0, 'rgba(255, 170, 0, 0)');
            }
            ctx.fillStyle = flashGrad;
            ctx.beginPath();
            ctx.arc(tx, ty, radius, 0, Math.PI * 2);
            ctx.fill();

            // Gniststrålar
            ctx.strokeStyle = p.isHit
              ? `rgba(165, 243, 252, ${flashAlpha.toFixed(3)})`
              : `rgba(253, 224, 71, ${flashAlpha.toFixed(3)})`;
            ctx.lineWidth = 1.6;
            for (let s = 0; s < 6; s++) {
              const ang = (s / 6) * Math.PI * 2 + (ageMs * 0.015);
              const r1 = 5;
              const r2 = 12 + flashAlpha * 14;
              ctx.beginPath();
              ctx.moveTo(tx + Math.cos(ang) * r1, ty + Math.sin(ang) * r1);
              ctx.lineTo(tx + Math.cos(ang) * r2, ty + Math.sin(ang) * r2);
              ctx.stroke();
            }
          }
          ctx.restore();
        }

        // Kontinuerlig elektrisk ljusbåge och träffglöd mellan sonderna under aktiv 5-sekunderscykel
        if (cycleActive && resolvedPts.length === 2 && resolvedPts[0].probe.isHit && resolvedPts[1].probe.isHit) {
          const pA = resolvedPts[0];
          const pB = resolvedPts[1];
          ctx.save();
          ctx.strokeStyle = '#70d6ff';
          ctx.shadowColor = '#38bdf8';
          ctx.shadowBlur = 12;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(pA.tx, pA.ty);
          const steps = 6;
          for (let st = 1; st < steps; st++) {
            const t = st / steps;
            const jx = (Math.random() - 0.5) * 14;
            const jy = (Math.random() - 0.5) * 10;
            ctx.lineTo(pA.tx + (pB.tx - pA.tx) * t + jx, pA.ty + (pB.ty - pA.ty) * t + jy);
          }
          ctx.lineTo(pB.tx, pB.ty);
          ctx.stroke();

          // Elektriska kontaktblixtar vid båda sonder under strömcykeln
          [pA, pB].forEach((pt) => {
            const pulseR = 9 + Math.random() * 6;
            const g = ctx.createRadialGradient(pt.tx, pt.ty, 1, pt.tx, pt.ty, pulseR);
            g.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
            g.addColorStop(0.45, 'rgba(112, 214, 255, 0.65)');
            g.addColorStop(1, 'rgba(56, 189, 248, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(pt.tx, pt.ty, pulseR, 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.restore();
        }
      }
    }
  }

  renderIconsHTML() {
    const renderBaySVG = (chamberState, chamberNum, isActive) => {
      const activeGlow = isActive ? 'active-bay' : '';
      if (chamberState === ChamberState.LOADED) {
        return `
          <svg class="cassette-svg loaded ${activeGlow}" viewBox="0 0 24 24" width="22" height="22">
            <rect x="2" y="2" width="20" height="20" rx="2" class="box" />
          </svg>
        `;
      } else if (chamberState === ChamberState.FIRED) {
        // Spent / fired: box with distinct X cross
        return `
          <svg class="cassette-svg fired ${activeGlow}" viewBox="0 0 24 24" width="22" height="22">
            <rect x="2" y="2" width="20" height="20" rx="2" class="box" />
            <line x1="5" y1="5" x2="19" y2="19" class="cross" />
            <line x1="19" y1="5" x2="5" y2="19" class="cross" />
          </svg>
        `;
      } else {
        // Empty bay: tactical dashed box with diagonal slash (/)
        return `
          <svg class="cassette-svg empty ${activeGlow}" viewBox="0 0 24 24" width="22" height="22">
            <rect x="2" y="2" width="20" height="20" rx="2" class="box dashed" />
            <line x1="5" y1="19" x2="19" y2="5" class="slash" />
          </svg>
        `;
      }
    };

    const isCh1Active = this.fsm.activeChamber === 1;
    const isCh2Active = this.fsm.activeChamber === 2;
    const line1 = isCh1Active ? 'show' : '';
    const line2 = isCh2Active ? 'show' : '';
    const battBars = typeof this.fsm.getBatteryBars === 'function' ? this.fsm.getBatteryBars() : 5;
    const battSegs = [1, 2, 3, 4, 5].map((i) => `<div class="batt-seg ${i <= battBars ? 'lit' : ''}"></div>`).join('');

    return `
      <div class="display-icons">
        <div class="chamber-col">
          ${renderBaySVG(this.fsm.chamber1, 1, isCh1Active)}
          <div class="active-line ${line1}"></div>
        </div>
        <div class="icon-battery-wrap full">
          <div class="batt-nub"></div>
          <div class="batt-body">${battSegs}</div>
        </div>
        <div class="chamber-col">
          ${renderBaySVG(this.fsm.chamber2, 2, isCh2Active)}
          <div class="active-line ${line2}"></div>
        </div>
      </div>
    `;
  }

  updateDisplay() {
    if (this.fsm.cycleTimer) return;
    this.updateAimVisuals();

    if (typeof window !== 'undefined') {
      window.state = window.state || { tilt: 0, isSafe: true, functionCheckMode: false };
      window.state.isSafe = !!this.fsm.isSafe;
      window.state.functionCheckMode = !!this.fsm.functionCheckMode;
    }

    const dEl = document.getElementById('taser-display');
    if (!dEl) return;

    // CID-skärmen ska ALLTID vara helt släckt/svart när vapnet saknar batteri eller är säkrat
    if (!this.fsm.hasBattery || this.fsm.isSafe) {
      dEl.innerHTML = '';
      dEl.className = 'display-screen';
      dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted', 'dimmed');
      if (typeof document !== 'undefined') {
        document.body.classList.remove('function-check-active');
        document.documentElement.classList.remove('function-check-active');
      }
      const driveStunBtn = document.getElementById('btn-kontaktstot');
      if (driveStunBtn) driveStunBtn.style.display = 'none';
      this.updateProjectors();
      if (typeof window !== 'undefined' && typeof window.syncWeaponOverlays === 'function') {
        window.syncWeaponOverlays(this.fsm);
      }
      this.sync3DCIDNow();
      return;
    }

    dEl.classList.toggle('dimmed', this.fsm.stealthMode);

    const isFunkMode = !!this.fsm.functionCheckMode || (typeof window !== 'undefined' && window.state && !!window.state.functionCheckMode);
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('function-check-active', isFunkMode);
      document.documentElement.classList.toggle('function-check-active', isFunkMode);
    }

    if (this.fsm.batterySyncing) {
      dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
      dEl.innerHTML = `<div style="font-size:11px;font-weight:800;letter-spacing:0.8px;">⏳ SYNC FW ${this.fsm.firmwareVersion}</div>`;
      this.updateProjectors();
      this.sync3DCIDNow();
      return;
    }

    if (isFunkMode) {
      dEl.innerHTML = this.renderIconsHTML();
      dEl.classList.add('oled-inverted', 'funk-mode', 'inverted');
    } else {
      dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
      dEl.innerHTML = this.renderIconsHTML();
    }

    this.updateProjectors();

    const driveStunBtn = document.getElementById('btn-kontaktstot');
    if (driveStunBtn) {
      const isLiveARNow = typeof document !== 'undefined' && (
        document.body.classList.contains('live-ar-active') ||
        document.body.classList.contains('live-ai-active')
      );
      // Tillåt Kontaktstöt (Drive Stun / 3-punktskontakt) när vapnet är osäkrat och minst 1 skott har avfyrats
      const hasShotFired = this.fsm.shotsFired >= 1;
      driveStunBtn.style.display = (!isLiveARNow && hasShotFired && !this.fsm.isSafe) ? 'block' : 'none';
    }

    if (typeof window !== 'undefined' && typeof window.syncWeaponOverlays === 'function') {
      window.syncWeaponOverlays(this.fsm);
    }
    this.sync3DCIDNow();
  }

  sync3DCIDNow() {
    if (!this.scene || typeof this.scene.update3DCIDTexture !== 'function' || !this.fsm) return;
    this.scene.update3DCIDTexture({
      hasBattery: !!this.fsm.hasBattery,
      isSafe: !!this.fsm.isSafe,
      isFunk: !!(this.fsm.functionCheckMode || this.fsm.isFunkLocked),
      stealth: !!this.fsm.stealthMode,
      ch1: this.fsm.chamber1,
      ch2: this.fsm.chamber2,
      activeCh: this.fsm.activeChamber,
      battBars: typeof this.fsm.getBatteryBars === 'function' ? this.fsm.getBatteryBars() : 5,
      cycleCount: this.fsm.cycleTimer ? this.fsm.cycleCount : 0,
      cycleTag: this._activeCycleTag || '',
      cycleExtended: !!this._activeCycleExtended,
      syncing: !!this.fsm.batterySyncing,
      firmwareVersion: this.fsm.firmwareVersion || ''
    });
  }

  openFiringLog() {
    this.renderFiringLogModal();
    this.openModal('firing-log-modal');
  }

  renderFiringLogModal() {
    const summaryEl = document.getElementById('firing-log-summary');
    const listEl = document.getElementById('firing-log-list');
    if (!summaryEl || !listEl || typeof this.fsm.getFiringLogSummary !== 'function') return;

    const s = this.fsm.getFiringLogSummary();
    summaryEl.innerHTML = `
      <div class="fl-stat"><span class="fl-stat-val">${s.totalArmedSec.toFixed(1)}s</span><span class="fl-stat-lbl">Osäkrad tid</span></div>
      <div class="fl-stat"><span class="fl-stat-val">${s.totalShockSec.toFixed(1)}s</span><span class="fl-stat-lbl">Aktiv ström</span></div>
      <div class="fl-stat"><span class="fl-stat-val">${s.deployments} / ${s.warningArcs}</span><span class="fl-stat-lbl">Skott / ARC</span></div>
      <div class="fl-stat"><span class="fl-stat-val">${s.crossConnects + s.threePointEvents}</span><span class="fl-stat-lbl">Cross-Conn / 3-Pt</span></div>
      <div class="fl-stat"><span class="fl-stat-val" style="color:${s.nmiAchieved ? '#4ade80' : '#facc15'}">${s.nmiAchieved ? 'JA' : 'NEJ'}</span><span class="fl-stat-lbl">NMI Uppnådd</span></div>
      <div class="fl-stat"><span class="fl-stat-val">${s.batteryPercent}%</span><span class="fl-stat-lbl">Batteri</span></div>
    `;

    if (!s.entries.length) {
      listEl.innerHTML = '<div style="color:#64748b; text-align:center; padding:14px;">Inga händelser registrerade ännu.</div>';
      return;
    }

    listEl.innerHTML = s.entries
      .slice()
      .reverse()
      .map((ev) => {
        const badge = ev.crossConnect
          ? '<span class="fl-badge cross">CROSS-CONN</span>'
          : ev.threePointContact
            ? '<span class="fl-badge cross">3-PT NMI</span>'
            : ev.circuitMode === 'closed'
              ? '<span class="fl-badge closed">SLUTEN</span>'
              : ev.circuitMode === 'open'
                ? '<span class="fl-badge open">ÖPPEN</span>'
                : '';
        const spreadInfo = typeof ev.spreadCm === 'number' ? ` [${ev.spreadCm} cm]` : '';
        return `
          <div class="firing-log-row">
            <span class="fl-time">${ev.isoTime} (${ev.timeLabel})</span>
            <span class="fl-desc">${ev.label}${spreadInfo}</span>
            ${badge}
          </div>
        `;
      })
      .join('');
  }

  escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  getActivePhaseLabel() {
    if (this.isTased || (this.scene && this.scene.figureFallen)) return 'NMI / Mark';
    if (this.isScenarioActive && this.threatLevel >= 3) return 'Angrepp';
    if (this.isScenarioActive && this.threatLevel === 2) return 'Verbal fas';
    if (this.xr && this.xr.xrSession) return 'WebXR';
    if (this.isLiveAIRunning()) return 'Live AI';
    return 'Procedurfas';
  }

  formatMomentOffset(ts) {
    const base = this._momentStartTs || ts;
    const sec = Math.max(0, Math.floor((ts - base) / 1000));
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return `+${m}:${s}`;
  }

  recordVoiceTranscript(entry) {
    if (!entry || !entry.text) return;
    const enriched = {
      id: entry.id || `${Date.now()}-${this.voiceLog.length + 1}`,
      timestamp: entry.timestamp || Date.now(),
      isoTime: entry.isoTime || new Date().toTimeString().slice(0, 8),
      offsetLabel: this.formatMomentOffset(entry.timestamp || Date.now()),
      text: entry.text,
      command: entry.command || null,
      category: entry.category || 'speech',
      mentionedWeapon: entry.mentionedWeapon || null,
      distanceMeters: Number.isFinite(this.currentDistance) ? Number(this.currentDistance.toFixed(1)) : null,
      phaseLabel: this.getActivePhaseLabel()
    };
    this.voiceLog.push(enriched);
    if (this.voiceLog.length > 250) {
      this.voiceLog.shift();
    }

    const modal = typeof document !== 'undefined' ? document.getElementById('voice-log-modal') : null;
    if (modal && modal.classList.contains('open')) {
      this.renderVoiceLogModal();
    }
  }

  openVoiceLog() {
    this.renderVoiceLogModal();
    this.openModal('voice-log-modal');
  }

  clearVoiceLog() {
    this.voiceLog = [];
    this._momentStartTs = Date.now();
    if (this.voice && typeof this.voice.clearTranscriptHistory === 'function') {
      this.voice.clearTranscriptHistory();
    }
    this.renderVoiceLogModal();
    this.showHudToast('Röstloggen har rensats', '#94a3b8', 1600);
  }

  copyVoiceLog() {
    if (!this.voiceLog.length) {
      this.showHudToast('Ingen röstlogg att kopiera ännu', '#f59e0b', 1800);
      return;
    }
    const categoryNames = {
      warning: 'Varningsrop',
      command: 'Betvingan',
      weapon: 'Vapenkommando',
      speech: 'Tal'
    };
    const text = this.voiceLog
      .map((item) => {
        const distPart = item.distanceMeters !== null ? `${item.distanceMeters.toFixed(1)} m` : '--';
        const cat = categoryNames[item.category] || 'Tal';
        return `[${item.isoTime} | ${item.offsetLabel} | ${item.phaseLabel} | ${distPart} | ${cat}] "${item.text}"`;
      })
      .join('\n');

    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        () => this.showHudToast('Röstlogg kopierad till urklipp', '#4ade80', 1800),
        () => this.showHudToast('Kunde inte kopiera till urklipp', '#f59e0b', 1800)
      );
    } else {
      this.showHudToast('Urklipp stöds inte i denna webbläsare', '#f59e0b', 1800);
    }
  }

  renderVoiceLogModal() {
    const summaryEl = document.getElementById('voice-log-summary');
    const listEl = document.getElementById('voice-log-list');
    if (!summaryEl || !listEl) return;

    const totalCount = this.voiceLog.length;
    const warningCount = this.voiceLog.filter((e) => e.category === 'warning').length;
    const commandCount = this.voiceLog.filter((e) => e.category === 'command').length;
    const warningDone = this.warningGiven || warningCount > 0;

    summaryEl.innerHTML = `
      <div class="fl-stat"><span class="fl-stat-val">${totalCount}</span><span class="fl-stat-lbl">Yttranden</span></div>
      <div class="fl-stat"><span class="fl-stat-val">${warningCount} / ${commandCount}</span><span class="fl-stat-lbl">Varning / Befallning</span></div>
      <div class="fl-stat"><span class="fl-stat-val" style="color:${warningDone ? '#4ade80' : '#facc15'}">${warningDone ? 'JA' : 'NEJ'}</span><span class="fl-stat-lbl">Varning uttalad</span></div>
    `;

    const filter = this._voiceLogFilter || 'all';
    const filtered = this.voiceLog.filter((item) => {
      if (filter === 'tactical') return item.category === 'warning' || item.category === 'command' || item.category === 'weapon';
      if (filter === 'speech') return item.category === 'speech';
      return true;
    });

    if (!filtered.length) {
      const micActive = !!(this.voice && this.voice.isListening);
      const emptyMsg = totalCount === 0
        ? (micActive
          ? 'Mikrofonen lyssnar — allt du säger under momentet loggas här i realtid.'
          : 'Inget tal registrerat ännu. Aktivera mikrofonen för att logga allt du säger under momentet.')
        : 'Inga yttranden matchar valt filter.';
      const actionBtn = (!micActive && totalCount === 0)
        ? '<button type="button" class="action-btn vl-enable-mic-btn" id="btn-voice-log-activate-mic">Aktivera mikrofon</button>'
        : '';
      listEl.innerHTML = `<div class="vl-empty"><p>${emptyMsg}</p>${actionBtn}</div>`;
      const activateBtn = document.getElementById('btn-voice-log-activate-mic');
      if (activateBtn) {
        activateBtn.addEventListener('click', () => {
          if (this.voice) {
            this.voice.start().then(() => this.renderVoiceLogModal());
          }
        });
      }
      return;
    }

    const catLabels = {
      warning: { text: 'Varningsrop', cls: 'vl-cat-warning' },
      command: { text: 'Betvingan', cls: 'vl-cat-command' },
      weapon: { text: 'Vapenkommando', cls: 'vl-cat-weapon' },
      speech: { text: 'Tal', cls: 'vl-cat-speech' }
    };

    listEl.innerHTML = filtered
      .slice()
      .reverse()
      .map((item) => {
        const cat = catLabels[item.category] || catLabels.speech;
        const distPart = item.distanceMeters !== null ? `${item.distanceMeters.toFixed(1)} m` : '--';
        return `
          <div class="voice-log-item">
            <div class="vl-meta">
              <span class="vl-time">${this.escapeHtml(item.isoTime)}</span>
              <span aria-hidden="true">·</span>
              <span class="vl-offset">${this.escapeHtml(item.offsetLabel)}</span>
              <span aria-hidden="true">·</span>
              <span>${this.escapeHtml(item.phaseLabel)}</span>
              <span aria-hidden="true">·</span>
              <span>${distPart}</span>
              <span aria-hidden="true">·</span>
              <span class="${cat.cls}">${cat.text}</span>
            </div>
            <div class="vl-quote">"${this.escapeHtml(item.text)}"</div>
          </div>
        `;
      })
      .join('');
  }

  animateWarningButtons() {
    const leftBtn = document.getElementById('warn-left');
    const rightBtn = document.getElementById('warn-right');
    if (leftBtn) leftBtn.classList.add('active-press');
    if (rightBtn) rightBtn.classList.add('active-press');
    setTimeout(() => {
      if (leftBtn) leftBtn.classList.remove('active-press');
      if (rightBtn) rightBtn.classList.remove('active-press');
    }, 200);
  }

  showNMIOverlay(success, reason, spreadCm) {
    const overlay = document.getElementById('nmi-overlay');
    const title = document.getElementById('nmi-title');
    const distSpan = document.getElementById('nmi-dist');
    const spreadSpan = document.getElementById('nmi-spread');
    const reasonSpan = document.getElementById('nmi-reason');

    if (!overlay) return;

    distSpan.textContent = `${this.currentDistance.toFixed(1)} M`;
    spreadSpan.textContent = spreadCm ? `${spreadCm.toFixed(1)} CM` : '--';
    reasonSpan.textContent = reason;

    overlay.className = success ? '' : 'fail';
    title.textContent = success ? 'NMI UPPNÅDD' : 'INGEN VERKAN';
    overlay.style.display = 'block';

    if (this.nmiTimer) clearTimeout(this.nmiTimer);
    this.nmiTimer = setTimeout(() => {
      overlay.style.display = 'none';
    }, 3500);
  }

  hideNMIOverlay() {
    const overlay = document.getElementById('nmi-overlay');
    if (overlay) overlay.style.display = 'none';
  }

  triggerFailState() {
    if (this.isGameOver) return;
    this.isGameOver = true;

    // 1. Halt scenario & advance
    this.isScenarioActive = false;
    this.fsm.isScenarioActive = false;
    this.clearThreatTimers();

    // 2. Freeze animation mixer completely (stop walking cycle and motion)
    if (this.scene && this.scene.mixer) {
      this.scene.mixer.timeScale = 0.0;
    }

    // 3. Audio & tactile warning
    this.audio.init();
    if (typeof this.audio.playClickSound === 'function') {
      this.audio.playClickSound();
    }
    if (typeof this.audio.suspectSpeak === 'function') {
      this.audio.suspectSpeak("Fick dig!");
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([250, 100, 250]);
    }

    // 4. Show full-screen fail overlay
    this.showFailOverlay();

    // 5. Update UI buttons and log
    const btn = document.getElementById('btn-scenario');
    if (btn) {
      btn.innerHTML = '🚨 ANGREPP AVBRÖTS';
      btn.classList.remove('active-attack');
    }

    this.log("<span style='color:#e74c3c; font-weight:bold;'>ÖVNING AVBRUTEN:</span> Angriparen nådde fram (&lt; 0.8 m)! Taser-avtryckaren har spärrats. Tryck Återställ för att starta om.");
  }

  showFailOverlay() {
    const overlay = document.getElementById('fail-overlay');
    if (overlay) overlay.style.display = 'flex';
  }

  hideFailOverlay() {
    const overlay = document.getElementById('fail-overlay');
    if (overlay) overlay.style.display = 'none';
  }

  updateWarningUI() {
    const badge = document.getElementById('hud-warning');
    if (badge) {
      badge.style.display = this.warningGiven ? 'inline-block' : 'none';
      if (this.warningGiven) {
        badge.textContent = '⚠️ VARNING DELGIVEN';
      }
    }
  }

  toggleScenario() {
    if (this.isGameOver) {
      this.resetSimulator();
      return;
    }
    if (this.isScenarioActive) {
      this.stopScenario();
    } else {
      this.startScenario();
    }
  }

  getThreatWeaponMeta(weaponType = this.threatWeapon) {
    const key = (weaponType || 'KNIFE').toUpperCase();
    const catalog = {
      KNIFE: {
        key: 'KNIFE',
        shortName: 'Kniv',
        definite: 'kniven',
        indefinite: 'en kniv',
        hudLabel: 'PERSON: BEVÄPNAD (KNIV)',
        logWarn: 'Målet har dragit kniv och avancerar! Omedelbar respons krävs!',
        taunts: ['Jag sprättar dig! Jag svär!', 'Kom närmare så får du smaka på kniven!']
      },
      CROWBAR: {
        key: 'CROWBAR',
        shortName: 'Kofot',
        definite: 'kofoten',
        indefinite: 'en kofot',
        hudLabel: 'PERSON: BEVÄPNAD (KOFOT)',
        logWarn: 'Målet höjer en kofot och avancerar aggressivt!',
        taunts: ['Jag slår sönder dig med kofoten! Backa!', 'Rör mig inte, jag smäller till dig!']
      },
      BASEBALL_BAT: {
        key: 'BASEBALL_BAT',
        shortName: 'Basebollträ',
        definite: 'basebollträet',
        indefinite: 'ett basebollträ',
        hudLabel: 'PERSON: BEVÄPNAD (BASEBOLLTRÄ)',
        logWarn: 'Målet har höjt ett basebollträ och går till anfall!',
        taunts: ['Jag slår skallen av dig! Stick härifrån!', 'Ta ett steg till så svingar jag!']
      },
      BATON: {
        key: 'BATON',
        shortName: 'Batong',
        definite: 'batongen',
        indefinite: 'en batong',
        hudLabel: 'PERSON: BEVÄPNAD (BATONG)',
        logWarn: 'Målet har dragit batong/järnrör och avancerar! Omedelbar respons krävs!',
        taunts: ['Jag slår ihjäl dig! Backa!', 'Kom hit då så får du smaka!']
      },
      HAMMER: {
        key: 'HAMMER',
        shortName: 'Hammare',
        definite: 'hammaren',
        indefinite: 'en hammare',
        hudLabel: 'PERSON: BEVÄPNAD (HAMMARE)',
        logWarn: 'Målet angriper med hammare! Livsfarligt tillhygge!',
        taunts: ['Jag krossar dig med hammaren! Backa!', 'Lämna mig ifred, jag menar allvar!']
      },
      AXE: {
        key: 'AXE',
        shortName: 'Yxa',
        definite: 'yxan',
        indefinite: 'en yxa',
        hudLabel: 'PERSON: BEVÄPNAD (YXA)',
        logWarn: 'KRITISKT HOT: Målet har höjt en yxa och rusar framåt!',
        taunts: ['Gå undan! Jag hugger dig!', 'Kom inte närmare, jag svär jag slår!']
      },
      FISTS: {
        key: 'FISTS',
        shortName: 'Knytnävar',
        definite: 'garden',
        indefinite: 'knytnävar',
        hudLabel: 'PERSON: ANGREPP (KNYTNÄVAR)',
        logWarn: 'Målet anfaller med knytnävar!',
        taunts: ['Jag ska spöa skiten ur dig!', 'Kom då, jag tar dig barhänt!']
      }
    };
    return catalog[key] || catalog.KNIFE;
  }

  cycleThreatWeaponPreference() {
    const order = ['RANDOM', 'KNIFE', 'CROWBAR', 'BASEBALL_BAT', 'BATON', 'HAMMER', 'AXE', 'FISTS'];
    const labels = {
      RANDOM: 'Slumpa',
      KNIFE: 'Kniv',
      CROWBAR: 'Kofot',
      BASEBALL_BAT: 'Basebollträ',
      BATON: 'Batong',
      HAMMER: 'Hammare',
      AXE: 'Yxa',
      FISTS: 'Knytnävar'
    };
    const idx = order.indexOf(this.threatWeaponPreference || 'RANDOM');
    this.threatWeaponPreference = order[(idx + 1) % order.length];

    const btn = document.getElementById('btn-threat-weapon');
    if (btn) {
      btn.textContent = `Tillhygge: ${labels[this.threatWeaponPreference]}`;
    }

    if (this.threatWeaponPreference !== 'RANDOM') {
      this.threatWeapon = this.threatWeaponPreference;
      if (this.scene && typeof this.scene.setThreatWeapon === 'function') {
        this.scene.setThreatWeapon(this.threatWeapon);
      }
      if (this.isScenarioActive && this.threatLevel >= 3) {
        const meta = this.getThreatWeaponMeta(this.threatWeapon);
        const tLabel = document.getElementById('target-label');
        if (tLabel) {
          tLabel.textContent = meta.hudLabel;
          tLabel.classList.add('armed');
        }
      }
    }
    this.showHudToast(`🔧 Tillhygge: ${labels[this.threatWeaponPreference]}`, '#facc15', 1800);
    this.log(`🔧 Valt hot-tillhygge för angrepp: <b>${labels[this.threatWeaponPreference]}</b>`);
  }

  rollThreatWeapon() {
    if (this.threatWeaponPreference && this.threatWeaponPreference !== 'RANDOM') {
      this.threatWeapon = this.threatWeaponPreference;
    } else {
      const pool = ['KNIFE', 'CROWBAR', 'BASEBALL_BAT', 'BATON', 'HAMMER', 'AXE', 'FISTS'];
      const weights = [0.22, 0.18, 0.16, 0.12, 0.12, 0.10, 0.10];
      const roll = Math.random();
      let acc = 0;
      let picked = 'KNIFE';
      for (let i = 0; i < pool.length; i++) {
        acc += weights[i];
        if (roll < acc) {
          picked = pool[i];
          break;
        }
      }
      this.threatWeapon = picked;
    }

    if (this.scene) {
      if (typeof this.scene.setThreatWeapon === 'function') {
        this.scene.setThreatWeapon(this.threatWeapon);
      } else {
        this.scene.activeThreatWeapon = this.threatWeapon;
        if (typeof this.scene.updateWeaponVisibility === 'function') {
          this.scene.updateWeaponVisibility();
        }
      }
    }
    return this.threatWeapon;
  }

  rollAttackMovementPattern() {
    const patterns = ['CHARGE', 'CIRCLE', 'STRAIGHT'];
    this.attackMovementPattern = patterns[Math.floor(Math.random() * patterns.length)];
    this._attackCircleDir = Math.random() < 0.5 ? 1 : -1;
    this._attackPatternElapsed = 0;

    // Lås initial rak riktning (mot kamerans nuvarande position eller rakt fram längs +Z)
    if (this.scene && this.scene.camera && this.scene.taserGroup) {
      const dx = this.scene.camera.position.x - this.scene.taserGroup.position.x;
      const dz = this.scene.camera.position.z - this.scene.taserGroup.position.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.05) {
        this._attackStraightDir.set(dx / len, 0, dz / len);
      } else {
        this._attackStraightDir.set(0, 0, 1);
      }
    } else {
      this._attackStraightDir.set(0, 0, 1);
    }
    return this.attackMovementPattern;
  }

  getAttackPatternLabel(pattern = this.attackMovementPattern) {
    if (pattern === 'CHARGE') return 'Rusar mot dig';
    if (pattern === 'CIRCLE') return 'Rör sig runt dig';
    return 'Går rakt fram';
  }

  clearThreatTimers() {
    if (this.threatInterval) {
      clearInterval(this.threatInterval);
      this.threatInterval = null;
    }
    if (Array.isArray(this._threatTimers) && this._threatTimers.length > 0) {
      this._threatTimers.forEach((id) => clearTimeout(id));
      this._threatTimers = [];
    }
  }

  startScenario() {
    this.clearThreatTimers();
    this.isScenarioActive = true;
    this.fsm.isScenarioActive = true;
    this.isTased = false;
    this.isGameOver = false;
    this.evaluateTrainingDrills('SCENARIO_STARTED');
    if (this.scene && this.scene.mixer) {
      this.scene.mixer.timeScale = 1.0;
    }

    // Slumpa hotvapen & rörelsemönster (rusar mot dig / rör sig runt / går rakt fram)
    this.rollThreatWeapon();
    this.rollAttackMovementPattern();

    // 1. Explicitly restore 3D figure visibility (procedure phase exit / scenario start)
    this.scene.set3DVisibility(true);
    if (this.scene.taserGroup) {
      this.scene.taserGroup.visible = true;

      // 2. If figure had fallen in previous engagement, reset upright position and animations
      if (this.scene.figureFallen || this.scene.isTased) {
        this.scene.resetTarget();
      }

      // 3. Standoff distance & world coordinates
      if (this.xr && this.xr.xrSession) {
        // In WebXR AR space
        this.xr.isPlacing = false;
        this.xr.placeMode = false;
        this.xr.figureLocked = true;
        if (typeof window !== 'undefined') window.isPlacing = false;
        document.body.classList.remove('xr-placing');
        document.documentElement.classList.remove('xr-placing');
        const btnPlaceXr = document.getElementById('btn-place-xr');
        if (btnPlaceXr) btnPlaceXr.style.display = 'none';
        const plcCtrl = document.getElementById('placement-controls');
        if (plcCtrl) plcCtrl.style.display = 'none';
        const stdCtrl = document.getElementById('standard-controls');
        if (stdCtrl) stdCtrl.style.display = 'block';
        const hint = document.getElementById('place-hint');
        if (hint) hint.classList.remove('visible');
        if (typeof this.scene.hideAllPlacementMarkers === 'function') {
          this.scene.hideAllPlacementMarkers();
        } else if (this.scene.placementMarker) {
          this.scene.placementMarker.visible = false;
        }
        this.updateProjectors();

        const safePose = this.getSafeXRCameraPose();
        const camPos = safePose.position;
        const currentPos = this.scene.taserGroup.position;
        const distToCam = currentPos.distanceTo(camPos);

        // If at world origin (0,0,0) or behind/inside camera frustum, spawn 3.0m in front along gaze
        if (!this.scene.taserGroup.userData.startPos || !Number.isFinite(distToCam) || distToCam < 0.8 || (currentPos.x === 0 && currentPos.y === 0 && currentPos.z === 0)) {
          const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(safePose.quaternion);
          forward.y = 0;
          if (forward.lengthSq() < 0.001) forward.set(0, 0, -1);
          forward.normalize().multiplyScalar(3.0);
          const floorY = (typeof this.xr.lastKnownFloorY === 'number' && Number.isFinite(this.xr.lastKnownFloorY))
            ? this.xr.lastKnownFloorY
            : ((this.xr._boundRefSpace === 'local-floor' && camPos.y > 0.6) ? 0 : (camPos.y - 1.4));

          this.scene.taserGroup.position.set(
            camPos.x + forward.x,
            floorY,
            camPos.z + forward.z
          );
          const dxFace = camPos.x - this.scene.taserGroup.position.x;
          const dzFace = camPos.z - this.scene.taserGroup.position.z;
          const faceYaw = (dxFace * dxFace + dzFace * dzFace > 0.0004) ? Math.atan2(dxFace, dzFace) : 0;
          this.scene.taserGroup.rotation.set(0, faceYaw, 0);
          if (this.scene.glbDummy) {
            this.scene.glbDummy.rotation.set(0, 0, 0);
            this.scene.glbDummy.quaternion.identity();
          }
          this.scene.taserGroup.userData.startPos = this.scene.taserGroup.position.clone();
          this.scene.taserGroup.userData.startYaw = faceYaw;
        }
      } else {
        // Standard 3D perspective viewport (supports both fixed camera & Desktop WASD Free-Walk)
        if (!this.scene.taserGroup.userData.startPos) {
          this.scene.taserGroup.userData.startPos = new THREE.Vector3(0, 0, 0);
        }
        this.scene.taserGroup.position.copy(this.scene.taserGroup.userData.startPos);
        this.scene.taserGroup.rotation.set(0, 0, 0);

        if (this.desktopFreeWalk && this.scene.camera) {
          const cam = this.scene.camera;
          const dx = cam.position.x - this.scene.taserGroup.position.x;
          const dz = cam.position.z - this.scene.taserGroup.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 2.2) {
            const nx = dist > 0.01 ? dx / dist : 0;
            const nz = dist > 0.01 ? dz / dist : 1;
            cam.position.x = this.scene.taserGroup.position.x + nx * 3.0;
            cam.position.z = this.scene.taserGroup.position.z + nz * 3.0;
          }
          this.scene.taserGroup.rotation.y = Math.atan2(
            cam.position.x - this.scene.taserGroup.position.x,
            cam.position.z - this.scene.taserGroup.position.z
          );
          this.currentDistance = Math.max(
            0.8,
            Math.hypot(cam.position.x - this.scene.taserGroup.position.x, cam.position.z - this.scene.taserGroup.position.z)
          );
        } else {
          this.currentDistance = 3.0;
        }
        this.updateAimVisuals();
      }
    }

    this.log("<span style='color:#e74c3c; font-weight:bold;'>🚨 ANGREPP STARTAT:</span> Hotet eskalerar omedelbart! Var beredd!");
    this.showHudToast('🚨 ANGREPP STARTAT — Målet eskalerar!', '#ef4444', 2400);

    const btn = document.getElementById('btn-scenario');
    if (btn) {
      btn.textContent = 'Stoppa angrepp';
      btn.classList.add('active-attack');
    }

    const tLabel = document.getElementById('target-label');
    if (tLabel) {
      tLabel.textContent = 'MÅL: HOT ESKALERAR';
      tLabel.classList.add('armed');
    }

    this.startThreatEscalation();
  }

  stopScenario() {
    this.isScenarioActive = false;
    this.fsm.isScenarioActive = false;
    this.isTased = false;
    this.clearThreatTimers();

    this.threatLevel = 0;
    if (typeof window !== 'undefined') window.threatLevel = 0;

    this.threatWeapon = 'KNIFE';
    if (this.scene) {
      if (this.scene.mixer && !this.scene.isTased && !this.scene.figureFallen) {
        this.scene.mixer.timeScale = 1.0;
      }
      if (typeof this.scene.setThreatWeapon === 'function') {
        this.scene.setThreatWeapon('KNIFE');
      } else {
        this.scene.activeThreatWeapon = 'KNIFE';
      }
      this.scene.armOverrideWeight = 0;
      if (typeof this.scene.updateWeaponVisibility === 'function') {
        this.scene.updateWeaponVisibility(false);
      }
    }
    this.warningGiven = false;
    this.updateWarningUI();

    const isLiveARRunning = !!(
      (this.aiPose && this.aiPose.isActive) ||
      document.body.classList.contains('live-ar-active') ||
      document.body.classList.contains('live-ai-active')
    );

    if (isLiveARRunning) {
      this.scene.set3DVisibility(false);
    } else {
      // Ensure 3D figure remains visible in procedural phase (skip redundant full-tree traversal if already visible)
      if (!this.scene.show3DModel || (this.scene.taserGroup && !this.scene.taserGroup.visible)) {
        this.scene.set3DVisibility(true);
      }
      if (this.scene.taserGroup) this.scene.taserGroup.visible = true;

      // Smoothly ensure figure is strictly in Idle animation
      if (!this.scene.figureFallen) {
        this.scene.setAnimation('Idle', 0.5);
      }

      // Reset target position to initial standoff while preserving WebXR facing yaw
      if (this.scene.taserGroup && this.scene.taserGroup.userData.startPos) {
        this.scene.taserGroup.position.copy(this.scene.taserGroup.userData.startPos);
        const startYaw = (typeof this.scene.taserGroup.userData.startYaw === 'number' && Number.isFinite(this.scene.taserGroup.userData.startYaw))
          ? this.scene.taserGroup.userData.startYaw
          : 0;
        this.scene.taserGroup.rotation.set(0, startYaw, 0);
        if (!this.desktopFreeWalk && !(this.xr && this.xr.xrSession)) {
          this.currentDistance = 3.0;
        }
        this.updateAimVisuals();
      }
    }

    const btn = document.getElementById('btn-scenario');
    if (btn) {
      btn.textContent = 'Starta angrepp';
      btn.classList.remove('active-attack');
    }

    const tLabel = document.getElementById('target-label');
    if (tLabel && !isLiveARRunning) {
      tLabel.textContent = 'PERSON (3D): PROCEDURFAS';
      tLabel.classList.remove('armed');
    }

    const sub = document.getElementById('subtitle-overlay');
    if (sub) sub.style.display = 'none';

    this.log("<span style='color:#3498db; font-weight:bold;'>🛠️ PROCEDURFAS AKTIV:</span> Hotet fryst i Idle. Träna laddning och funktionskontroll i lugn och ro.");
  }

  startThreatEscalation() {
    this.clearThreatTimers();
    this._momentStartTs = Date.now();
    this.warningGiven = false;
    this.coercivePressure = 0;
    this.updateWarningUI();

    // Omedelbar synlig reaktion (t = 0s): threatLevel = 2 så figuren direkt intar aggressiv hållning och talar
    this.threatLevel = 2;
    if (typeof window !== 'undefined') window.threatLevel = 2;
    this.suspectSpeak('Vad fan glor du på?! Backa!');

    // Steg 2 (t = 1.8s): Full eskalering — drar valt tillhygge / boxargard och börjar avancera mot skytten
    const tCharge = setTimeout(() => {
      if (!this.isScenarioActive || this.scene.figureFallen || this.isTased || this.isGameOver) return;

      this.threatLevel = 3;
      if (typeof window !== 'undefined') window.threatLevel = 3;

      if (typeof this.scene.setThreatWeapon === 'function') {
        this.scene.setThreatWeapon(this.threatWeapon);
      } else {
        this.scene.activeThreatWeapon = this.threatWeapon;
      }
      if (typeof this.scene.updateWeaponVisibility === 'function') {
        this.scene.updateWeaponVisibility(true);
      }
      this.scene.setAnimation('Walk', 0.35);

      const meta = this.getThreatWeaponMeta(this.threatWeapon);
      const patternLabel = this.getAttackPatternLabel(this.attackMovementPattern);
      const taunt = meta.taunts[Math.floor(Math.random() * meta.taunts.length)];
      // Lås färsk rakt-fram-vektor precis när rörelsen startar
      if (this.scene && this.scene.camera && this.scene.taserGroup) {
        const sdx = this.scene.camera.position.x - this.scene.taserGroup.position.x;
        const sdz = this.scene.camera.position.z - this.scene.taserGroup.position.z;
        const slen = Math.hypot(sdx, sdz);
        if (slen > 0.05) {
          this._attackStraightDir.set(sdx / slen, 0, sdz / slen);
        }
      }
      this._attackPatternElapsed = 0;
      this.suspectSpeak(taunt);
      this.log(`<span style='color:red; font-weight:bold;'>VARNING: ${meta.logWarn}</span> <span style='color:#f59e0b;'>(${patternLabel})</span>`);

      const tLabel = document.getElementById('target-label');
      if (tLabel) {
        tLabel.textContent = meta.hudLabel;
        tLabel.classList.add('armed');
      }
    }, 1500);
    this._threatTimers.push(tCharge);

    // Uppföljande hotrop om målet fortfarande avancerar efter 6s
    const tFollowUp = setTimeout(() => {
      if (!this.isScenarioActive || this.scene.figureFallen || this.isTased || this.isGameOver) return;
      if (this.threatLevel >= 3) {
        this.suspectSpeak('Rör mig inte sa jag! Jag kommer nu!');
      }
    }, 6000);
    this._threatTimers.push(tFollowUp);
  }

  suspectSpeak(text) {
    const subtitle = document.getElementById('subtitle-overlay');
    if (subtitle) {
      subtitle.textContent = `MÅL: "${text}"`;
      subtitle.style.display = 'block';
      setTimeout(() => {
        subtitle.style.display = 'none';
      }, 4000);
    }
    this.audio.suspectSpeak(text);
  }

  handleVoiceCommand(cmd, transcript, meta = {}) {
    // --- 1. VAPENKOMMANDON VIA RÖST (Fungerar alltid oavsett målets status) ---
    if (cmd === 'VAPEN_OSAKRA') {
      if (!this.fsm.hasBattery) {
        this.showHudToast('🔋 Sätt i batteri först!', '#f1c40f');
        this.log("<span style='color:#e74c3c'>Röstkommando 'Osäkra': Sätt i batteri först!</span>");
        return;
      }
      if (!this.fsm.isSafe) {
        this.showHudToast('Vapnet är redan osäkrat', '#f1c40f');
        this.log('Vapnet är redan osäkrat.');
        return;
      }
      window.toggleSafety();
      this.log("<span style='color:#2ecc71; font-weight:bold;'>🎙️ RÖSTKOMMANDO: Osäkra!</span>");
      return;
    }

    if (cmd === 'VAPEN_SAKRA') {
      if (!this.fsm.hasBattery) {
        this.showHudToast('🔋 Vapnet saknar batteri', '#bdc3c7');
        return;
      }
      if (this.fsm.isSafe) {
        this.showHudToast('Vapnet är redan säkrat', '#bdc3c7');
        this.log('Vapnet är redan säkrat.');
        return;
      }
      window.toggleSafety();
      this.log("<span style='color:#2ecc71; font-weight:bold;'>🎙️ RÖSTKOMMANDO: Säkra!</span>");
      return;
    }

    if (cmd === 'VAPEN_AVFYRA') {
      this.showHudToast('🎙️ Röst: AVFYRA!', '#e74c3c');
      this.log("<span style='color:#e74c3c; font-weight:bold;'>🎙️ RÖSTKOMMANDO: Avfyra!</span>");
      this.handleTrigger();
      return;
    }

    if (cmd === 'VAPEN_LADDA_OM') {
      if (this.fsm.chamber1 !== ChamberState.LOADED || this.fsm.chamber2 !== ChamberState.LOADED) {
        this.fsm.toggleCassette();
        this.updateDisplay();
        this.showHudToast('📥 Röst: Kassetter omladdade (2/2)', '#2ecc71');
      } else if (!this.fsm.isSafe && this.fsm.hasBattery) {
        this.toggleCartridge();
        this.showHudToast(`🔄 Röst: Växlat till K${this.fsm.activeChamber}`, '#3498db');
      } else {
        this.showHudToast('📥 Kassetter redan laddade (2/2)', '#2ecc71');
        this.log('Kassetter är redan fulladdade (2/2).');
      }
      return;
    }

    // --- 2. TAKTISKA SCENARIO TRIGGERS ---
    if (cmd === 'STARTA_ANGREPP') {
      this.startScenario();
      return;
    }
    if (cmd === 'STOPPA_ANGREPP') {
      this.stopScenario();
      return;
    }

    // --- 3. VARNINGSROP FÖRE SKOTT (El, el, el! / Elchockvapen / Annars skjuter jag / Beredd) ---
    if (
      cmd === 'VARNING_EL' ||
      cmd === 'VARNING_FULL' ||
      cmd === 'VARNING_ELCHOCKVAPEN' ||
      cmd === 'VARNING_BEREDD' ||
      cmd === 'VARNING_SKJUTER'
    ) {
      const wasWarned = this.warningGiven;
      this.warningGiven = true;
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      this.updateWarningUI();

      if (cmd === 'VARNING_EL') {
        this.showHudToast('📢 VARNING DELGIVEN: "El, el, el!"', '#f1c40f');
        this.log("<span style='color:#f1c40f; font-weight:bold;'>📢 TAKTISK VARNING DELGIVEN:</span> <i>\"El, el, el!\"</i>");
      } else if (cmd === 'VARNING_FULL') {
        this.showHudToast('📢 VARNING DELGIVEN (Elchockvapen)', '#f1c40f');
        this.log("<span style='color:#f1c40f; font-weight:bold;'>📢 TAKTISK VARNING DELGIVEN:</span> <i>\"Jag har ett elchockvapen, jag är beredd att använda det!\"</i>");
      } else if (cmd === 'VARNING_SKJUTER') {
        this.showHudToast('📢 VÅLDSVARNING DELGIVEN: "Stanna annars skjuter jag!"', '#f1c40f');
        this.log(`<span style='color:#f1c40f; font-weight:bold;'>📢 TAKTISK VARNING DELGIVEN:</span> <i>"${transcript || 'Stanna annars skjuter jag!'}"</i>`);
      } else if (cmd === 'VARNING_ELCHOCKVAPEN') {
        this.showHudToast('📢 VARNING DELGIVEN (Elchockvapen)', '#f1c40f');
        this.log("<span style='color:#f1c40f; font-weight:bold;'>📢 TAKTISK VARNING DELGIVEN:</span> <i>\"Jag har ett elchockvapen!\"</i>");
      } else {
        this.showHudToast('📢 VARNING DELGIVEN (Beredd)', '#f1c40f');
        this.log("<span style='color:#f1c40f; font-weight:bold;'>📢 TAKTISK VARNING DELGIVEN:</span> <i>\"Jag är beredd att använda det!\"</i>");
      }

      if (!this.scene.figureFallen) {
        if (this.threatLevel >= 3 || (this.xr && this.xr.xrSession && (this.xr.scenario === 'moving' || this.xr.scenario === 'charging'))) {
          if (!wasWarned) {
            this.suspectSpeak(Math.random() < 0.5 ? 'Tror du jag bryr mig om ditt elvapen?!' : 'Skjut då om du vågar! Kom inte närmare!');
          } else {
            this.suspectSpeak('Jag hörde dig! Stick sa jag!');
          }
        } else {
          this.suspectSpeak('Vadå elchockvapen?! Ta det lugnt!');
        }
      }
      return;
    }

    const postGroundComplianceCmds = new Set([
      'LAGG_DIG_PA_MAGE',
      'LAGG_DIG_NER',
      'HANDERNA_PA_RYGGEN',
      'HANDERNA_UPP',
      'KORSA_BENEN',
      'TITTA_AT_HOGER',
      'TITTA_AT_VANSTER',
      'TITTA_RAKT_FRAM',
      'STALL_DIG_UPP'
    ]);

    if (this.fsm && this.fsm.cycleTimer && this.isTased && postGroundComplianceCmds.has(cmd)) {
      this.log("<span style='color:#f39c12'>Målet är under pågående strömcykel (NMI) och kan inte röra sig förrän cykeln slutat.</span>");
      return;
    }

    if (this.scene.figureFallen && !postGroundComplianceCmds.has(cmd)) {
      this.log("<span style='color:#bdc3c7'>Målet är redan neutraliserat / på marken.</span>");
      return;
    }

    const isXRActiveScenario = !!(this.xr && this.xr.xrSession && (this.xr.scenario === 'moving' || this.xr.scenario === 'charging') && !this.xr.targetSurrendered);
    const isThreatActive = this.threatLevel >= 3 || isXRActiveScenario;
    const anyWeaponMeshVisible = !!(
      this.scene &&
      this.scene.threatWeaponMeshes &&
      Object.values(this.scene.threatWeaponMeshes).some((m) => m && m.visible)
    );
    const isArmed = isThreatActive || anyWeaponMeshVisible || (this.threatWeapon === 'FISTS' && this.isScenarioActive);
    const weaponMeta = this.getThreatWeaponMeta(this.threatWeapon);
    const pressureBonus = Math.min(0.24, (this.coercivePressure || 0) * 0.08);

    const applySurrenderStop = (labelText) => {
      this.clearThreatTimers();
      this.threatLevel = 0;
      this.coercivePressure = 0;
      if (typeof window !== 'undefined') window.threatLevel = 0;
      this.isScenarioActive = false;
      this.fsm.isScenarioActive = false;
      if (this.xr && typeof this.xr.surrenderScenario === 'function') {
        this.xr.surrenderScenario();
      }
      if (this.scene) {
        this.scene.armOverrideWeight = 0;
        if (typeof this.scene.updateWeaponVisibility === 'function') {
          this.scene.updateWeaponVisibility(false);
        }
        this.scene.setAnimation('Idle', 0.4);
      }
      const btn = document.getElementById('btn-scenario');
      if (btn) {
        btn.textContent = 'Starta angrepp';
        btn.classList.remove('active-attack');
      }
      const tLabel = document.getElementById('target-label');
      if (tLabel) {
        tLabel.textContent = labelText || 'PERSON: GAV UPP';
        tLabel.classList.remove('armed');
      }
    };

    const pauseThreatBriefly = (ms = 2600) => {
      if (this.xr && typeof this.xr.pauseScenario === 'function') this.xr.pauseScenario(ms);
      if (this.scene) this.scene.setAnimation('Idle', 0.3);
      setTimeout(() => {
        if (!this.scene.figureFallen && this.threatLevel >= 3 && !(this.xr && this.xr.targetSurrendered)) {
          this.scene.setAnimation('Walk', 0.4);
        }
      }, ms);
    };

    // --- 4. BETVINGANDE BEFALLNINGAR SOM PÅVERKAR / STOPPAR SCENARIOT ---
    if (cmd === 'SLAPP_KNIVEN' || cmd === 'SLAPP_VAPNET') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      const exactWeaponBonus = (meta && meta.mentionedWeapon && meta.mentionedWeapon === this.threatWeapon) ? 0.12 : 0;
      const cmdDesc = transcript || (cmd === 'SLAPP_VAPNET' ? `Släpp ${weaponMeta.definite}!` : 'Släpp kniven!');

      if (isArmed) {
        const obeyChance = Math.min(0.85, (this.warningGiven ? 0.50 : 0.34) + pressureBonus + exactWeaponBonus);
        if (Math.random() < obeyChance) {
          applySurrenderStop('PERSON: AVVÄPNAD / GAV UPP');
          this.showHudToast(`✅ Målet lyder: "${cmdDesc}"`, '#2ecc71');
          this.log(`<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES:</span> Målet släpper ${weaponMeta.definite} och kapitulerar!`);
          this.suspectSpeak(
            this.threatWeapon === 'FISTS'
              ? 'Okej! Skjut inte, jag sänker händerna och ger upp!'
              : `Okej! Skjut inte, jag släpper ${weaponMeta.definite}!`
          );
        } else {
          this.showHudToast(`⚠️ Målet vägrar släppa ${weaponMeta.definite}!`, '#e74c3c');
          this.log(`<span style='color:#e74c3c; font-weight:bold;'>⚠️ KOMMANDO IGNORERADES:</span> Målet vägrar släppa ${weaponMeta.definite} och fortsätter anfallet!`);
          this.suspectSpeak(
            this.threatWeapon === 'FISTS'
              ? 'Aldrig i livet! Kom hit då!'
              : `Aldrig! Jag släpper inte ${weaponMeta.definite}!`
          );
          this.scene.setAnimation('Walk', 0.3);
        }
      } else {
        this.suspectSpeak('Jag har inget tillhygge! Vad glor du på?!');
        this.log("<span style='color:#f39c12'>Målet har ännu inte dragit något tillhygge.</span>");
      }
    } else if (cmd === 'HANDERNA_PA_RYGGEN') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isThreatActive) {
        const obeyChance = Math.min(0.80, (this.warningGiven ? 0.44 : 0.24) + pressureBonus);
        if (Math.random() < obeyChance) {
          applySurrenderStop('PERSON: HÄNDERNA PÅ RYGGEN');
          if (this.scene && typeof this.scene.setCompliancePose === 'function') {
            this.scene.setCompliancePose({ hands: 'behind_back' });
          }
          this.showHudToast('✅ Målet lyder: Händerna på ryggen!', '#2ecc71');
          this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES (\"Händerna på ryggen!\"):</span> Målet släpper hotet och lägger händerna på ryggen!");
          this.suspectSpeak('Okej, okej! Jag lägger händerna bakom ryggen, skjut inte!');
        } else {
          pauseThreatBriefly(1800);
          this.showHudToast('⚠️ Målet vägrar lägga händerna på ryggen!', '#f1c40f');
          this.suspectSpeak('Du rör mig inte! Backa!');
          this.log("<span style='color:#e74c3c'>Målet vägrar lyda \"Händerna på ryggen!\" och tvekar kort.</span>");
        }
      } else {
        if (this.scene && typeof this.scene.setCompliancePose === 'function') {
          this.scene.setCompliancePose({ hands: 'behind_back' });
        }
        const tLabel = document.getElementById('target-label');
        if (tLabel) {
          const isProneNow = this.scene && this.scene.compliancePose && this.scene.compliancePose.body === 'prone';
          tLabel.textContent = isProneNow ? 'PERSON: PÅ MAGE • HÄNDERNA PÅ RYGGEN' : 'PERSON: HÄNDERNA PÅ RYGGEN';
        }
        this.showHudToast('✅ Målet lägger händerna på ryggen', '#2ecc71');
        this.suspectSpeak('Okej, jag lägger händerna bakom ryggen.');
        this.log("<span style='color:#2ecc71'>Målet lyder och lägger händerna bakom ryggen.</span>");
      }
    } else if (cmd === 'HANDERNA_UPP') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isThreatActive) {
        const obeyChance = Math.min(0.80, (this.warningGiven ? 0.46 : 0.26) + pressureBonus);
        if (Math.random() < obeyChance) {
          applySurrenderStop('PERSON: HÄNDERNA UPPE');
          if (this.scene && typeof this.scene.setCompliancePose === 'function') {
            this.scene.setCompliancePose({ hands: 'up' });
          }
          this.showHudToast('✅ Målet stannar & sträcker upp händerna!', '#2ecc71');
          this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES (\"Händerna upp!\"):</span> Målet avbryter och sträcker upp händerna!");
          this.suspectSpeak('Okej, mina händer är uppe! Skjut inte!');
        } else {
          pauseThreatBriefly(1600);
          this.showHudToast('⚠️ Målet tvekar!', '#f1c40f');
          this.suspectSpeak('Gå bort från mig!');
          this.log("<span style='color:#e74c3c'>Målet tvekar kort men lyder inte ordern fullt ut.</span>");
        }
      } else {
        if (this.scene && typeof this.scene.setCompliancePose === 'function') {
          this.scene.setCompliancePose({ hands: 'up' });
        }
        this.showHudToast('✅ Målet sträcker upp händerna', '#2ecc71');
        this.suspectSpeak('Okej, jag har händerna synliga!');
        this.log("<span style='color:#2ecc71'>Målet står stilla och håller upp händerna.</span>");
      }
    } else if (cmd === 'KORSA_BENEN') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isThreatActive) {
        const obeyChance = Math.min(0.78, (this.warningGiven ? 0.42 : 0.22) + pressureBonus);
        if (Math.random() < obeyChance) {
          applySurrenderStop('PERSON: KORSADE BEN');
          if (this.scene && typeof this.scene.setCompliancePose === 'function') {
            this.scene.setCompliancePose({ legs: 'crossed' });
          }
          this.showHudToast('✅ Målet korsar benen!', '#2ecc71');
          this.suspectSpeak('Okej, jag korsar benen! Skjut inte!');
          this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES (\"Korsa benen!\"):</span> Målet avbryter och korsar benen!");
        } else {
          pauseThreatBriefly(1600);
          this.showHudToast('⚠️ Målet vägrar korsa benen!', '#f1c40f');
          this.suspectSpeak('Glöm det!');
          this.log("<span style='color:#e74c3c'>Målet vägrar lyda \"Korsa benen!\" under pågående angrepp.</span>");
        }
      } else {
        if (this.scene && typeof this.scene.setCompliancePose === 'function') {
          this.scene.setCompliancePose({ legs: 'crossed' });
        }
        this.showHudToast('✅ Målet korsar benen', '#2ecc71');
        this.suspectSpeak('Okej, jag korsar benen.');
        this.log("<span style='color:#2ecc71'>Målet lyder ordern och korsar benen.</span>");
      }
    } else if (cmd === 'TITTA_AT_HOGER' || cmd === 'TITTA_AT_VANSTER' || cmd === 'TITTA_RAKT_FRAM') {
      const lookDir = cmd === 'TITTA_AT_HOGER' ? 'right' : (cmd === 'TITTA_AT_VANSTER' ? 'left' : 'center');
      const dirLabel = lookDir === 'right' ? 'åt höger' : (lookDir === 'left' ? 'åt vänster' : 'rakt fram');
      if (this.scene && typeof this.scene.setCompliancePose === 'function') {
        this.scene.setCompliancePose({ headLook: lookDir });
      }
      this.showHudToast(`✅ Målet tittar ${dirLabel}`, '#2ecc71');
      this.suspectSpeak(`Okej, jag tittar ${dirLabel}.`);
      this.log(`<span style='color:#2ecc71'>Målet vrider huvudet och tittar ${dirLabel}.</span>`);
    } else if (cmd === 'STALL_DIG_UPP') {
      if (this.scene && typeof this.scene.setCompliancePose === 'function') {
        this.scene.setCompliancePose({ body: 'standing', hands: 'neutral', legs: 'neutral', headLook: 'center' });
      }
      const tLabel = document.getElementById('target-label');
      if (tLabel) tLabel.textContent = 'PERSON (3D): STÅENDE';
      this.showHudToast('✅ Målet ställer sig upp', '#2ecc71');
      this.suspectSpeak('Okej, jag reser mig sakta upp.');
      this.log("<span style='color:#2ecc71'>Målet ställer sig upp igen.</span>");
    } else if (cmd === 'ROR_DIG_INTE') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isThreatActive) {
        const obeyChance = Math.min(0.80, (this.warningGiven ? 0.48 : 0.28) + pressureBonus);
        const roll = Math.random();
        if (roll < obeyChance) {
          applySurrenderStop('PERSON: FRYST / STÅR STILL');
          this.showHudToast('✅ Målet fryser och står helt still!', '#2ecc71');
          this.suspectSpeak('Okej, jag rör mig inte! Skjut inte!');
          this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES (\"Rör dig inte!\"):</span> Målet stannar helt!");
        } else {
          pauseThreatBriefly(2600);
          this.showHudToast('⏸️ Målet fryser kort och tvekar!', '#f1c40f');
          this.suspectSpeak('Vad ska du göra då?!');
          this.log("<span style='color:#f1c40f; font-weight:bold;'>⏸️ KOMMANDO (\"Rör dig inte!\"):</span> Målet stannar upp tillfälligt!");
        }
      } else {
        this.showHudToast('✅ Målet står stilla', '#2ecc71');
        this.suspectSpeak('Jag står helt still!');
      }
    } else if (cmd === 'BACKA') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (this.xr && typeof this.xr.retreatTarget === 'function') {
        this.xr.retreatTarget(0.8);
      } else if (this.scene && this.scene.taserGroup) {
        this.scene.taserGroup.position.z -= 0.7;
        this.currentDistance = Math.min(7.5, (this.currentDistance || 3.0) + 0.7);
        this.updateAimVisuals();
      }
      if (isThreatActive) {
        pauseThreatBriefly(3200);
        this.showHudToast('⏸️ Målet backar & tvekar!', '#f1c40f');
        this.suspectSpeak('Okej, jag tar det lugnt! Skjut inte!');
        this.log("<span style='color:#f1c40f; font-weight:bold;'>⏸️ KOMMANDO (\"Backa!\"):</span> Målet backar undan och tvekar tillfälligt.");
      } else {
        this.showHudToast('↩️ Målet backar', '#2ecc71');
        this.suspectSpeak('Okej, jag backar!');
      }
    } else if (cmd === 'LUGNA_NER_DIG') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isThreatActive) {
        const calmChance = Math.min(0.70, (this.warningGiven ? 0.36 : 0.22) + pressureBonus);
        if (Math.random() < calmChance) {
          applySurrenderStop('PERSON: DE-ESKALERAD');
          this.showHudToast('✅ De-eskalering lyckades — målet lugnar sig!', '#2ecc71');
          this.suspectSpeak('Okej... okej, jag vill inte ha bråk. Jag ger mig.');
          this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ DE-ESKALERING LYCKADES:</span> Målet lugnar ner sig och avbryter angreppet!");
        } else {
          pauseThreatBriefly(2200);
          this.showHudToast('⏸️ Målet lyssnar kort men är fortfarande upprört!', '#f1c40f');
          this.suspectSpeak('Säg inte åt mig att lugna ner mig! Backa!');
          this.log("<span style='color:#f1c40f'>De-eskalering: Målet saktar ner tillfälligt men fortsätter snart om trycket släpper.</span>");
        }
      } else {
        this.showHudToast('Målet är lugnt', '#2ecc71');
        this.suspectSpeak('Jag är lugn, jag gör inget.');
      }
    } else if (cmd === 'POLIS_STANNA' || cmd === 'STANNA') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      const isPoliceCmd = cmd === 'POLIS_STANNA';
      if (isThreatActive) {
        const fullStopChance = Math.min(0.85, (isPoliceCmd ? (this.warningGiven ? 0.55 : 0.35) : 0.22) + pressureBonus);
        const roll = Math.random();
        if (roll < fullStopChance) {
          applySurrenderStop('PERSON: STANNADE');
          this.showHudToast(`✅ Målet stannar (${isPoliceCmd ? 'Polis, stanna!' : 'Stanna!'})`, '#2ecc71');
          this.suspectSpeak('Okej polis, jag stannar! Skjut inte!');
          this.log(`<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES:</span> Målet lyder "${isPoliceCmd ? 'Polis, stanna!' : 'Stanna!'}" och avbryter framryckningen!`);
        } else if (roll < fullStopChance + 0.40) {
          pauseThreatBriefly(3000);
          this.suspectSpeak('Vad vill du mig?!');
          this.showHudToast('⏸️ Målet tvekar och stannar kort!', '#f1c40f');
          this.log("<span style='color:#f1c40f; font-weight:bold;'>Målet tvekar och stannar tillfälligt!</span>");
        } else {
          this.showHudToast('⚠️ Målet ignorerar stanna-order!', '#e74c3c');
          this.suspectSpeak('Stoppa mig om du kan!');
          this.log("<span style='color:#e74c3c'>Målet ignorerar stanna-ordern.</span>");
        }
      } else {
        this.showHudToast('Målet står stilla', '#2ecc71');
        this.suspectSpeak('Jag står ju still!');
      }
    } else if (cmd === 'NER_PA_KNA') {
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isArmed) {
        const obeyChance = Math.min(0.82, (this.warningGiven ? 0.48 : 0.22) + pressureBonus);
        if (Math.random() < obeyChance) {
          applySurrenderStop('PERSON: PÅ KNÄ / GAV UPP');
          if (this.scene && typeof this.scene.setCompliancePose === 'function') {
            this.scene.setCompliancePose({ body: 'kneeling' });
          }
          this.showHudToast('✅ Målet lyder: Ner på knä!', '#2ecc71');
          this.log(`<span style='color:#2ecc71; font-weight:bold;'>✅ BETVINGAN LYCKADES ("Ner på knä!"):</span> Målet släpper ${weaponMeta.definite} och går ner på knä!`);
          this.suspectSpeak('Okej, okej! Jag går ner på knä, skjut inte!');
        } else {
          pauseThreatBriefly(1800);
          this.showHudToast('⚠️ Målet vägrar gå ner på knä!', '#e74c3c');
          this.suspectSpeak('Jag tänker inte sätta mig ner!');
          this.log("<span style='color:#e74c3c'>Målet vägrar gå ner på knä och fortsätter snart anfallet!</span>");
        }
      } else {
        applySurrenderStop('PERSON: PÅ KNÄ');
        if (this.scene && typeof this.scene.setCompliancePose === 'function') {
          this.scene.setCompliancePose({ body: 'kneeling' });
        }
        this.showHudToast('✅ Målet lyder: På knä', '#2ecc71');
        this.suspectSpeak('Okej, jag går ner på knä!');
        this.log("<span style='color:#2ecc71'>Målet lyder ordern och går ner på knä.</span>");
      }
    } else if (cmd === 'LAGG_DIG_PA_MAGE' || cmd === 'LAGG_DIG_NER') {
      const isStomach = cmd === 'LAGG_DIG_PA_MAGE';
      this.coercivePressure = Math.min(4, (this.coercivePressure || 0) + 1);
      if (isArmed) {
        const surrenderChance = Math.min(0.85, (this.warningGiven ? 0.48 : 0.18) + pressureBonus);
        const obeys = Math.random() < surrenderChance;

        if (obeys) {
          applySurrenderStop('PERSON: PÅ MAGE / GAV UPP');
          if (this.scene && typeof this.scene.setCompliancePose === 'function') {
            this.scene.setCompliancePose({ body: 'prone' });
          } else if (this.scene) {
            this.scene.collapseTarget();
          }

          const chanceInfo = this.warningGiven ? 'efter formell varning' : 'utan varning';
          this.showHudToast('✅ Målet lägger sig på mage!', '#2ecc71');
          this.log(`<span style='color:#2ecc71; font-weight:bold;'>✅ MÅLET GER UPP (${chanceInfo})!</span> Målet släpper ${weaponMeta.definite} och lägger sig platt på mage.`);
          this.suspectSpeak('Okej! Jag lägger mig på mage, skjut inte!');
        } else {
          const failInfo = this.warningGiven ? 'trots delgiven varning' : 'utan varning';
          this.showHudToast('⚠️ Målet vägrar lägga sig!', '#e74c3c');
          this.log(`<span style='color:#e74c3c; font-weight:bold;'>⚠️ MÅLET VÄGRAR (${failInfo})!</span> Målet vägrar lägga sig ner och fortsätter anfallet!`);
          this.suspectSpeak(this.warningGiven ? 'Ditt elvapen skrämmer mig inte! Kom hit då!' : 'Aldrig i livet! Jag lägger mig inte!');
          this.scene.setAnimation('Walk', 0.3);
        }
      } else {
        applySurrenderStop('PERSON: PÅ MAGE');
        this.suspectSpeak(isStomach ? 'Okej, jag lägger mig på mage!' : 'Okej, jag lägger mig ner på mage!');
        if (this.scene && typeof this.scene.setCompliancePose === 'function') {
          this.scene.setCompliancePose({ body: 'prone' });
        } else if (this.scene) {
          this.scene.collapseTarget();
        }
        this.showHudToast('✅ Målet ligger på mage', '#2ecc71');
        this.log("<span style='color:#2ecc71; font-weight:bold;'>Målet lyder och lägger sig platt på mage.</span>");
      }
    }
  }

  showTacticalError(title, detail, type = 'SYSTEM') {
    console.error(`[TACTICAL ERROR: ${type}] ${title} - ${detail}`);
    const banner = document.getElementById('tactical-error-banner');
    const titleEl = document.getElementById('banner-title-text');
    const bodyEl = document.getElementById('banner-body-text');

    if (banner && titleEl && bodyEl) {
      titleEl.textContent = `${title} (${type})`;
      bodyEl.textContent = detail;
      banner.style.display = 'block';

      if (this._errorBannerTimer) clearTimeout(this._errorBannerTimer);
      this._errorBannerTimer = setTimeout(() => {
        banner.style.display = 'none';
      }, 8000);
    }
  }

  stopRealPersonAI(silent = false) {
    this._liveAISessionGen++;
    const cameraFeed = document.getElementById('camera-feed-left') || document.getElementById('camera-feed');
    const cameraFeedRight = document.getElementById('camera-feed-right');
    const btnCamera = document.getElementById('btn-camera');
    const tLabel = document.getElementById('target-label');

    const stopVideoTracks = (el) => {
      if (!el) return;
      const stream = el.srcObject;
      if (stream && typeof stream.getTracks === 'function') {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      }
      if (stream && typeof stream._cleanup === 'function') {
        try { stream._cleanup(); } catch (_) {}
      }
      try { el.pause(); } catch (_) {}
      el.srcObject = null;
    };
    stopVideoTracks(cameraFeed);
    stopVideoTracks(cameraFeedRight);

    if (this.xr) {
      if (this.xr.videoStream && typeof this.xr.videoStream.getTracks === 'function') {
        this.xr.videoStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      }
      if (this.xr.videoStream && typeof this.xr.videoStream._cleanup === 'function') {
        try { this.xr.videoStream._cleanup(); } catch (_) {}
      }
      this.xr.videoStream = null;
      this.xr.useCamera = false;
      this.xr.isSimulatedCamera = false;
    }

    const camContainer = document.getElementById('camera-container');
    if (camContainer) camContainer.style.display = 'none';

    if (this.lifecycle && !(this.xr && this.xr.xrSession)) {
      this.lifecycle.setMode(AppMode.STANDARD);
    } else {
      document.body.classList.remove('ar-active', 'live-ai-active', 'live-ar-active', 'camera-active');
      document.documentElement.classList.remove('ar-active', 'live-ai-active', 'live-ar-active', 'camera-active');
      const mainContainer = document.getElementById('main-container');
      if (mainContainer) mainContainer.classList.remove('live-ar-active');
      const simControls = document.querySelector('.sim-controls');
      if (simControls) simControls.classList.remove('live-ar-active');
    }

    this.liveWires = [];
    this.liveARRoomCode = null;
    const roomBadgeStop = document.getElementById('live-ar-room-badge');
    if (roomBadgeStop) {
      roomBadgeStop.style.display = 'none';
      roomBadgeStop.classList.remove('hit-sent');
    }
    if (this.aiPose) this.aiPose.stop();
    if (this.scene) {
      this.scene.disableARMode();
      this.scene.clearWiresAndDarts();
      this.scene.resetTarget();
      this.scene.set3DVisibility(true);
    }

    if (btnCamera) {
      btnCamera.innerHTML = '🤖 Live AI (Kamera)';
      btnCamera.classList.remove('active-cam');
    }
    if (tLabel) {
      tLabel.textContent = 'PERSON (3D)';
      tLabel.classList.remove('armed');
    }

    this.currentDistance = 3.0;
    this.aimX = 50;
    this.aimY = 50;
    this.stopScenario();
    this.updateAimVisuals();
    this.updateDisplay();
    this.updateProjectors();
    window.dispatchEvent(new Event('resize'));
    if (!silent) {
      this.log('Live AR avslutad. Återgått till 3D-mål.');
    }
  }

  async startRealPersonAI() {
    return this.lifecycle.runExclusive('live-ai', async ({ isStale }) => {
      const gen = ++this._liveAISessionGen;
      this.closeModal('scenario-modal');

      // Avsluta eventuell pågående WebXR-session innan Live AI tar över klasser & kamera-HAL
      if (this.xr && this.xr.xrSession) {
        this._suppressNextXRCameraResume = true;
        try {
          await this.xr.endXRSession();
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 260));
        this._suppressNextXRCameraResume = false;
        if (gen !== this._liveAISessionGen || isStale()) return;
      }

      const cameraFeed = document.getElementById('camera-feed-left') || document.getElementById('camera-feed');
      const cameraFeedRight = document.getElementById('camera-feed-right');
      const btnCamera = document.getElementById('btn-camera');
      const viewport = document.getElementById('viewport');
      const tLabel = document.getElementById('target-label');

      const activateLiveARClasses = () => {
        if (this.lifecycle) {
          this.lifecycle.setMode(AppMode.LIVE_AI);
        } else {
          document.body.classList.add('ar-active', 'live-ai-active', 'live-ar-active');
          document.documentElement.classList.add('ar-active', 'live-ai-active', 'live-ar-active');
        }
        this.aimX = 50;
        this.aimY = 50;
      };

    // Aktivera kompakt Live-AR gränssnitt direkt för omedelbar visuell feedback
    this.liveWires = [];
    activateLiveARClasses();
    this.updateDisplay();
    if (this.xr && !this.xr.gyroEnabled && (typeof DeviceMotionEvent === 'undefined' || typeof DeviceMotionEvent.requestPermission !== 'function')) {
      this.initGyro(true);
    }

    // Generera 4-siffrig rumskod för Markör-koppling och skapa session i Firestore
    const roomCode = String(Math.floor(1000 + Math.random() * 9000));
    this.liveARRoomCode = roomCode;
    const roomBadge = document.getElementById('live-ar-room-badge');
    if (roomBadge) {
      roomBadge.textContent = `🔗 KOD: ${roomCode}`;
      roomBadge.classList.remove('hit-sent');
      roomBadge.style.display = 'inline-flex';
    }
    if (typeof window !== 'undefined' && window.taserFirebase && typeof window.taserFirebase.createSession === 'function') {
      window.taserFirebase.createSession(roomCode).then((ok) => {
        if (ok && gen === this._liveAISessionGen) {
          this.log(`<span style='color:#2ecc71; font-weight:bold;'>🔗 Markör-rum skapat: ${roomCode}</span>`);
        }
      });
    }

    // Immediate user feedback
    if (tLabel) tLabel.textContent = 'INITIERAR AI & KAMERA...';
    if (btnCamera) btnCamera.innerHTML = '⏳ Startar AI...';
    this.log("<span style='color:#f1c40f'>⏳ Initierar Mixed Reality (Kamera + BlazePose AI)...</span>");

    try {
      // STEG 1: Kamerabehörighet (MÅSTE anropas direkt vid användarklick för att behålla aktiv User Gesture)
      const isActive = await this.xr.toggleCameraAR(cameraFeed, viewport);
      if (gen !== this._liveAISessionGen) {
        this.xr.releaseCameraAndMediaPipe();
        return;
      }

      if (isActive && cameraFeedRight && cameraFeed && cameraFeed.srcObject) {
        cameraFeedRight.srcObject = cameraFeed.srcObject;
        cameraFeedRight.play().catch(() => {});
      }

      if (!isActive) {
        // Om användaren klickade för att stänga av kameran
        this.stopRealPersonAI();
        return;
      }

      // Aktivera helskärms-AR, Live-AI och kompakt .live-ar-active grepp-UI samt Three.js transparent bakgrund
      activateLiveARClasses();
      this.scene.enableARMode();

      const isSimulated = !!this.xr.isSimulatedCamera;
      this.aiPose.isSimulated = isSimulated;

      // STEG 2: Ladda och förbered ML-modellen i minnet (MediaPipe Pose WASM)
      if (!isSimulated) {
        if (tLabel) tLabel.textContent = 'LADDAR AI-MODELL...';
        await this.aiPose.ensureReady().catch((e) => {
          console.warn('[AI MODEL NOTICE] Förbereder fallback till simulerad person:', e.message);
          this.aiPose.isSimulated = true;
        });
        if (gen !== this._liveAISessionGen) return;
      }

      // STEG 3: Koppla videoströmmen till AI-detektorn
      this.aiPose.start(cameraFeed);

      if (btnCamera) {
        btnCamera.innerHTML = isSimulated ? '🤖 Avbryt AI (Demo)' : '🤖 Avbryt Live AI';
        btnCamera.classList.add('active-cam');
      }
      if (tLabel) {
        tLabel.textContent = isSimulated ? 'MÄNNISKA (AI SIMULERAD)' : 'MÄNNISKA (AI SÖKER...)';
      }

      this.updateAimVisuals();
      this.updateDisplay();
      this.updateProjectors();
      window.dispatchEvent(new Event('resize'));

      if (isSimulated) {
        this.log("<span style='color:#f1c40f; font-weight:bold;'>ℹ️ SIMULERAD AI-KAMERA:</span> Fysisk kamera är blockerad av webbläsarens iframe-säkerhet. Kör med simulerad person för full AI- och ballistikträning!");
      } else {
        this.log("<span style='color:#2ecc71; font-weight:bold;'>✅ LIVE AI AKTIV:</span> Riktar kameran mot en levande människa för dynamiska träffzoner.");
      }
    } catch (err) {
      if (gen !== this._liveAISessionGen) return;
      console.warn('[STARTUP SEQUENCE NOTICE] Faller tillbaka till simulerad AI-person:', err);
      activateLiveARClasses();
      this.scene.enableARMode();
      this.aiPose.isSimulated = true;
      this.aiPose.start(cameraFeed);
      if (btnCamera) {
        btnCamera.innerHTML = '🤖 Avbryt AI (Demo)';
        btnCamera.classList.add('active-cam');
      }
      if (tLabel) {
        tLabel.textContent = 'MÄNNISKA (AI SIMULERAD)';
      }
      this.updateAimVisuals();
      this.updateDisplay();
      this.updateProjectors();
      window.dispatchEvent(new Event('resize'));
      this.log("<span style='color:#f1c40f;'>Kamera ej tillgänglig. Startat i simulerat AI-läge för test och verifiering.</span>");
    }
    });
  }

  async toggleCameraAR() {
    return this.startRealPersonAI();
  }

  async startWebXR(type = 'static') {
    return this.lifecycle.runExclusive('webxr', async ({ isStale }) => {
      const btnWebXR = document.getElementById('btn-webxr') || document.getElementById('webxr-btn');
      if (btnWebXR) {
        btnWebXR.textContent = '⏳ Startar AR...';
      }

      const hadLiveCamera = this.isLiveAIRunning() || !!(this.xr && this.xr.useCamera);
      this._resumeCameraAfterXR = hadLiveCamera;
      this._suppressNextXRCameraResume = false;

      if (hadLiveCamera) {
        // Stoppa getUserMedia och MediaPipe synkront innan navigator.xr.requestSession för att frigöra kamerahårdvaran
        this.stopRealPersonAI(true);
        if (this.xr && typeof this.xr.releaseCameraAndMediaPipe === 'function') {
          this.xr.releaseCameraAndMediaPipe();
        }
      }

      const handleWebXRFallback = async (reasonText) => {
        if (this.lifecycle) {
          this.lifecycle.setMode(AppMode.STANDARD);
        }
        if (btnWebXR) {
          btnWebXR.textContent = '🌐 WebXR';
          btnWebXR.style.backgroundColor = '';
        }
        if (this.scene) this.scene.disableARMode();
        if (typeof this.bindRenderLoop === 'function') this.bindRenderLoop(true);

        if (hadLiveCamera) {
          this._resumeCameraAfterXR = false;
          this.showHudToast('WebXR AR stöds ej på denna enhet – kör i standard Live AI-läge', '#f1c40f', 4000);
          this.log(`<span style='color:#f1c40f; font-weight:bold;'>ℹ️ WebXR AR stöds ej (${reasonText || 'ej tillgänglig'}) – återgår till Live AI-läge.</span>`);
          setTimeout(() => { this.startRealPersonAI(); }, 0);
        } else {
          this.showHudToast('WebXR AR stöds ej på denna enhet – kör i standardläge', '#f1c40f', 4000);
          this.log(`<span style='color:#f1c40f; font-weight:bold;'>ℹ️ WebXR AR stöds ej (${reasonText || 'ej tillgänglig'}) – kör i standard 3D-läge.</span>`);
          this.startVirtualScenario(type);
        }
      };

      try {
        if (isStale()) return;
        const res = await this.xr.startXR(type);
        this.closeModal('scenario-modal');
        if (!res || res.success === false) {
          await handleWebXRFallback(res?.reason || 'not-supported');
        }
      } catch (err) {
        console.warn('[WEBXR NOTICE] Växlar automatiskt till standardläge:', err?.message || err);
        this.closeModal('scenario-modal');
        await handleWebXRFallback(err?.message || err?.name || 'error');
      }
    });
  }

  startVirtualScenario(type = 'static') {
    if (this.aiPose && this.aiPose.isActive) {
      this.stopRealPersonAI(true);
    }
    const liveOverlayVirt = document.getElementById('live-target-overlay');
    if (liveOverlayVirt) liveOverlayVirt.style.display = 'none';

    this.selectedScenario = type;
    const tLabel = document.getElementById('target-label');

    // Säkerställ att 3D-figuren är synlig och återställd
    this.scene.resetTarget();
    this.scene.set3DVisibility(true);

    if (type === 'charging') {
      if (tLabel) tLabel.textContent = 'MÅL: FRAMSTORMANDE';
      this.threatLevel = 4;
      if (typeof window !== 'undefined') window.threatLevel = 4;
      this.log("<span style='color:#f39c12; font-weight:bold;'>🚨 SCENARIO: FRAMSTORMANDE MÅL!</span> Målet avancerar snabbt mot dig. Fäll målet med godkänd NMI-spridning innan det når fram!");
      this.startScenario();
    } else if (type === 'moving') {
      if (tLabel) tLabel.textContent = 'MÅL: RÖRLIGT';
      this.threatLevel = 3;
      if (typeof window !== 'undefined') window.threatLevel = 3;
      this.log("<span style='color:#3498db; font-weight:bold;'>🎯 SCENARIO: RÖRLIGT MÅL!</span> Målet rör sig i vinkel. Anpassa sikte och avfyra.");
      this.startScenario();
    } else {
      // 'static'
      if (tLabel) tLabel.textContent = 'MÅL: STATISKT';
      this.threatLevel = 1;
      if (typeof window !== 'undefined') window.threatLevel = 1;
      this.isScenarioActive = false;
      this.fsm.isScenarioActive = false;
      this.log("<span style='color:#2ecc71; font-weight:bold;'>🎯 SCENARIO: STATISKT MÅL!</span> Mål redo på 3.0 meters avstånd. Kontrollera laserspridning och osäkra för skott.");
    }

    this.currentDistance = 3.0;
    this.updateAimVisuals();
    this.updateDisplay();
  }

  onXRSessionStart(session, scenario) {
    if (this.aiPose && this.aiPose.isActive) {
      this.aiPose.stop();
    }
    const liveOverlayXR = document.getElementById('live-target-overlay');
    if (liveOverlayXR) liveOverlayXR.style.display = 'none';
    this.liveARRoomCode = null;
    const roomBadgeXR = document.getElementById('live-ar-room-badge');
    if (roomBadgeXR) {
      roomBadgeXR.style.display = 'none';
      roomBadgeXR.classList.remove('hit-sent');
    }
    if (this.lifecycle) {
      this.lifecycle.setMode(AppMode.WEBXR_PLACING);
    } else {
      document.body.classList.remove('live-ai-active', 'live-ar-active', 'camera-active');
      document.documentElement.classList.remove('live-ai-active', 'live-ar-active', 'camera-active');
      document.body.classList.add('ar-active', 'webxr-mode', 'ar-combat-mode');
      document.documentElement.classList.add('ar-active', 'webxr-mode', 'ar-combat-mode');
    }
    this.liveWires = [];
    this.scene.clearWiresAndDarts();
    this.scene.enableARMode();
    if (typeof this.bindRenderLoop === 'function') {
      this.bindRenderLoop(true);
    }

    const btnWebXR = document.getElementById('btn-webxr') || document.getElementById('webxr-btn');
    if (btnWebXR) {
      btnWebXR.textContent = '⛔ Avsluta WebXR';
      btnWebXR.style.backgroundColor = '#e74c3c';
    }

    const tLabel = document.getElementById('target-label');
    if (tLabel) tLabel.textContent = `PERSON (${scenario.toUpperCase()})`;

    this.updateProjectors();
    this.togglePlaceMode();

    // Aktivera röstigenkänning automatiskt i WebXR-läget med full svensk terminologi
    if (this.voice && this.voice.isSupported) {
      if (!this.voice.isListening) {
        this.voice.start({ autoFromXR: true });
      } else {
        this.voice.ensureActive();
      }
    }

    this.log(`WebXR startad i scenario: ${scenario}`);
  }

  onXRSessionEnd() {
    if (this.lifecycle) {
      this.lifecycle.setMode(AppMode.STANDARD);
    } else {
      document.body.classList.remove('ar-active', 'webxr-mode', 'ar-combat-mode', 'xr-placing');
      document.documentElement.classList.remove('ar-active', 'webxr-mode', 'ar-combat-mode', 'xr-placing');
    }
    this.scene.disableARMode();

    this.xr.isPlacing = false;
    this.xr.placeMode = false;
    if (typeof window !== 'undefined') window.isPlacing = false;
    if (this.scene) {
      if (typeof this.scene.hideAllPlacementMarkers === 'function') {
        this.scene.hideAllPlacementMarkers();
      } else if (this.scene.placementMarker) {
        this.scene.placementMarker.visible = false;
      }
    }

    const btnPlaceXr = document.getElementById('btn-place-xr');
    if (btnPlaceXr) btnPlaceXr.style.display = 'none';

    const btnWebXR = document.getElementById('btn-webxr') || document.getElementById('webxr-btn');
    if (btnWebXR) {
      btnWebXR.textContent = '🌐 WebXR';
      btnWebXR.style.backgroundColor = '';
    }

    this.scene.clearWiresAndDarts();
    this.scene.resetTarget();
    this.stopScenario();
    this.updateDisplay();

    // Återbind standard-renderloopen uttryckligen efter avslutad XR-session
    if (typeof this.bindRenderLoop === 'function') {
      this.bindRenderLoop(true);
    }

    const shouldResumeCamera = this._resumeCameraAfterXR && !this._suppressNextXRCameraResume && !this._webglContextLost;
    this._resumeCameraAfterXR = false;
    this._suppressNextXRCameraResume = false;

    this.log('WebXR-session avslutad.');

    if (shouldResumeCamera) {
      setTimeout(() => {
        if ((!this.xr || !this.xr.xrSession) && !this._webglContextLost && !this.isLiveAIRunning()) {
          this.startRealPersonAI();
        }
      }, 280);
    }
  }

  togglePlaceMode() {
    if (this.isLiveAIRunning()) return;
    // Skydd mot dubbel-/spöktryck när #btn-place-xr precis dolts och #btn-xr-move-target dyker upp på samma plats
    if (this.xr && this.xr.xrSession && this._placementConfirmedAt && (performance.now() - this._placementConfirmedAt < 420)) {
      return;
    }
    if (this.xr && typeof this.xr.cancelHitTestSource === 'function') {
      this.xr.cancelHitTestSource();
    }
    this.xr.isPlacing = true;
    this.xr.placeMode = true;
    this.xr.figureLocked = false;
    this.xr.hasHitTestPose = false;
    this.xr._reticleInitialized = false;
    this.xr._markersHiddenInXR = false;
    if (typeof window !== 'undefined') window.isPlacing = true;

    // Dölj hela kontrollpanelen under placering och visa endast placeringsknappen längst ner
    if (this.lifecycle && this.xr && this.xr.xrSession) {
      this.lifecycle.setMode(AppMode.WEBXR_PLACING);
    } else {
      document.body.classList.add('xr-placing');
      document.documentElement.classList.add('xr-placing');
    }

    const plcEl = document.getElementById('placement-controls');
    if (plcEl) plcEl.style.display = 'none';
    const btnPlaceXr = document.getElementById('btn-place-xr');
    if (btnPlaceXr) btnPlaceXr.style.display = 'inline-flex';

    this.scene.set3DVisibility(false);
    if (typeof this.scene.ensureSinglePlacementMarker === 'function') {
      this.scene.ensureSinglePlacementMarker();
    }
    if (typeof this.scene.hideAllPlacementMarkers === 'function') {
      this.scene.hideAllPlacementMarkers();
    }
    if (this.scene.placementMarker) {
      this.scene.placementMarker.rotation.set(0, 0, 0);
      this.scene.placementMarker.quaternion.identity();
      // I WebXR låter vi handleXRFrame fästa och placera ringen direkt på rätt golvhöjd på första bilden;
      // i icke-XR-läge visar vi den direkt på golvet framför kameran.
      if (!this.xr.xrSession) {
        if (typeof this.scene.showPlacementMarker === 'function') {
          this.scene.showPlacementMarker();
        } else {
          this.scene.placementMarker.visible = true;
        }
        this.scene.placementMarker.position.set(0, 0.015, -2.5);
      }
    }
    this.updateProjectors();

    const hint = document.getElementById('place-hint');
    if (hint) hint.classList.remove('visible');
    this.log('Sök efter golvet och fastställ position...');
  }

  getSafeXRCameraPose() {
    const pos = new THREE.Vector3(0, 1.4, 0);
    const quat = new THREE.Quaternion();
    const isFiniteVec = (v) => !!(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
    const isFiniteQuat = (q) => !!(q && Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w));

    if (this.xr && this.xr.hasValidCameraPose && isFiniteVec(this.xr.lastCameraPos)) {
      pos.copy(this.xr.lastCameraPos);
      if (isFiniteQuat(this.xr.lastCameraQuat)) {
        quat.copy(this.xr.lastCameraQuat);
      }
      return { position: pos, quaternion: quat };
    }

    let xrCam = null;
    try {
      if (this.scene && this.scene.renderer && this.scene.renderer.xr) {
        xrCam = this.scene.renderer.xr.getCamera(this.scene.camera);
      }
    } catch (_) {
      xrCam = null;
    }
    const fallbackCam = xrCam || (this.scene ? this.scene.camera : null);
    if (fallbackCam) {
      if (isFiniteVec(fallbackCam.position)) pos.copy(fallbackCam.position);
      if (isFiniteQuat(fallbackCam.quaternion)) quat.copy(fallbackCam.quaternion);
    }
    return { position: pos, quaternion: quat };
  }

  confirmPlacement() {
    if (!this.xr || (!this.xr.isPlacing && !this.xr.placeMode) || this._confirmingPlacement) {
      return;
    }
    this._confirmingPlacement = true;
    this._placementConfirmedAt = performance.now();
    // Mark placement closed immediately so rapid double-taps (touchstart + pointerdown) cannot re-enter
    this.xr.isPlacing = false;
    this.xr.placeMode = false;
    this.xr.figureLocked = true;
    if (typeof this.xr.cancelHitTestSource === 'function') {
      this.xr.cancelHitTestSource();
    }
    if (typeof window !== 'undefined') window.isPlacing = false;

    try {
      const marker = this.scene && (this.scene.xrReticle || this.scene.placementMarker);
      const isFiniteVec = (v) => !!(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));

      if (this.xr.xrSession) {
        const { position: camPos, quaternion: camQuat } = this.getSafeXRCameraPose();
        const hasValidMarkerPos = !!(
          marker &&
          marker.visible &&
          isFiniteVec(marker.position) &&
          (this.xr.hasHitTestPose || this.xr._reticleInitialized || marker.position.lengthSq() > 0.001)
        );

        if (this.scene && this.scene.taserGroup) {
          let targetX;
          let targetY;
          let targetZ;

          if (hasValidMarkerPos) {
            marker.updateMatrix();
            marker.updateMatrixWorld(true);
            targetX = marker.position.x;
            targetY = marker.position.y - 0.01;
            targetZ = marker.position.z;
          } else {
            const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camQuat);
            forward.y = 0;
            if (!isFiniteVec(forward) || forward.lengthSq() < 0.001) {
              forward.set(0, 0, -1);
            }
            forward.normalize().multiplyScalar(3.0);
            const fallbackFloorY = (typeof this.xr.lastKnownFloorY === 'number' && Number.isFinite(this.xr.lastKnownFloorY))
              ? this.xr.lastKnownFloorY
              : ((this.xr._boundRefSpace === 'local-floor' && camPos.y > 0.6) ? 0 : (camPos.y - 1.4));
            targetX = camPos.x + forward.x;
            targetY = fallbackFloorY;
            targetZ = camPos.z + forward.z;
            this.log("<span style='color:#f39c12'>Standardposition vald (3m rakt framför dig).</span>");
          }

          if (!Number.isFinite(targetX) || !Number.isFinite(targetY) || !Number.isFinite(targetZ)) {
            targetX = 0;
            targetY = 0;
            targetZ = -3.0;
          }

          this.scene.taserGroup.position.set(targetX, targetY, targetZ);
          const dxFace = camPos.x - targetX;
          const dzFace = camPos.z - targetZ;
          const faceYaw = (dxFace * dxFace + dzFace * dzFace > 0.0004) ? Math.atan2(dxFace, dzFace) : 0;
          this.scene.taserGroup.rotation.set(0, faceYaw, 0);

          if (this.scene.glbDummy) {
            this.scene.glbDummy.rotation.set(0, 0, 0);
            this.scene.glbDummy.quaternion.identity();
          }
          this.scene.taserGroup.userData.startPos = this.scene.taserGroup.position.clone();
          this.scene.taserGroup.userData.startYaw = faceYaw;
          this.scene.taserGroup.visible = true;
          this.scene.taserGroup.updateMatrixWorld(true);

          const placedDist = Math.hypot(dxFace, dzFace);
          if (Number.isFinite(placedDist) && placedDist > 0.2) {
            this.currentDistance = Math.max(0.4, placedDist);
          }
        }
      } else if (this.scene && this.scene.taserGroup && marker && marker.visible && isFiniteVec(marker.position)) {
        marker.updateMatrix();
        marker.updateMatrixWorld(true);
        this.scene.taserGroup.position.setFromMatrixPosition(marker.matrix);
        this.scene.taserGroup.position.y = Math.max(0, this.scene.taserGroup.position.y - 0.01);
        this.scene.taserGroup.rotation.set(0, 0, 0);
        this.scene.taserGroup.quaternion.identity();
        if (this.scene.glbDummy) {
          this.scene.glbDummy.rotation.set(0, 0, 0);
          this.scene.glbDummy.quaternion.identity();
        }
        this.scene.taserGroup.visible = true;
        this.scene.taserGroup.userData.startPos = this.scene.taserGroup.position.clone();
        this.scene.taserGroup.userData.startYaw = 0;
      }

      this.xr._reticleInitialized = false;
      this.xr._markersHiddenInXR = false;

      if (this.lifecycle && this.xr && this.xr.xrSession) {
        this.lifecycle.setMode(AppMode.WEBXR_COMBAT);
      } else if (typeof document !== 'undefined') {
        document.body.classList.remove('xr-placing');
        document.documentElement.classList.remove('xr-placing');
      }

      if (this.scene) {
        this.scene.set3DVisibility(true);
        if (typeof this.scene.hideAllPlacementMarkers === 'function') {
          this.scene.hideAllPlacementMarkers();
        } else {
          if (marker) marker.visible = false;
          if (this.scene.reticle) this.scene.reticle.visible = false;
          if (this.scene.xrReticle) this.scene.xrReticle.visible = false;
        }
      }
      this.updateProjectors();

      if (typeof document !== 'undefined') {
        const hint = document.getElementById('place-hint');
        if (hint) hint.classList.remove('visible');

        const btnPlaceXr = document.getElementById('btn-place-xr');
        if (btnPlaceXr) btnPlaceXr.style.display = 'none';

        const stdEl = document.getElementById('standard-controls');
        if (stdEl) stdEl.style.display = 'block';
        const plcEl = document.getElementById('placement-controls');
        if (plcEl) plcEl.style.display = 'none';
      }

      this.log("<span style='color:#2ecc71'><b>🔒 Figuren är fastlåst!</b> Redo för insats.</span>");
      if (this.xr.xrSession && (this.xr.scenario === 'moving' || this.xr.scenario === 'charging')) {
        this.startScenario();
      } else {
        this.stopScenario();
      }
      this._momentStartTs = Date.now();
      this._lastDisplayedXrDist = this.currentDistance;
      this.updateAimVisuals();
      this.updateDisplay();

      // Defer SpeechRecognition resume out of the synchronous WebXR DOM-overlay tap turn
      if (this.voice && this.voice.isListening && !this.voice.restartTimeout) {
        setTimeout(() => {
          try {
            if (this.voice && this.voice.isListening && !this.voice.restartTimeout) {
              this.voice.ensureActive();
            }
          } catch (_) {}
        }, 350);
      }
    } catch (err) {
      console.error('[WEBXR PLACEMENT ERROR]', err);
      this.showHudToast('⚠️ Kunde inte låsa placering – försök igen', '#f1c40f', 2600);
    } finally {
      this._confirmingPlacement = false;
    }
  }

  handlePhysicalTilt(direction, gamma) {
    if (this.isFiring || (this.fsm && this.fsm.isFiring)) return;

    if (!this.fsm.hasBattery) {
      this.log("<span style='color:#f1c40f'>📱 Tilt/Snärt registrerad! Sätter i batteri och osäkrar vapnet...</span>");
      this.fsm.hasBattery = true;
      this.fsm.isSafe = false;
      this.fsm.chamber1 = ChamberState.LOADED;
      this.fsm.chamber2 = ChamberState.LOADED;
      this.fsm.displayState = 'ACTIVE';
      this.updateDisplay();
    } else if (this.fsm.isSafe) {
      this.log("<span style='color:#f1c40f'>📱 Tilt/Snärt registrerad! Osäkrar vapnet för aktiv insats...</span>");
      this.fsm.isSafe = false;
      this.fsm.displayState = 'ACTIVE';
      this.updateDisplay();
    } else if (this.fsm.chamber1 === ChamberState.EMPTY) {
      this.fsm.chamber1 = ChamberState.LOADED;
      this.fsm.chamber2 = ChamberState.LOADED;
      this.updateDisplay();
    }

    const switched = this.fsm.tiltWeapon();
    if (switched) {
      if (navigator.vibrate) {
        try { navigator.vibrate([40, 30, 40]); } catch (e) {}
      }
      this.updateDisplay();
      this.log(`📱 <span style='color:#3498db; font-weight:bold;'>GYRO-SNÄRT (${String(direction || '').toUpperCase()} ${Math.round(gamma || 0)}°):</span> Växlar till kammare ${this.fsm.activeChamber} (${this.fsm.activeChamber === 1 ? '12°' : '3.5°'})!`);
    }
  }

  calibrateMobileGyro() {
    this.audio.init();
    this._gyroContinuousRoll = 0;
    this._mobileGyroYawRad = 0;
    this._mobileGyroPitchRad = 0;
    this._mobileGyroYawTarget = 0;
    this._mobileGyroPitchTarget = 0;
    this.aimX = 50;
    this.aimY = 50;
    this.setWeaponTilt(0, { silent: true });

    const isXRPresenting = !!(this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting);
    if (!this.desktopFreeWalk && !isXRPresenting && this.scene && this.scene.camera) {
      this.scene.camera.rotation.order = 'YXZ';
      this.scene.camera.rotation.set(this._mobileTouchPitchRad || -0.02, this._mobileTouchYawRad || 0, 0);
    }

    const mobileCalBtn = document.getElementById('btn-mobile-calibrate-gyro');
    if (mobileCalBtn) {
      mobileCalBtn.classList.add('calibrated');
      setTimeout(() => mobileCalBtn.classList.remove('calibrated'), 700);
    }

    if (navigator.vibrate) {
      try { navigator.vibrate(18); } catch (_) {}
    }

    this.initGyro(false);
  }

  initGyro(silent = false) {
    this.audio.init();
    this.xr.initGyro(
      (aimX, aimY, sample) => {
        const isLiveAR = document.body.classList.contains('live-ar-active') || document.body.classList.contains('live-ai-active');
        if (isLiveAR) {
          this.aimX = 50;
          this.aimY = 50;
        } else if (sample && typeof sample.relYawDeg === 'number' && !isNaN(sample.relYawDeg)) {
          this._mobileGyroYawTarget = THREE.MathUtils.degToRad(sample.relYawDeg);
          this._mobileGyroPitchTarget = THREE.MathUtils.degToRad(sample.relPitchDeg);
          this.aimX = 50;
          this.aimY = 50;
        } else {
          this.aimX = aimX;
          this.aimY = aimY;
        }
        this.updateAimVisuals();
      },
      (direction, gamma) => this.handlePhysicalTilt(direction, gamma),
      (continuousRollDeg) => {
        if (typeof continuousRollDeg !== 'number' || isNaN(continuousRollDeg)) return;
        this._hasGyroRoll = true;
        // Lågpassfilter som tar bort handdarrning men behåller mjuk 60 FPS-rotation
        const target = Math.max(-135, Math.min(135, continuousRollDeg));
        this._gyroContinuousRoll += (target - this._gyroContinuousRoll) * 0.28;
        this.updateAimVisuals();
      }
    ).then((res) => {
      const btn = document.getElementById('btn-gyro');
      const mobileBtn = document.getElementById('btn-mobile-calibrate-gyro');
      if (res && res.success) {
        if (btn) {
          btn.innerHTML = '🎯 Kalibrera gyro';
          btn.classList.add('active-gyro');
        }
        if (mobileBtn) {
          mobileBtn.classList.add('active-gyro');
        }
        if (res.alreadyEnabled) {
          if (!silent) {
            this.showHudToast('🎯 Gyro nollställt — rör mobilen naturligt!', '#2ecc71', 2200);
          }
          this.log("📱 <span style='color:#2ecc71'>Gyro kalibrerat &amp; nollställt till aktuellt grepp (marken / rakt fram).</span>");
        } else if (!silent) {
          this.showHudToast('🎯 Gyro aktiverat &amp; nollställt!', '#2ecc71', 2200);
          this.log("📱 <span style='color:#2ecc71; font-weight:bold;'>Gyro aktiverat &amp; kalibrerat!</span> Sikta naturligt med mobilen och vrid handleden för Tilt Select.");
        }
      } else if (res && res.permission === 'denied') {
        if (btn) btn.innerHTML = '📱 Gyro: NEKAD';
        if (!silent) {
          this.showHudToast('🔒 Gyrotillstånd nekat i webbläsaren', '#e74c3c', 2800);
        }
        this.log("<span style='color:#e74c3c; font-weight:bold;'>Rörelsesensor nekades.</span> Tillåt rörelse och riktning i Safari/webbläsarinställningar.");
      } else if (res && res.permission === 'unsupported' && !silent) {
        if (btn) btn.innerHTML = '📱 Gyro: EJ STÖD';
        this.log("<span style='color:#bdc3c7'>Enheten saknar hårdvarugyroskop. Använd '⏏️ Kassett' för att växla kammare.</span>");
      }
    });
  }

  resetSimulator() {
    this.audio.init();
    const dEl = document.getElementById('taser-display');
    if (dEl) {
      dEl.classList.remove('oled-inverted', 'funk-mode', 'inverted');
    }
    if (typeof document !== 'undefined') {
      document.body.classList.remove('function-check-active');
      document.documentElement.classList.remove('function-check-active');
    }
    this.hideFailOverlay();
    this.isTased = false;
    this.isGameOver = false;
    this.isFiring = false;
    if (typeof window !== 'undefined') window.isFiring = false;
    this.clearThreatTimers();
    this.threatLevel = 0;
    if (typeof window !== 'undefined') window.threatLevel = 0;

    if (this.scene && this.scene.mixer) {
      this.scene.mixer.timeScale = 1.0;
    }
    this.liveWires = [];
    this.scene.clearWiresAndDarts();
    this.fsm.reset();
    if (this.xr && typeof this.xr.resetScenarioState === 'function') {
      this.xr.resetScenarioState();
    }

    if (this.scene && this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting && this.scene.taserGroup) {
      const xrCam = this.scene.renderer.xr.getCamera(this.scene.camera);
      const distSq = xrCam.position.distanceToSquared(this.scene.taserGroup.position);
      if (distSq < 1.44) {
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion);
        forward.y = 0;
        if (forward.lengthSq() < 0.001) forward.set(0, 0, -1);
        forward.normalize().multiplyScalar(3.0);
        this.scene.taserGroup.userData.startPos = new THREE.Vector3(
          xrCam.position.x + forward.x,
          0,
          xrCam.position.z + forward.z
        );
      }
    } else if (this.scene && this.scene.taserGroup) {
      this.scene.taserGroup.userData.startPos = new THREE.Vector3(0, 0, 0);
    }

    this.scene.resetTarget();
    if (this.aiPose && this.aiPose.isActive) {
      this.scene.set3DVisibility(false);
    } else if (this.xr && this.xr.xrSession) {
      if (!this.fsm.hasBattery) this.fsm.hasBattery = true;
      this.scene.set3DVisibility(true);
    }
    this.currentDistance = 3.0;
    this.aimX = 50;
    this.aimY = 50;
    this.tilt = 0;
    this._gyroContinuousRoll = 0;
    this._mobileGyroYawRad = 0;
    this._mobileGyroPitchRad = 0;
    this._mobileGyroYawTarget = 0;
    this._mobileGyroPitchTarget = 0;
    if (this.xr && this.xr.gyroEnabled && typeof this.xr.recalibrateGyro === 'function') {
      this.xr.recalibrateGyro();
    }
    if (typeof window !== 'undefined' && window.state) window.state.tilt = 0;

    if (typeof window !== 'undefined') {
      window.state = window.state || { tilt: 0, isSafe: !!this.fsm.isSafe, functionCheckMode: false };
      window.state.functionCheckMode = false;
      window.activeCartridge = 1;
      if (typeof window.resetWeaponPhase4 === 'function') {
        window.resetWeaponPhase4(this.fsm);
      }
    }
    const warnBtn = document.getElementById('btn-warn');
    if (warnBtn) {
      warnBtn.classList.remove('active-funk');
      warnBtn.style.borderColor = '';
      warnBtn.style.boxShadow = '';
    }
    if (this.xr && this.xr.xrSession && (this.xr.scenario === 'moving' || this.xr.scenario === 'charging')) {
      this.startScenario();
    } else {
      this.stopScenario();
    }
    if (this.desktopFreeWalk) {
      this.resetDesktopCamera();
    } else {
      this.resetMobileCamera();
    }
    this.updateAimVisuals();
    this.updateDisplay();
    this.updateWarningUI();
    this.log("♻️ <span style='color:#2ecc71; font-weight:bold;'>Simulator återställd: Nya kassetter laddade (2/2 skarpa), mål och kablar rensade.</span>");
  }

  openModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    this._lastModalOpenAt = performance.now();
    // Återställ eventuell laddningstext på scenarieknappar när modalen öppnas
    modal.querySelectorAll('.scenario-btn').forEach((b) => {
      b.classList.remove('active-press', 'is-loading');
      if (b.dataset.origHtml) {
        b.innerHTML = b.dataset.origHtml;
      }
    });
    modal.style.display = 'flex';
  }

  closeModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.style.display = 'none';
    modal.querySelectorAll('.scenario-btn').forEach((b) => {
      b.classList.remove('active-press', 'is-loading');
      if (b.dataset.origHtml) {
        b.innerHTML = b.dataset.origHtml;
      }
    });
  }

  bindRenderLoop(reset = false) {
    const renderer = this.scene && this.scene.renderer;
    if (!renderer || !this._renderTick) return;
    if (reset) {
      renderer.setAnimationLoop(null);
    }
    renderer.setAnimationLoop(this._renderTick);
  }

  refreshViewportDimensions() {
    if (typeof document === 'undefined') return;
    const vp = (this._aimDom && this._aimDom.viewport) || document.getElementById('viewport');
    if (vp) {
      if (vp.clientWidth > 0) this._vpWidth = vp.clientWidth;
      if (vp.clientHeight > 0) this._vpHeight = vp.clientHeight;
    }
  }

  updateDesktopEnvClass() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const isFinePointer = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    const isDesktop = !!isFinePointer && !isMobileUA;
    this._isDesktopEnv = isDesktop;
    document.body.classList.toggle('desktop-env', isDesktop);
    this.refreshViewportDimensions();
    return isDesktop;
  }

  initDesktopFreeWalk() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    window.addEventListener('resize', () => this.updateDesktopEnvClass());

    const isDesktopCapable = () => {
      const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
      if (isMobileUA) return false;
      if (
        document.body.classList.contains('webxr-mode') ||
        document.body.classList.contains('ar-combat-mode') ||
        document.body.classList.contains('live-ar-active') ||
        document.body.classList.contains('live-ai-active') ||
        document.body.classList.contains('vr-active')
      ) {
        return false;
      }
      return true;
    };

    const isLauncherOpen = () => {
      const launcher = document.getElementById('mode-launcher-overlay');
      if (!launcher) return false;
      return launcher.style.display !== 'none' && !launcher.classList.contains('launcher-hidden');
    };

    const toggleBtn = document.getElementById('btn-desktop-freecam');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleDesktopFreeWalk();
      });
    }

    const viewport = document.getElementById('viewport');
    const setMouseLookActive = (active, silent = false) => {
      this._freeCamMouseLook = !!active;
      this._freeCamHasLast = false;
      if (!active) this._freeCamEdgeTurn = 0;
      document.body.classList.toggle('freecam-mouselook', !!active);
      if (active && !silent) {
        this.showHudToast('🎯 Quake-musstyrning PÅ — rör musen för att sikta, Vänsterklick skjuter, Esc släpper', '#2ecc71', 2200);
      }
    };

    if (viewport) {
      // Quake-liknande FPS-styrning:
      // 1. Klick i 3D-vyn aktiverar fritt läge + begär Pointer Lock (äkta 360° Quake-muslås).
      // 2. Om iframe blockerar Pointer Lock aktiveras direkt "Quake Mouse-Look" i 3D-vyn (rör bara musen + kant-sväng för fri 360°).
      // 3. När musstyrning är aktiv: Vänsterklick = Avfyra, Högerklick (håll inne) = Varningsbåge (ARC), Scroll = Byt kammare, Esc = Släpp mus.
      viewport.addEventListener('contextmenu', (e) => {
        if (this.desktopFreeWalk || isDesktopCapable()) e.preventDefault();
      });

      viewport.addEventListener('mousedown', (e) => {
        if (isLauncherOpen()) return;
        if (e.target && e.target.closest && e.target.closest('button, a, .modal-overlay')) return;

        // På dator: klick i 3D-vyn aktiverar Quake FPS-läget automatiskt
        if (!this.desktopFreeWalk) {
          if (!isDesktopCapable() || e.button !== 0) return;
          this.toggleDesktopFreeWalk(true);
        }

        const isLocked = document.pointerLockElement === viewport;
        const isQuakeAimActive = isLocked || this._freeCamMouseLook;

        if (isQuakeAimActive) {
          e.preventDefault();
          if (e.button === 0) {
            this.audio.init();
            this.fsm.setTriggerHeld(true);
            this.handleTrigger();
          } else if (e.button === 2) {
            this.audio.init();
            if (this.fsm.hasBattery && !this.fsm.isSafe) {
              this._freeCamArcKeyHeld = true;
              this.fsm.startArcHold();
            } else {
              this.showHudToast('🔒 Osäkra vapnet för varningsbåge (ARC)', '#f1c40f');
            }
          }
          return;
        }

        if (e.button === 2) {
          e.preventDefault();
          this.audio.init();
          if (this.fsm.hasBattery && !this.fsm.isSafe) {
            this._freeCamArcKeyHeld = true;
            this.fsm.startArcHold();
          } else {
            this.showHudToast('🔒 Osäkra vapnet för varningsbåge (ARC)', '#f1c40f');
          }
          return;
        }

        if (e.button !== 0) return;
        e.preventDefault();
        this._freeCamDragging = true;
        this._freeCamLastX = e.clientX;
        this._freeCamLastY = e.clientY;
        this._freeCamHasLast = true;
        document.body.classList.add('freecam-dragging');

        // Begär äkta Pointer Lock (Quake FPS); fall tillbaka sömlöst till Quake Mouse-Look om iframe blockerar Pointer Lock
        const enableFallbackLook = () => {
          if (this.desktopFreeWalk && document.pointerLockElement !== viewport) {
            setMouseLookActive(true);
            this._freeCamLastX = e.clientX;
            this._freeCamLastY = e.clientY;
            this._freeCamHasLast = true;
          }
        };

        if (typeof viewport.requestPointerLock === 'function') {
          try {
            const p = viewport.requestPointerLock();
            if (p && typeof p.catch === 'function') {
              p.catch(() => enableFallbackLook());
            }
            setTimeout(() => {
              if (this.desktopFreeWalk && document.pointerLockElement !== viewport && !this._freeCamMouseLook) {
                enableFallbackLook();
              }
            }, 120);
          } catch (_) {
            enableFallbackLook();
          }
        } else {
          enableFallbackLook();
        }
      });

      viewport.addEventListener('mouseleave', () => {
        this._freeCamEdgeTurn = 0;
        this._freeCamHasLast = false;
      });

      // Klick utanför 3D-vyn (t.ex. på TASER-knapparna) pausar Quake Mouse-Look så UI-knappar alltid funkar fritt
      document.addEventListener('mousedown', (e) => {
        if (!this._freeCamMouseLook) return;
        if (e.target && viewport.contains(e.target)) return;
        setMouseLookActive(false, true);
      });

      const endFreeCamMouse = (e) => {
        if (this._freeCamDragging) {
          this._freeCamDragging = false;
          document.body.classList.remove('freecam-dragging');
        }
        if (this.desktopFreeWalk) {
          if (e && e.button === 0) this.fsm.setTriggerHeld(false);
          if (e && e.button === 2 && this._freeCamArcKeyHeld) {
            this._freeCamArcKeyHeld = false;
            this.fsm.stopArcHold();
          }
        }
      };
      window.addEventListener('mouseup', endFreeCamMouse);

      // Lyssna på document mousemove: fungerar med Pointer Lock, Quake Mouse-Look (iframe-säker) OCH dra-med-mus
      document.addEventListener('mousemove', (e) => {
        if (!this.desktopFreeWalk) return;
        const isLocked = document.pointerLockElement === viewport;

        if (isLocked) {
          const dx = e.movementX || 0;
          const dy = e.movementY || 0;
          if (Math.abs(dx) > 300 || Math.abs(dy) > 300) return;
          const sensitivity = 0.0024;
          this._freeCamYaw -= dx * sensitivity;
          this._freeCamPitch = Math.max(-0.75, Math.min(0.75, this._freeCamPitch - dy * sensitivity));
          this._freeCamEdgeTurn = 0;
          return;
        }

        if (!this._freeCamMouseLook && !this._freeCamDragging) return;

        const rect = viewport.getBoundingClientRect();
        const insideViewport =
          e.clientX >= rect.left && e.clientX <= rect.right &&
          e.clientY >= rect.top && e.clientY <= rect.bottom;

        if (this._freeCamMouseLook && !this._freeCamDragging && !insideViewport) {
          this._freeCamEdgeTurn = 0;
          this._freeCamHasLast = false;
          return;
        }

        if (!this._freeCamHasLast) {
          this._freeCamLastX = e.clientX;
          this._freeCamLastY = e.clientY;
          this._freeCamHasLast = true;
          return;
        }

        const dx = (e.clientX - this._freeCamLastX);
        const dy = (e.clientY - this._freeCamLastY);
        this._freeCamLastX = e.clientX;
        this._freeCamLastY = e.clientY;

        const sensitivity = this._freeCamMouseLook ? 0.0048 : 0.0055;
        this._freeCamYaw -= dx * sensitivity;
        this._freeCamPitch = Math.max(-0.75, Math.min(0.75, this._freeCamPitch - dy * sensitivity));

        // Mjuk 360° kant-sväng när musen når yttersta 14 % vänster/höger i 3D-vyn (iframe utan Pointer Lock)
        if (this._freeCamMouseLook && rect.width > 40) {
          const relX = (e.clientX - rect.left) / rect.width;
          const edgeZone = 0.14;
          if (relX < edgeZone) {
            this._freeCamEdgeTurn = -((edgeZone - relX) / edgeZone);
          } else if (relX > 1 - edgeZone) {
            this._freeCamEdgeTurn = (relX - (1 - edgeZone)) / edgeZone;
          } else {
            this._freeCamEdgeTurn = 0;
          }
        } else {
          this._freeCamEdgeTurn = 0;
        }
      });

      document.addEventListener('pointerlockchange', () => {
        const isLocked = document.pointerLockElement === viewport;
        document.body.classList.toggle('freecam-locked', isLocked);
        if (isLocked) {
          this._freeCamDragging = false;
          this._freeCamMouseLook = false;
          this._freeCamEdgeTurn = 0;
          document.body.classList.remove('freecam-dragging', 'freecam-mouselook');
          this.showHudToast('🎯 Mus låst (Quake FPS) — Vänsterklick skjuter, Esc släpper musen', '#2ecc71', 2000);
        }
      });

      document.addEventListener('pointerlockerror', () => {
        if (this.desktopFreeWalk && !this._freeCamMouseLook) {
          setMouseLookActive(true);
        }
      });

      // Scrollhjul i datorläge: Shift+Scroll justerar vapenvinkel (±5°), vanlig Scroll växlar kammare i FPS eller går fram/bak
      viewport.addEventListener('wheel', (e) => {
        if (e.shiftKey && isDesktopCapable()) {
          e.preventDefault();
          const step = e.deltaY < 0 ? 5 : -5;
          this.setWeaponTilt((this.tilt || 0) + step, { allowTiltSelect: true, silent: true });
          return;
        }
        if (!this.desktopFreeWalk || !this.scene || !this.scene.camera) return;
        e.preventDefault();
        if (document.pointerLockElement === viewport || this._freeCamMouseLook) {
          this.toggleCartridge();
          return;
        }
        const dir = e.deltaY < 0 ? 1 : -1;
        const step = 0.25 * dir;
        const sinY = Math.sin(this._freeCamYaw);
        const cosY = Math.cos(this._freeCamYaw);
        this.scene.camera.position.x += -sinY * step;
        this.scene.camera.position.z += -cosY * step;
      }, { passive: false });
    }

    const isTextInputFocused = () => {
      const ae = document.activeElement;
      if (!ae) return false;
      const tag = (ae.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable;
    };

    const isAnyModalOpen = () => {
      return Array.from(document.querySelectorAll('.modal-overlay')).some(
        (m) => m.style.display === 'flex' || m.classList.contains('open')
      );
    };

    // Capture-fas garanterar att Quake WASD alltid hanteras först och aldrig kapas av andra tangentbordslyssnare
    window.addEventListener('keydown', (e) => {
      if (isLauncherOpen() || isTextInputFocused() || isAnyModalOpen()) return;
      const code = e.code;

      if (code === 'Escape') {
        if (this._freeCamMouseLook) {
          setMouseLookActive(false, true);
          this.showHudToast('🖱️ Mus frigjord — klicka i 3D-vyn för att styra igen', '#cbd5e1', 1600);
        }
        return;
      }

      if (!e.repeat && code === 'KeyV' && isDesktopCapable()) {
        e.preventDefault();
        e.stopPropagation();
        if (this.voice) this.voice.toggle();
        return;
      }
      if (!e.repeat && code === 'KeyH' && isDesktopCapable()) {
        e.preventDefault();
        e.stopPropagation();
        this.toggleConsoleCollapsed();
        return;
      }
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && code === 'KeyG' && isDesktopCapable()) {
        e.preventDefault();
        e.stopPropagation();
        this.audio.init();
        const wasActive = this.isScenarioActive;
        const wasGameOver = this.isGameOver;
        this.toggleScenario();
        if (wasGameOver) {
          this.showHudToast('♻️ Scenario återställt — tryck G igen för nytt angrepp', '#38bdf8', 2000);
        } else if (wasActive) {
          this.showHudToast('⏹️ Angrepp stoppat (G)', '#cbd5e1', 1600);
        } else {
          this.showHudToast('⚠️ Angrepp startat! (G för att stoppa)', '#f87171', 2000);
        }
        return;
      }
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && code === 'KeyR' && isDesktopCapable()) {
        e.preventDefault();
        e.stopPropagation();
        this.resetSimulator();
        this.showHudToast('♻️ Simulator återställd (R)', '#2ecc71', 1800);
        return;
      }
      if (isDesktopCapable() && (code === 'KeyQ' || code === 'KeyE' || code === 'KeyX' || code === 'KeyT')) {
        e.preventDefault();
        e.stopPropagation();
        if (code === 'KeyQ') {
          this.setWeaponTilt((this.tilt || 0) - 15, { allowTiltSelect: true });
        } else if (code === 'KeyE') {
          this.setWeaponTilt((this.tilt || 0) + 15, { allowTiltSelect: true });
        } else if (code === 'KeyX' && !e.repeat) {
          this.setWeaponTilt(0);
        } else if (code === 'KeyT' && !e.repeat) {
          this.triggerTiltSelect();
        }
        return;
      }

      const isWASD = code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD';

      // På dator: tryck direkt på W, A, S eller D för att starta Quake FPS-läget utan extra klick!
      if (isWASD && !this.desktopFreeWalk && isDesktopCapable()) {
        this.toggleDesktopFreeWalk(true);
      }

      if (!this.desktopFreeWalk) return;

      if (
        isWASD ||
        code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight' ||
        code === 'ShiftLeft' || code === 'ShiftRight'
      ) {
        this._freeWalkKeys.add(code);
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (e.repeat) return;

      if (code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        this.audio.init();
        this.fsm.setTriggerHeld(true);
        this.handleTrigger();
      } else if (code === 'KeyF') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.toggleSafety === 'function') window.toggleSafety();
      } else if (code === 'KeyC') {
        e.preventDefault();
        e.stopPropagation();
        if (!this._freeCamArcKeyHeld) {
          this._freeCamArcKeyHeld = true;
          this.audio.init();
          if (this.fsm.hasBattery && !this.fsm.isSafe) {
            this.fsm.startArcHold();
          } else {
            this.showHudToast('🔒 Osäkra vapnet för varningsbåge (ARC)', '#f1c40f');
          }
        }
      } else if (code === 'KeyV') {
        e.preventDefault();
        e.stopPropagation();
        if (this.voice) this.voice.toggle();
      }
    }, { capture: true });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      this._freeWalkKeys.delete(code);
      if (code === 'Space') {
        this.fsm.setTriggerHeld(false);
      } else if (code === 'KeyC' && this._freeCamArcKeyHeld) {
        this._freeCamArcKeyHeld = false;
        this.fsm.stopArcHold();
      }
    });

    window.addEventListener('blur', () => {
      this._freeWalkKeys.clear();
      this._freeCamDragging = false;
      this._freeCamMouseLook = false;
      this._freeCamHasLast = false;
      this._freeCamEdgeTurn = 0;
      document.body.classList.remove('freecam-dragging', 'freecam-mouselook');
      if (this._freeCamArcKeyHeld) {
        this._freeCamArcKeyHeld = false;
        this.fsm.stopArcHold();
      }
    });
  }

  resetMobileCamera() {
    const startPos = (this.scene && this.scene.taserGroup && this.scene.taserGroup.userData && this.scene.taserGroup.userData.startPos)
      ? this.scene.taserGroup.userData.startPos
      : new THREE.Vector3(0, 0, 0);
    this._mobileFreeCamPos.set(startPos.x, 1.42, startPos.z + 3.0);
    this._mobileTouchYawRad = 0;
    this._mobileTouchPitchRad = -0.02;
    this._mobileGyroYawRad = 0;
    this._mobileGyroPitchRad = 0;
    this._mobileGyroYawTarget = 0;
    this._mobileGyroPitchTarget = 0;
    this._mobileMoveInput.x = 0;
    this._mobileMoveInput.y = 0;
    this._mobileMoveInput.active = false;
    this._mobileMoveInput.pointerId = null;

    if (typeof document !== 'undefined') {
      const joystick = document.getElementById('mobile-move-joystick');
      const knob = document.getElementById('mobile-move-knob');
      if (joystick) joystick.classList.remove('active');
      if (knob) knob.style.transform = 'translate(0px, 0px)';
    }

    if (this.scene && this.scene.camera && !this.desktopFreeWalk && !(this.scene.renderer && this.scene.renderer.xr && this.scene.renderer.xr.isPresenting)) {
      this.scene.camera.position.copy(this._mobileFreeCamPos);
      this.scene.camera.rotation.order = 'YXZ';
      this.scene.camera.rotation.set(this._mobileTouchPitchRad, this._mobileTouchYawRad, 0);
    }
    this.aimX = 50;
    this.aimY = 50;
    this.currentDistance = 3.0;
  }

  initMobileFreeWalk() {
    if (typeof document === 'undefined') return;
    const joystick = document.getElementById('mobile-move-joystick');
    const knob = document.getElementById('mobile-move-knob');
    const viewport = document.getElementById('viewport');

    const updateJoystickFromPoint = (clientX, clientY) => {
      if (!joystick) return;
      const rect = joystick.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const maxR = Math.max(20, rect.width * 0.34);
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        const s = maxR / dist;
        dx *= s;
        dy *= s;
      }
      this._mobileMoveInput.x = dx / maxR;
      this._mobileMoveInput.y = -dy / maxR;
      if (knob) {
        knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      }
    };

    const resetJoystick = (pointerId = null) => {
      if (pointerId !== null && this._mobileMoveInput.pointerId !== pointerId) return;
      this._mobileMoveInput.x = 0;
      this._mobileMoveInput.y = 0;
      this._mobileMoveInput.active = false;
      this._mobileMoveInput.pointerId = null;
      if (joystick) joystick.classList.remove('active');
      if (knob) knob.style.transform = 'translate(0px, 0px)';
    };

    if (joystick) {
      joystick.addEventListener('pointerdown', (e) => {
        if (this.desktopFreeWalk || (this.xr && this.xr.xrSession)) return;
        e.preventDefault();
        e.stopPropagation();
        this._mobileMoveInput.active = true;
        this._mobileMoveInput.pointerId = e.pointerId;
        joystick.classList.add('active');
        try { joystick.setPointerCapture(e.pointerId); } catch (_) {}
        updateJoystickFromPoint(e.clientX, e.clientY);
      });

      joystick.addEventListener('pointermove', (e) => {
        if (!this._mobileMoveInput.active || e.pointerId !== this._mobileMoveInput.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        updateJoystickFromPoint(e.clientX, e.clientY);
      });

      joystick.addEventListener('pointerup', (e) => {
        e.stopPropagation();
        resetJoystick(e.pointerId);
      });
      joystick.addEventListener('pointercancel', (e) => resetJoystick(e.pointerId));
      joystick.addEventListener('lostpointercapture', (e) => resetJoystick(e.pointerId));
    }

    if (viewport) {
      viewport.addEventListener('pointerdown', (e) => {
        if (this.desktopFreeWalk || (this.xr && (this.xr.placeMode || this.xr.xrSession))) return;
        if (e.pointerType === 'mouse' && document.body.classList.contains('desktop-env')) return;
        if (document.body.classList.contains('live-ar-active') || document.body.classList.contains('live-ai-active')) return;
        if (e.target && e.target.closest && e.target.closest('button, #mobile-move-joystick, #training-objective-bar, .modal-overlay')) return;
        this._mobileLookPointer.active = true;
        this._mobileLookPointer.pointerId = e.pointerId;
        this._mobileLookPointer.lastX = e.clientX;
        this._mobileLookPointer.lastY = e.clientY;
      });

      viewport.addEventListener('pointermove', (e) => {
        if (!this._mobileLookPointer.active || e.pointerId !== this._mobileLookPointer.pointerId) return;
        if (this.desktopFreeWalk || (this.xr && (this.xr.placeMode || this.xr.xrSession))) return;
        const dx = e.clientX - this._mobileLookPointer.lastX;
        const dy = e.clientY - this._mobileLookPointer.lastY;
        this._mobileLookPointer.lastX = e.clientX;
        this._mobileLookPointer.lastY = e.clientY;
        this._mobileTouchYawRad -= dx * 0.0065;
        this._mobileTouchPitchRad = Math.max(-1.15, Math.min(1.15, this._mobileTouchPitchRad - dy * 0.0055));
      });

      const endLook = (e) => {
        if (this._mobileLookPointer.active && e.pointerId === this._mobileLookPointer.pointerId) {
          this._mobileLookPointer.active = false;
          this._mobileLookPointer.pointerId = null;
        }
      };
      viewport.addEventListener('pointerup', endLook);
      viewport.addEventListener('pointercancel', endLook);
    }
  }

  updateMobileFreeWalk(delta, useMobileGyro = false) {
    if (!this.scene || !this.scene.camera) return;
    const cam = this.scene.camera;

    if (useMobileGyro) {
      const damp = Math.min(1, delta * 18);
      let yawDiff = this._mobileGyroYawTarget - this._mobileGyroYawRad;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      this._mobileGyroYawRad += yawDiff * damp;
      this._mobileGyroPitchRad += (this._mobileGyroPitchTarget - this._mobileGyroPitchRad) * damp;
    }

    const totalYaw = (useMobileGyro ? this._mobileGyroYawRad : 0) + (this._mobileTouchYawRad || 0);
    const totalPitch = Math.max(
      -1.38,
      Math.min(1.38, (useMobileGyro ? this._mobileGyroPitchRad : 0) + (this._mobileTouchPitchRad || 0))
    );

    cam.rotation.order = 'YXZ';
    cam.rotation.y = totalYaw;
    cam.rotation.x = totalPitch;
    cam.rotation.z = 0;

    const rawRight = this._mobileMoveInput.x || 0;
    const rawForward = this._mobileMoveInput.y || 0;
    const mag = Math.hypot(rawRight, rawForward);
    if (mag > 0.08) {
      const clampedMag = Math.min(1, mag);
      const normForward = rawForward / mag;
      const normRight = rawRight / mag;
      const speedPerSec = clampedMag > 0.82 ? 3.2 : 2.15 * clampedMag;
      const step = speedPerSec * delta;
      const sinY = Math.sin(totalYaw);
      const cosY = Math.cos(totalYaw);
      this._mobileFreeCamPos.x += (-sinY * normForward + cosY * normRight) * step;
      this._mobileFreeCamPos.z += (-cosY * normForward - sinY * normRight) * step;
    }

    this._mobileFreeCamPos.y = 1.42;

    const targetPos = this.scene.taserGroup ? this.scene.taserGroup.position : this.scene._v2.set(0, 0, 0);
    const dx = this._mobileFreeCamPos.x - targetPos.x;
    const dz = this._mobileFreeCamPos.z - targetPos.z;
    const dist = Math.hypot(dx, dz);
    const minRadius = (this.isScenarioActive && this.threatLevel >= 3) ? 0.55 : 0.72;
    if (dist < minRadius) {
      const nx = dist > 0.001 ? dx / dist : 0;
      const nz = dist > 0.001 ? dz / dist : 1;
      this._mobileFreeCamPos.x = targetPos.x + nx * minRadius;
      this._mobileFreeCamPos.z = targetPos.z + nz * minRadius;
    }

    const maxRadius = 9.5;
    const originDist = Math.hypot(this._mobileFreeCamPos.x, this._mobileFreeCamPos.z);
    if (originDist > maxRadius) {
      this._mobileFreeCamPos.x = (this._mobileFreeCamPos.x / originDist) * maxRadius;
      this._mobileFreeCamPos.z = (this._mobileFreeCamPos.z / originDist) * maxRadius;
    }

    cam.position.copy(this._mobileFreeCamPos);
    this.aimX = 50;
    this.aimY = 50;

    const liveDist = Math.max(0.4, Math.hypot(cam.position.x - targetPos.x, cam.position.z - targetPos.z));
    if (Math.abs(liveDist - (this.currentDistance || 3.0)) > 0.015) {
      this.currentDistance = liveDist;
      this.updateAimVisuals();
    }
  }

  resetDesktopCamera() {
    if (!this.scene || !this.scene.camera) return;
    const target = this.scene.taserGroup ? this.scene.taserGroup.position : new THREE.Vector3(0, 0, 0);
    this.scene.camera.position.set(target.x, 1.42, target.z + 3.0);
    this._freeCamYaw = 0;
    this._freeCamPitch = -0.02;
    this.scene.camera.rotation.order = 'YXZ';
    this.scene.camera.rotation.set(this._freeCamPitch, this._freeCamYaw, 0);
    this.aimX = 50;
    this.aimY = 50;
    this.currentDistance = 3.0;
    this.updateAimVisuals();
  }

  toggleDesktopFreeWalk(forceState = null) {
    const next = forceState === null ? !this.desktopFreeWalk : !!forceState;
    this.desktopFreeWalk = next;
    this._freeWalkKeys.clear();
    this._freeCamDragging = false;
    this._freeCamMouseLook = false;
    this._freeCamHasLast = false;
    this._freeCamEdgeTurn = 0;

    const btn = document.getElementById('btn-desktop-freecam');
    if (btn) {
      btn.classList.toggle('active-freecam', next);
      btn.setAttribute('aria-pressed', next ? 'true' : 'false');
      btn.textContent = next ? 'WASD + Mus: PÅ' : 'Gå runt (WASD + Mus)';
    }
    document.body.classList.toggle('desktop-freecam-active', next);
    document.body.classList.remove('freecam-dragging', 'freecam-mouselook', 'freecam-locked');

    if (next) {
      this.resetDesktopCamera();
      this.showHudToast('🎮 Quake FPS PÅ — WASD för att gå runt, klicka i 3D-vyn för mus-sikte', '#FCBE00', 2600);
      this.log("<span style='color:#FCBE00; font-weight:bold;'>🎮 QUAKE FPS-LÄGE AKTIVT:</span> Styr med W/A/S/D och klicka i 3D-vyn för mus-sikte.");
    } else {
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        try { document.exitPointerLock(); } catch (_) {}
      }
      if (this.scene && this.scene.camera) {
        this.scene.camera.position.set(0, 1.35, 3.0);
        this.scene.camera.rotation.set(0, 0, 0);
        this.scene.camera.lookAt(0, 1.35, 0);
      }
      const target = this.scene && this.scene.taserGroup ? this.scene.taserGroup.position : null;
      this.currentDistance = target ? Math.max(0.4, 3.0 - target.z) : 3.0;
      this.updateAimVisuals();
    }
    return this.desktopFreeWalk;
  }

  updateDesktopFreeWalk(delta) {
    if (!this.desktopFreeWalk || !this.scene || !this.scene.camera) return;
    const cam = this.scene.camera;

    // 0. Mjuk kontinuerlig kant-sväng (iframe-fallback utan Pointer Lock) & piltangenter vänster/höger
    if (this._freeCamMouseLook && this._freeCamEdgeTurn !== 0) {
      this._freeCamYaw -= this._freeCamEdgeTurn * 2.1 * delta;
    }
    if (this._freeWalkKeys.has('ArrowLeft')) this._freeCamYaw += 2.1 * delta;
    if (this._freeWalkKeys.has('ArrowRight')) this._freeCamYaw -= 2.1 * delta;

    // 1. Applicera mjuk FPS-kamerarotation (YXZ-ordning undviker gimbal-lutning)
    cam.rotation.order = 'YXZ';
    cam.rotation.y = this._freeCamYaw;
    cam.rotation.x = this._freeCamPitch;
    cam.rotation.z = 0;

    // 2. Beräkna klassisk Quake-rörelsevektor i horisontalplanet (W=fram, S=bak, A=strafe vänster, D=strafe höger)
    let moveForward = 0;
    let moveRight = 0;
    if (this._freeWalkKeys.has('KeyW') || this._freeWalkKeys.has('ArrowUp')) moveForward += 1;
    if (this._freeWalkKeys.has('KeyS') || this._freeWalkKeys.has('ArrowDown')) moveForward -= 1;
    if (this._freeWalkKeys.has('KeyD')) moveRight += 1;
    if (this._freeWalkKeys.has('KeyA')) moveRight -= 1;

    if (moveForward !== 0 || moveRight !== 0) {
      const len = Math.hypot(moveForward, moveRight);
      moveForward /= len;
      moveRight /= len;

      const sprint = this._freeWalkKeys.has('ShiftLeft') || this._freeWalkKeys.has('ShiftRight');
      const speed = (sprint ? 3.8 : 2.35) * delta;

      const sinY = Math.sin(this._freeCamYaw);
      const cosY = Math.cos(this._freeCamYaw);
      // Forward vector in Three.js (-sinY, 0, -cosY), Right vector (cosY, 0, -sinY)
      cam.position.x += (-sinY * moveForward + cosY * moveRight) * speed;
      cam.position.z += (-cosY * moveForward - sinY * moveRight) * speed;
    }

    // Håll naturlig ögonhöjd
    cam.position.y = 1.42;

    // 3. Kollisionsskydd mot 3D-figuren + arena-gräns (tillåter full 360°-cirkulering och test av >7.6 m maxräckvidd)
    const targetPos = this.scene.taserGroup ? this.scene.taserGroup.position : this.scene._v2.set(0, 0, 0);
    const dx = cam.position.x - targetPos.x;
    const dz = cam.position.z - targetPos.z;
    const dist = Math.hypot(dx, dz);
    const minRadius = (this.isScenarioActive && this.threatLevel >= 3) ? 0.55 : 0.72;
    if (dist < minRadius) {
      const nx = dist > 0.001 ? dx / dist : 0;
      const nz = dist > 0.001 ? dz / dist : 1;
      cam.position.x = targetPos.x + nx * minRadius;
      cam.position.z = targetPos.z + nz * minRadius;
    }
    const maxRadius = 9.5;
    const originDist = Math.hypot(cam.position.x, cam.position.z);
    if (originDist > maxRadius) {
      cam.position.x = (cam.position.x / originDist) * maxRadius;
      cam.position.z = (cam.position.z / originDist) * maxRadius;
    }

    // 4. Uppdatera avstånd, sikte (centrerat i fritt läge) och lasrar live
    const liveDist = Math.max(0.4, Math.hypot(cam.position.x - targetPos.x, cam.position.z - targetPos.z));
    this.aimX = 50;
    this.aimY = 50;
    if (Math.abs(liveDist - (this.currentDistance || 3.0)) > 0.015) {
      this.currentDistance = liveDist;
      this.updateAimVisuals();
    }
  }

  startRenderLoop() {
    const renderer = this.scene.renderer;
    const camera = this.scene.camera;

    this._renderTick = (timestamp, frame) => {
      if (this._webglContextLost || this._isBackgroundPaused) return;

      if (typeof window !== 'undefined' && typeof window.pollGamepad === 'function') {
        window.pollGamepad();
      }

      let activeCamera = camera;
      if (renderer.xr && renderer.xr.isPresenting) {
        try {
          activeCamera = renderer.xr.getCamera(camera) || camera;
        } catch (_) {
          activeCamera = camera;
        }
      }

      // Skeletal Animation update & Threat Escalation movement
      const delta = Math.min(this.scene.clock.getDelta(), 0.1);

      // Desktop Free-Walk camera update (WASD + Mouse)
      if (this.desktopFreeWalk && !(renderer.xr && renderer.xr.isPresenting)) {
        this.updateDesktopFreeWalk(delta);
      }

      const isScenarioActive = this.fsm.isScenarioActive || this.isScenarioActive;
      const currentThreat = (typeof window !== 'undefined' && typeof window.threatLevel === 'number')
        ? window.threatLevel
        : this.threatLevel;

      // Update base skeletal animation and apply Procedural Bone Manipulation (Late Update)
      try {
        this._sceneScenarioState.isScenarioActive = isScenarioActive;
        this._sceneScenarioState.threatLevel = currentThreat;
        this._sceneScenarioState.threatWeapon = this.threatWeapon;
        this.scene.update(delta, this._sceneScenarioState);
      } catch (sceneUpdateErr) {
        console.warn('[SCENE UPDATE NOTICE]', sceneUpdateErr?.message || sceneUpdateErr);
      }

      // Vänd angriparen mjukt mot spelaren under verbal eskalering (threatLevel === 2)
      if (
        isScenarioActive &&
        currentThreat === 2 &&
        !this.scene.figureFallen &&
        !this.scene.isTased &&
        !this.isTased &&
        !this.isGameOver &&
        this.scene.taserGroup &&
        this.scene.taserGroup.visible &&
        !(renderer.xr && renderer.xr.isPresenting)
      ) {
        const dxFace = activeCamera.position.x - this.scene.taserGroup.position.x;
        const dzFace = activeCamera.position.z - this.scene.taserGroup.position.z;
        if (dxFace * dxFace + dzFace * dzFace > 0.01) {
          const desiredYaw = Math.atan2(dxFace, dzFace);
          let diff = desiredYaw - this.scene.taserGroup.rotation.y;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          this.scene.taserGroup.rotation.y += diff * Math.min(1, delta * 7.0);
        }
      }

      if (isScenarioActive && currentThreat >= 3 && !this.scene.figureFallen && !this.scene.isTased && !this.isTased && !this.isGameOver && this.scene.taserGroup && this.scene.taserGroup.visible) {
        if (this.scene.actions && this.scene.actions['Walk'] && this.scene.activeAction !== this.scene.actions['Walk']) {
          this.scene.setAnimation('Walk', 0.35);
        }

        // Slumpat angreppsmönster (fungerar både i standard 3D och i WebXR!):
        // CHARGE (springer mot dig), CIRCLE (rör sig runt dig) eller STRAIGHT (går rakt fram)
        const isXRNow = !!(renderer.xr && renderer.xr.isPresenting);
        if (!isXRNow || this.xr.figureLocked) {
          const minDistance = 0.4; // tillåt avancemang förbi 0.8m fail-gränsen
          const pos = this.scene.taserGroup.position;
          const dx = activeCamera.position.x - pos.x;
          const dz = activeCamera.position.z - pos.z;
          const horizDist = Math.hypot(dx, dz);

          if (horizDist > minDistance && !this.isGameOver) {
            this._attackPatternElapsed = (this._attackPatternElapsed || 0) + delta;
            const walkWeight = (this.scene.actions && this.scene.actions['Walk'])
              ? Math.max(0.45, this.scene.actions['Walk'].getEffectiveWeight())
              : 1.0;
            const nx = dx / horizDist;
            const nz = dz / horizDist;

            let moveX = nx;
            let moveZ = nz;
            let speedMult = 1.05;
            let animScale = 1.0;

            if (this.attackMovementPattern === 'CHARGE') {
              // Springer snabbt rakt mot spelaren (anstormning)
              moveX = nx;
              moveZ = nz;
              speedMult = 2.15;
              animScale = 1.85;
            } else if (this.attackMovementPattern === 'CIRCLE') {
              // Rör sig runt spelaren (flankerar vänster/höger och krymper sakta cirkeln)
              if (this._attackPatternElapsed > 5.5) {
                this._attackPatternElapsed = 0;
                this._attackCircleDir *= -1;
              }
              const tanX = -nz * this._attackCircleDir;
              const tanZ = nx * this._attackCircleDir;
              const radialBias = horizDist > 2.0 ? 0.24 : 0.08;
              const combX = tanX + nx * radialBias;
              const combZ = tanZ + nz * radialBias;
              const combLen = Math.hypot(combX, combZ) || 1;
              moveX = combX / combLen;
              moveZ = combZ / combLen;
              speedMult = 1.55;
              animScale = 1.35;
            } else {
              // STRAIGHT: Går stadigt rakt fram längs sin riktning (vänder in om arenagräns nås)
              const startAnchor = this.scene.taserGroup.userData.startPos;
              const refX = isXRNow && startAnchor ? (pos.x - startAnchor.x) : pos.x;
              const refZ = isXRNow && startAnchor ? (pos.z - startAnchor.z) : pos.z;
              const arenaDist = Math.hypot(refX, refZ);
              if (arenaDist > (isXRNow ? 4.5 : 8.0)) {
                this._attackStraightDir.set(nx, 0, nz);
              }
              moveX = this._attackStraightDir.x;
              moveZ = this._attackStraightDir.z;
              speedMult = 1.05;
              animScale = 1.0;
            }

            if (this.scene.mixer) {
              this.scene.mixer.timeScale = animScale;
            }

            const rawStep = this.scene.walkSpeed * speedMult * walkWeight * delta;
            const step = this.attackMovementPattern === 'CHARGE'
              ? Math.min(horizDist - minDistance, rawStep)
              : rawStep;

            pos.x += moveX * step;
            pos.z += moveZ * step;

            if (!isXRNow) {
              // Håll angriparen inom träningsarenan (radie 8.8 m)
              const newOriginDist = Math.hypot(pos.x, pos.z);
              if (newOriginDist > 8.8) {
                pos.x = (pos.x / newOriginDist) * 8.8;
                pos.z = (pos.z / newOriginDist) * 8.8;
              }
            }

            // Vänd angriparen naturligt (mot spelaren vid CHARGE, längs riktningen vid CIRCLE/STRAIGHT)
            const desiredYaw = this.attackMovementPattern === 'CHARGE'
              ? Math.atan2(dx, dz)
              : Math.atan2(moveX * 0.65 + nx * 0.35, moveZ * 0.65 + nz * 0.35);
            let diff = desiredYaw - (Number.isFinite(this.scene.taserGroup.rotation.y) ? this.scene.taserGroup.rotation.y : 0);
            if (Number.isFinite(diff)) {
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              this.scene.taserGroup.rotation.y += diff * Math.min(1, delta * 7.5);
            }

            const newDist = Math.max(
              minDistance,
              Math.hypot(activeCamera.position.x - pos.x, activeCamera.position.z - pos.z)
            );
            this.currentDistance = newDist;
            if (!isXRNow) {
              this.updateAimVisuals();
            }
          }
        }
      } else if ((!isScenarioActive || currentThreat < 3) && !this.scene.figureFallen && !this.isGameOver) {
        if (this.scene.mixer && !this.scene.isTased) {
          this.scene.mixer.timeScale = 1.0;
        }
        if (this.scene.actions && this.scene.actions['Walk'] && this.scene.activeAction === this.scene.actions['Walk']) {
          this.scene.setAnimation('Idle', 0.6);
        }
      }

      // Fail state check: Attacker reaches closer than 0.8 meters during active attack and user has not completed NMI
      if (isScenarioActive && currentThreat >= 3 && !this.scene.figureFallen && !this.scene.isTased && !this.isTased && !this.isGameOver) {
        if (!(renderer.xr && renderer.xr.isPresenting)) {
          if (this.currentDistance <= 0.8) {
            this.triggerFailState();
          }
        } else if (this.xr.figureLocked && this.scene.taserGroup && this.scene.taserGroup.visible) {
          // WebXR: zero-allocation distanceToSquared check (0.8^2 = 0.64)
          const chestPos = this.scene._v1.set(
            this.scene.taserGroup.position.x,
            this.scene.taserGroup.position.y + 1.35,
            this.scene.taserGroup.position.z
          );
          if (activeCamera.position.distanceToSquared(chestPos) <= 0.64) {
            this.triggerFailState();
          }
        }
      }

      // WebXR Frame logic & dynamic scenario updates
      const isXRPresenting = !!(renderer.xr && renderer.xr.isPresenting);
      if (isXRPresenting) {
        try {
          this.xr.handleXRFrame(timestamp, frame, activeCamera);
        } catch (xrFrameErr) {
          console.warn('[WEBXR FRAME NOTICE]', xrFrameErr?.message || xrFrameErr);
        }

        if (this.xr.figureLocked && this.scene.taserGroup && this.scene.taserGroup.visible) {
          const chestPos = this.scene._v1.set(
            this.scene.taserGroup.position.x,
            this.scene.taserGroup.position.y + 1.35,
            this.scene.taserGroup.position.z
          );
          const rawDist = activeCamera.position.distanceTo(chestPos);
          if (!isNaN(rawDist) && rawDist > 0.1) {
            this.currentDistance = Math.max(0.4, rawDist);
          }
        }
      }

      const activeLifecycleMode = this.lifecycle ? this.lifecycle.currentMode : null;
      const isVRMode = (typeof window !== 'undefined' && window.appMode === 'vr') ||
        activeLifecycleMode === AppMode.VR ||
        this.isStereoVR;
      const isLiveARCam = !isXRPresenting && (
        activeLifecycleMode === AppMode.LIVE_AI ||
        !!(this.aiPose && this.aiPose.isActive) ||
        !!this.xr.useCamera
      );
      const isTransparentPassThrough = isVRMode ||
        isXRPresenting ||
        isLiveARCam ||
        activeLifecycleMode === AppMode.WEBXR_PLACING ||
        activeLifecycleMode === AppMode.WEBXR_COMBAT;

      if (this._lastTransparentPassThrough !== isTransparentPassThrough) {
        this._lastTransparentPassThrough = isTransparentPassThrough;
        if (this.scene.floorGrid) {
          this.scene.floorGrid.visible = !isTransparentPassThrough;
        }
        if (this.scene.trainingRangeGroup) {
          this.scene.trainingRangeGroup.visible = !isTransparentPassThrough;
        }
        if (isTransparentPassThrough) {
          this.scene.scene.background = null;
          this.scene.scene.fog = null;
          renderer.setClearColor(0x000000, 0);
          if (this.scene.fpsWeaponGroup) {
            this.scene.fpsWeaponGroup.visible = false;
          }
        } else {
          if (!this.scene.defaultBackground) {
            this.scene.defaultBackground = new THREE.Color(0x0b0f17);
          }
          this.scene.scene.background = this.scene.defaultBackground;
          if (this.scene.defaultFog) {
            this.scene.scene.fog = this.scene.defaultFog;
          }
          renderer.setClearColor(0x0b0f17, 1);
        }
      }

      if (!renderer.xr.isPresenting && !this.desktopFreeWalk) {
        // Desktop fixed perspective orbit OR Mobile 3D 360° Free-Walk + Gyro/Touch-Look
        if (isNaN(this.currentDistance) || this.currentDistance < 0.5) this.currentDistance = 3.0;
        if (isNaN(this.aimX)) this.aimX = 50;
        if (isNaN(this.aimY)) this.aimY = 50;

        const useMobileGyro = !!(
          this.xr &&
          this.xr.gyroEnabled &&
          this.xr.hasLiveGyroData &&
          !isVRMode &&
          !(this.xr.isPlacing || this.xr.placeMode) &&
          !isLiveARCam
        );
        const useMobileFreeWalk = !!(
          !isVRMode &&
          !(this.xr && (this.xr.isPlacing || this.xr.placeMode)) &&
          !isLiveARCam &&
          (!this._isDesktopEnv || useMobileGyro || this._mobileMoveInput.active)
        );

        if (useMobileFreeWalk) {
          this.updateMobileFreeWalk(delta, useMobileGyro);
        } else {
          const targetPos = this.scene.taserGroup
            ? this.scene._v1.copy(this.scene.taserGroup.position)
            : this.scene._v1.set(0, 0, 0);
          targetPos.y += 1.35;

          if (isScenarioActive && currentThreat >= 3) {
            const startPos = (this.scene.taserGroup && this.scene.taserGroup.userData && this.scene.taserGroup.userData.startPos)
              ? this.scene.taserGroup.userData.startPos
              : null;
            const anchorX = startPos ? startPos.x : 0;
            const anchorZ = (startPos ? startPos.z : 0) + 3.0;
            camera.position.set(anchorX, 1.38, anchorZ);
          } else {
            const camZ = targetPos.z + this.currentDistance;
            const camX = targetPos.x;
            camera.position.set(camX, targetPos.y, camZ);
          }

          const lookTarget = this.scene._v2.copy(targetPos);
          const panX = (50 - this.aimX) * 0.015 * this.currentDistance;
          const activeAimY = this.aimY;
          const panY = (activeAimY - 50) * 0.015 * this.currentDistance;

          lookTarget.y += panY;
          lookTarget.x -= panX;
          camera.lookAt(lookTarget);
        }
      }

      // Dynamic High-Voltage Warning Arc updates (syncs taserModel to activeCamera)
      this.scene.updateWarningArc(activeCamera);

      // First-Person 3D TASER 7 Viewmodel (endast i dator- och mobil-3D-läge; hoppas över helt i WebXR/AR/VR)
      if (!isTransparentPassThrough && typeof this.scene.updateFPSWeapon === 'function') {
        const isMovingDesktop = this.desktopFreeWalk && (
          this._freeWalkKeys.has('KeyW') || this._freeWalkKeys.has('KeyA') ||
          this._freeWalkKeys.has('KeyS') || this._freeWalkKeys.has('KeyD') ||
          this._freeWalkKeys.has('ArrowUp') || this._freeWalkKeys.has('ArrowDown')
        );
        const isSprintingDesktop = this.desktopFreeWalk && (
          this._freeWalkKeys.has('ShiftLeft') || this._freeWalkKeys.has('ShiftRight')
        );
        const mobileMoveMag = Math.hypot(this._mobileMoveInput.x || 0, this._mobileMoveInput.y || 0);
        const isMovingFPS = isMovingDesktop || (!this.desktopFreeWalk && mobileMoveMag > 0.12);
        const isSprintingFPS = isSprintingDesktop || (!this.desktopFreeWalk && mobileMoveMag > 0.82);
        const fpsState = this._fpsWeaponState;
        fpsState.visible = !(this.xr && (this.xr.isPlacing || this.xr.placeMode));
        fpsState.hasBattery = !!this.fsm.hasBattery;
        fpsState.isSafe = !!this.fsm.isSafe;
        fpsState.isFunk = !!(this.fsm.functionCheckMode || this.fsm.isFunkLocked);
        fpsState.stealth = !!this.fsm.stealthMode;
        fpsState.ledEnabled = !!this.fsm.ledEnabled;
        fpsState.ch1 = this.fsm.chamber1;
        fpsState.ch2 = this.fsm.chamber2;
        fpsState.activeCh = this.fsm.activeChamber;
        fpsState.battBars = typeof this.fsm.getBatteryBars === 'function' ? this.fsm.getBatteryBars() : 5;
        fpsState.cycleCount = this.fsm.cycleTimer ? this.fsm.cycleCount : 0;
        fpsState.cycleTag = this._activeCycleTag || '';
        fpsState.cycleExtended = !!this._activeCycleExtended;
        fpsState.syncing = !!this.fsm.batterySyncing;
        fpsState.firmwareVersion = this.fsm.firmwareVersion || '';
        fpsState.loadout = this.fsm.cartridgeLoadout || 'standard';
        fpsState.tiltDeg = this.getEffectiveTiltDeg();
        fpsState.isMoving = isMovingFPS;
        fpsState.isSprinting = isSprintingFPS;
        this.scene.updateFPSWeapon(delta, fpsState);
      }

      // Dynamic First-Person TASER 7 3D Weapon Pose, Convergence & Tilt update (endast aktiv i VR-läget)
      if (isVRMode && typeof window !== 'undefined' && typeof window.updateWeaponPose === 'function') {
        window.updateWeaponPose(this);
      }

      // Dynamic Copper Wire updates anchored to muzzlePoint & probe world positions with gravity/sway physics
      this.scene.updateWireDynamics(activeCamera, delta);

      // 4. Dynamisk Raycasting för två laserpunkter (grön + röd) utan strålar genom luften
      const isHandDetected = (typeof window !== 'undefined') ? !!window.handDetected : false;
      const currentCartridge = (typeof window !== 'undefined' && typeof window.activeCartridge === 'number')
        ? window.activeCartridge
        : ((this.fsm.chamber1 === 'loaded' || this.fsm.chamber2 === 'loaded') ? (this.fsm.activeChamber === 2 ? 2 : 1) : 0);
      const weaponVisible = (typeof window !== 'undefined' && window.weaponGroup)
        ? !!window.weaponGroup.visible
        : ((typeof window !== 'undefined' && window.weaponMesh) ? !!window.weaponMesh.visible : false);
      if (typeof window !== 'undefined' && window.state) {
        window.state.isSafe = !!this.fsm.isSafe;
      }
      const isSafeState = (typeof window !== 'undefined' && window.state && typeof window.state.isSafe === 'boolean')
        ? window.state.isSafe
        : !!this.fsm.isSafe;

      const isLiveARLoop = isLiveARCam;
      const currentAppMode = (typeof window !== 'undefined' && window.appMode)
        ? window.appMode
        : (isVRMode ? 'vr' : 'mobile');
      const armedVisible = !isSafeState && this.fsm.hasBattery && !this.fsm.stealthMode;
      const flashlightOn = armedVisible && this.fsm.ledEnabled;
      const lasersOn = isLiveARLoop
        ? armedVisible
        : (armedVisible && currentCartridge > 0 && (currentAppMode === 'mobile' || (isHandDetected && weaponVisible)));

      // Rita 2D-lasrar/ficklampa/trådar på #hud-canvas ENDAST i Live-AR (nollar en gång vid avslut, 0 overhead i WebXR!)
      if (isLiveARLoop || this._hudCanvasHasContent) {
        this.drawHudCanvas(flashlightOn, lasersOn);
      }

      const aimNDC = this.scene._v3.set(0, 0, 0);
      let customNdcBottom = null;
      if (!isVRMode && !isXRPresenting && lasersOn) {
        const vH = this._vpHeight || 320;
        const vW = this._vpWidth || 320;
        const activeChAngle = typeof this.fsm.getChamberAngle === 'function' ? this.fsm.getChamberAngle(currentCartridge) : null;
        const camFov = (activeCamera && activeCamera.fov) ? activeCamera.fov : 50;
        const ballCoords = this.ballistics.calculateNdcCoordinates(
          this.currentDistance || 3.0,
          currentCartridge,
          vH,
          this.getEffectiveTiltDeg(),
          vW,
          activeChAngle,
          camFov
        );
        customNdcBottom = ballCoords.ndc2;
      }

      const isPlacingNow = !!(this.xr && (this.xr.isPlacing || this.xr.placeMode));
      const shouldShow3DLasers = lasersOn && !isLiveARLoop && !isPlacingNow;

      let laserHit = null;
      try {
        laserHit = this.scene.updateDynamicLaserRaycast(
          activeCamera,
          aimNDC,
          currentCartridge,
          this._boundCalcSpread,
          shouldShow3DLasers,
          this.currentDistance || 3.0,
          customNdcBottom
        );
      } catch (laserErr) {
        console.warn('[LASER RAYCAST NOTICE]', laserErr?.message || laserErr);
      }

      if (isXRPresenting) {
        // Förfina avståndet med exakt laser-raycast ENDAST när lasern träffar själva figuren (inte när man siktar i golvet bredvid)
        if (laserHit && laserHit.hit && laserHit.isDummyHit && !isNaN(laserHit.distance) && laserHit.distance > 0.1) {
          this.currentDistance = Math.max(0.4, laserHit.distance);
        }
        const nowHudMs = typeof timestamp === 'number' ? timestamp : performance.now();
        const shownDelta = this._lastDisplayedXrDist === null
          ? Infinity
          : Math.abs((this.currentDistance || 3.0) - this._lastDisplayedXrDist);
        if (shownDelta >= 0.04 && (nowHudMs - (this._lastXrHudUpdateMs || 0) >= 100)) {
          this._lastXrHudUpdateMs = nowHudMs;
          this._lastDisplayedXrDist = this.currentDistance;
          this.updateAimVisuals();
        }
      }

      // Render the scene (Stereoscopic Side-by-Side 3D or Standard / WebXR)
      try {
        if (this.isStereoVR && !renderer.xr.isPresenting && this.stereoEffect) {
          this.renderStereo(this.scene.scene, activeCamera);
        } else {
          renderer.render(this.scene.scene, activeCamera);
        }
      } catch (renderErr) {
        console.warn('[RENDER NOTICE]', renderErr?.message || renderErr);
      }
    };

    this.bindRenderLoop(false);
  }

  renderStereo(scene, camera) {
    if (!this.stereoEffect || !this.scene || !this.scene.renderer || !camera) return;
    const width = this.scene.container?.clientWidth || window.innerWidth || 1;
    const height = this.scene.container?.clientHeight || window.innerHeight || 1;
    const prevAspect = camera.aspect;

    camera.fov = 80;
    camera.aspect = (width / 2) / height;
    camera.updateProjectionMatrix();

    this.stereoEffect.render(scene, camera);

    camera.fov = 45;
    camera.aspect = prevAspect || (width / height);
    camera.updateProjectionMatrix();
  }

  enableStereoVR() {
    if (!this.scene || !this.scene.renderer) return;
    if (!this.stereoEffect) {
      this.stereoEffect = new StereoEffect(this.scene.renderer);
      this.stereoEffect.setEyeSeparation(0.064);
    }
    this.isStereoVR = true;
    this.scene.onResize();
    const w = this.scene.container?.clientWidth || window.innerWidth;
    const h = this.scene.container?.clientHeight || window.innerHeight;
    if (w > 0 && h > 0) {
      this.stereoEffect.setSize(w, h);
    }
  }

  disableStereoVR() {
    this.isStereoVR = false;
    if (this.scene && this.scene.camera) {
      this.scene.camera.fov = 45;
      this.scene.camera.updateProjectionMatrix();
    }
    if (this.scene && this.scene.renderer) {
      this.scene.renderer.setScissorTest(false);
      this.scene.onResize();
    }
  }

  startWarningArcHaptics() {
    this.stopWarningArcHaptics();
    if (typeof navigator === 'undefined' || !navigator.vibrate) return;

    // Real TASER 7 discharges at 19-22 pulses/sec
    // Fast rhythmic pulse pattern: 20ms buzz, 30ms gap
    const pulsePattern = [20, 30, 20, 30, 20, 30, 20, 30, 20];
    try { navigator.vibrate(pulsePattern); } catch (_) {}

    this.warningHapticInterval = setInterval(() => {
      if (this.scene && this.scene.warningArcActive && navigator.vibrate) {
        try { navigator.vibrate(pulsePattern); } catch (_) {}
      } else {
        this.stopWarningArcHaptics();
      }
    }, 250);
  }

  stopWarningArcHaptics() {
    if (this.warningHapticInterval) {
      clearInterval(this.warningHapticInterval);
      this.warningHapticInterval = null;
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(0); } catch (_) {}
    }
  }
}

// Auto-bootstrap on DOMContentLoaded
window.addEventListener('DOMContentLoaded', () => {
  new TaserApp();
});
