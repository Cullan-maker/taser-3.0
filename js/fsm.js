/**
 * TASER 7 Finite State Machine (FSM)
 * High-reliability tactical state controller for Axon TASER 7 device.
 * Implements authentic Axon TASER 7 mechanics:
 *  - Dual-bay cartridges (Bay 1: 12° CQB, Bay 2: 3.5° Standoff)
 *  - Hold-to-Arc warning switch & ARC re-energize of deployed probes (without firing Bay 2)
 *  - Trigger 5-second automatic cycle with hold-to-extend (>5s) & Bay 2 trigger override
 *  - Safe Function Check (sparks without deploying loaded cartridges)
 *  - Closed-circuit vs. open-circuit state tracking (for 22 PPS acoustic feedback)
 *  - LED Flashlight & Stealth Mode + 20%-segmented Battery tracking
 *  - Evidence.com-style TASER 7 Firing Log with timestamps & duration totals
 */

export const DeviceState = Object.freeze({
  UNPOWERED: 'UNPOWERED',
  SAFE: 'SAFE',
  BOOT: 'BOOT',
  FUNK_MODE: 'FUNK_MODE',
  ACTIVE: 'ACTIVE',
  CYCLING: 'CYCLING'
});

export const ChamberState = Object.freeze({
  EMPTY: 'empty',
  LOADED: 'loaded',
  FIRED: 'fired'
});

function formatElapsed(ms) {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1).padStart(4, '0');
  return `+${String(mins).padStart(2, '0')}:${secs}`;
}

