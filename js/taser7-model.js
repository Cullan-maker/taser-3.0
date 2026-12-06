/**
 * Sculpted Procedural 3D Axon TASER 7 Model Builder
 * High-visibility Axon Safety Yellow beveled polymer receiver, ergonomic textured
 * black overmolded pistol grip with finger grooves & trigger guard, multi-barrel
 * dual-bay smart cartridge front assembly (4 probe bores), recessed rear OLED CID
 * display, ambidextrous safety & ARC switches, fiber-optic iron sights, and
 * removable tactical battery pack.
 */

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Shared live 3D CID OLED renderer mirroring the exact #taser-display HUD:
 * - Powered off / SAFE: deep OLED black glass with subtle frame
 * - SYNC: firmware sync banner
 * - ACTIVE CYCLE: live seconds countdown + mode sub-tag (SLUTEN 22Hz / ÖPPEN ARC / FUNK TEST / FÖRLÄNGD!)
 * - ARMED / FUNK_MODE: Bay 1 (loaded / fired X / empty dashed slash) + 5-bar vertical battery + Bay 2 + active underline
 */
export function renderTaser7CIDCanvas(ctx, w, h, state = {}) {
  if (!ctx || !w || !h) return;

  const hasBattery = Boolean(state.hasBattery);
  const isSafe = state.isSafe !== false;

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  // OFF when unpowered or on SAFE
  if (!hasBattery || isSafe) {
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#151b24';
    ctx.lineWidth = Math.max(3, Math.round(w * 0.01));
    drawRoundedRectPath(ctx, 6, 6, w - 12, h - 12, 16);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const isFunk = Boolean(state.isFunk);
  const stealth = Boolean(state.stealth);
  const bg = isFunk ? '#FCBE00' : '#05070a';
  const fg = isFunk
    ? '#050505'
    : (stealth ? 'rgba(255, 228, 0, 0.36)' : '#ffe600');

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle OLED glass rim
  ctx.strokeStyle = isFunk ? '#111111' : (stealth ? 'rgba(255, 228, 0, 0.22)' : 'rgba(255, 228, 0, 0.35)');
  ctx.lineWidth = Math.max(3, Math.round(w * 0.008));
  drawRoundedRectPath(ctx, 5, 5, w - 10, h - 10, 14);
  ctx.stroke();

  if (!isFunk && !stealth) {
    ctx.shadowColor = 'rgba(255, 228, 0, 0.45)';
    ctx.shadowBlur = 10;
  }

  // Firmware sync mode
  if (state.syncing) {
    ctx.fillStyle = fg;
    ctx.font = `800 ${Math.round(h * 0.22)}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fw = state.firmwareVersion ? `SYNC FW ${state.firmwareVersion}` : 'SYNC FW';
    ctx.fillText(fw, w / 2, h / 2);
    ctx.restore();
    return;
  }

  // Active electrical cycle countdown
  const cycleCount = Number(state.cycleCount) || 0;
  if (cycleCount > 0) {
    const isExtended = Boolean(state.cycleExtended) || cycleCount > 5;
    const textColor = isExtended && !isFunk ? '#ff4444' : fg;
    if (isExtended && !isFunk) {
      ctx.shadowColor = 'rgba(255, 68, 68, 0.65)';
      ctx.shadowBlur = 14;
    }
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(h * 0.42)}px monospace`;
    ctx.fillText(`${cycleCount} SEK`, w / 2, h * 0.42);

    const tag = state.cycleTag || (isFunk ? 'FUNK TEST' : (isExtended ? 'FÖRLÄNGD!' : 'ÖPPEN ARC'));
    ctx.font = `800 ${Math.round(h * 0.16)}px monospace`;
    ctx.fillText(String(tag).toUpperCase(), w / 2, h * 0.78);
    ctx.restore();
    return;
  }

  const normalizeChamber = (val) => {
    if (val === true) return 'loaded';
    if (val === false) return 'empty';
    const s = String(val || 'empty').toLowerCase();
    if (s === 'loaded' || s === 'fired' || s === 'empty') return s;
    return 'empty';
  };

  const ch1 = normalizeChamber(state.ch1);
  const ch2 = normalizeChamber(state.ch2);
  const activeCh = Number(state.activeCh) === 2 ? 2 : (Number(state.activeCh) === 1 ? 1 : 0);

  // Bay icon renderer matching #taser-display SVG states exactly
  const drawBayIcon = (cx, chamberState, isActive) => {
    const boxSize = Math.round(h * 0.44);
    const bx = Math.round(cx - boxSize / 2);
    const by = Math.round(h * 0.18);
    const r = Math.round(boxSize * 0.12);

    ctx.save();
    const dimmedIcon = chamberState === 'empty' || chamberState === 'fired';
    ctx.globalAlpha = dimmedIcon && !isActive ? 0.68 : 1.0;
    ctx.strokeStyle = fg;
    ctx.fillStyle = fg;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = isActive ? Math.max(7, Math.round(h * 0.042)) : Math.max(5, Math.round(h * 0.032));

    if (chamberState === 'empty') {
      // Empty bay: dashed rounded square + diagonal slash (/)
      ctx.setLineDash([Math.round(boxSize * 0.18), Math.round(boxSize * 0.12)]);
      drawRoundedRectPath(ctx, bx, by, boxSize, boxSize, r);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.moveTo(bx + boxSize * 0.20, by + boxSize * 0.80);
      ctx.lineTo(bx + boxSize * 0.80, by + boxSize * 0.20);
      ctx.stroke();
    } else if (chamberState === 'fired') {
      // Fired bay: solid rounded square + bold X cross
      drawRoundedRectPath(ctx, bx, by, boxSize, boxSize, r);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(bx + boxSize * 0.21, by + boxSize * 0.21);
      ctx.lineTo(bx + boxSize * 0.79, by + boxSize * 0.79);
      ctx.moveTo(bx + boxSize * 0.79, by + boxSize * 0.21);
      ctx.lineTo(bx + boxSize * 0.21, by + boxSize * 0.79);
      ctx.stroke();
    } else {
      // Loaded bay: solid clean rounded square
      drawRoundedRectPath(ctx, bx, by, boxSize, boxSize, r);
      ctx.stroke();
    }
    ctx.restore();

    // Glowing active chamber underline directly below selected bay
    if (isActive) {
      const barW = Math.round(boxSize * 1.08);
      const barH = Math.max(9, Math.round(h * 0.068));
      const barX = Math.round(cx - barW / 2);
      const barY = Math.round(by + boxSize + h * 0.10);
      ctx.fillStyle = fg;
      drawRoundedRectPath(ctx, barX, barY, barW, barH, Math.round(barH / 2));
      ctx.fill();
    }
  };

  drawBayIcon(w * 0.24, ch1, activeCh === 1);
  drawBayIcon(w * 0.76, ch2, activeCh === 2);

  // Center vertical 5-bar battery icon matching #taser-display
  const battW = Math.round(w * 0.125);
  const battH = Math.round(h * 0.62);
  const battX = Math.round(w * 0.5 - battW / 2);
  const battY = Math.round(h * 0.21);
  const nubW = Math.round(battW * 0.44);
  const nubH = Math.round(h * 0.065);
  const bars = Math.max(0, Math.min(5, state.battBars ?? 5));
  const battColor = (!isFunk && bars <= 1) ? '#ff4757' : fg;

  ctx.strokeStyle = battColor;
  ctx.fillStyle = battColor;
  ctx.lineWidth = Math.max(4, Math.round(h * 0.028));

  // Battery terminal nub
  drawRoundedRectPath(ctx, Math.round(w * 0.5 - nubW / 2), battY - nubH - 2, nubW, nubH + 2, 4);
  ctx.fill();

  // Battery housing
  drawRoundedRectPath(ctx, battX, battY, battW, battH, 8);
  ctx.stroke();

  // 5 discrete horizontal battery segments (bottom-up)
  const padX = Math.max(6, Math.round(battW * 0.14));
  const padY = Math.max(7, Math.round(battH * 0.08));
  const segGap = Math.max(4, Math.round(battH * 0.045));
  const segH = (battH - padY * 2 - segGap * 4) / 5;
  for (let i = 0; i < 5; i++) {
    const sy = battY + battH - padY - (i + 1) * segH - i * segGap;
    if (i < bars) {
      ctx.fillStyle = battColor;
      ctx.fillRect(battX + padX, sy, battW - padX * 2, segH);
    } else {
      ctx.fillStyle = isFunk ? 'rgba(5, 5, 5, 0.18)' : 'rgba(255, 230, 0, 0.12)';
      ctx.fillRect(battX + padX, sy, battW - padX * 2, segH);
    }
  }

  ctx.restore();
}

function createStippleBumpTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#606060';
  ctx.fillRect(0, 0, 128, 128);

  // Fine tactical diamond-stipple knurling pattern
  for (let y = 0; y < 128; y += 4) {
    const rowShift = ((y / 4) % 2) * 2;
    for (let x = 0; x < 128; x += 4) {
      const shade = 135 + ((x * 17 + y * 31) % 75);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect((x + rowShift) % 128, y, 2, 2);
      ctx.fillStyle = '#252525';
      ctx.fillRect((x + rowShift + 2) % 128, y + 2, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 5);
  return tex;
}

function createPolymerGrainBumpTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(128, 128);
  const data = img.data;
  for (let i = 0; i < 128 * 128; i++) {
    // Deterministic fine injection-molded glass-filled nylon texture
    const hash = Math.sin(i * 12.9898 + (i % 128) * 78.233) * 43758.5453;
    const n = hash - Math.floor(hash);
    const v = Math.floor(112 + n * 38);
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  return tex;
}

function createBrushedMetalBumpTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y++) {
    const shade = 110 + ((y * 37) % 36);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(0, y, 128, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  return tex;
}

function createSideMarkingTexture(THREE, mirror = false) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 64);

  if (mirror) {
    ctx.translate(256, 0);
    ctx.scale(-1, 1);
  }

  // Dark recessed nameplate badge along the yellow flank
  ctx.fillStyle = '#14171d';
  ctx.fillRect(10, 14, 168, 36);
  ctx.strokeStyle = '#333a47';
  ctx.lineWidth = 2;
  ctx.strokeRect(11, 15, 166, 34);

  // Crisp TASER 7 typography + signature yellow accent bar
  ctx.fillStyle = '#fcbe00';
  ctx.fillRect(16, 20, 6, 24);
  ctx.fillStyle = '#e5e7eb';
  ctx.font = 'bold 21px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('TASER', 28, 33);
  ctx.fillStyle = '#fcbe00';
  ctx.font = 'bold 23px sans-serif';
  ctx.fillText('7', 112, 33);

  // Subtle high-voltage lightning chevrons near front bay
  ctx.fillStyle = '#14171d';
  for (let i = 0; i < 3; i++) {
    const ox = 192 + i * 18;
    ctx.beginPath();
    ctx.moveTo(ox, 16);
    ctx.lineTo(ox + 9, 16);
    ctx.lineTo(ox + 3, 48);
    ctx.lineTo(ox - 6, 48);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Helper: Extrude a 2D side-profile shape defined in (zPos, yPos) coordinates
 * centered symmetrically along the X-axis (thickness = depth).
 * Note: local weapon forward is -Z, up is +Y, right is +X.
 */
function createSideExtrusion(THREE, shape, width, bevel = {}) {
  const depth = Math.max(0.002, width - (bevel.bevelThickness || 0) * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel.bevelEnabled !== false,
    bevelThickness: bevel.bevelThickness ?? 0.0032,
    bevelSize: bevel.bevelSize ?? 0.0028,
    bevelSegments: bevel.bevelSegments ?? 3,
    curveSegments: bevel.curveSegments ?? 14
  });
  // Center along Z of extrusion before rotating into X thickness
  geo.translate(0, 0, -depth / 2);
  // Rotate +90 deg around Y: shape X -> -Z, shape Y -> +Y, extrusion Z -> +X
  // So shape.x = forwardDistance (positive = forward toward muzzle -Z, negative = rear toward shooter +Z)
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Helper: Build a single sculpted multi-barrel smart cartridge module
 * (upper & lower recessed dart bore ports + steel inner barrel rings + blast door groove).
 */
function createCartridgeBayGroup(THREE, casingMat, darkInnerMat, steelMat, bayIndex) {
  const bayGroup = new THREE.Group();
  bayGroup.name = `TASER7_CartridgeBay_${bayIndex}`;

  // Beveled front cartridge block (rounded rectangle extruded along Z)
  const w = 0.0235;
  const h = 0.047;
  const r = 0.0042;
  const bayShape = new THREE.Shape();
  bayShape.moveTo(-w / 2 + r, -h / 2);
  bayShape.lineTo(w / 2 - r, -h / 2);
  bayShape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  bayShape.lineTo(w / 2, h / 2 - r);
  bayShape.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  bayShape.lineTo(-w / 2 + r, h / 2);
  bayShape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  bayShape.lineTo(-w / 2, -h / 2 + r);
  bayShape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);

  const bayGeo = new THREE.ExtrudeGeometry(bayShape, {
    depth: 0.036,
    bevelEnabled: true,
    bevelThickness: 0.0022,
    bevelSize: 0.0018,
    bevelSegments: 2,
    curveSegments: 8
  });
  bayGeo.translate(0, 0, -0.018);
  bayGeo.computeVertexNormals();
  const casingMesh = new THREE.Mesh(bayGeo, casingMat);
  bayGroup.add(casingMesh);

  // Horizontal blast-door separation groove across front face
  const seamMesh = new THREE.Mesh(new THREE.BoxGeometry(w * 0.88, 0.0016, 0.002), darkInnerMat);
  seamMesh.position.set(0, 0, -0.0205);
  bayGroup.add(seamMesh);

  // Multi-barrel dual probe bores (upper + lower circular barrel ports)
  const outerRingGeo = new THREE.CylinderGeometry(0.0072, 0.0076, 0.0055, 16);
  outerRingGeo.rotateX(Math.PI / 2);
  const innerBoreGeo = new THREE.CylinderGeometry(0.0052, 0.0052, 0.0062, 14);
  innerBoreGeo.rotateX(Math.PI / 2);
  const probePinGeo = new THREE.CylinderGeometry(0.0012, 0.0022, 0.004, 8);
  probePinGeo.rotateX(Math.PI / 2);

  [0.0115, -0.0115].forEach((by) => {
    const bezel = new THREE.Mesh(outerRingGeo, steelMat);
    bezel.position.set(0, by, -0.0195);
    bayGroup.add(bezel);

    const bore = new THREE.Mesh(innerBoreGeo, darkInnerMat);
    bore.position.set(0, by, -0.0202);
    bayGroup.add(bore);

    const tip = new THREE.Mesh(probePinGeo, steelMat);
    tip.position.set(0, by, -0.0185);
    bayGroup.add(tip);
  });

  // Top color-code ridge strip on cartridge crown (visible from FPS over-the-top view)
  const crownRib = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 0.0032, 0.026), casingMat);
  crownRib.position.set(0, h / 2 + 0.0015, 0.001);
  bayGroup.add(crownRib);

  return bayGroup;
}

