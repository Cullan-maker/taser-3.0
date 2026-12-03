import test from 'node:test';
import assert from 'node:assert/strict';
import { TaserBallistics } from '../js/ballistics.js';

function makePoint(x, y, z) {
  return {
    x,
    y,
    z,
    distanceTo(other) {
      return Math.hypot(this.x - other.x, this.y - other.y, this.z - other.z);
    }
  };
}

test('TaserBallistics computes accurate chamber divergence angles (12° vs 3.5°)', () => {
  const b = new TaserBallistics();
  const c1 = b.calculateSpread(3.0, 1);
  const c2 = b.calculateSpread(3.0, 2);

  assert.equal(c1.angleDeg, 12);
  assert.equal(c2.angleDeg, 3.5);
  assert.ok(c1.spreadCm > 60 && c1.spreadCm < 66, `Expected ~63.8cm spread at 3m for C1, got ${c1.spreadCm}`);
  assert.ok(c2.spreadCm > 17 && c2.spreadCm < 20, `Expected ~18.3cm spread at 3m for C2, got ${c2.spreadCm}`);

  // Live spread scales monotonically with distance
  const nearPx = b.calculateLiveSpreadPx(1.5, 1, 760);
  const farPx = b.calculateLiveSpreadPx(4.5, 1, 760);
  assert.ok(farPx > nearPx);
});

test('TaserBallistics evaluateHit validates NMI spread, forbidden zones, and misses', () => {
  const b = new TaserBallistics();

  // Valid NMI hit in approved zone (30 cm spread)
  const good = b.evaluateHit({
    hit1: { point: makePoint(0, 1.3, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 1.0, 0), object: { name: 'Godkand_Zon' } },
    currentDistance: 3.0,
    heavyClothing: false
  });
  assert.equal(good.success, true);
  assert.ok(Math.abs(good.spreadCm - 30) < 0.01);

  // Too narrow spread (10 cm < 20 cm required at 3m)
  const narrow = b.evaluateHit({
    hit1: { point: makePoint(0, 1.3, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 1.2, 0), object: { name: 'Godkand_Zon' } },
    currentDistance: 3.0
  });
  assert.equal(narrow.success, false);
  assert.equal(narrow.isZoneFailure, false);

  // Forbidden zone (head)
  const headHit = b.evaluateHit({
    hit1: { point: makePoint(0, 1.7, 0), object: { name: 'Huvud' } },
    hit2: { point: makePoint(0, 1.3, 0), object: { name: 'Godkand_Zon' } },
    currentDistance: 3.0
  });
  assert.equal(headHit.success, false);
  assert.equal(headHit.isZoneFailure, true);

  // Wall miss
  const wallMiss = b.evaluateHit({
    hit1: { point: makePoint(0, 1.3, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 1.0, 0), object: { name: 'Godkand_Zon' } },
    hitWall2: true
  });
  assert.equal(wallMiss.success, false);
});

test('TaserBallistics enforces 7.6m max range, Adaptive Cross-Connect, and 3-Point Contact NMI', () => {
  const b = new TaserBallistics();

  // Out of wire range (> 7.6m / 25 ft)
  const tooFar = b.evaluateHit({
    hit1: { point: makePoint(0, 1.3, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 0.9, 0), object: { name: 'Godkand_Zon' } },
    currentDistance: 8.0,
    chamber: 1
  });
  assert.equal(tooFar.success, false);
  assert.equal(tooFar.outOfRange, true);
  assert.equal(tooFar.circuitClosed, false);

  // Shot 1 (Bay 1): top probe hits torso, bottom probe misses (wall) -> No NMI yet
  const shot1 = b.evaluateHit({
    hit1: { point: makePoint(0, 1.35, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 0.9, 0), object: { name: 'Godkand_Zon' } },
    hitWall2: true,
    currentDistance: 3.0,
    chamber: 1
  });
  assert.equal(shot1.success, false);
  assert.equal(shot1.circuitClosed, false);

  // Drive Stun (3-Point Contact) while 1 probe from Bay 1 is embedded -> Full NMI!
  const driveStunNmi = b.evaluateDriveStun();
  assert.equal(driveStunNmi.success, true);
  assert.equal(driveStunNmi.threePointContact, true);
  assert.equal(driveStunNmi.circuitClosed, true);

  // Shot 2 (Bay 2): only bottom probe hits thigh (top misses) -> Adaptive Cross-Connect bridges Bay 1 + Bay 2!
  const shot2 = b.evaluateHit({
    hit1: { point: makePoint(0, 1.4, 0), object: { name: 'Godkand_Zon' } },
    hit2: { point: makePoint(0, 0.85, 0), object: { name: 'Godkand_Zon' } },
    hitWall1: true,
    currentDistance: 3.0,
    chamber: 2
  });
  assert.equal(shot2.success, true);
  assert.equal(shot2.crossConnect, true);
  assert.equal(shot2.circuitClosed, true);
  assert.equal(shot2.nmiQuality, 'OPTIMAL');

  // After resetProbes(), Drive Stun without embedded probes is pain-compliance only (no NMI)
  b.resetProbes();
  const dryDriveStun = b.evaluateDriveStun();
  assert.equal(dryDriveStun.success, false);
  assert.equal(dryDriveStun.threePointContact, false);
  assert.equal(dryDriveStun.circuitClosed, true);
});

test('calculateNdcCoordinates preserves true angular spread independent of viewport height (4.3m @ 12° => ~92cm)', () => {
  const b = new TaserBallistics();
  const fovDeg = 50;
  const halfFovTan = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);

  const mobile = b.calculateNdcCoordinates(4.3, 1, 320, 0, 390, 12, fovDeg);
  const desktop = b.calculateNdcCoordinates(4.3, 1, 1080, 0, 1920, 12, fovDeg);

  // NDC vertical drop must be identical across 320px and 1080px viewports (no desktop shrinking bug!)
  assert.ok(Math.abs(mobile.ndc2.y - desktop.ndc2.y) < 1e-6);

  // Projected physical spread at 4.3m must match HUD spread (~91-93 cm, NOT 15.2 cm!)
  const projectedSpreadCm = Math.abs(desktop.ndc2.y) * 4.3 * halfFovTan * 100;
  assert.ok(projectedSpreadCm > 90 && projectedSpreadCm < 96, `Expected ~92cm projected spread at 4.3m (12°), got ${projectedSpreadCm.toFixed(1)}cm`);
  assert.ok(Math.abs(projectedSpreadCm - desktop.spreadInfo.spreadCm) < 2.5);
});