export class TaserFSM {
  constructor(options = {}) {
    this.options = options;

    // Core physical hardware states
    this.hasBattery = false;
    this.batteryPercent = 100;
    this.firmwareVersion = '4.10';
    this.batterySyncing = false;
    this._syncTimer = null;
    this.isSafe = true;
    this.chamber1 = ChamberState.EMPTY;
    this.chamber2 = ChamberState.EMPTY;
    this.cartridgeLoadout = 'standard'; // 'standard' (12° CQ + 3.5° SO) | 'dual_cq' (12° + 12°) | 'halt' (Blue Training 12° + 3.5°)
    this.activeChamber = 1;
    this.shotsFired = 0;
    this.stealthMode = false;
    this.ledEnabled = true;
    this.heavyClothing = false;
    this.displayState = 'OFF'; // 'OFF' | 'BOOT' | 'FUNK_MODE' | 'ACTIVE' | 'CYCLING'
    this.isFunkLocked = false; // Latching State för Funktionskontroll
    this.functionCheckMode = false; // Inverterat Funktionskontroll-läge (gul skärm)

    // Authentic TASER 7 electrical & switch states
    this.lastCircuitClosed = false;
    this.activeCircuitMode = 'open'; // 'open' | 'closed'
    this.isHoldArc = false;
    this.triggerHeld = false;
    this.isExtendedCycle = false;

    // Procedural training vs Tactical Scenario phase
    this.isScenarioActive = false;

    // Runtime timers
    this.cycleTimer = null;
    this.cycleCount = 0;
    this.cycleStartedAt = 0;
    this.cycleType = null; // 'DARTS' | 'WARNING_ARC' | 'DRIVE_STUN' | 'RE_ENERGIZE' | 'FUNC_TEST'
    this.bootTimer = null;
    this.isFiring = false;
    this.cartridgeSwitchTimer = null;

    // Evidence.com-style TASER 7 Firing Log
    this.sessionStartAt = Date.now();
    this.armedAt = null;
    this.totalArmedMs = 0;
    this.totalShockMs = 0;
    this.firingLog = [];

    // Observer listeners
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(event, payload = {}) {
    for (const listener of this.listeners) {
      try {
        listener(event, this, payload);
      } catch (err) {
        console.error('[TaserFSM] Listener error:', err);
      }
    }
  }

  recordFiringEvent(type, label, extra = {}) {
    const now = Date.now();
    const entry = {
      id: this.firingLog.length + 1,
      timestamp: now,
      isoTime: new Date(now).toTimeString().slice(0, 8),
      elapsedMs: now - this.sessionStartAt,
      timeLabel: formatElapsed(now - this.sessionStartAt),
      type,
      label,
      chamber: extra.chamber ?? null,
      circuitMode: extra.circuitMode ?? null,
      spreadCm: typeof extra.spreadCm === 'number' ? Number(extra.spreadCm.toFixed(1)) : null,
      durationSec: typeof extra.durationSec === 'number' ? Number(extra.durationSec.toFixed(1)) : null,
      crossConnect: Boolean(extra.crossConnect),
      threePointContact: Boolean(extra.threePointContact)
    };
    this.firingLog.push(entry);
    if (this.firingLog.length > 200) {
      this.firingLog.shift();
    }
    this.notify('FIRING_LOG_UPDATED', { entry, count: this.firingLog.length });
    return entry;
  }

  clearFiringLog() {
    this.sessionStartAt = Date.now();
    this.armedAt = this.isSafe ? null : Date.now();
    this.totalArmedMs = 0;
    this.totalShockMs = 0;
    this.firingLog = [];
    this.notify('FIRING_LOG_UPDATED', { entry: null, count: 0 });
  }

  getFiringLogSummary() {
    const liveArmedMs = this.armedAt ? (Date.now() - this.armedAt) : 0;
    const liveShockMs = this.cycleStartedAt ? (Date.now() - this.cycleStartedAt) : 0;
    const deployments = this.firingLog.filter((e) => e.type === 'TRIGGER_DEPLOY').length;
    const warningArcs = this.firingLog.filter((e) => e.type === 'WARNING_ARC' || e.type === 'FUNC_TEST').length;
    const crossConnects = this.firingLog.filter((e) => e.crossConnect).length;
    const threePointEvents = this.firingLog.filter((e) => e.threePointContact).length;
    const nmiAchieved = this.firingLog.some(
      (e) => (e.type === 'TRIGGER_DEPLOY' && e.circuitMode === 'closed') || e.crossConnect || e.threePointContact
    );

    return {
      totalArmedSec: Number(((this.totalArmedMs + liveArmedMs) / 1000).toFixed(1)),
      totalShockSec: Number(((this.totalShockMs + liveShockMs) / 1000).toFixed(1)),
      deployments,
      warningArcs,
      crossConnects,
      threePointEvents,
      nmiAchieved,
      batteryPercent: this.batteryPercent,
      entries: [...this.firingLog]
    };
  }

  getState() {
    if (!this.hasBattery) return DeviceState.UNPOWERED;
    if (this.cycleTimer !== null) return DeviceState.CYCLING;
    if (this.displayState === 'BOOT') return DeviceState.BOOT;
    if (this.isFunkLocked || this.displayState === 'FUNK_MODE') return DeviceState.FUNK_MODE;
    if (this.isSafe) return DeviceState.SAFE;
    return DeviceState.ACTIVE;
  }

  getChamberAngle(chamber = this.activeChamber) {
    if (this.cartridgeLoadout === 'dual_cq') return 12;
    return chamber === 1 ? 12 : 3.5;
  }

  getChamberLabel(chamber = this.activeChamber) {
    const ang = this.getChamberAngle(chamber);
    if (this.cartridgeLoadout === 'halt') {
      return ang === 12 ? 'HALT 12° (Blå)' : 'HALT 3.5° (Blå)';
    }
    return ang === 12 ? '12° CQ (Svart)' : '3.5° SO (Grå)';
  }

  setCartridgeLoadout(mode) {
    const valid = ['standard', 'dual_cq', 'halt'];
    const next = valid.includes(mode) ? mode : 'standard';
    this.cartridgeLoadout = next;
    const labels = {
      standard: 'Standard: K1 12° CQ (Svart) + K2 3.5° Standoff (Grå)',
      dual_cq: 'Dual CQ: K1 12° CQ + K2 12° CQ (Närstrid)',
      halt: 'HALT Övning (Blå övningskassetter 12° / 3.5°)'
    };
    this.recordFiringEvent('LOADOUT', labels[next]);
    this.notify('LOG', { message: `<span style='color:#38bdf8; font-weight:bold;'>Kassettkonfiguration:</span> ${labels[next]}` });
    this.notify('LOADOUT_CHANGED', { loadout: next });
    this.notify('DISPLAY_CHANGED');
    return next;
  }

  getEffectiveAngles() {
    const c1 = this.getChamberAngle(1);
    const c2 = this.getChamberAngle(2);
    return {
      activeAngle: this.activeChamber === 1 ? c1 : c2,
      chamber1Angle: c1,
      chamber2Angle: c2
    };
  }

  getBatteryBars() {
    if (!this.hasBattery) return 0;
    return Math.max(1, Math.min(5, Math.ceil(this.batteryPercent / 20)));
  }

  toggleFlashlight() {
    if (!this.hasBattery || this.isSafe) {
      this.notify('LOG', { message: "<span style='color:#e74c3c'>Osäkra vapnet för att styra LED-ficklampan.</span>" });
      return false;
    }
    this.ledEnabled = !this.ledEnabled;
    if (this.ledEnabled && this.stealthMode) {
      this.stealthMode = false;
      this.notify('STEALTH_CHANGED');
    }
    this.recordFiringEvent('LED_TOGGLE', `LED-ficklampa ${this.ledEnabled ? 'PÅ' : 'AV'}`);
    this.notify('LOG', { message: this.ledEnabled ? '🔦 LED-ficklampa PÅ.' : '🔦 LED-ficklampa AV.' });
    this.notify('LED_CHANGED', { ledEnabled: this.ledEnabled });
    this.notify('DISPLAY_CHANGED');
    return this.ledEnabled;
  }

  /**
   * 1. Sätt i / ta ur batteri (kräver säkrat vapen).
   */
  toggleBattery() {
    if (!this.isSafe) {
      this.notify('LOG', { message: "<span style='color:#e74c3c'>FEL: Säkra vapnet innan batteribyte!</span>" });
      return false;
    }

    this.hasBattery = !this.hasBattery;
    if (!this.hasBattery) {
      if (this._syncTimer) {
        clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }
      this.batterySyncing = false;
      if (this.bootTimer) {
        clearTimeout(this.bootTimer);
        this.bootTimer = null;
      }
      if (this.cartridgeSwitchTimer) {
        clearTimeout(this.cartridgeSwitchTimer);
        this.cartridgeSwitchTimer = null;
      }
      this.isFiring = false;
      this.stopCycle();
      this.isFunkLocked = false;
      this.functionCheckMode = false;
      this.stealthMode = false;
      this.displayState = 'OFF';
      this.recordFiringEvent('BATTERY_OUT', 'Batteripack urtaget');
      this.notify('LOG', { message: 'Batteri urtaget. Enhet avstängd.' });
    } else {
      if (this.bootTimer) {
        clearTimeout(this.bootTimer);
        this.bootTimer = null;
      }
      if (this._syncTimer) {
        clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }
      this.batteryPercent = 100;
      this.batterySyncing = true;
      this._syncTimer = setTimeout(() => {
        this._syncTimer = null;
        this.batterySyncing = false;
        this.notify('BATTERY_SYNC_CHANGED', { syncing: false });
        this.notify('DISPLAY_CHANGED');
      }, 1150);
      this.recordFiringEvent('BATTERY_IN', `Batteripack isatt (100% · FW ${this.firmwareVersion})`);
      if (this.isSafe) {
        // Säkrat vapen: Skärmen (CID) förblir helt svart/släckt tills vapnet osäkras
        this.displayState = 'OFF';
        this.notify('LOG', { message: `<span style='color:#2ecc71'>Batteri isatt (100%, FW ${this.firmwareVersion}). Synkar loggar — låt sitta kvar.</span>` });
      } else {
        this.displayState = this.functionCheckMode ? 'FUNK_MODE' : 'ACTIVE';
        this.notify('LOG', { message: `<span style='color:#2ecc71'>Batteri isatt (100%, FW ${this.firmwareVersion}).</span>` });
      }
      this.notify('BATTERY_SYNC_CHANGED', { syncing: true });
    }

    this.notify('BATTERY_CHANGED');
    this.notify('DISPLAY_CHANGED');
    return true;
  }

  /**
   * Kassettkontroll och byte:
   * - Osäkrat med 2 laddade kassetter: växlar mellan Kammare 1 (12° CQB) och Kammare 2 (3.5° Standoff).
   * - Tomma/avfyrade kassetter: laddar in nya kassetter och nollställer aktiv krets.
   * - Säkrat med laddade kassetter: matar ut kassetter.
   */
  toggleCassette() {
    if (!this.isSafe && this.chamber1 === ChamberState.LOADED && this.chamber2 === ChamberState.LOADED) {
      return this.toggleCartridge();
    }

    if (this.chamber1 !== ChamberState.LOADED || this.chamber2 !== ChamberState.LOADED) {
      if (this.cartridgeSwitchTimer) {
        clearTimeout(this.cartridgeSwitchTimer);
        this.cartridgeSwitchTimer = null;
      }
      this.isFiring = false;
      this.stopCycle();
      this.chamber1 = ChamberState.LOADED;
      this.chamber2 = ChamberState.LOADED;
      this.activeChamber = 1;
      this.shotsFired = 0;
      this.lastCircuitClosed = false;
      this.recordFiringEvent('CARTRIDGE_LOAD', 'Kassetter laddade (K1: 12° CQB | K2: 3.5° Standoff)');
      this.notify('LOG', {
        message: "<span style='color:#2ecc71; font-weight:bold;'>📥 NYA KASSETTER LADDADE (Kammare 1: 12° CQB | Kammare 2: 3.5° Standoff - 2/2 redo).</span>"
      });
    } else {
      this.chamber1 = ChamberState.EMPTY;
      this.chamber2 = ChamberState.EMPTY;
      this.activeChamber = 1;
      this.shotsFired = 0;
      this.lastCircuitClosed = false;
      this.recordFiringEvent('CARTRIDGE_EJECT', 'Kassetter utmatade');
      this.notify('LOG', {
        message: "<span style='color:#bdc3c7; font-weight:bold;'>⏏️ Kassetter utmatade. Kammare tomma.</span>"
      });
    }

    if (this.isFunkLocked) {
      this.displayState = 'FUNK_MODE';
    } else if (!this.isSafe && this.hasBattery) {
      this.displayState = 'ACTIVE';
    }

    this.notify('CASSETTE_CHANGED');
    this.notify('DISPLAY_CHANGED');
    return true;
  }

  /**
   * Osäkra / Säkra vapnet:
   * - Säkring avbryter ALLTID aktiv strömcykel direkt (inkl. förlängd cykel).
   * - Urstigning ur låst funktionskontroll sker när vapnet säkras.
   */
  toggleSafety() {
    if (!this.hasBattery) {
      this.notify('LOG', { message: "<span style='color:#e74c3c'>Vapnet saknar batteri!</span>" });
      return false;
    }

    if (this.cycleTimer) {
      this.stopCycle();
    }

    this.isSafe = !this.isSafe;
    this.triggerHeld = false;
    this.isHoldArc = false;
    this.isExtendedCycle = false;

    if (this.isSafe) {
      if (this.armedAt) {
        this.totalArmedMs += (Date.now() - this.armedAt);
        this.armedAt = null;
      }
      if (this.bootTimer) {
        clearTimeout(this.bootTimer);
        this.bootTimer = null;
      }
      if (this.cartridgeSwitchTimer) {
        clearTimeout(this.cartridgeSwitchTimer);
        this.cartridgeSwitchTimer = null;
      }
      this.isFiring = false;
      if (this.stealthMode) this.stealthMode = false;
      this.isFunkLocked = this.functionCheckMode;
      this.displayState = 'OFF';
      this.recordFiringEvent('SAFE', 'Säkring PÅ (SÄKRAD)');
      this.notify('LOG', {
        message: 'Vapnet är SÄKRAT. Display avstängd.'
      });
    } else {
      this.armedAt = Date.now();
      this.isFunkLocked = this.functionCheckMode;
      this.displayState = this.functionCheckMode ? 'FUNK_MODE' : 'ACTIVE';
      this.recordFiringEvent(
        'ARMED',
        this.functionCheckMode ? 'Osäkrad i FUNKTIONSKONTROLL (kassetter spärrade)' : `Osäkrad — Kammare ${this.activeChamber} (${this.activeChamber === 1 ? '12°' : '3.5°'})`,
        { chamber: this.activeChamber }
      );
      this.notify('LOG', {
        message: this.functionCheckMode
          ? "<span style='color:#f1c40f'><b>Vapnet är OSÄKRAT i FUNKTIONSKONTROLL-LÄGE</b> (kassetter spärrade — tryck avtryckare/ARC för 5s gnisttest).</span>"
          : "<span style='color:#f1c40f'><b>Vapnet är OSÄKRAT.</b> Skarpt sikte aktiverat.</span>"
      });
    }

    this.notify('SAFETY_CHANGED');
    this.notify('DISPLAY_CHANGED');
    return true;
  }

  toggleFunctionCheck() {
    this.functionCheckMode = !this.functionCheckMode;
    this.isFunkLocked = this.functionCheckMode;
    if (this.hasBattery && !this.isSafe) {
      this.displayState = this.functionCheckMode ? 'FUNK_MODE' : 'ACTIVE';
    } else {
      this.displayState = 'OFF';
    }
    this.recordFiringEvent(
      'FUNC_MODE',
      this.functionCheckMode ? 'Funktionskontroll AKTIVERAD (kassetter spärrade)' : 'Funktionskontroll AV'
    );
    this.notify('LOG', {
      message: this.functionCheckMode
        ? "<span style='color:#f1c40f; font-weight:bold;'>⚠️ FUNKTIONSKONTROLL AKTIVERAD:</span> CID-skärm inverteras i gult/svart och kassetter spärras vid gnisttest."
        : '⚠️ Funktionskontroll avaktiverad.'
    });
    this.notify('FUNCTION_CHECK_CHANGED', { functionCheckMode: this.functionCheckMode });
    this.notify('DISPLAY_CHANGED');
    return this.functionCheckMode;
  }

  toggleCartridge() {
    if (this.chamber1 === ChamberState.EMPTY && this.chamber2 === ChamberState.EMPTY) {
      return this.toggleCassette();
    }
    if (this.activeChamber === 1 && this.chamber2 === ChamberState.LOADED) {
      this.activeChamber = 2;
      this.recordFiringEvent('CHAMBER_SELECT', 'Kammare 2 vald (3.5° Standoff)', { chamber: 2 });
      this.notify('LOG', { message: '🔄 Växlar till Kassett 2 (3.5° Standoff — pulserande röd laser).' });
      this.notify('CHAMBER_CHANGED');
      this.notify('DISPLAY_CHANGED');
      return true;
    }
    if (this.activeChamber === 2 && this.chamber1 === ChamberState.LOADED) {
      this.activeChamber = 1;
      this.recordFiringEvent('CHAMBER_SELECT', 'Kammare 1 vald (12° CQB)', { chamber: 1 });
      this.notify('LOG', { message: '🔄 Växlar till Kassett 1 (12° CQB — fast röd laser).' });
      this.notify('CHAMBER_CHANGED');
      this.notify('DISPLAY_CHANGED');
      return true;
    }
    this.notify('LOG', { message: `Endast Kassett ${this.activeChamber} är laddad.` });
    return false;
  }

  tiltWeapon() {
    if (!this.hasBattery || this.isSafe || this.chamber1 === ChamberState.EMPTY) return false;
    return this.toggleCartridge();
  }

  setChamber(num) {
    if (!this.hasBattery || this.isSafe || this.chamber1 === ChamberState.EMPTY) return false;
    if (num !== 1 && num !== 2) return false;
    if (this.activeChamber !== num) {
      this.activeChamber = num;
      this.recordFiringEvent('CHAMBER_SELECT', `Kammare ${num} vald (${num === 1 ? '12°' : '3.5°'})`, { chamber: num });
      this.notify('LOG', { message: `Växlar till kammare ${this.activeChamber} (${this.activeChamber === 1 ? '12°' : '3.5°'}).` });
      this.notify('CHAMBER_CHANGED');
      this.notify('DISPLAY_CHANGED');
      return true;
    }
    return false;
  }

  activateStealth() {
    if (!this.hasBattery || !this.isSafe) {
      this.notify('LOG', { message: "<span style='color:#e74c3c'>Säkra vapnet</span> för att växla Dolt Läge." });
      return false;
    }
    this.stealthMode = !this.stealthMode;
    this.recordFiringEvent('STEALTH', `Dolt läge ${this.stealthMode ? 'PÅ (LED/laser släckta, CID dämpad)' : 'AV'}`);
    if (this.stealthMode) {
      this.notify('LOG', { message: "<span style='color:#9b59b6; font-weight:bold;'>Dolt läge PÅ!</span> (LED-ficklampa & laser avstängda, CID dämpad)" });
    } else {
      this.notify('LOG', { message: 'Dolt läge AV.' });
    }
    this.notify('STEALTH_CHANGED');
    this.notify('DISPLAY_CHANGED');
    return true;
  }

  toggleClothing() {
    this.heavyClothing = !this.heavyClothing;
    if (this.heavyClothing) {
      this.notify('LOG', { message: "<span style='color:#f1c40f'>Tjocka kläder aktiverade. Risk för enskild sond-disconnect ökad (Cross-Connect möjlig).</span>" });
    } else {
      this.notify('LOG', { message: 'Normala kläder aktiverade.' });
    }
    this.notify('CLOTHING_CHANGED');
    return this.heavyClothing;
  }

  startScenario() {
    this.isScenarioActive = true;
    this.notify('SCENARIO_CHANGED', { isScenarioActive: true });
    this.notify('LOG', {
      message: "<span style='color:#e74c3c; font-weight:bold;'>🚨 SCENARIOFAS AKTIVERAD:</span> Angriparen agerar! Vapnet ska vara laddat och klart."
    });
    return true;
  }

  stopScenario() {
    this.isScenarioActive = false;
    this.notify('SCENARIO_CHANGED', { isScenarioActive: false });
    this.notify('LOG', {
      message: "<span style='color:#3498db; font-weight:bold;'>🛠️ PROCEDURFAS:</span> Hotet fryst i Idle. Öva laddning, kassetter och funktionskontroll i lugn och ro."
    });
    return true;
  }

  /**
   * Hold-to-Arc (TASER 7 sidoknapp):
   * - Utan avfyrade patroner (eller i Funktionskontroll): ger varningsbåge exakt så länge knappen hålls inne.
   * - Efter ≥1 avfyrad patron: återaktiverar ström i redan skjutna pilar UTAN att avfyra kammare 2!
   */
  startArcHold() {
    if (!this.hasBattery) return false;
    if (this.isSafe && !this.isFunkLocked && this.displayState !== 'FUNK_MODE') return false;
    if (this.cycleTimer) return false;

    const isFunk = this.isFunkLocked || this.displayState === 'FUNK_MODE';
    this.isHoldArc = true;

    if (!isFunk && this.shotsFired > 0) {
      const mode = this.lastCircuitClosed ? 'closed' : 'open';
      this.recordFiringEvent('RE_ENERGIZE', 'ARC-knapp: Ny ström i avfyrade pilar (ej kammare 2)', {
        circuitMode: mode
      });
      return this.startCycle(
        mode === 'closed'
          ? 'ARC: Återaktiverar ström i sonder (sluten krets)...'
          : 'ARC: Återaktiverar ström i sonder (öppen krets)...',
        'RE_ENERGIZE',
        { circuitMode: mode, isHoldArc: true }
      );
    }

    this.recordFiringEvent(
      isFunk ? 'FUNC_TEST' : 'WARNING_ARC',
      isFunk ? 'Funktionskontroll: Gnisttest (håll inne)' : 'Varningsbåge (ARC intryckt)',
      { circuitMode: 'open' }
    );
    return this.startCycle(
      isFunk ? 'Funktionskontroll: Testar varningsbåge...' : 'Skarp varningsbåge (håll inne)!',
      isFunk ? 'FUNC_TEST' : 'WARNING_ARC',
      { circuitMode: 'open', isHoldArc: true }
    );
  }

  stopArcHold() {
    if (!this.isHoldArc) return false;
    this.isHoldArc = false;
    if (this.cycleTimer) {
      this.stopCycle();
      return true;
    }
    return false;
  }

  /**
   * Enkeltryck på varningsknapp (tangentbord / volymknappar / VR / snabbtryck):
   * - Efter avfyrat skott: skickar ny 5s ström i redan avfyrade pilar utan att avfyra nästa kammare.
   * - Annars: 5s varningsbåge.
   */
  pressSingleWarning() {
    if (!this.hasBattery || this.cycleTimer) return false;
    if (this.isSafe && !this.isFunkLocked && this.displayState !== 'FUNK_MODE') return false;

    const isFunk = this.isFunkLocked || this.displayState === 'FUNK_MODE';
    if (!isFunk && this.shotsFired > 0) {
      const mode = this.lastCircuitClosed ? 'closed' : 'open';
      this.recordFiringEvent('RE_ENERGIZE', 'ARC: Återaktiverar avfyrade pilar (5s)', { circuitMode: mode });
      return this.startCycle(
        mode === 'closed'
          ? 'ARC: Ny ström i avfyrade pilar (sluten krets)...'
          : 'ARC: Ny ström i avfyrade pilar (öppen krets)...',
        'RE_ENERGIZE',
        { circuitMode: mode, isHoldArc: false }
      );
    }

    this.recordFiringEvent(
      isFunk ? 'FUNC_TEST' : 'WARNING_ARC',
      isFunk ? 'Funktionskontroll: 5s gnisttest' : 'Varningsbåge aktiverad',
      { circuitMode: 'open' }
    );
    return this.startCycle(
      isFunk ? 'Funktionskontroll: Testar varningsbåge...' : 'Skarp varningsbåge!',
      isFunk ? 'FUNC_TEST' : 'WARNING_ARC',
      { circuitMode: 'open', isHoldArc: false }
    );
  }

  /**
   * Båda ARC-knapparna samtidigt:
   * - I säkrat läge: förbereder säker Funktionskontroll (osäkra för 5s gnisttest med kassetter spärrade).
   * - I osäkrat läge: låser Funktionskontroll och kör 5s gnisttest.
   */
  pressDualWarning() {
    if (!this.hasBattery) {
      this.notify('LOG', { message: "<span style='color:#e74c3c'>Sätt i batteri för att utföra funktionskontroll.</span>" });
      return false;
    }

    if (this.cycleTimer) return false;

    this.functionCheckMode = true;
    this.isFunkLocked = true;
    this.displayState = 'FUNK_MODE';

    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }

    this.notify('FUNCTION_CHECK_CHANGED', { functionCheckMode: true });
    this.notify('DISPLAY_CHANGED');

    if (this.isSafe) {
      this.recordFiringEvent('FUNC_MODE', 'Dual-ARC i säkrat läge — Funktionskontroll förberedd');
      this.notify('LOG', {
        message: "<span style='color:#f1c40f; font-weight:bold;'>⚠️ FUNKTIONSKONTROLL FÖRBEREDD:</span> Osäkra vapnet för 5s gnisttest (laddade kassetter spärrade)."
      });
      return true;
    }

    this.recordFiringEvent('FUNC_TEST', 'Funktionskontroll: 5s gnisttest (kassetter spärrade)', { circuitMode: 'open' });
    this.notify('LOG', {
      message: "<span style='color:#f1c40f; font-weight:bold;'>⚠️ FUNKTIONSKONTROLL AKTIVERAD:</span> Displayen är låst i gult läge med svarta ikoner. Testar varningsbåge..."
    });
    return this.startCycle('Funktionskontroll: Testar varningsbåge...', 'FUNC_TEST', { circuitMode: 'open' });
  }

