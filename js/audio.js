/**
 * TASER 7 Audio Synthesizer & Media Session API Controller
 * Provides zero-dependency procedural 22 PPS audio synthesis:
 *  - Open-circuit / Warning Arc / Disconnect: loud, sharp, high-voltage ionization snap
 *  - Closed-circuit / Good NMI / Drive Stun: distinctly muffled, rhythmic 22 PPS body-circuit click
 *  - Mechanical safety click, dry trigger click, N2 cartridge pop, and body impact thud
 */

export const TASER7_PULSE_HZ = 22;
export const TASER7_PULSE_MS = Math.round(1000 / TASER7_PULSE_HZ); // ~45 ms (22 PPS)

export class TaserAudio {
  constructor(fsm) {
    this.fsm = fsm;
    this.audioCtx = null;
    this.isInitialized = false;
    this.pannerNode = null;
    this.electricOsc = null;
    this.electricGain = null;
    this.electricInterval = null;
    this.electricMode = 'open'; // 'open' | 'closed'
    this.silentAudioEl = null;

    this.setupMediaSession();
  }

  init() {
    if (!this.isInitialized) {
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          this.audioCtx = new AudioContextClass();
          if (this.audioCtx.createStereoPanner) {
            this.pannerNode = this.audioCtx.createStereoPanner();
            this.pannerNode.connect(this.audioCtx.destination);
          }
        }
        this.isInitialized = true;
      } catch (err) {
        console.warn('[TaserAudio] AudioContext init failed:', err);
      }
    }

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }

    this.ensureSilentLoop();
  }

  ensureSilentLoop() {
    if (!this.silentAudioEl && typeof document !== 'undefined') {
      try {
        const silentWav = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        const audio = new Audio(silentWav);
        audio.loop = true;
        audio.volume = 0.5;
        this.silentAudioEl = audio;

        let volumeDebounce = false;
        audio.addEventListener('volumechange', () => {
          if (volumeDebounce) return;
          volumeDebounce = true;

          if (typeof window !== 'undefined' && window.pressSingleWarning) {
            window.pressSingleWarning();
          } else if (this.fsm) {
            this.fsm.pressSingleWarning();
          }

          setTimeout(() => {
            if (this.silentAudioEl) {
              this.silentAudioEl.volume = 0.5;
            }
            volumeDebounce = false;
          }, 250);
        });
      } catch (e) {
        console.warn('[TaserAudio] Silent loop creation fallback:', e);
      }
    }
  }

  setupMediaSession() {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'TASER 7 Tactical Drill',
          artist: 'Axon TASER 7 Simulator',
          album: 'Procedursimulator v7.47',
          artwork: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png' }
          ]
        });

        const triggerWarnArc = () => {
          if (typeof window !== 'undefined' && window.pressSingleWarning) {
            window.pressSingleWarning();
          } else if (this.fsm) {
            this.fsm.pressSingleWarning();
          }
        };

        const mediaActions = ['nexttrack', 'previoustrack', 'seekforward', 'seekbackward'];
        for (const action of mediaActions) {
          try {
            navigator.mediaSession.setActionHandler(action, triggerWarnArc);
          } catch (_) {}
        }

        navigator.mediaSession.setActionHandler('play', () => {
          if (this.fsm) {
            if (this.fsm.isSafe) {
              this.fsm.toggleSafety();
            } else if (typeof window !== 'undefined' && window.pressTrigger) {
              window.pressTrigger();
            } else {
              this.fsm.pressTrigger();
            }
          }
        });

        navigator.mediaSession.setActionHandler('pause', () => {
          if (this.fsm && this.fsm.cycleTimer) {
            this.fsm.stopCycle();
          }
        });

        navigator.mediaSession.setActionHandler('stop', () => {
          if (this.fsm) {
            this.fsm.reset();
          }
        });
      } catch (err) {
        console.warn('[TaserAudio] MediaSession registration error:', err);
      }
    }
  }

  updateMediaSessionPlayback(state) {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch (_) {}
    }
  }

  /**
   * Crisp mechanical safety switch or empty-bay trigger click
   */
  playClickSound(pitchHz = 1150) {
    this.init();
    if (!this.audioCtx) return;

    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(pitchHz, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.025);

      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);

      osc.connect(gain);
      gain.connect(this.pannerNode || this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.032);
    } catch (_) {}
  }

  playSafetyClick(isSafe) {
    this.playClickSound(isSafe ? 820 : 1420);
  }

  playPopSound() {
    this.init();
    if (!this.audioCtx) return;

    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();

      // Nitrogen gas release impulse (320Hz down to 35Hz with sharp envelope)
      osc.type = 'square';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(35, now + 0.12);

      gain.gain.setValueAtTime(1.0, now);
      gain.gain.exponentialRampToValueAtTime(0.005, now + 0.16);

      osc.connect(gain);
      gain.connect(this.pannerNode || this.audioCtx.destination);

      osc.start(now);
      osc.stop(now + 0.16);

      if (this.silentAudioEl) {
        this.silentAudioEl.play().catch(() => {});
      }
    } catch (e) {
      console.warn('Audio playPop failed:', e);
    }
  }

  playBodyFallSound() {
    this.init();
    if (!this.audioCtx) return;

    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(85, now);
      osc.frequency.exponentialRampToValueAtTime(26, now + 0.28);

      gain.gain.setValueAtTime(0.85, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

      osc.connect(gain);
      gain.connect(this.pannerNode || this.audioCtx.destination);

      osc.start(now);
      osc.stop(now + 0.34);
    } catch (e) {
      console.warn('Audio playBodyFall failed:', e);
    }
  }

  /**
   * Switches between 'open' (loud air-arc crackle) and 'closed' (muffled body-circuit 22 PPS click)
   */
  setElectricMode(mode = 'open') {
    this.electricMode = mode === 'closed' ? 'closed' : 'open';
  }

  /**
   * Starts authentic Axon TASER 7 22 PPS discharge sound.
   * @param {'open'|'closed'} mode - 'closed' for completed NMI/body circuit, 'open' for warning arc or disconnect.
   */
  startElectricSound(mode = 'open') {
    this.init();
    if (!this.audioCtx) return;

    this.stopElectricSound();
    this.electricMode = mode === 'closed' ? 'closed' : 'open';
    this.updateMediaSessionPlayback('playing');

    try {
      const now = this.audioCtx.currentTime;
      // 1. Subtle power supply hum (much quieter and deeper when circuit is closed in body)
      this.electricOsc = this.audioCtx.createOscillator();
      this.electricGain = this.audioCtx.createGain();

      this.electricOsc.type = this.electricMode === 'closed' ? 'triangle' : 'sawtooth';
      this.electricOsc.frequency.setValueAtTime(this.electricMode === 'closed' ? 44 : 62, now);
      this.electricGain.gain.setValueAtTime(this.electricMode === 'closed' ? 0.14 : 0.45, now);

      this.electricOsc.connect(this.electricGain);
      this.electricGain.connect(this.pannerNode || this.audioCtx.destination);
      this.electricOsc.start(now);

      // 2. Pre-allocate short procedural impulse buffer for 22 PPS pulses
      const noiseLen = Math.floor(this.audioCtx.sampleRate * 0.035);
      const noiseBuffer = this.audioCtx.createBuffer(1, noiseLen, this.audioCtx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.22));
      }

      this.playSparkSnap = () => {
        if (!this.audioCtx || this.audioCtx.state === 'closed') return;
        const t = this.audioCtx.currentTime;
        const isClosed = this.electricMode === 'closed';

        try {
          const noiseSrc = this.audioCtx.createBufferSource();
          noiseSrc.buffer = noiseBuffer;

          const filter = this.audioCtx.createBiquadFilter();
          const snapGain = this.audioCtx.createGain();

          if (isClosed) {
            // CLOSED CIRCUIT (NMI): Muffled, low-mid dry rhythmic ticking (~650-950 Hz, quieter)
            filter.type = 'bandpass';
            filter.frequency.setValueAtTime(620 + Math.random() * 260, t);
            filter.Q.setValueAtTime(1.8, t);

            snapGain.gain.setValueAtTime(0.32, t);
            snapGain.gain.exponentialRampToValueAtTime(0.008, t + 0.022);

            // Subtle muffled low-end thump characteristic of closed body circuit
            const clickOsc = this.audioCtx.createOscillator();
            const clickGain = this.audioCtx.createGain();
            clickOsc.type = 'sine';
            clickOsc.frequency.setValueAtTime(175, t);
            clickOsc.frequency.exponentialRampToValueAtTime(70, t + 0.018);
            clickGain.gain.setValueAtTime(0.24, t);
            clickGain.gain.exponentialRampToValueAtTime(0.004, t + 0.02);
            clickOsc.connect(clickGain);
            clickGain.connect(this.pannerNode || this.audioCtx.destination);
            clickOsc.start(t);
            clickOsc.stop(t + 0.022);
          } else {
            // OPEN CIRCUIT (Warning Arc / Disconnect): Loud, sharp, high-voltage crackle (2800-4400 Hz)
            filter.type = 'bandpass';
            filter.frequency.setValueAtTime(2800 + Math.random() * 1600, t);
            filter.Q.setValueAtTime(3.0, t);

            snapGain.gain.setValueAtTime(0.92, t);
            snapGain.gain.exponentialRampToValueAtTime(0.01, t + 0.032);
          }

          noiseSrc.connect(filter);
          filter.connect(snapGain);
          snapGain.connect(this.pannerNode || this.audioCtx.destination);

          noiseSrc.start(t);
          noiseSrc.stop(t + 0.035);
        } catch (_) {}
      };

      // Instant first pulse
      this.playSparkSnap();

      // Authentic Axon TASER 7 pulse cadence: 22 PPS (~45 ms)
      this.electricInterval = setInterval(() => {
        if (this.electricGain && this.electricOsc && this.audioCtx) {
          const isClosed = this.electricMode === 'closed';
          const baseGain = isClosed ? 0.11 : 0.42;
          const jitterGain = baseGain + Math.random() * (isClosed ? 0.06 : 0.28);
          this.electricGain.gain.setValueAtTime(jitterGain, this.audioCtx.currentTime);
          this.electricOsc.frequency.setValueAtTime(
            isClosed ? (42 + Math.random() * 14) : (58 + Math.random() * 68),
            this.audioCtx.currentTime
          );
          this.playSparkSnap();
        }
      }, TASER7_PULSE_MS);
    } catch (e) {
      console.warn('Audio startElectric failed:', e);
    }
  }

  stopElectricSound() {
    this.updateMediaSessionPlayback('paused');
    if (this.electricInterval) {
      clearInterval(this.electricInterval);
      this.electricInterval = null;
    }
    this.playSparkSnap = null;
    if (this.electricOsc && this.electricGain && this.audioCtx) {
      try {
        this.electricGain.gain.exponentialRampToValueAtTime(0.01, this.audioCtx.currentTime + 0.05);
        this.electricOsc.stop(this.audioCtx.currentTime + 0.06);
      } catch (_) {}
      this.electricOsc = null;
      this.electricGain = null;
    }
  }

  suspectSpeak(text, onEnd) {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const msg = new SpeechSynthesisUtterance(text);
      msg.lang = 'sv-SE';
      msg.pitch = 0.65;
      msg.rate = 1.15;
      if (typeof onEnd === 'function') {
        msg.onend = onEnd;
      }
      window.speechSynthesis.speak(msg);
    } catch (_) {}
  }
}
