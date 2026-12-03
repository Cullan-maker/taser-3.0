      let appMode = 'mobile';
      let currentMode = 'mobile';
      window.appMode = appMode;
      window.currentMode = currentMode;
      window.isFiring = false;
      window.isPlacing = false;
      window.state = window.state || { tilt: 0, isSafe: true, functionCheckMode: false, activeCartridge: 1, isFiring: false };
      if (typeof window.state.functionCheckMode !== 'boolean') window.state.functionCheckMode = false;
      if (typeof window.state.activeCartridge !== 'number') window.state.activeCartridge = 1;
      if (typeof window.state.isFiring !== 'boolean') window.state.isFiring = false;

      (function initMainMenuAndVR() {
        const LAUNCHER_MODE_KEY = 'taser7_launcher_mode_v1';
        const LAUNCHER_REMEMBER_KEY = 'taser7_launcher_remember_v1';
        const mainMenu = document.getElementById('mode-launcher-overlay');
        const btnMobile = document.getElementById('menu-btn-mobile');
        const btnVr = document.getElementById('menu-btn-vr');
        const btnBackMenu = document.getElementById('btn-back-menu');
        const btnSwitchRole = document.getElementById('btn-switch-role');
        const chkRemember = document.getElementById('launcher-remember-chk');
        const joystickStatusEl = document.getElementById('vr-joystick-status');
        const cameraContainerEl = document.getElementById('camera-container');
        const cameraFeedLeftEl = document.getElementById('camera-feed-left');
        const cameraFeedRightEl = document.getElementById('camera-feed-right');

        function persistLauncherChoice(mode) {
          try {
            if (chkRemember && chkRemember.checked) {
              localStorage.setItem(LAUNCHER_REMEMBER_KEY, '1');
              localStorage.setItem(LAUNCHER_MODE_KEY, mode);
            } else {
              localStorage.removeItem(LAUNCHER_REMEMBER_KEY);
              localStorage.removeItem(LAUNCHER_MODE_KEY);
            }
          } catch (_) {}
        }

        function hideLauncherSmooth(immediate = false) {
          if (!mainMenu) return;
          if (immediate) {
            mainMenu.classList.add('launcher-hidden');
            mainMenu.style.display = 'none';
            return;
          }
          mainMenu.classList.add('launcher-hidden');
          setTimeout(() => {
            if (mainMenu.classList.contains('launcher-hidden')) {
              mainMenu.style.display = 'none';
            }
          }, 230);
        }

        function showLauncherOverlay() {
          if (!mainMenu) return;
          mainMenu.style.display = 'flex';
          void mainMenu.offsetWidth;
          mainMenu.classList.remove('launcher-hidden');
        }

        function bindInstantAction(el, fn) {
          if (!el || typeof fn !== 'function') return;
          let lastTriggerTs = 0;
          const runOnce = (e) => {
            const now = performance.now();
            if (now - lastTriggerTs < 420) return;
            lastTriggerTs = now;
            if (e && e.type === 'pointerdown') {
              e.preventDefault();
            }
            fn(e);
          };
          el.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            runOnce(e);
          });
          el.addEventListener('click', (e) => {
            runOnce(e);
          });
        }

        if (chkRemember) {
          try {
            chkRemember.checked = localStorage.getItem(LAUNCHER_REMEMBER_KEY) === '1';
          } catch (_) {}
          chkRemember.addEventListener('change', () => {
            if (!chkRemember.checked) {
              try {
                localStorage.removeItem(LAUNCHER_REMEMBER_KEY);
                localStorage.removeItem(LAUNCHER_MODE_KEY);
              } catch (_) {}
            }
          });
        }
        window.__taserPersistLauncherChoice = persistLauncherChoice;
        window.__taserHideLauncherSmooth = hideLauncherSmooth;
        window.__taserShowLauncherOverlay = showLauncherOverlay;
        window.__taserBindInstantAction = bindInstantAction;

        let lastInputTime = 0;
        const DEBOUNCE_MS = 300;
        const prevGamepadButtons = new Array(16).fill(false);
        let hasConnectedGamepad = false;

        function attachStreamToCameraFeeds(stream) {
          if (cameraFeedLeftEl) {
            if (cameraFeedLeftEl.srcObject !== stream) cameraFeedLeftEl.srcObject = stream;
            cameraFeedLeftEl.play().catch(() => {});
          }
          if (cameraFeedRightEl) {
            if (cameraFeedRightEl.srcObject !== stream) cameraFeedRightEl.srcObject = stream;
            cameraFeedRightEl.play().catch(() => {});
          }
          // Starta handspårning ENDAST i VR-läget
          if (appMode === 'vr' && typeof window.startHandTracking === 'function' && cameraFeedLeftEl) {
            window.startHandTracking(cameraFeedLeftEl);
          }
        }

        function stopCameraPassThrough() {
          const stopStreamOnEl = (el) => {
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
            el.srcObject = null;
          };

          stopStreamOnEl(cameraFeedLeftEl);
          stopStreamOnEl(cameraFeedRightEl);

          if (window.taserApp && window.taserApp.xr) {
            if (window.taserApp.xr.videoStream && typeof window.taserApp.xr.videoStream.getTracks === 'function') {
              window.taserApp.xr.videoStream.getTracks().forEach((t) => {
                try { t.stop(); } catch (_) {}
              });
            }
            window.taserApp.xr.videoStream = null;
            window.taserApp.xr.useCamera = false;
          }

          if (cameraContainerEl) {
            cameraContainerEl.style.display = 'none';
          }
          document.documentElement.classList.remove('camera-active', 'live-ai-active', 'live-ar-active');
          document.body.classList.remove('camera-active', 'live-ai-active', 'live-ar-active');
          const mcEl = document.getElementById('main-container');
          if (mcEl) mcEl.classList.remove('live-ar-active');
          const scEl = document.querySelector('.sim-controls');
          if (scEl) scEl.classList.remove('live-ar-active');
          const liveTargetEl = document.getElementById('live-target-overlay');
          if (liveTargetEl) liveTargetEl.style.display = 'none';
        }
        window.stopCameraPassThrough = stopCameraPassThrough;

        async function startCameraPassThrough() {
          // Isolerad ENDAST till VR-läget
          if (appMode !== 'vr') return null;
          if (!cameraFeedLeftEl) return null;

          if (cameraContainerEl) {
            cameraContainerEl.style.display = 'flex';
          }
          document.documentElement.classList.add('camera-active');
          document.body.classList.add('camera-active');

          if (window.taserApp && window.taserApp.scene) {
            window.taserApp.scene.scene.background = null;
            if (window.taserApp.scene.renderer) {
              window.taserApp.scene.renderer.setClearColor(0x000000, 0);
            }
          }

          if (cameraFeedLeftEl.srcObject) {
            attachStreamToCameraFeeds(cameraFeedLeftEl.srcObject);
            return cameraFeedLeftEl.srcObject;
          }

          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            console.warn('[CAMERA] navigator.mediaDevices.getUserMedia stöds ej.');
            return null;
          }

          try {
            const stream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: 'environment' } },
              audio: false
            });
            if (appMode !== 'vr') {
              stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
              return null;
            }
            attachStreamToCameraFeeds(stream);
            return stream;
          } catch (err) {
            console.warn('[CAMERA] Bakre kamera nekad/ej tillgänglig, försöker med generell kamera:', err);
            try {
              const fallbackStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: false
              });
              if (appMode !== 'vr') {
                fallbackStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
                return null;
              }
              attachStreamToCameraFeeds(fallbackStream);
              return fallbackStream;
            } catch (err2) {
              console.warn('[CAMERA] Kunde inte starta kamera pass-through:', err2);
              return null;
            }
          }
        }
        window.startCameraPassThrough = startCameraPassThrough;

        function ensureAppArmedForInput() {
          // Endast VR-headset-läge får auto-ladda vid Bluetooth-joystick-input;
          // i mobil-/datorläge ska användaren själv sätta i batteri och kassett!
          if (appMode !== 'vr') return;
          const app = window.taserApp;
          if (!app || !app.fsm) return;
          if (!app.fsm.hasBattery) {
            app.fsm.hasBattery = true;
            app.fsm.chamber1 = 'loaded';
            app.fsm.chamber2 = 'loaded';
            app.fsm.activeChamber = 1;
            if (typeof window.resetWeaponPhase4 === 'function') {
              window.resetWeaponPhase4(app.fsm);
            }
            app.updateDisplay();
          }
          if (window.state) {
            window.state.isSafe = !!app.fsm.isSafe;
          }
        }

        function triggerFire() {
          const app = window.taserApp;
          if (!app) return;
          if (window.isFiring || app.isFiring || (app.fsm && app.fsm.isFiring)) return;
          ensureAppArmedForInput();
          if (app.audio && typeof app.audio.init === 'function') {
            app.audio.init();
          }
          app.handleTrigger();
        }
        window.triggerFire = triggerFire;

        function triggerSafetyToggle() {
          const app = window.taserApp;
          if (!app || !app.fsm) return;
          ensureAppArmedForInput();
          if (typeof window.toggleSafety === 'function') {
            window.toggleSafety();
          } else {
            app.fsm.toggleSafety();
          }
          if (window.state) {
            window.state.isSafe = !!app.fsm.isSafe;
          }
        }
        window.triggerSafetyToggle = triggerSafetyToggle;

        function triggerArc() {
          const app = window.taserApp;
          ensureAppArmedForInput();
          if (app && app.audio && typeof app.audio.init === 'function') {
            app.audio.init();
          }
          if (typeof window.pressSingleWarning === 'function') {
            const ok = window.pressSingleWarning();
            if (!ok && typeof window.pressDualWarning === 'function') {
              window.pressDualWarning();
            }
          }
        }
        window.triggerArc = triggerArc;

        function triggerCartridgeToggle() {
          const app = window.taserApp;
          ensureAppArmedForInput();
          if (app && typeof app.toggleCartridge === 'function') {
            app.toggleCartridge();
          } else if (typeof window.toggleCartridge === 'function') {
            window.toggleCartridge();
          }
        }
        window.triggerCartridgeToggle = triggerCartridgeToggle;

        function logJoystickDebug(label) {
          console.log('[JOYSTICK DEBUG]', label);
          if (joystickStatusEl) {
            joystickStatusEl.textContent = `🎮 ${label}`;
            joystickStatusEl.style.display = 'inline-flex';
          }
          const logEl = document.getElementById('log');
          if (logEl) {
            const entry = document.createElement('div');
            entry.innerHTML = `<span style="color:#00ffff; font-weight:bold;">🎮 ${label}</span>`;
            logEl.prepend(entry);
          }
        }

        function showJoystickConnectedNotice(gamepadId) {
          if (joystickStatusEl) {
            joystickStatusEl.textContent = '🎮 VR-Joystick ansluten';
            joystickStatusEl.style.display = 'inline-flex';
          }
          const logEl = document.getElementById('log');
          if (logEl) {
            const entry = document.createElement('div');
            entry.innerHTML = `<span style="color:#2ecc71; font-weight:bold;">🎮 VR-Joystick ansluten</span>${gamepadId ? ` (${gamepadId})` : ''}`;
            logEl.prepend(entry);
          }
        }

        // 4. Gamepad API Loop (Game Mode - M+B): läser av ALLA knappar buttons[0..15] + felsökningslogg
        function pollGamepad() {
          if (!hasConnectedGamepad) return;
          if (mainMenu && mainMenu.style.display !== 'none') return;
          const app = window.taserApp;
          if (!app) return;

          const gamepads = navigator.getGamepads ? navigator.getGamepads() : null;
          if (!gamepads) return;

          let gp = gamepads[0] || null;
          if (!gp) {
            for (let g = 0; g < gamepads.length; g++) {
              if (gamepads[g]) {
                gp = gamepads[g];
                break;
              }
            }
          }
          if (!gp) return;

          const now = performance.now();
          const btnCount = Math.min(gp.buttons ? gp.buttons.length : 0, 16);

          for (let i = 0; i < btnCount; i++) {
            const btn = gp.buttons[i];
            const isPressed = !!(btn && (btn.pressed || btn.value > 0.5));
            const wasPressed = prevGamepadButtons[i];

            if (isPressed && !wasPressed) {
              logJoystickDebug(`Knapp[${i}] tryckt (${gp.id || 'Gamepad'})`);

              if (now - lastInputTime >= DEBOUNCE_MS) {
                lastInputTime = now;

                // buttons[0] (Knapp A), buttons[6]/[7] (Trigger/OK) eller buttons[4]/[5] -> Avfyra
                if (i === 0 || i === 4 || i === 5 || i === 6 || i === 7) {
                  triggerFire();
                }
                // buttons[1] (Knapp B) eller buttons[8] (Back) -> Växla säkring
                else if (i === 1 || i === 8) {
                  triggerSafetyToggle();
                }
                // buttons[2] (Knapp C) eller buttons[3] (Knapp D) -> Varningsbåge
                else if (i === 2 || i === 3) {
                  triggerArc();
                }
                // buttons[9] / buttons[10] / buttons[11] (Select/Start/Stick) -> Växla kassett 1 <-> 2
                else if (i === 9 || i === 10 || i === 11) {
                  triggerCartridgeToggle();
                }
              }
            }

            prevGamepadButtons[i] = isPressed;
          }

          // Analog styrspak (axes[1] för avstånd)
          if (gp.axes && gp.axes.length >= 2) {
            const rawY = gp.axes[1] || 0;
            const axY = Math.abs(rawY) > 0.2 ? rawY : 0;

            if (axY !== 0) {
              app.currentDistance = Math.max(1.0, Math.min(7.5, (app.currentDistance || 3.0) + axY * 0.04));
              app.updateAimVisuals();
            }
          }
        }
        window.pollGamepad = pollGamepad;

        // Anslutningsstatus för Bluetooth VR-joystick
        window.addEventListener('gamepadconnected', (e) => {
          hasConnectedGamepad = true;
          console.log('[VR JOYSTICK] Ansluten:', e.gamepad.id);
          showJoystickConnectedNotice(e.gamepad.id);
        });

        window.addEventListener('gamepaddisconnected', () => {
          const stillConnected = !!(navigator.getGamepads && Array.from(navigator.getGamepads()).some(Boolean));
          hasConnectedGamepad = stillConnected;
          if (!stillConnected && joystickStatusEl) {
            joystickStatusEl.style.display = 'none';
          }
        });

        if (navigator.getGamepads) {
          const existingGp = navigator.getGamepads()[0] || Array.from(navigator.getGamepads()).find(Boolean);
          if (existingGp) {
            hasConnectedGamepad = true;
            showJoystickConnectedNotice(existingGp.id);
          }
        }

        // Universal Tangentbords- & Mediamappning för Bluetooth VR-joystick
        // Strikt isolerad till VR-läget eller fysiska mediaknappar på mobil (krockar aldrig med datorns WASD)
        window.addEventListener('keydown', (e) => {
          if (mainMenu && mainMenu.style.display !== 'none') return;
          const app = window.taserApp;
          if (!app) return;
          if (app.desktopFreeWalk) return;

          const key = e.key || '';
          const code = e.code || '';
          const keyLower = key.toLowerCase();
          const codeLower = code.toLowerCase();
          const isMediaKey =
            key === 'AudioVolumeUp' || key === 'VolumeUp' || code === 'AudioVolumeUp' || code === 'VolumeUp' ||
            key === 'AudioVolumeDown' || key === 'VolumeDown' || code === 'AudioVolumeDown' || code === 'VolumeDown' ||
            key === 'MediaPlayPause' || code === 'MediaPlayPause' ||
            key === 'MediaNextTrack' || key === 'MediaPreviousTrack' || code === 'MediaTrackNext' || code === 'MediaTrackPrevious' ||
            key === 'BrowserBack' || key === 'GoBack' || code === 'BrowserBack';

          // Utanför VR-läget: hantera ENDAST fysiska mediaknappar (aldrig A/B/C/D/Q/X/Space/Arrow på tangentbordet!)
          if (appMode !== 'vr' && !isMediaKey) return;

          const now = performance.now();

          // Knapp A / OK-trigger: a, Enter, Space eller AudioVolumeUp -> triggerFire
          if (
            keyLower === 'a' ||
            key === 'Enter' ||
            key === ' ' ||
            key === 'Spacebar' ||
            code === 'Space' ||
            key === 'AudioVolumeUp' ||
            key === 'VolumeUp' ||
            code === 'AudioVolumeUp' ||
            code === 'VolumeUp' ||
            keyLower === 'audiovolumeup' ||
            keyLower === 'volumeup'
          ) {
            e.preventDefault();
            logJoystickDebug(`Tangent[${code || key}] -> Avfyra`);
            if (now - lastInputTime >= DEBOUNCE_MS) {
              lastInputTime = now;
              triggerFire();
            }
            return;
          }

          // Knapp B / Return: b, Escape, Backspace eller BrowserBack -> Växla säkring
          if (
            keyLower === 'b' ||
            key === 'Escape' ||
            key === 'Backspace' ||
            key === 'BrowserBack' ||
            key === 'GoBack' ||
            code === 'BrowserBack' ||
            keyLower === 'browserback'
          ) {
            e.preventDefault();
            logJoystickDebug(`Tangent[${code || key}] -> Säkring`);
            if (now - lastInputTime >= DEBOUNCE_MS) {
              lastInputTime = now;
              triggerSafetyToggle();
            }
            return;
          }

          // Knapp C / D: c, d, AudioVolumeDown eller MediaPlayPause -> triggerArc
          if (
            keyLower === 'c' ||
            keyLower === 'd' ||
            key === 'AudioVolumeDown' ||
            key === 'VolumeDown' ||
            key === 'MediaPlayPause' ||
            code === 'AudioVolumeDown' ||
            code === 'VolumeDown' ||
            code === 'MediaPlayPause' ||
            keyLower === 'audiovolumedown' ||
            keyLower === 'volumedown' ||
            codeLower === 'mediaplaypause'
          ) {
            e.preventDefault();
            logJoystickDebug(`Tangent[${code || key}] -> Varningsbåge`);
            if (now - lastInputTime >= DEBOUNCE_MS) {
              lastInputTime = now;
              triggerArc();
            }
            return;
          }

          // Väljarknapp för kassett (Q, X, Tab, MediaNextTrack, MediaPreviousTrack) -> Växla Kassett 1 <-> 2
          if (
            keyLower === 'q' ||
            keyLower === 'x' ||
            key === 'Tab' ||
            key === 'MediaNextTrack' ||
            key === 'MediaPreviousTrack' ||
            code === 'MediaTrackNext' ||
            code === 'MediaTrackPrevious'
          ) {
            e.preventDefault();
            logJoystickDebug(`Tangent[${code || key}] -> Kassettbyte`);
            if (now - lastInputTime >= DEBOUNCE_MS) {
              lastInputTime = now;
              triggerCartridgeToggle();
            }
            return;
          }

          // Styrspak upp/ner: ArrowUp / ArrowDown -> Justera avståndet till målet stegvis
          if (key === 'ArrowUp') {
            e.preventDefault();
            app.currentDistance = Math.max(1.0, Number(((app.currentDistance || 3.0) - 0.2).toFixed(2)));
            app.updateAimVisuals();
            return;
          }
          if (key === 'ArrowDown') {
            e.preventDefault();
            app.currentDistance = Math.min(7.5, Number(((app.currentDistance || 3.0) + 0.2).toFixed(2)));
            app.updateAimVisuals();
            return;
          }
        }, { passive: false });

        // KORT 1: MOBIL – LIVE AI (SKYTT)
        function launchMobileMode(immediate = false) {
          persistLauncherChoice('mobile');
          appMode = 'mobile';
          currentMode = 'mobile';
          window.appMode = appMode;
          window.currentMode = currentMode;

          document.documentElement.classList.remove('vr-headset-mode', 'vr-active', 'camera-active', 'live-ai-active', 'live-ar-active', 'ar-active', 'webxr-mode', 'ar-combat-mode');
          document.body.classList.remove('vr-headset-mode', 'vr-active', 'camera-active', 'live-ai-active', 'live-ar-active', 'ar-active', 'webxr-mode', 'ar-combat-mode');
          const mcMobile = document.getElementById('main-container');
          if (mcMobile) mcMobile.classList.remove('ar-combat-mode', 'live-ar-active');
          const scMobile = document.querySelector('.sim-controls');
          if (scMobile) scMobile.classList.remove('ar-combat-mode', 'live-ar-active');

          if (typeof window.stopHandTracking === 'function') {
            window.stopHandTracking();
          }
          stopCameraPassThrough();

          if (window.taserApp) {
            if (window.taserApp.xr && window.taserApp.xr.xrSession) {
              window.taserApp.xr.endXRSession().catch(() => {});
            }
            window.taserApp.disableStereoVR();
            if (window.taserApp.scene) {
              window.taserApp.scene.disableARMode();
            }
            window.taserApp.updateProjectors();
            if (typeof window.taserApp.resetMobileCamera === 'function') {
              window.taserApp.resetMobileCamera();
            } else {
              window.taserApp._mobileGyroYawRad = 0;
              window.taserApp._mobileGyroPitchRad = 0;
              window.taserApp._mobileGyroYawTarget = 0;
              window.taserApp._mobileGyroPitchTarget = 0;
              window.taserApp._gyroContinuousRoll = 0;
            }
            if (window.taserApp.xr && typeof window.taserApp.xr.recalibrateGyro === 'function') {
              window.taserApp.xr.recalibrateGyro();
            }
            if (typeof window.taserApp.initGyro === 'function') {
              window.taserApp.initGyro(true);
            }
          }

          if (window.location.search.includes('menu=1') && window.history && window.history.replaceState) {
            try {
              window.history.replaceState(null, '', window.location.pathname);
            } catch (_) {}
          }

          hideLauncherSmooth(immediate);
          if (btnBackMenu) btnBackMenu.style.display = 'inline-flex';
          window.dispatchEvent(new Event('resize'));
        }
        if (btnMobile) {
          bindInstantAction(btnMobile, () => launchMobileMode(false));
        }

        // KORT 2: VR / AR-HEADSET (SKYTT) -> Navigerar direkt till ./vr.html
        if (btnVr) {
          bindInstantAction(btnVr, () => {
            persistLauncherChoice('vr');
            window.location.href = './vr.html';
          });
        }

        // TILLBAKAKNAPP / BYT LÄGE — Stänger av alla kameraströmmar, pausar handspårning och visar startmenyn igen
        async function returnToModeLauncher() {
            // 1. Avsluta eventuell pågående VR/XR-session och Live AI
            if (window.taserApp && window.taserApp.xr && window.taserApp.xr.xrSession) {
              try {
                await window.taserApp.xr.endXRSession();
              } catch (e) {}
            }
            if (window.taserApp && window.taserApp.aiPose) {
              try {
                window.taserApp.aiPose.stop();
              } catch (e) {}
            }

            // 2. Stäng av alla kameraströmmar (getTracks().forEach(t => t.stop())) och pausa handspårning
            if (typeof window.stopHandTracking === 'function') {
              window.stopHandTracking();
            }
            stopCameraPassThrough();

            // 3. Återställ skärmorientering och avsluta helskärmsläge om aktivt
            try {
              if (screen.orientation && screen.orientation.unlock) {
                screen.orientation.unlock();
              }
            } catch (_) {}

            if (document.fullscreenElement && document.exitFullscreen) {
              document.exitFullscreen().catch(() => {});
            }

            // 4. Återställ normal kamera, mörk 3D-scen och ursprungligt gränssnitt
            appMode = 'mobile';
            currentMode = 'mobile';
            window.appMode = appMode;
            window.currentMode = currentMode;

            document.documentElement.classList.remove('vr-headset-mode', 'vr-active', 'camera-active', 'live-ai-active', 'live-ar-active', 'ar-active', 'webxr-mode', 'ar-combat-mode', 'xr-placing', 'function-check-active');
            document.body.classList.remove('vr-headset-mode', 'vr-active', 'camera-active', 'live-ai-active', 'live-ar-active', 'ar-active', 'webxr-mode', 'ar-combat-mode', 'xr-placing', 'function-check-active');

            const mainContainer = document.getElementById('main-container');
            if (mainContainer) mainContainer.classList.remove('ar-combat-mode', 'live-ar-active');
            const simControls = document.querySelector('.sim-controls');
            if (simControls) simControls.classList.remove('ar-combat-mode', 'live-ar-active');

            const stdEl = document.getElementById('standard-controls');
            if (stdEl) stdEl.style.display = 'block';
            const btnPlaceXr = document.getElementById('btn-place-xr');
            if (btnPlaceXr) btnPlaceXr.style.display = 'none';
            const roomBadgeMenu = document.getElementById('live-ar-room-badge');
            if (roomBadgeMenu) {
              roomBadgeMenu.style.display = 'none';
              roomBadgeMenu.classList.remove('hit-sent');
            }
            if (window.taserApp) {
              window.taserApp.liveARRoomCode = null;
            }
            const hint = document.getElementById('place-hint');
            if (hint) hint.classList.remove('visible');

            window.isFiring = false;
            window.isPlacing = false;
            if (window.state) {
              window.state.functionCheckMode = false;
              window.state.isSafe = true;
              window.state.isFiring = false;
              window.state.activeCartridge = 1;
            }
            const warnBtnEl = document.getElementById('btn-warn');
            if (warnBtnEl) {
              warnBtnEl.classList.remove('active-funk');
              warnBtnEl.style.borderColor = '';
              warnBtnEl.style.boxShadow = '';
            }
            const btnWebXrReset = document.getElementById('btn-webxr');
            if (btnWebXrReset) {
              btnWebXrReset.textContent = '🌐 WebXR';
              btnWebXrReset.style.backgroundColor = '';
            }
            document.querySelectorAll('.scenario-btn').forEach((b) => {
              b.classList.remove('active-press', 'is-loading');
              if (b.dataset.origHtml) b.innerHTML = b.dataset.origHtml;
            });
            if (window.taserApp) {
              if (window.taserApp.fsm) {
                window.taserApp.fsm.functionCheckMode = false;
                window.taserApp.fsm.isFunkLocked = false;
              }
              window.taserApp.tilt = 0;
              if (window.state) window.state.tilt = 0;
              window.taserApp.isGameOver = false;
              window.taserApp.hideFailOverlay();
              if (window.taserApp.xr) {
                window.taserApp.xr.isPlacing = false;
                window.taserApp.xr.placeMode = false;
                window.taserApp.xr.figureLocked = true;
              }
              window.taserApp.disableStereoVR();
              if (window.taserApp.scene) {
                window.taserApp.scene.disableARMode();
                window.taserApp.scene.clearWiresAndDarts();
                window.taserApp.scene.resetTarget();
                window.taserApp.scene.set3DVisibility(true);
              }
              const tLabelMenu = document.getElementById('target-label');
              if (tLabelMenu) {
                tLabelMenu.textContent = 'PERSON (3D)';
                tLabelMenu.classList.remove('armed');
              }
              window.taserApp.stopScenario();
              window.taserApp.updateDisplay();
              window.taserApp.updateProjectors();
            }

            // 5. Dölj tillbakaknappen och visa startmenyn igen
            if (btnBackMenu) btnBackMenu.style.display = 'none';
            showLauncherOverlay();
            setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
        }

        if (btnBackMenu) {
          bindInstantAction(btnBackMenu, returnToModeLauncher);
        }
        if (btnSwitchRole) {
          bindInstantAction(btnSwitchRole, returnToModeLauncher);
        }

        // Kontrollera "Kom ihåg mitt val" samt URL-parametern ?menu=1
        try {
          const urlParams = new URLSearchParams(window.location.search);
          const forceMenu = urlParams.get('menu') === '1';
          const remember = localStorage.getItem(LAUNCHER_REMEMBER_KEY) === '1';
          const savedMode = localStorage.getItem(LAUNCHER_MODE_KEY);
          if (!forceMenu && remember && savedMode) {
            if (savedMode === 'vr') {
              window.location.replace('./vr.html');
            } else if (savedMode === 'mobile') {
              launchMobileMode(true);
            } else if (savedMode === 'marker') {
              window.__taserAutoOpenMarker = true;
              hideLauncherSmooth(true);
            }
          }
        } catch (_) {}
      })();