  setTriggerHeld(held) {
    this.triggerHeld = Boolean(held);
    if (!this.triggerHeld && this.isExtendedCycle && this.cycleTimer) {
      this.notify('LOG', { message: 'Avtryckare släppt — förlängd cykel avslutad.' });
      this.stopCycle();
    }
  }

  startCycle(msg, type = 'DARTS', meta = {}) {
    if (this.cycleTimer) return false;
    this.cycleType = type;
    this.cycleCount = 1;
    this.cycleStartedAt = Date.now();
    this.isExtendedCycle = false;
    this.isHoldArc = Boolean(meta.isHoldArc);
    this.activeCircuitMode = meta.circuitMode || ((type === 'DARTS' || type === 'DRIVE_STUN') ? 'closed' : 'open');

    const isFunk = this.isFunkLocked || this.displayState === 'FUNK_MODE' || type === 'FUNC_TEST';
    this.displayState = 'CYCLING';

    this.notify('CYCLE_STARTED', {
      message: msg,
      type,
      isFunk,
      circuitMode: this.activeCircuitMode,
      isHoldArc: this.isHoldArc,
      crossConnect: Boolean(meta.crossConnect),
      threePointContact: Boolean(meta.threePointContact)
    });
    this.notify('DISPLAY_CHANGED');

    this.cycleTimer = setInterval(() => {
      this.cycleCount++;
      // TASER 7: 5-second automatic cycle; continues past 5s ONLY while trigger is held (or hold-arc is held)
      const shouldExtend =
        (this.cycleType === 'DARTS' && this.triggerHeld) ||
        (this.isHoldArc && this.cycleCount <= 10);

      if (this.cycleCount > 5 && !shouldExtend) {
        this.stopCycle();
      } else {
        if (this.cycleCount > 5) {
          this.isExtendedCycle = true;
          if (this.cycleCount === 6) {
            this.recordFiringEvent('EXTENDED_CYCLE', 'Förlängd elcykel (>5 sek) — avtryckare hålls inne', {
              circuitMode: this.activeCircuitMode
            });
            this.notify('LOG', {
              message: "<span style='color:#e67e22; font-weight:bold;'>⚠️ FÖRLÄNGD CYKEL (>5s):</span> Avtryckaren hålls inne! Släpp eller säkra för att bryta."
            });
          }
        }
        this.notify('CYCLE_TICK', {
          count: this.cycleCount,
          type: this.cycleType,
          extended: this.isExtendedCycle,
          circuitMode: this.activeCircuitMode
        });
      }
    }, 1000);

    return true;
  }

