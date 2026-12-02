      import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.3.0/firebase-app.js';
      import { getFirestore, doc, setDoc, onSnapshot, updateDoc } from 'https://www.gstatic.com/firebasejs/13.3.0/firebase-firestore.js';

      const firebaseConfig = {
        apiKey: "AIzaSyAPFH0oFUQmRv-7Aniyk3Mis9M5uWC6vqg",
        authDomain: "taser-2d020.firebaseapp.com",
        projectId: "taser-2d020",
        storageBucket: "taser-2d020.firebasestorage.app",
        messagingSenderId: "282411053779",
        appId: "1:282411053779:web:2614029af3a43caf67da26",
        measurementId: "G-S8Z8SDRRR8"
      };

      const firebaseApp = initializeApp(firebaseConfig);
      const db = getFirestore(firebaseApp);

      // Exponera hjälpare till js/app.js för Live AR-skyttens sessionshantering
      window.taserFirebase = {
        db,
        async createSession(roomCode) {
          const code = String(roomCode || '').trim();
          if (!code) return false;
          try {
            await setDoc(doc(db, 'sessions', code), {
              createdAt: Date.now(),
              hitTimestamp: 0
            });
            return true;
          } catch (err) {
            console.warn('[FIREBASE] Kunde inte skapa session:', err);
            return false;
          }
        },
        async reportLiveHit(roomCode) {
          const code = String(roomCode || '').trim();
          if (!code) return false;
          const payload = {
            hitTimestamp: Date.now(),
            status: 'HIT'
          };
          try {
            await updateDoc(doc(db, 'sessions', code), payload);
            return true;
          } catch (err) {
            try {
              await setDoc(doc(db, 'sessions', code), { createdAt: Date.now(), ...payload }, { merge: true });
              return true;
            } catch (err2) {
              console.warn('[FIREBASE] Kunde inte skicka träff:', err2);
              return false;
            }
          }
        }
      };

      // Markör-läge (Målperson) logik
      (function initMarkerMode() {
        const mainMenu = document.getElementById('mode-launcher-overlay');
        const btnOpenMarker = document.getElementById('menu-btn-marker');
        const markerOverlay = document.getElementById('marker-overlay');
        const setupView = document.getElementById('marker-setup-view');
        const readyView = document.getElementById('marker-ready-view');
        const codeInput = document.getElementById('marker-code-input');
        const errorMsg = document.getElementById('marker-error-msg');
        const btnConnect = document.getElementById('btn-marker-connect');
        const btnBackMenu = document.getElementById('btn-marker-back-menu');
        const btnLeave = document.getElementById('btn-marker-leave');
        const activeCodeEl = document.getElementById('marker-active-code');
        const statusTextEl = document.getElementById('marker-status-text');
        const subStatusEl = document.getElementById('marker-substatus');

        let unsubscribeSession = null;
        let wakeLockSentinel = null;
        let markerAudioCtx = null;
        let silentKeepAliveAudio = null;
        let hitResetTimer = null;
        let markerPulseInterval = null;
        let markerBuzzOsc = null;
        let markerBuzzGain = null;
        let isMarkerConnected = false;

        function unlockMarkerAudioAndHaptics() {
          try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
              if (!markerAudioCtx) {
                markerAudioCtx = new AudioCtx();
              }
              if (markerAudioCtx.state === 'suspended') {
                markerAudioCtx.resume().catch(() => {});
              }
              // Tyst 1-sample-puls så webbläsaren låser upp ljud vid användarklicket
              const buf = markerAudioCtx.createBuffer(1, 1, markerAudioCtx.sampleRate);
              const src = markerAudioCtx.createBufferSource();
              src.buffer = buf;
              src.connect(markerAudioCtx.destination);
              src.start(0);
            }
          } catch (_) {}

          try {
            if (!silentKeepAliveAudio) {
              const silentWav = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
              silentKeepAliveAudio = new Audio(silentWav);
              silentKeepAliveAudio.loop = true;
              silentKeepAliveAudio.volume = 0.01;
            }
            silentKeepAliveAudio.play().catch(() => {});
          } catch (_) {}

          try {
            if (navigator.vibrate) {
              navigator.vibrate(20);
            }
          } catch (_) {}
        }

        function stopMarkerTaserAudio() {
          if (markerPulseInterval) {
            clearInterval(markerPulseInterval);
            markerPulseInterval = null;
          }
          if (markerBuzzOsc && markerBuzzGain && markerAudioCtx) {
            try {
              markerBuzzGain.gain.setTargetAtTime(0.0001, markerAudioCtx.currentTime, 0.02);
              markerBuzzOsc.stop(markerAudioCtx.currentTime + 0.05);
            } catch (_) {}
          }
          markerBuzzOsc = null;
          markerBuzzGain = null;
        }

        function playMarkerTaserSound5Seconds() {
          stopMarkerTaserAudio();
          try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!markerAudioCtx && AudioCtx) {
              markerAudioCtx = new AudioCtx();
            }
            if (!markerAudioCtx) return;
            if (markerAudioCtx.state === 'suspended') {
              markerAudioCtx.resume().catch(() => {});
            }

            const ctx = markerAudioCtx;
            const now = ctx.currentTime;

            // Bas-brum (sågstand 60 Hz för Taser-transformator)
            markerBuzzOsc = ctx.createOscillator();
            markerBuzzGain = ctx.createGain();
            markerBuzzOsc.type = 'sawtooth';
            markerBuzzOsc.frequency.setValueAtTime(62, now);
            markerBuzzGain.gain.setValueAtTime(0.45, now);
            markerBuzzOsc.connect(markerBuzzGain);
            markerBuzzGain.connect(ctx.destination);
            markerBuzzOsc.start(now);

            // Förgenerera kort smatter-brusbuffert för tydliga elektriska pulser (~20 Hz)
            const burstLen = Math.max(1, Math.floor(ctx.sampleRate * 0.032));
            const noiseBuffer = ctx.createBuffer(1, burstLen, ctx.sampleRate);
            const chData = noiseBuffer.getChannelData(0);
            for (let i = 0; i < burstLen; i++) {
              chData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (burstLen * 0.3));
            }

            const firePulse = () => {
              if (!markerAudioCtx || markerAudioCtx.state === 'closed') return;
              try {
                const t = markerAudioCtx.currentTime;

                // Smattrande högspänningsgnista via noise + bandpass
                const noiseSrc = markerAudioCtx.createBufferSource();
                noiseSrc.buffer = noiseBuffer;
                const bp = markerAudioCtx.createBiquadFilter();
                bp.type = 'bandpass';
                bp.frequency.setValueAtTime(2400 + Math.random() * 1400, t);
                bp.Q.setValueAtTime(2.2, t);
                const ng = markerAudioCtx.createGain();
                ng.gain.setValueAtTime(0.95, t);
                ng.gain.exponentialRampToValueAtTime(0.01, t + 0.03);
                noiseSrc.connect(bp);
                bp.connect(ng);
                ng.connect(markerAudioCtx.destination);
                noiseSrc.start(t);
                noiseSrc.stop(t + 0.032);

                // Tydlig oscillator-knäpp (square) som hörs klart även ur ficka
                const clickOsc = markerAudioCtx.createOscillator();
                const clickGain = markerAudioCtx.createGain();
                clickOsc.type = 'square';
                clickOsc.frequency.setValueAtTime(1400 + Math.random() * 900, t);
                clickOsc.frequency.exponentialRampToValueAtTime(180, t + 0.025);
                clickGain.gain.setValueAtTime(0.55, t);
                clickGain.gain.exponentialRampToValueAtTime(0.005, t + 0.026);
                clickOsc.connect(clickGain);
                clickGain.connect(markerAudioCtx.destination);
                clickOsc.start(t);
                clickOsc.stop(t + 0.028);

                if (markerBuzzOsc && markerBuzzGain) {
                  markerBuzzOsc.frequency.setValueAtTime(55 + Math.random() * 55, t);
                  markerBuzzGain.gain.setValueAtTime(0.35 + Math.random() * 0.25, t);
                }
              } catch (_) {}
            };

            firePulse();
            markerPulseInterval = setInterval(firePulse, 50);

            setTimeout(() => {
              stopMarkerTaserAudio();
            }, 5000);
          } catch (err) {
            console.warn('[MARKÖR LJUD] Kunde inte spela upp Taser-ljud:', err);
          }
        }

        function triggerMarkerHitEffect() {
          if (hitResetTimer) {
            clearTimeout(hitResetTimer);
            hitResetTimer = null;
          }

          // 1. Vibration i 5 sekunder
          if (navigator.vibrate) {
            try {
              navigator.vibrate([5000]);
            } catch (_) {}
          }

          // 2. Elektriskt Taser-ljud (smattrande pulser) i 5 sekunder
          playMarkerTaserSound5Seconds();

          // 3. Röd blinkande skärm + stor text
          if (markerOverlay) markerOverlay.classList.add('marker-hit-active');
          if (statusTextEl) statusTextEl.textContent = '⚡ TRÄFFAD (KMI)!';
          if (subStatusEl) subStatusEl.textContent = '5 sekunders NMI-cykel aktiv — vibration och ljudeffekt körs!';

          hitResetTimer = setTimeout(() => {
            if (markerOverlay) markerOverlay.classList.remove('marker-hit-active');
            if (isMarkerConnected) {
              if (statusTextEl) statusTextEl.textContent = '🟢 REDO - LÄGG TELEFONEN I FICKAN';
              if (subStatusEl) subStatusEl.textContent = 'Väntar på nästa träffsignal från skytten...';
            }
          }, 5000);
        }

        async function requestScreenWakeLock() {
          if (!('wakeLock' in navigator) || typeof navigator.wakeLock.request !== 'function') {
            return false;
          }
          try {
            wakeLockSentinel = await navigator.wakeLock.request('screen');
            wakeLockSentinel.addEventListener('release', () => {
              wakeLockSentinel = null;
            });
            return true;
          } catch (err) {
            console.warn('[WAKE LOCK] Kunde inte aktivera wakeLock:', err);
            return false;
          }
        }

        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && isMarkerConnected && !wakeLockSentinel) {
            requestScreenWakeLock();
          }
        });

        function cleanupMarkerMode() {
          isMarkerConnected = false;
          if (unsubscribeSession) {
            try { unsubscribeSession(); } catch (_) {}
            unsubscribeSession = null;
          }
          if (hitResetTimer) {
            clearTimeout(hitResetTimer);
            hitResetTimer = null;
          }
          stopMarkerTaserAudio();
          if (navigator.vibrate) {
            try { navigator.vibrate(0); } catch (_) {}
          }
          if (silentKeepAliveAudio) {
            try { silentKeepAliveAudio.pause(); } catch (_) {}
          }
          if (wakeLockSentinel) {
            try { wakeLockSentinel.release(); } catch (_) {}
            wakeLockSentinel = null;
          }
          if (markerOverlay) markerOverlay.classList.remove('marker-hit-active');
          if (setupView) setupView.style.display = 'block';
          if (readyView) readyView.style.display = 'none';
          if (errorMsg) errorMsg.style.display = 'none';
        }

        if (codeInput) {
          codeInput.addEventListener('input', () => {
            codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 4);
            if (errorMsg) errorMsg.style.display = 'none';
          });
        }

        function openMarkerOverlayView(immediate = false) {
          if (typeof window.__taserPersistLauncherChoice === 'function') {
            window.__taserPersistLauncherChoice('marker');
          }
          cleanupMarkerMode();
          if (typeof window.__taserHideLauncherSmooth === 'function') {
            window.__taserHideLauncherSmooth(immediate);
          } else if (mainMenu) {
            mainMenu.style.display = 'none';
          }
          if (markerOverlay) markerOverlay.style.display = 'flex';
          if (window.location.search.includes('menu=1') && window.history && window.history.replaceState) {
            try {
              window.history.replaceState(null, '', window.location.pathname);
            } catch (_) {}
          }
          if (codeInput) {
            codeInput.value = '';
            setTimeout(() => codeInput.focus(), 80);
          }
        }

        if (btnOpenMarker) {
          if (typeof window.__taserBindInstantAction === 'function') {
            window.__taserBindInstantAction(btnOpenMarker, () => openMarkerOverlayView(false));
          } else {
            btnOpenMarker.addEventListener('click', () => openMarkerOverlayView(false));
          }
        }

        if (window.__taserAutoOpenMarker) {
          openMarkerOverlayView(true);
        }

        if (btnBackMenu) {
          btnBackMenu.addEventListener('click', () => {
            cleanupMarkerMode();
            if (markerOverlay) markerOverlay.style.display = 'none';
            if (typeof window.__taserShowLauncherOverlay === 'function') {
              window.__taserShowLauncherOverlay();
            } else if (mainMenu) {
              mainMenu.style.display = 'flex';
            }
          });
        }

        if (btnLeave) {
          btnLeave.addEventListener('click', () => {
            cleanupMarkerMode();
            if (markerOverlay) markerOverlay.style.display = 'none';
            if (typeof window.__taserShowLauncherOverlay === 'function') {
              window.__taserShowLauncherOverlay();
            } else if (mainMenu) {
              mainMenu.style.display = 'flex';
            }
          });
        }

        if (btnConnect) {
          btnConnect.addEventListener('click', async () => {
            const code = codeInput ? codeInput.value.replace(/\D/g, '').trim() : '';
            if (!/^\d{4}$/.test(code)) {
              if (errorMsg) errorMsg.style.display = 'block';
              return;
            }
            if (errorMsg) errorMsg.style.display = 'none';

            // Lås upp Web Audio & vibration direkt vid användarklick
            unlockMarkerAudioAndHaptics();

            // Förhindra att skärmen slocknar i fickan
            const wakeOk = await requestScreenWakeLock();

            isMarkerConnected = true;
            if (activeCodeEl) activeCodeEl.textContent = code;
            if (setupView) setupView.style.display = 'none';
            if (readyView) readyView.style.display = 'block';
            if (statusTextEl) statusTextEl.textContent = '🟢 REDO - LÄGG TELEFONEN I FICKAN';
            if (subStatusEl) {
              subStatusEl.textContent = wakeOk
                ? 'Skärmlås (Wake Lock) & ljud aktivt. Lyssnar i realtid...'
                : 'Ljud & realtidslyssning aktivt. Väntar på träffsignal...';
            }

            if (unsubscribeSession) {
              try { unsubscribeSession(); } catch (_) {}
              unsubscribeSession = null;
            }

            const connectTime = Date.now();
            let initialSnapshotHandled = false;
            let lastHandledHitTs = 0;

            const sessionDocRef = doc(db, 'sessions', code);
            unsubscribeSession = onSnapshot(sessionDocRef, (snap) => {
              if (!isMarkerConnected) return;
              const data = snap.exists() ? snap.data() : null;
              const hitTs = data && typeof data.hitTimestamp === 'number' ? data.hitTimestamp : 0;

              if (!initialSnapshotHandled) {
                initialSnapshotHandled = true;
                if (hitTs > 0 && hitTs >= connectTime) {
                  lastHandledHitTs = hitTs;
                  triggerMarkerHitEffect();
                } else {
                  lastHandledHitTs = hitTs;
                }
                return;
              }

              if (hitTs > 0 && hitTs > lastHandledHitTs) {
                lastHandledHitTs = hitTs;
                triggerMarkerHitEffect();
              }
            }, (err) => {
              console.warn('[FIRESTORE MARKÖR] Lyssningsfel:', err);
              if (subStatusEl) {
                subStatusEl.textContent = 'Anslutningsvarning — kontrollerar nätverk...';
              }
            });
          });
        }
      })();
