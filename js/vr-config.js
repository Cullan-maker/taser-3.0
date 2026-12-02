/**
 * TASER 7 VR Configuration, Input Mappings & Scenario Registry
 * Extracted from js/vr.js for modularity, reuse, and automated testing.
 */

export const VR_CAMERA_FOV = 90;
export const VR_EYE_SEPARATION = 0.072;
export const WEAPON_VR_SCALE = 2.2;
export const WEAPON_FALLBACK_Z = -0.48;
export const GAMEPAD_MAP_STORAGE_KEY = 'taser7_vr_gamepad_map_v2';
export const WEAPON_MODE_STORAGE_KEY = 'taser7_vr_weapon_mode_v1';

/**
 * Redigerbar samlad kontrollmappning för extern Bluetooth-joystick / VR-fjärrkontroll
 * (stöder HTML5 Gamepad API, HID-tangentbord & musknapp i capture-läge).
 */
export const INPUT_MAP = Object.freeze({
  fire: Object.freeze({
    gamepadButtons: [0, 7], // Knapp 0 (A/Trigger) eller Knapp 7 (R2)
    hidCodes: ['Space', 'KeyJ', 'KeyZ'],
    mouseButtons: [0]       // MouseLeft (utanför UI-knappar i skarpt läge)
  }),
  safety: Object.freeze({
    gamepadButtons: [1, 3], // Knapp 1 (B) eller Knapp 3 (Y)
    hidCodes: ['KeyB', 'KeyX', 'KeyC', 'KeyM', 'Escape', 'Backspace']
  }),
  arc: Object.freeze({
    gamepadButtons: [2, 5], // Knapp 2 (X) eller Knapp 5 (R1)
    hidCodes: ['Enter', 'NumpadEnter']
  }),
  confirm: Object.freeze({
    gamepadButtons: [10, 11], // L3 / R3 spakklick
    hidCodes: ['Enter', 'NumpadEnter', 'KeyY', 'KeyA']
  }),
  move: Object.freeze({
    gamepadAxes: [0, 1],
    deadzone: 0.15,
    gamepadDpad: { up: 12, down: 13, left: 14, right: 15 },
    hidUp: ['ArrowUp', 'KeyW'],
    hidDown: ['ArrowDown', 'KeyS'],
    hidLeft: ['ArrowLeft', 'KeyA'],
    hidRight: ['ArrowRight', 'KeyD']
  }),
  cassette: Object.freeze({
    gamepadButtons: [4],
    hidCodes: ['KeyQ', 'Tab']
  }),
  reset: Object.freeze({
    gamepadButtons: [9],
    hidCodes: ['KeyR']
  })
});

/**
 * Standardmappning för Gamepad API (används även i kalibreringsmodal & localStorage).
 */
export const DEFAULT_GAMEPAD_MAP = Object.freeze({
  fire: [...INPUT_MAP.fire.gamepadButtons],
  safety: [...INPUT_MAP.safety.gamepadButtons],
  cassette: INPUT_MAP.cassette.gamepadButtons[0],
  arc: [...INPUT_MAP.arc.gamepadButtons],
  confirm: [...INPUT_MAP.confirm.gamepadButtons],
  reset: INPUT_MAP.reset.gamepadButtons[0]
});

export function normalizeMappingValue(val) {
  if (Array.isArray(val)) {
    const clean = val.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0);
    return clean.length === 1 ? clean[0] : (clean.length > 1 ? clean : []);
  }
  const num = Number(val);
  return Number.isInteger(num) && num >= 0 ? num : 0;
}

export function loadGamepadMap(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  const base = {
    fire: [...DEFAULT_GAMEPAD_MAP.fire],
    safety: [...DEFAULT_GAMEPAD_MAP.safety],
    cassette: DEFAULT_GAMEPAD_MAP.cassette,
    arc: [...DEFAULT_GAMEPAD_MAP.arc],
    confirm: [...DEFAULT_GAMEPAD_MAP.confirm],
    reset: DEFAULT_GAMEPAD_MAP.reset
  };
  try {
    if (storage && typeof storage.getItem === 'function') {
      const raw = storage.getItem(GAMEPAD_MAP_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const key of Object.keys(base)) {
            if (parsed[key] !== undefined) {
              base[key] = normalizeMappingValue(parsed[key]);
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('[VR Gamepad] Kunde inte läsa sparad mappning:', err);
  }
  return base;
}

export const GAMEPAD_MAP = loadGamepadMap();

export function isButtonMapped(buttonIndex, mappingValue) {
  if (Array.isArray(mappingValue)) {
    return mappingValue.includes(buttonIndex);
  }
  return Number(mappingValue) === buttonIndex;
}

export function formatMappingLabel(mappingValue) {
  if (Array.isArray(mappingValue)) {
    return mappingValue.length ? `KNAPP ${mappingValue.join(', ')}` : 'EJ MAPPAD';
  }
  return Number.isInteger(Number(mappingValue)) ? `KNAPP ${mappingValue}` : 'EJ MAPPAD';
}

/**
 * Spegling av samtliga övningar / scenarier från mobilversionen för VR-huvudmenyn.
 */
export const VR_SCENARIOS = Object.freeze([
  {
    id: 'static',
    type: 'static',
    title: '1. FRI ÖVNING / 3D-MÅL',
    badge: 'STATISK PROCEDURFAS',
    accent: '#2ecc71',
    threatLevel: 1,
    isScenarioActive: false,
    description: 'Statisk 3D-figur på golvet • C1 (12°) / C2 (3.5°), funktionskontroll & pricksäkerhet'
  },
  {
    id: 'charging',
    type: 'charging',
    title: '2. KNIVANGREPP / AKUT NÖDVÄRN',
    badge: 'FRAMSTORMANDE HOT',
    accent: '#e74c3c',
    threatLevel: 4,
    isScenarioActive: true,
    description: 'Aggressivt framstormande mål • Fäll med NMI innan < 0.8 m • "El, el, el!"'
  },
  {
    id: 'moving',
    type: 'moving',
    title: '3. VERBALT MOTSTÅND / BETVINGANDE',
    badge: 'RÖRLIGT MÅL & RÖST',
    accent: '#3498db',
    threatLevel: 3,
    isScenarioActive: true,
    description: 'Rörligt mål & eskalering • "Släpp kniven!", "Lägg dig ner!", "Backa!" • NMI >= 10 cm'
  },
  {
    id: 'live-ai',
    type: 'live-ai',
    title: '4. MARKÖR-SYNKAT LÄGE (LIVE AI)',
    badge: 'VERKLIG PERSON',
    accent: '#FCBE00',
    threatLevel: 0,
    isScenarioActive: false,
    description: 'BlazePose-kamera mot verklig person • Synkar träffar i realtid till Markör-mobil'
  }
]);