  stopCycle() {
    const hadTimer = Boolean(this.cycleTimer);
    if (this.cycleTimer) {
      clearInterval(this.cycleTimer);
      this.cycleTimer = null;
    }

    const endedType = this.cycleType;
    const endedMode = this.activeCircuitMode;
    let durationSec = 0;

    if (hadTimer && this.cycleStartedAt > 0) {
      const elapsedMs = Math.max(100, Date.now() - this.cycleStartedAt);
      this.totalShockMs += elapsedMs;
      durationSec = elapsedMs / 1000;

      // Subtle authentic battery drain per discharge cycle
      if (this.hasBattery) {
        const drain = Math.max(1, Math.round(durationSec * 0.4));
        this.batteryPercent = Math.max(5, this.batteryPercent - drain);
      }

      this.recordFiringEvent('CYCLE_END', `Strömcykel avslutad (${durationSec.toFixed(1)}s)`, {
        circuitMode: endedMode,
        durationSec
      });
    }

    this.cycleType = null;
    this.cycleCount = 0;
    this.cycleStartedAt = 0;
    this.isHoldArc = false;
    this.isExtendedCycle = false;

    if (this.isFunkLocked) {
      this.displayState = 'FUNK_MODE';
    } else if (this.isSafe) {
      this.displayState = 'OFF';
    } else {
      this.displayState = 'ACTIVE';
    }

    if (hadTimer) {
      this.notify('CYCLE_ENDED', { type: endedType, durationSec, circuitMode: endedMode });
      this.notify('DISPLAY_CHANGED');
    }
  }

