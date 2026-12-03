/**
 * TASER 7 Ballistic, Adaptive Cross-Connect & Zone Evaluation Engine
 * Models Axon TASER 7 dual-cartridge angles (12° CQB / 3.5° Standoff),
 * 7.6 m (25 ft) maximum wire range, Adaptive Cross-Connect between bays,
 * 3-Point Contact (Drive Stun + embedded probe), and 30 cm optimal NMI spread.
 */

export const MAX_WIRE_RANGE_METERS = 7.6; // Axon TASER 7 max tether length (25 ft)
export const OPTIMAL_NMI_SPREAD_CM = 30.0; // Axon 12-inch (~30 cm) NMI benchmark

function distance3D(p1, p2) {
  if (!p1 || !p2) return 0;
  if (typeof p1.distanceTo === 'function') {
    return p1.distanceTo(p2);
  }
  const dx = (p1.x || 0) - (p2.x || 0);
  const dy = (p1.y || 0) - (p2.y || 0);
  const dz = (p1.z || 0) - (p2.z || 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export class TaserBallistics {
  constructor() {
    this.baseCalibrationDistance = 3.0; // meters
    this.maxRangeMeters = MAX_WIRE_RANGE_METERS;
    this.activeProbes = []; // Embedded probes across chambers for Adaptive Cross-Connect & 3-Point Contact
  }

  resetProbes() {
    this.activeProbes = [];
  }

  getConnectedApprovedProbes() {
    return this.activeProbes.filter((p) => p.isConnected && p.isApproved);
  }

  calculateSpread(distance, chamber = 1, angleDegOverride = null) {
    const safeDist = Math.max(0.5, parseFloat(distance) || 3.0);
    const angleDeg = (typeof angleDegOverride === 'number' && !isNaN(angleDegOverride))
      ? angleDegOverride
      : (chamber === 1 ? 12 : 3.5);
    const angleRad = (angleDeg * Math.PI) / 180;
    const spreadMeters = safeDist * Math.tan(angleRad);
    const spreadCm = spreadMeters * 100;
    const outOfRange = safeDist > this.maxRangeMeters;

    // Visual drop on screen calculation
    const baseScale = 0.5;
    let scaleFactor = (3.0 / safeDist) * baseScale;
    scaleFactor = Math.min(Math.max(scaleFactor, 0.1), 5.0);

    const basePixelDrop = angleDeg >= 10 ? 141.7 : 40.7;
    const visualDropPx = Math.min(basePixelDrop * scaleFactor, 140);

    return {
      distanceMeters: safeDist,
      angleDeg,
      spreadMeters,
      spreadCm,
      visualDropPx,
      outOfRange
    };
  }

  /**
   * Dynamic Live-AI HUD spread in pixels:
   * Scales continuously and monotonically with measured distance (farther target => larger spread)
   * and matches weapon chamber divergence angle (12° vs 3.5°).
   */
  calculateLiveSpreadPx(distance, chamber = 1, viewportHeight = 760, angleDegOverride = null) {
    const safeDist = Math.max(0.5, Math.min(8.5, parseFloat(distance) || 3.0));
    const angleDeg = (typeof angleDegOverride === 'number' && !isNaN(angleDegOverride))
      ? angleDegOverride
      : (chamber === 1 ? 12 : 3.5);
    const angleRad = (angleDeg * Math.PI) / 180;
    const spreadMeters = safeDist * Math.tan(angleRad);
    const vpH = Math.max(240, Number(viewportHeight) || 760);
    const vpScale = Math.max(0.7, Math.min(1.3, vpH / 760));

    // At 1.0m: C1 ~38px / C2 ~21px; at 3.0m: C1 ~87px / C2 ~35px; at 6.0m: C1 ~161px / C2 ~56px
    const rawPx = (14 + spreadMeters * 115) * vpScale;
    return Math.min(Math.max(rawPx, 14), vpH * 0.36);
  }

  calculateNdcCoordinates(distance, chamber, viewportHeight = 320, tiltDeg = 0, viewportWidth = viewportHeight, angleDegOverride = null, cameraFovDeg = 50) {
    const spreadInfo = this.calculateSpread(distance, chamber, angleDegOverride);
    const ndc1 = { x: 0, y: 0 }; // Top dart aligned with central aim

    // True perspective angular projection matching 3D camera FOV + gravity ballistic drop > 3.0m
    const safeDist = spreadInfo.distanceMeters;
    const gravDropDeg = safeDist > 3.0 ? Math.pow(safeDist - 3.0, 2) * 0.12 : 0;
    const safeFovDeg = Math.max(20, Math.min(110, Number(cameraFovDeg) || 50));
    const halfFovTan = Math.tan(((safeFovDeg * 0.5) * Math.PI) / 180);
    const effectiveAngleRad = ((spreadInfo.angleDeg + gravDropDeg) * Math.PI) / 180;
    const ballisticDrop = Math.tan((gravDropDeg * Math.PI) / 180) / halfFovTan;
    const totalDropNdcY = Math.tan(effectiveAngleRad) / halfFovTan;

    const tiltRad = ((Number(tiltDeg) || 0) * Math.PI) / 180;
    const aspectRatio = (viewportHeight > 0 && viewportWidth > 0) ? (viewportHeight / viewportWidth) : 1;

    const ndc2 = {
      x: -Math.sin(tiltRad) * totalDropNdcY * aspectRatio,
      y: -Math.cos(tiltRad) * totalDropNdcY
    };

    return { ndc1, ndc2, spreadInfo, ballisticDrop };
  }

  _minSpreadThreshold(currentDistance, isLiveAR) {
    let minSpreadCm = isLiveAR ? 3.0 : 20.0;
    if (!isLiveAR) {
      if (currentDistance > 7.0) {
        minSpreadCm = 20.0 + (currentDistance - 7.0) * 2;
      } else if (currentDistance < 2.0) {
        minSpreadCm = 15.0;
      }
    }
    return minSpreadCm;
  }

  _classifyNmiQuality(spreadCm, p1, p2) {
    // Split hemisphere check (one probe above waist ~0.95m, one below)
    const splitHemisphere =
      p1 && p2 && typeof p1.y === 'number' && typeof p2.y === 'number' &&
      ((p1.y >= 0.95 && p2.y < 0.95) || (p2.y >= 0.95 && p1.y < 0.95));
    if (spreadCm >= OPTIMAL_NMI_SPREAD_CM || splitHemisphere) {
      return { nmiQuality: 'OPTIMAL', splitHemisphere };
    }
    return { nmiQuality: 'EFFECTIVE', splitHemisphere: false };
  }

  _findAdaptiveCrossConnect(chamber, minSpreadCm, isLiveAR, ballisticSpreadCm) {
    if (chamber !== 1 && chamber !== 2) return null;
    const connected = this.getConnectedApprovedProbes();
    if (connected.length < 2) return null;

    let bestPair = null;
    let bestSpreadCm = 0;

    for (let i = 0; i < connected.length; i++) {
      for (let j = i + 1; j < connected.length; j++) {
        const a = connected[i];
        const b = connected[j];
        // Adaptive Cross-Connect bridges probes across different cartridges (Bay 1 <-> Bay 2)
        if (a.chamber === b.chamber) continue;
        const rawCm = distance3D(a.point, b.point) * 100;
        const effectiveCm = isLiveAR ? Math.max(rawCm, Number(ballisticSpreadCm) || 0) : rawCm;
        if (effectiveCm > bestSpreadCm) {
          bestSpreadCm = effectiveCm;
          bestPair = [a, b];
        }
      }
    }

    if (bestPair && bestSpreadCm >= minSpreadCm) {
      const { nmiQuality, splitHemisphere } = this._classifyNmiQuality(
        bestSpreadCm,
        bestPair[0].point,
        bestPair[1].point
      );
      return {
        success: true,
        circuitClosed: true,
        crossConnect: true,
        outOfRange: false,
        spreadCm: bestSpreadCm,
        nmiQuality,
        splitHemisphere,
        isZoneFailure: false,
        reason: `ADAPTIVE CROSS-CONNECT! Ström korskopplad mellan kammare 1 & 2 (${bestSpreadCm.toFixed(1)} cm) — Full NMI uppnådd.`
      };
    }
    return null;
  }

  evaluateHit({
    hit1,
    hit2,
    hitWall1 = false,
    hitWall2 = false,
    currentDistance = 3.0,
    heavyClothing = false,
    isLiveAR = false,
    ballisticSpreadCm = null,
    chamber = null,
    rng = Math.random
  }) {
    const safeDist = Math.max(0.5, parseFloat(currentDistance) || 3.0);

    // 1. Maximum TASER 7 wire tether range check (7.6 m / 25 ft)
    if (safeDist > this.maxRangeMeters) {
      return {
        success: false,
        circuitClosed: false,
        crossConnect: false,
        outOfRange: true,
        spreadCm: null,
        isZoneFailure: false,
        reason: `UTOM RÄCKVIDD (${safeDist.toFixed(1)} m > ${this.maxRangeMeters} m / 25 ft): Trådarna nådde inte målet.`
      };
    }

    const minSpreadCm = this._minSpreadThreshold(safeDist, isLiveAR);

    // Register individual embedded probes when chamber tracking is active (1 or 2)
    const probe1Valid = Boolean(hit1 && !hitWall1 && hit1.point);
    const probe2Valid = Boolean(hit2 && !hitWall2 && hit2.point);
    const obj1Name = hit1 && hit1.object ? hit1.object.name : '';
    const obj2Name = hit2 && hit2.object ? hit2.object.name : '';

    // Heavy clothing impedance evaluated per probe in 3D mode (allows single-probe disconnect + Cross-Connect!)
    const p1Connected = probe1Valid && (isLiveAR || !heavyClothing || rng() <= 0.85);
    const p2Connected = probe2Valid && (isLiveAR || !heavyClothing || rng() <= 0.85);

    if (chamber === 1 || chamber === 2) {
      if (probe1Valid) {
        this.activeProbes.push({
          chamber,
          slot: 'top',
          point: hit1.point,
          zoneName: obj1Name,
          isApproved: obj1Name === 'Godkand_Zon',
          isConnected: p1Connected
        });
      }
      if (probe2Valid) {
        this.activeProbes.push({
          chamber,
          slot: 'bottom',
          point: hit2.point,
          zoneName: obj2Name,
          isApproved: obj2Name === 'Godkand_Zon',
          isConnected: p2Connected
        });
      }
    }

    // Forbidden Zone Check (always takes safety priority when a probe lands in head/neck/groin)
    let badZone = null;
    if (probe1Valid && obj1Name && obj1Name !== 'Godkand_Zon') badZone = obj1Name;
    if (probe2Valid && obj2Name && obj2Name !== 'Godkand_Zon') badZone = obj2Name;

    if (badZone) {
      const distMeters = probe1Valid && probe2Valid ? distance3D(hit1.point, hit2.point) : null;
      return {
        success: false,
        circuitClosed: Boolean(p1Connected && p2Connected),
        crossConnect: false,
        outOfRange: false,
        spreadCm: distMeters !== null ? distMeters * 100 : null,
        isZoneFailure: true,
        reason: `Träff i förbjuden zon (${badZone}).`
      };
    }

    // Check if one or both probes missed the target or struck wall/floor
    if (!hit1 || !hit2 || hitWall1 || hitWall2) {
      // Adaptive Cross-Connect fallback: if at least 1 probe connected here and bridges to other chamber!
      const crossResult = this._findAdaptiveCrossConnect(chamber, minSpreadCm, isLiveAR, ballisticSpreadCm);
      if (crossResult) return crossResult;

      const reason = (hitWall1 || hitWall2)
        ? 'En eller båda pilarna missade kroppen (Vägg/Golv).'
        : 'En eller båda pilarna missade målet.';
      return {
        success: false,
        circuitClosed: false,
        crossConnect: false,
        outOfRange: false,
        spreadCm: null,
        isZoneFailure: false,
        reason
      };
    }

    // Distance between probe entry points on the 3D model or calibrated Live AR spread
    const distMeters = distance3D(hit1.point, hit2.point);
    const rawSpreadCm = distMeters * 100;
    const spreadCm = isLiveAR
      ? Math.max(rawSpreadCm, Number(ballisticSpreadCm) || 0)
      : rawSpreadCm;

    // Heavy clothing disconnect check
    if (!p1Connected || !p2Connected) {
      // Try Adaptive Cross-Connect if the remaining connected probe bridges to the other bay
      const crossResult = this._findAdaptiveCrossConnect(chamber, minSpreadCm, isLiveAR, ballisticSpreadCm);
      if (crossResult) return crossResult;

      return {
        success: false,
        circuitClosed: false,
        crossConnect: false,
        outOfRange: false,
        spreadCm,
        isZoneFailure: false,
        reason: 'DISCONNECT: Tjocka kläder blockerar elektrisk krets (öppen krets — skjut kammare 2 för Cross-Connect).'
      };
    }

    // Minimum Spread Threshold
    if (spreadCm < minSpreadCm) {
      // Even if this shot's spread is tight, Cross-Connect to the other chamber can still bridge >= minSpreadCm!
      const crossResult = this._findAdaptiveCrossConnect(chamber, minSpreadCm, isLiveAR, ballisticSpreadCm);
      if (crossResult) return crossResult;

      return {
        success: false,
        circuitClosed: true, // Circuit IS closed through body, but spread is too narrow for full NMI
        crossConnect: false,
        outOfRange: false,
        spreadCm,
        isZoneFailure: false,
        reason: `För tät spridning (${spreadCm.toFixed(1)} cm). Krävs minst ${minSpreadCm.toFixed(1)} cm för NMI (sluten krets — endast smärtpåverkan).`
      };
    }

    const { nmiQuality, splitHemisphere } = this._classifyNmiQuality(spreadCm, hit1.point, hit2.point);
    const qualityTag = splitHemisphere
      ? 'Optimal NMI (split-hemisphere över midjelinjen).'
      : (nmiQuality === 'OPTIMAL' ? 'Optimal NMI (≥ 30 cm / 12").' : 'Full NMI uppnådd.');

    return {
      success: true,
      circuitClosed: true,
      crossConnect: false,
      outOfRange: false,
      spreadCm,
      nmiQuality,
      splitHemisphere,
      isZoneFailure: false,
      reason: `Träff i godkänd zon. ${qualityTag}`
    };
  }

  /**
   * Evaluates Drive Stun (Kontaktstöt):
   * - If ≥ 1 connected approved probe is embedded, TASER 7 completes a 3-Point Contact circuit -> Full NMI!
   * - Otherwise, Drive Stun delivers closed-circuit localized pain compliance only.
   */
  evaluateDriveStun() {
    const connected = this.getConnectedApprovedProbes();
    if (connected.length >= 1) {
      return {
        success: true,
        circuitClosed: true,
        threePointContact: true,
        painComplianceOnly: false,
        reason: '3-PUNKTSKONTAKT (NMI)! Kontaktstöt sluter krets mot fastsatt sond — Full NMI uppnådd.'
      };
    }
    return {
      success: false,
      circuitClosed: true,
      threePointContact: false,
      painComplianceOnly: true,
      reason: 'Kontaktstöt (sluten krets — lokal smärtpåverkan, ingen NMI utan fastsatt sond).'
    };
  }
}