export function buildTaser7WeaponModel(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = options.name || 'FPS_Taser7_Viewmodel';
  group.frustumCulled = false;

  const stippleBump = createStippleBumpTexture(THREE);
  const polymerGrainBump = createPolymerGrainBumpTexture(THREE);
  const brushedMetalBump = createBrushedMetalBumpTexture(THREE);
  const leftMarkTex = createSideMarkingTexture(THREE, false);
  const rightMarkTex = createSideMarkingTexture(THREE, true);

  const PhysicalOrStd = THREE.MeshPhysicalMaterial || THREE.MeshStandardMaterial;

  // Authentic Physical PBR Materials with micro-grain, clearcoat & distinct surface roughness hierarchy
  const yellowPolymerMat = new PhysicalOrStd({
    color: 0xfcbe00,
    roughness: 0.36,
    metalness: 0.04,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
    bumpMap: polymerGrainBump || null,
    bumpScale: polymerGrainBump ? 0.00045 : 0,
    envMapIntensity: 1.18
  });
  const yellowAccentMat = new PhysicalOrStd({
    color: 0xe5a900,
    roughness: 0.44,
    metalness: 0.06,
    clearcoat: 0.32,
    clearcoatRoughness: 0.35,
    bumpMap: polymerGrainBump || null,
    bumpScale: polymerGrainBump ? 0.0005 : 0,
    envMapIntensity: 1.1
  });
  const mattePolymerMat = new PhysicalOrStd({
    color: 0x161920,
    roughness: 0.68,
    metalness: 0.14,
    clearcoat: 0.12,
    clearcoatRoughness: 0.56,
    bumpMap: polymerGrainBump || null,
    bumpScale: polymerGrainBump ? 0.0007 : 0,
    envMapIntensity: 1.0
  });
  const darkRecessMat = new THREE.MeshStandardMaterial({
    color: 0x090b0f,
    roughness: 0.88,
    metalness: 0.12
  });
  const gripRubberMat = new PhysicalOrStd({
    color: 0x101217,
    roughness: 0.92,
    metalness: 0.03,
    sheen: 0.22,
    sheenRoughness: 0.85,
    bumpMap: stippleBump || null,
    bumpScale: stippleBump ? 0.0021 : 0,
    envMapIntensity: 0.72
  });
  const brushedSteelMat = new PhysicalOrStd({
    color: 0xe2e8f0,
    roughness: 0.16,
    metalness: 0.94,
    anisotropy: 0.65,
    bumpMap: brushedMetalBump || null,
    bumpScale: brushedMetalBump ? 0.0004 : 0,
    envMapIntensity: 1.35
  });
  const gunmetalMat = new PhysicalOrStd({
    color: 0x3b4252,
    roughness: 0.30,
    metalness: 0.82,
    clearcoat: 0.15,
    clearcoatRoughness: 0.4,
    bumpMap: brushedMetalBump || null,
    bumpScale: brushedMetalBump ? 0.00035 : 0,
    envMapIntensity: 1.2
  });
  const redDotMat = new THREE.MeshBasicMaterial({ color: 0xff2e2e });
  const sightGreenMat = new THREE.MeshBasicMaterial({ color: 0x38ff7a });
  const laserGreenLensMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
  const laserRedLensMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  const bay1Mat = new PhysicalOrStd({
    color: 0x1a1e26,
    roughness: 0.54,
    metalness: 0.16,
    clearcoat: 0.16,
    clearcoatRoughness: 0.48,
    bumpMap: polymerGrainBump || null,
    bumpScale: polymerGrainBump ? 0.0006 : 0
  });
  const bay2Mat = new PhysicalOrStd({
    color: 0x64748b,
    roughness: 0.48,
    metalness: 0.24,
    clearcoat: 0.18,
    clearcoatRoughness: 0.44,
    bumpMap: polymerGrainBump || null,
    bumpScale: polymerGrainBump ? 0.0006 : 0
  });
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff8e1,
    emissiveIntensity: 0.0,
    roughness: 0.08,
    metalness: 0.15
  });

  // =========================================================================
  // 1. SCULPTED HIGH-VISIBILITY YELLOW UPPER & MAIN RECEIVER BODY
  //    Side-profile coordinates: x = forward (+ toward muzzle -Z, - toward rear +Z), y = vertical
  // =========================================================================
  const bodyProfile = new THREE.Shape();
  bodyProfile.moveTo(-0.072, 0.006); // Rear lower under CID
  bodyProfile.lineTo(-0.078, 0.024); // Canted rear CID bezel slope
  bodyProfile.quadraticCurveTo(-0.074, 0.039, -0.056, 0.041); // Top rear hood corner
  bodyProfile.lineTo(0.088, 0.039); // Sleek top slide line forward
  bodyProfile.quadraticCurveTo(0.112, 0.038, 0.118, 0.026); // Tapered nose top bevel
  bodyProfile.lineTo(0.118, -0.018); // Front receiver face joining cartridge shroud
  bodyProfile.lineTo(0.082, -0.025); // Under-barrel LED step
  bodyProfile.lineTo(0.022, -0.024); // Ahead of trigger guard
  bodyProfile.lineTo(-0.022, -0.020); // Over trigger well
  bodyProfile.quadraticCurveTo(-0.056, -0.018, -0.072, 0.006); // Beavertail tang sweep

  const mainBodyMesh = new THREE.Mesh(
    createSideExtrusion(THREE, bodyProfile, 0.050, { bevelThickness: 0.0042, bevelSize: 0.0036, bevelSegments: 3 }),
    yellowPolymerMat
  );
  mainBodyMesh.name = 'TASER7_YellowReceiver';
  group.add(mainBodyMesh);

  // Matte-black upper spine / sight channel running along the top crown (iconic TASER 7 two-tone look)
  const topSpineProfile = new THREE.Shape();
  topSpineProfile.moveTo(-0.068, 0.034);
  topSpineProfile.lineTo(-0.054, 0.0435);
  topSpineProfile.lineTo(0.095, 0.042);
  topSpineProfile.lineTo(0.112, 0.035);
  topSpineProfile.lineTo(0.112, 0.028);
  topSpineProfile.lineTo(-0.068, 0.028);
  topSpineProfile.closePath();

  const topSpineMesh = new THREE.Mesh(
    createSideExtrusion(THREE, topSpineProfile, 0.028, { bevelThickness: 0.0022, bevelSize: 0.002, bevelSegments: 2 }),
    mattePolymerMat
  );
  group.add(topSpineMesh);

  // Sculpted matte-black side rail accent inlays & torx fasteners
  const sideRailProfile = new THREE.Shape();
  sideRailProfile.moveTo(-0.050, 0.002);
  sideRailProfile.lineTo(0.092, 0.000);
  sideRailProfile.lineTo(0.096, 0.016);
  sideRailProfile.lineTo(-0.046, 0.018);
  sideRailProfile.closePath();
  const sideRailGeo = createSideExtrusion(THREE, sideRailProfile, 0.0535, { bevelThickness: 0.0012, bevelSize: 0.0012, bevelSegments: 2 });
  const sideRailMesh = new THREE.Mesh(sideRailGeo, mattePolymerMat);
  group.add(sideRailMesh);

  // Crisp TASER 7 side decals on left & right receiver flanks (lit PBR so they catch studio highlights)
  if (leftMarkTex && rightMarkTex) {
    const decalGeo = new THREE.PlaneGeometry(0.095, 0.024);
    const leftDecal = new THREE.Mesh(
      decalGeo,
      new THREE.MeshStandardMaterial({ map: leftMarkTex, transparent: true, depthWrite: false, roughness: 0.42, metalness: 0.1 })
    );
    leftDecal.rotation.y = -Math.PI / 2;
    leftDecal.position.set(-0.0273, 0.015, -0.026);
    group.add(leftDecal);

    const rightDecal = new THREE.Mesh(
      decalGeo,
      new THREE.MeshStandardMaterial({ map: rightMarkTex, transparent: true, depthWrite: false, roughness: 0.42, metalness: 0.1 })
    );
    rightDecal.rotation.y = Math.PI / 2;
    rightDecal.position.set(0.0273, 0.015, -0.026);
    group.add(rightDecal);
  }

  // Machined assembly screw heads recessed along both flanks
  const screwGeo = new THREE.CylinderGeometry(0.0021, 0.0021, 0.0545, 8);
  screwGeo.rotateZ(Math.PI / 2);
  [
    [0.027, -0.056],
    [0.026, 0.036],
    [-0.012, 0.046]
  ].forEach(([sy, sz]) => {
    const screw = new THREE.Mesh(screwGeo, gunmetalMat);
    screw.position.set(0, sy, sz);
    group.add(screw);
  });

  // =========================================================================
  // 2. SCULPTED ERGONOMIC CURVED BLACK PISTOL GRIP + FINGER GROOVES + BATTERY
  // =========================================================================
  const gripGroup = new THREE.Group();
  gripGroup.name = 'TASER7_ErgonomicGrip';
  group.add(gripGroup);

  // Inner yellow grip frame spine (visible at top beavertail & front edge accent)
  const gripCoreShape = new THREE.Shape();
  gripCoreShape.moveTo(-0.068, -0.002); // Top rear beavertail
  gripCoreShape.quadraticCurveTo(-0.056, -0.024, -0.066, -0.056); // Ergonomic palm swell
  gripCoreShape.lineTo(-0.082, -0.106); // Rear heel
  gripCoreShape.lineTo(-0.036, -0.114); // Front heel
  // Frontstrap with 3 subtle ergonomic finger grooves
  gripCoreShape.quadraticCurveTo(-0.032, -0.094, -0.024, -0.086);
  gripCoreShape.quadraticCurveTo(-0.028, -0.072, -0.018, -0.062);
  gripCoreShape.quadraticCurveTo(-0.022, -0.046, -0.012, -0.034);
  gripCoreShape.lineTo(-0.016, -0.014); // Meets under trigger guard
  gripCoreShape.closePath();

  const gripCoreMesh = new THREE.Mesh(
    createSideExtrusion(THREE, gripCoreShape, 0.036, { bevelThickness: 0.0038, bevelSize: 0.0032, bevelSegments: 3 }),
    yellowAccentMat
  );
  gripGroup.add(gripCoreMesh);

  // Overmolded black textured rubber grip sleeve wrapping the palm swell & finger grooves
  const gripRubberShape = new THREE.Shape();
  gripRubberShape.moveTo(-0.062, -0.016);
  gripRubberShape.quadraticCurveTo(-0.055, -0.035, -0.067, -0.060);
  gripRubberShape.lineTo(-0.081, -0.104);
  gripRubberShape.lineTo(-0.037, -0.112);
  gripRubberShape.quadraticCurveTo(-0.033, -0.094, -0.025, -0.086);
  gripRubberShape.quadraticCurveTo(-0.029, -0.072, -0.019, -0.062);
  gripRubberShape.quadraticCurveTo(-0.023, -0.046, -0.014, -0.034);
  gripRubberShape.lineTo(-0.022, -0.018);
  gripRubberShape.closePath();

  const gripRubberMesh = new THREE.Mesh(
    createSideExtrusion(THREE, gripRubberShape, 0.041, { bevelThickness: 0.0032, bevelSize: 0.0024, bevelSegments: 3 }),
    gripRubberMat
  );
  gripGroup.add(gripRubberMesh);

  // Rear backstrap horizontal anti-slip rubber traction ribs
  const ribGeo = new THREE.BoxGeometry(0.024, 0.0032, 0.004);
  for (let r = 0; r < 6; r++) {
    const frac = r / 5;
    const rib = new THREE.Mesh(ribGeo, mattePolymerMat);
    rib.position.set(0, -0.036 - frac * 0.058, 0.062 + frac * 0.018);
    rib.rotation.x = 0.28;
    gripGroup.add(rib);
  }

  // Removable Axon Tactical Battery Pack (snaps flush onto angled grip heel)
  const batteryMesh = new THREE.Group();
  batteryMesh.name = 'TASER7_BatteryPack';
  const battShape = new THREE.Shape();
  battShape.moveTo(-0.085, -0.105);
  battShape.lineTo(-0.034, -0.114);
  battShape.lineTo(-0.039, -0.135);
  battShape.quadraticCurveTo(-0.042, -0.140, -0.050, -0.139);
  battShape.lineTo(-0.084, -0.132);
  battShape.quadraticCurveTo(-0.091, -0.130, -0.089, -0.122);
  battShape.closePath();
  const battBody = new THREE.Mesh(
    createSideExtrusion(THREE, battShape, 0.042, { bevelThickness: 0.0028, bevelSize: 0.0024, bevelSegments: 2 }),
    mattePolymerMat
  );
  batteryMesh.add(battBody);
  // Subtle Axon yellow accent stripe on battery heel plate
  const battTrim = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.0026, 0.038), yellowPolymerMat);
  battTrim.position.set(0, -0.134, 0.062);
  battTrim.rotation.x = 0.18;
  batteryMesh.add(battTrim);
  gripGroup.add(batteryMesh);

  // =========================================================================
  // 3. SCULPTED TRIGGER GUARD & MOVING CURVED TACTICAL TRIGGER
  // =========================================================================
  const guardOuter = new THREE.Shape();
  guardOuter.moveTo(0.036, -0.020); // Front mount under frame
  guardOuter.lineTo(0.036, -0.053); // Squared tactical front face
  guardOuter.quadraticCurveTo(0.035, -0.061, 0.025, -0.061);
  guardOuter.lineTo(-0.020, -0.056); // Bottom rail curving to grip
  guardOuter.lineTo(-0.022, -0.020);
  guardOuter.closePath();

  const guardHole = new THREE.Path();
  guardHole.moveTo(0.027, -0.025);
  guardHole.lineTo(0.027, -0.049);
  guardHole.quadraticCurveTo(0.026, -0.053, 0.020, -0.053);
  guardHole.lineTo(-0.013, -0.049);
  guardHole.lineTo(-0.013, -0.024);
  guardHole.closePath();
  guardOuter.holes.push(guardHole);

  const triggerGuardMesh = new THREE.Mesh(
    createSideExtrusion(THREE, guardOuter, 0.015, { bevelThickness: 0.0016, bevelSize: 0.0014, bevelSegments: 2 }),
    yellowPolymerMat
  );
  group.add(triggerGuardMesh);

  // Curved matte-black trigger pivoted at upper well (pulls back dynamically when firing)
  const triggerPivot = new THREE.Group();
  triggerPivot.name = 'TASER7_TriggerPivot';
  triggerPivot.position.set(0, -0.022, -0.006);
  const trigShape = new THREE.Shape();
  trigShape.moveTo(0.004, 0);
  trigShape.quadraticCurveTo(0.010, -0.012, 0.002, -0.024);
  trigShape.lineTo(-0.004, -0.023);
  trigShape.quadraticCurveTo(0.002, -0.012, -0.003, 0);
  trigShape.closePath();
  const triggerMesh = new THREE.Mesh(
    createSideExtrusion(THREE, trigShape, 0.009, { bevelThickness: 0.001, bevelSize: 0.001, bevelSegments: 2 }),
    mattePolymerMat
  );
  triggerPivot.add(triggerMesh);
  group.add(triggerPivot);

  // =========================================================================
  // 4. MULTI-BARREL DUAL CARTRIDGE FRONT SHROUD, BAYS, ELECTRODES & LED OPTICS
  // =========================================================================
  // Sculpted front shroud housing with beveled cheek collars
  const shroudShape = new THREE.Shape();
  shroudShape.moveTo(-0.029, -0.027);
  shroudShape.lineTo(0.029, -0.027);
  shroudShape.quadraticCurveTo(0.032, -0.027, 0.032, -0.021);
  shroudShape.lineTo(0.032, 0.026);
  shroudShape.quadraticCurveTo(0.032, 0.033, 0.024, 0.033);
  shroudShape.lineTo(-0.024, 0.033);
  shroudShape.quadraticCurveTo(-0.032, 0.033, -0.032, 0.026);
  shroudShape.lineTo(-0.032, -0.021);
  shroudShape.quadraticCurveTo(-0.032, -0.027, -0.029, -0.027);

  const shroudGeo = new THREE.ExtrudeGeometry(shroudShape, {
    depth: 0.044,
    bevelEnabled: true,
    bevelThickness: 0.0028,
    bevelSize: 0.0024,
    bevelSegments: 2,
    curveSegments: 8
  });
  shroudGeo.translate(0, 0, -0.022);
  shroudGeo.computeVertexNormals();
  const bayHousing = new THREE.Mesh(shroudGeo, mattePolymerMat);
  bayHousing.position.set(0, 0.006, -0.118);
  group.add(bayHousing);

  // Side cartridge release tabs (left & right textured latches on the shroud)
  [-0.0335, 0.0335].forEach((rx) => {
    const latch = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.015, 0.020), gunmetalMat);
    latch.position.set(rx, 0.005, -0.116);
    group.add(latch);
  });

  // Left Cartridge Bay (K1) & Right Cartridge Bay (K2) — each with dual barrel bores
  const bay1Mesh = createCartridgeBayGroup(THREE, bay1Mat, darkRecessMat, brushedSteelMat, 1);
  bay1Mesh.position.set(-0.0145, 0.006, -0.138);
  group.add(bay1Mesh);

  const bay2Mesh = createCartridgeBayGroup(THREE, bay2Mat, darkRecessMat, brushedSteelMat, 2);
  bay2Mesh.position.set(0.0145, 0.006, -0.138);
  group.add(bay2Mesh);

  // Exact muzzle anchors at all 4 multi-barrel probe bore openings
  const muzzleAnchors = {};
  [
    ['1_top', -0.0145, 0.0175, -0.160],
    ['1_bottom', -0.0145, -0.0055, -0.160],
    ['2_top', 0.0145, 0.0175, -0.160],
    ['2_bottom', 0.0145, -0.0055, -0.160]
  ].forEach(([key, ax, ay, az]) => {
    const anchor = new THREE.Object3D();
    anchor.name = `FPS_Muzzle_${key}`;
    anchor.position.set(ax, ay, az);
    group.add(anchor);
    muzzleAnchors[key] = anchor;
  });

  // 4 Machined Stainless High-Voltage Arc Electrodes + Contact Stun Rails
  const electrodeGeo = new THREE.CylinderGeometry(0.0020, 0.0024, 0.015, 10);
  electrodeGeo.rotateX(Math.PI / 2);
  [
    [-0.026, 0.026, -0.155],
    [0.026, 0.026, -0.155],
    [-0.026, -0.015, -0.152],
    [0.026, -0.015, -0.152]
  ].forEach(([ex, ey, ez]) => {
    const pin = new THREE.Mesh(electrodeGeo, brushedSteelMat);
    pin.position.set(ex, ey, ez);
    group.add(pin);
  });

  // Under-barrel Tactical LED Flashlight Pod + Chrome Reflector + Dual Laser Apertures
  const ledPod = new THREE.Mesh(new THREE.CylinderGeometry(0.0105, 0.0115, 0.036, 16), mattePolymerMat);
  ledPod.rotation.x = Math.PI / 2;
  ledPod.position.set(0, -0.025, -0.118);
  group.add(ledPod);

  const ledReflector = new THREE.Mesh(new THREE.TorusGeometry(0.0082, 0.0014, 8, 18), brushedSteelMat);
  ledReflector.position.set(0, -0.025, -0.1365);
  group.add(ledReflector);

  const ledLens = new THREE.Mesh(new THREE.CylinderGeometry(0.0074, 0.0074, 0.003, 16), ledMat);
  ledLens.rotation.x = Math.PI / 2;
  ledLens.position.set(0, -0.025, -0.136);
  group.add(ledLens);

  // Front top green & lower red laser sight aperture dots
  const laserPortGeo = new THREE.CylinderGeometry(0.0021, 0.0021, 0.004, 10);
  laserPortGeo.rotateX(Math.PI / 2);
  const topLaserPort = new THREE.Mesh(laserPortGeo, laserGreenLensMat);
  topLaserPort.position.set(0, 0.031, -0.141);
  group.add(topLaserPort);
  const botLaserPort = new THREE.Mesh(laserPortGeo, laserRedLensMat);
  botLaserPort.position.set(0, -0.012, -0.141);
  group.add(botLaserPort);

  // =========================================================================
  // 5. FIBER-OPTIC 3-DOT IRON SIGHTS ALONG THE BLACK TOP SPINE
  // =========================================================================
  const rearSightGeo = new THREE.BoxGeometry(0.0075, 0.009, 0.011);
  [-0.0135, 0.0135].forEach((sx) => {
    const post = new THREE.Mesh(rearSightGeo, mattePolymerMat);
    post.position.set(sx, 0.0465, 0.056);
    group.add(post);

    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0020, 10, 10), sightGreenMat);
    dot.position.set(sx, 0.0475, 0.062);
    group.add(dot);
  });

  // Hooded front sight blade + glowing fiber-optic dot
  const frontBlade = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.011, 0.013), mattePolymerMat);
  frontBlade.position.set(0, 0.0465, -0.098);
  group.add(frontBlade);
  const frontDot = new THREE.Mesh(new THREE.SphereGeometry(0.0021, 10, 10), sightGreenMat);
  frontDot.position.set(0, 0.0485, -0.091);
  group.add(frontDot);

  // =========================================================================
  // 6. CANTED RECESSED LIVE 3D REAR CID OLED DISPLAY (MOUNTED PROUD ON REAR FACE)
  // =========================================================================
  let cidCanvas = null;
  let cidTexture = null;
  if (typeof document !== 'undefined') {
    cidCanvas = document.createElement('canvas');
    cidCanvas.width = 512;
    cidCanvas.height = 224;
    cidTexture = new THREE.CanvasTexture(cidCanvas);
    cidTexture.colorSpace = THREE.SRGBColorSpace;
    cidTexture.minFilter = THREE.LinearFilter;
    cidTexture.magFilter = THREE.LinearFilter;
  }

  // Rear receiver bevel extends to z = +0.0816; mount CID pod cleanly proud at z = +0.0838
  // tilted upward (-0.18 rad) toward shooter's line of sight so icons are crisp & readable.
  const cidGroup = new THREE.Group();
  cidGroup.name = 'TASER7_CID_Pod';
  cidGroup.position.set(0, 0.0235, 0.0838);
  cidGroup.rotation.x = -0.18;

  // Molded matte-black rear CID housing seating seamlessly into the yellow rear receiver
  const cidFrameRim = new THREE.Mesh(new THREE.BoxGeometry(0.050, 0.025, 0.010), mattePolymerMat);
  cidFrameRim.position.z = -0.003;
  cidGroup.add(cidFrameRim);

  // Recessed dark OLED glass surround
  const cidBezel = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.0215, 0.0032), darkRecessMat);
  cidBezel.position.z = 0.0018;
  cidGroup.add(cidBezel);

  // Live OLED screen plane standing cleanly clear of bezel & yellow body (z = +0.0874 world-local)
  const cidMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.043, 0.019),
    new THREE.MeshBasicMaterial({ map: cidTexture, color: cidTexture ? 0xffffff : 0x05070a, toneMapped: false })
  );
  cidMesh.name = 'Taser7_CID_Screen';
  cidMesh.position.z = 0.0036;
  cidMesh.renderOrder = 3;
  cidGroup.add(cidMesh);

  // Thin glossy protective cover glass over OLED for realistic specular sheen
  const cidGlassMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.0445, 0.020),
    new PhysicalOrStd({
      color: 0xffffff,
      roughness: 0.05,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
      envMapIntensity: 1.4
    })
  );
  cidGlassMesh.name = 'Taser7_CID_CoverGlass';
  cidGlassMesh.position.z = 0.0041;
  cidGlassMesh.renderOrder = 4;
  cidGroup.add(cidGlassMesh);
  group.add(cidGroup);

  if (cidCanvas && cidTexture) {
    const initCtx = cidCanvas.getContext('2d');
    renderTaser7CIDCanvas(initCtx, cidCanvas.width, cidCanvas.height, { hasBattery: true, isSafe: true });
    cidTexture.needsUpdate = true;
  }

  // =========================================================================
  // 7. AMBIDEXTROUS SCULPTED SAFETY SELECTOR & SIDE ARC SWITCHES
  // =========================================================================
  const safetyGroup = new THREE.Group();
  safetyGroup.name = 'TASER7_SafetySelector';
  safetyGroup.position.set(0, -0.003, 0.052);

  const leverShape = new THREE.Shape();
  leverShape.moveTo(-0.012, -0.0045);
  leverShape.lineTo(0.012, -0.0055);
  leverShape.lineTo(0.014, 0.0045);
  leverShape.lineTo(-0.010, 0.0055);
  leverShape.closePath();
  const leverGeo = new THREE.ExtrudeGeometry(leverShape, {
    depth: 0.0045,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.001,
    bevelSegments: 2
  });
  leverGeo.rotateY(Math.PI / 2);
  leverGeo.computeVertexNormals();

  [-0.0285, 0.024].forEach((sideX) => {
    const wing = new THREE.Mesh(leverGeo, mattePolymerMat);
    wing.position.set(sideX, 0, -0.004);
    safetyGroup.add(wing);
  });
  group.add(safetyGroup);

  // Red ARMED indicator dot exposed beneath the left safety wing when flipped up
  const armedDot = new THREE.Mesh(new THREE.SphereGeometry(0.0023, 10, 10), redDotMat);
  armedDot.position.set(-0.0278, 0.001, 0.059);
  armedDot.visible = false;
  group.add(armedDot);

  // Ambidextrous Sculpted Side ARC Switches (above trigger guard)
  const arcSwitches = [];
  const arcPaddleShape = new THREE.Shape();
  arcPaddleShape.moveTo(-0.010, -0.007);
  arcPaddleShape.lineTo(0.010, -0.008);
  arcPaddleShape.lineTo(0.012, 0.007);
  arcPaddleShape.lineTo(-0.008, 0.008);
  arcPaddleShape.closePath();
  const arcPaddleGeo = new THREE.ExtrudeGeometry(arcPaddleShape, {
    depth: 0.0038,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.0009,
    bevelSegments: 2
  });
  arcPaddleGeo.rotateY(Math.PI / 2);
  arcPaddleGeo.computeVertexNormals();

  [-0.0288, 0.025].forEach((sideX) => {
    const paddle = new THREE.Mesh(arcPaddleGeo, gunmetalMat);
    paddle.position.set(sideX, -0.005, -0.044);
    group.add(paddle);
    arcSwitches.push(paddle);
  });

  // Optional center muzzle point for VR hand-tracked mode
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.name = 'muzzlePoint';
  muzzlePoint.position.set(0, 0.006, -0.160);
  group.add(muzzlePoint);

  return {
    group,
    parts: {
      batteryMesh,
      safetyGroup,
      armedDot,
      ledMat,
      triggerPivot,
      bay1Mesh,
      bay1Mat,
      bay2Mesh,
      bay2Mat,
      muzzleAnchors,
      muzzlePoint,
      cidCanvas,
      cidTexture,
      cidMesh,
      arcSwitches
    },
    metrics: {
      invScale: 1,
      cidPos: new THREE.Vector3(0, 0.0235, 0.0875),
      cidRot: new THREE.Euler(-0.18, 0, 0),
      c1Pos: new THREE.Vector3(-0.0145, 0.006, -0.161),
      c2Pos: new THREE.Vector3(0.0145, 0.006, -0.161),
      muzzlePos: new THREE.Vector3(0, 0.006, -0.160),
      muzzleRot: new THREE.Euler(0, 0, 0)
    }
  };
}