  pressTrigger(fireCallback) {
    if (this.isFiring) {
      this.notify('LOG', { message: '⏳ Avtryckare spärrad under kassettväxling...' });
      return { fired: false, reason: 'RELOADING' };
    }

    if (!this.hasBattery || this.isSafe) {
      this.notify('LOG', { message: 'Kräver osäkrat vapen med batteri.' });
      return { fired: false, reason: 'SAFE_OR_UNPOWERED' };
    }

    // Authentic TASER 7 Function Check: cartridges are inhibited; pulling trigger runs 5s spark test safely!
    if (this.functionCheckMode || this.isFunkLocked || this.displayState === 'FUNK_MODE') {
      if (this.cycleTimer) {
        return { fired: false, reason: 'ALREADY_CYCLING' };
      }
      this.recordFiringEvent('FUNC_TEST', 'Funktionskontroll via avtryckare (5s gnisttest, kassetter spärrade)', {
        circuitMode: 'open'
      });
      this.notify('LOG', {
        message: "<span style='color:#f1c40f; font-weight:bold;'>⚡ FUNKTIONSKONTROLL:</span> 5s gnisttest — laddade kassetter spärrade!"
      });
      this.startCycle('Funktionskontroll: 5s gnisttest (kassetter spärrade)...', 'FUNC_TEST', { circuitMode: 'open' });
      return { fired: false, reason: 'FUNC_CHECK_SPARK' };
    }

    const currentChamberState = this.activeChamber === 1 ? this.chamber1 : this.chamber2;

    // Authentic TASER 7 Trigger Override: if cycling Bay 1 and Bay 2 is LOADED, pulling trigger immediately fires Bay 2!
    if (this.cycleTimer) {
      if (currentChamberState === ChamberState.LOADED) {
        this.notify('LOG', {
          message: "<span style='color:#f1c40f; font-weight:bold;'>⚡ TRIGGER OVERRIDE:</span> Avfyrar laddad kammare direkt under pågående cykel!"
        });
        this.stopCycle();
      } else {
        this.notify('LOG', { message: 'Återaktiverar elström...' });
        return { fired: false, reason: 'ALREADY_CYCLING' };
      }
    }

    if (currentChamberState === ChamberState.LOADED) {
      const firedChamber = this.activeChamber;
      if (firedChamber === 1) this.chamber1 = ChamberState.FIRED;
      else this.chamber2 = ChamberState.FIRED;
      this.shotsFired = (this.chamber1 === ChamberState.FIRED ? 1 : 0) + (this.chamber2 === ChamberState.FIRED ? 1 : 0);

      const nextChamber = firedChamber === 1 ? 2 : 1;
      const nextState = nextChamber === 1 ? this.chamber1 : this.chamber2;
      const hasNextLoaded = nextState === ChamberState.LOADED;

      if (hasNextLoaded) {
        this.isFiring = true;
        if (typeof window !== 'undefined') {
          window.isFiring = true;
          if (window.state) window.state.isFiring = true;
        }
      }

      this.notify('LOG', {
        message: `<span style='color:red; font-weight:bold;'>💥 SKOTT AVFYRAT (Kammare ${firedChamber} - ${firedChamber === 1 ? '12°' : '3.5°'}) [${this.shotsFired}/2]</span>`
      });

      let ballisticsResult = null;
      if (typeof fireCallback === 'function') {
        ballisticsResult = fireCallback(firedChamber);
      }

      const circuitClosed = Boolean(ballisticsResult && ballisticsResult.circuitClosed);
      this.lastCircuitClosed = this.lastCircuitClosed || circuitClosed;

      this.recordFiringEvent(
        'TRIGGER_DEPLOY',
        ballisticsResult && ballisticsResult.crossConnect
          ? `Kammare ${firedChamber} (${firedChamber === 1 ? '12°' : '3.5°'}) — ADAPTIVE CROSS-CONNECT`
          : `Kammare ${firedChamber} avfyrad (${firedChamber === 1 ? '12°' : '3.5°'})`,
        {
          chamber: firedChamber,
          circuitMode: circuitClosed ? 'closed' : 'open',
          spreadCm: ballisticsResult ? ballisticsResult.spreadCm : null,
          crossConnect: Boolean(ballisticsResult && ballisticsResult.crossConnect)
        }
      );

      if (hasNextLoaded) {
        if (this.cartridgeSwitchTimer) {
          clearTimeout(this.cartridgeSwitchTimer);
        }
        this.cartridgeSwitchTimer = setTimeout(() => {
          this.cartridgeSwitchTimer = null;
          this.isFiring = false;
          if (typeof window !== 'undefined') {
            window.isFiring = false;
            if (window.state) window.state.isFiring = false;
          }
          const targetStillLoaded = (nextChamber === 1 ? this.chamber1 : this.chamber2) === ChamberState.LOADED;
          if (targetStillLoaded) {
            this.activeChamber = nextChamber;
            if (typeof window !== 'undefined') {
              window.activeCartridge = nextChamber;
              if (window.state) window.state.activeCartridge = nextChamber;
            }
            this.notify('LOG', { message: `Växlar automatiskt till laddad kammare (${this.activeChamber}).` });
            this.notify('CHAMBER_CHANGED');
            this.notify('DISPLAY_CHANGED');
            if (typeof window !== 'undefined' && typeof window.updateUI === 'function') {
              window.updateUI();
            }
          }
        }, 800);
      }

      this.notify('DARTS_FIRED', { chamber: firedChamber, ballistics: ballisticsResult });
      this.notify('DISPLAY_CHANGED');
      return { fired: true, chamber: firedChamber, ballistics: ballisticsResult };
    } else if (currentChamberState === ChamberState.FIRED) {
      const mode = this.lastCircuitClosed ? 'closed' : 'open';
      this.recordFiringEvent('RE_ENERGIZE', 'Avtryckare: Återaktiverar elström i avfyrade pilar', { circuitMode: mode });
      this.notify('LOG', { message: 'Båda patronerna avfyrade. Återaktiverar elström...' });
      this.startCycle('Återaktiverar el...', 'DARTS', { circuitMode: mode });
      return { fired: false, reason: 'RE_ENERGIZED' };
    } else {
      this.notify('LOG', { message: 'Tom kammare. (klick)' });
      return { fired: false, reason: 'EMPTY' };
    }
  }

