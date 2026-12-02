import test from 'node:test';
import assert from 'node:assert/strict';
import { TaserFSM, DeviceState, ChamberState } from '../js/fsm.js';

test('TaserFSM enforces battery & safety interlocks', () => {
  const fsm = new TaserFSM();
  assert.equal(fsm.getState(), DeviceState.UNPOWERED);

  // Cannot arm without battery
  assert.equal(fsm.toggleSafety(), false);
  assert.equal(fsm.isSafe, true);

  // Insert battery while safe
  assert.equal(fsm.toggleBattery(), true);
  assert.equal(fsm.hasBattery, true);
  assert.equal(fsm.getState(), DeviceState.SAFE);

  // Arm weapon
  assert.equal(fsm.toggleSafety(), true);
  assert.equal(fsm.isSafe, false);
  assert.equal(fsm.getState(), DeviceState.ACTIVE);

  // Cannot remove battery while armed
  assert.equal(fsm.toggleBattery(), false);
  assert.equal(fsm.hasBattery, true);

  // Re-safe weapon -> display turns OFF
  assert.equal(fsm.toggleSafety(), true);
  assert.equal(fsm.isSafe, true);
  assert.equal(fsm.displayState, 'OFF');
});

test('TaserFSM loads dual cartridges, switches chambers, and fires sequentially', () => {
  const fsm = new TaserFSM();
  fsm.toggleBattery();
  fsm.toggleCassette();

  assert.equal(fsm.chamber1, ChamberState.LOADED);
  assert.equal(fsm.chamber2, ChamberState.LOADED);
  assert.equal(fsm.activeChamber, 1);
  assert.equal(fsm.getEffectiveAngles().activeAngle, 12);

  // Arm and toggle active cartridge to C2 (3.5°)
  fsm.toggleSafety();
  fsm.toggleCartridge();
  assert.equal(fsm.activeChamber, 2);
  assert.equal(fsm.getEffectiveAngles().activeAngle, 3.5);

  // Switch back to C1 and fire
  fsm.toggleCartridge();
  assert.equal(fsm.activeChamber, 1);

  const firedChambers = [];
  fsm.pressTrigger((ch) => {
    firedChambers.push(ch);
    return { success: true };
  });

  assert.deepEqual(firedChambers, [1]);
  assert.equal(fsm.chamber1, ChamberState.FIRED);

  // Clean up any internal timers created by FSM and verify reload state
  fsm.reset();
  assert.equal(fsm.chamber1, ChamberState.LOADED);
  assert.equal(fsm.chamber2, ChamberState.LOADED);
  assert.equal(fsm.activeChamber, 1);
  assert.equal(fsm.shotsFired, 0);
  assert.equal(fsm.isFiring, false);
});

test('TaserFSM function check mode toggles inverted FUNK_MODE when armed', () => {
  const fsm = new TaserFSM();
  fsm.toggleBattery();
  fsm.toggleFunctionCheck();
  assert.equal(fsm.functionCheckMode, true);
  assert.equal(fsm.displayState, 'OFF'); // still safe

  fsm.toggleSafety();
  assert.equal(fsm.getState(), DeviceState.FUNK_MODE);
  assert.equal(fsm.displayState, 'FUNK_MODE');

  fsm.toggleSafety();
  assert.equal(fsm.isSafe, true);
  assert.equal(fsm.displayState, 'OFF');
  fsm.reset();
});

test('TaserFSM authentic TASER 7 controls: Hold-to-Arc, Safe Func Check inhibit, ARC re-energize, Trigger Override, LED & Firing Log', () => {
  const fsm = new TaserFSM();
  fsm.toggleBattery();
  fsm.toggleCassette();

  // 1. Safe Function Check inhibits loaded cartridges when pulling trigger
  fsm.pressDualWarning(); // Dual-ARC while safe prepares Function Check
  assert.equal(fsm.functionCheckMode, true);
  fsm.toggleSafety(); // Arm in FUNK_MODE
  const funcTrig = fsm.pressTrigger();
  assert.equal(funcTrig.fired, false);
  assert.equal(funcTrig.reason, 'FUNC_CHECK_SPARK');
  assert.equal(fsm.chamber1, ChamberState.LOADED);
  assert.equal(fsm.chamber2, ChamberState.LOADED);
  fsm.stopCycle();
  fsm.toggleFunctionCheck(); // Exit FUNK_MODE back to live ACTIVE

  // 2. Hold-to-Arc starts open-circuit arc and stops immediately on release
  assert.equal(fsm.startArcHold(), true);
  assert.equal(fsm.activeCircuitMode, 'open');
  assert.equal(fsm.isHoldArc, true);
  assert.equal(fsm.stopArcHold(), true);
  assert.equal(fsm.cycleTimer, null);

  // 3. LED Flashlight toggles independently while armed
  assert.equal(fsm.ledEnabled, true);
  assert.equal(fsm.toggleFlashlight(), false);
  assert.equal(fsm.ledEnabled, false);

  // 4. Fire Bay 1 (closed circuit), then ARC re-energizes Bay 1 WITHOUT firing Bay 2
  const shot1 = fsm.pressTrigger(() => ({ success: true, circuitClosed: true, spreadCm: 42 }));
  assert.equal(shot1.fired, true);
  assert.equal(fsm.chamber1, ChamberState.FIRED);
  assert.equal(fsm.chamber2, ChamberState.LOADED);

  // Simulate post-switch ready on Bay 2
  if (fsm.cartridgeSwitchTimer) clearTimeout(fsm.cartridgeSwitchTimer);
  fsm.cartridgeSwitchTimer = null;
  fsm.isFiring = false;
  fsm.activeChamber = 2;

  assert.equal(fsm.startArcHold(), true);
  assert.equal(fsm.cycleType, 'RE_ENERGIZE');
  assert.equal(fsm.activeCircuitMode, 'closed');
  assert.equal(fsm.chamber2, ChamberState.LOADED); // Bay 2 NOT fired by ARC!

  // 5. Trigger Override while cycling immediately fires loaded Bay 2!
  const shot2 = fsm.pressTrigger(() => ({ success: true, circuitClosed: true, crossConnect: true, spreadCm: 48 }));
  assert.equal(shot2.fired, true);
  assert.equal(shot2.chamber, 2);
  assert.equal(fsm.chamber2, ChamberState.FIRED);

  // 6. Firing Log captures all structured events & summary metrics
  const summary = fsm.getFiringLogSummary();
  assert.equal(summary.deployments, 2);
  assert.equal(summary.crossConnects, 1);
  assert.equal(summary.nmiAchieved, true);
  assert.ok(summary.entries.length >= 6);

  fsm.reset();
});