  performKontaktstot(driveStunEval = null) {
    if (!this.hasBattery || this.isSafe || this.cycleTimer) return false;
    const isThreePoint = Boolean(driveStunEval && driveStunEval.threePointContact);
    this.lastCircuitClosed = true;
    this.recordFiringEvent(
      isThreePoint ? 'THREE_POINT_NMI' : 'DRIVE_STUN',
      isThreePoint ? '3-PUNKTSKONTAKT (Kontaktstöt + sond -> NMI)' : 'Kontaktstöt (Drive Stun — lokal smärtpåverkan)',
      { circuitMode: 'closed', threePointContact: isThreePoint }
    );
    this.notify('LOG', {
      message: isThreePoint
        ? "<span style='color:#2ecc71; font-weight:bold;'>⚡ 3-PUNKTSKONTAKT!</span> Kontaktstöt sluter krets mot fastsatt sond — Full NMI!"
        : "<span style='color:#e67e22; font-weight:bold;'>KONTAKTSTÖT! (Drive Stun — sluten krets)</span>"
    });
    this.startCycle(
      isThreePoint ? '3-punktskontakt: Full NMI!' : 'Kontaktstöt (Drive Stun)...',
      'DRIVE_STUN',
      { circuitMode: 'closed', threePointContact: isThreePoint }
    );
    return true;
  }

  reset() {
    this.stopCycle();
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.cartridgeSwitchTimer) {
      clearTimeout(this.cartridgeSwitchTimer);
      this.cartridgeSwitchTimer = null;
    }
    this.isFiring = false;
    this.triggerHeld = false;
    this.isHoldArc = false;
    this.isExtendedCycle = false;
    this.lastCircuitClosed = false;
    if (typeof window !== 'undefined') {
      window.isFiring = false;
      if (window.state) {
        window.state.isFiring = false;
        window.state.activeCartridge = 1;
      }
    }
    this.functionCheckMode = false;
    this.isFunkLocked = false;
    this.chamber1 = ChamberState.LOADED;
    this.chamber2 = ChamberState.LOADED;
    this.activeChamber = 1;
    this.shotsFired = 0;
    this.displayState = this.isSafe ? 'OFF' : 'ACTIVE';
    this.notify('LOG', { message: "♻️ <span style='color:#3498db; font-weight:bold;'>RESET: Vapnet återställt och omladdat (2/2 kassetter redo).</span>" });
    this.notify('RESET');
    this.notify('CASSETTE_CHANGED');
    this.notify('DISPLAY_CHANGED');
  }
}
