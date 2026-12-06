import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveEventElement, installBeforeXRSelectGuards, bindTactileButton } from '../js/tactile-input.js';
import { VR_SCENARIOS, INPUT_MAP, DEFAULT_GAMEPAD_MAP, isButtonMapped, formatMappingLabel } from '../js/vr-config.js';

const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sceneJs = fs.readFileSync(new URL('../js/scene.js', import.meta.url), 'utf8');
const xrJs = fs.readFileSync(new URL('../js/xr.js', import.meta.url), 'utf8');

test('Mobile WebXR CSS breaks simulator-wrapper stacking context and avoids blocking viewport touches', () => {
  assert.match(indexHtml, /body\.webxr-mode\s+\.simulator-wrapper[\s\S]*?position:\s*static\s*!important;/);
  assert.match(indexHtml, /body\.webxr-mode\s+#viewport[\s\S]*?pointer-events:\s*none\s*!important;/);
  assert.match(indexHtml, /body\.xr-placing\s+#viewport[\s\S]*?pointer-events:\s*auto\s*!important;/);
  assert.match(indexHtml, /body\.ar-combat-mode\s+\.taser-device[\s\S]*?backdrop-filter:\s*none\s*!important;/);
  assert.match(indexHtml, /#btn-back-menu[\s\S]*?z-index:\s*10010;/);
});

test('Scene enforces singleton floor RingGeometry and GPU performance profiles', () => {
  const ringAllocations = sceneJs.match(/new\s+THREE\.RingGeometry\s*\(/g) || [];
  assert.equal(ringAllocations.length, 1, 'Expected strictly ONE RingGeometry instantiation in js/scene.js');
  assert.match(sceneJs, /ensureSinglePlacementMarker\s*\(/);
  assert.match(sceneJs, /setPerformanceProfile\s*\(/);
  assert.match(sceneJs, /disposeObject3D\s*\(/);
  assert.match(xrJs, /lastKnownFloorY/);
  assert.match(xrJs, /xrReticle\.position\.lerp\(/);
});

test('tactile-input normalizes Text nodes on beforexrselect and deduplicates rapid taps', () => {
  const buttonEl = {
    id: 'btn-trigger',
    dataset: {},
    innerHTML: 'AVFYRA',
    classList: { add() {}, remove() {} },
    closest: (sel) => (sel.includes('button') ? buttonEl : null),
    _listeners: new Map(),
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    emit(type, ev) {
      for (const fn of this._listeners.get(type) || []) fn(ev);
    }
  };
  const textNode = { nodeType: 3, parentElement: buttonEl };
  assert.equal(resolveEventElement(textNode), buttonEl);

  let docListener = null;
  const mockDoc = {
    addEventListener(type, fn) {
      if (type === 'beforexrselect') docListener = fn;
    },
    getElementById: () => null,
    querySelectorAll: () => []
  };
  installBeforeXRSelectGuards(mockDoc);
  assert.ok(docListener);

  let prevented = false;
  docListener({
    target: textNode,
    preventDefault() { prevented = true; }
  });
  assert.equal(prevented, true, 'beforexrselect on Text node inside button must call preventDefault()');

  let calls = 0;
  bindTactileButton(buttonEl, () => { calls++; });
  buttonEl.emit('touchstart', { stopPropagation() {} });
  buttonEl.emit('pointerdown', { button: 0, stopPropagation() {}, preventDefault() {}, cancelable: true });
  buttonEl.emit('click', { stopPropagation() {} });
  assert.equal(calls, 1, 'Simultaneous touchstart+pointerdown+click must fire exactly once');
});

test('VR configuration exports all 4 scenarios and valid input mappings', () => {
  assert.equal(VR_SCENARIOS.length, 4);
  assert.deepEqual(VR_SCENARIOS.map((s) => s.id), ['static', 'charging', 'moving', 'live-ai']);
  assert.equal(isButtonMapped(0, DEFAULT_GAMEPAD_MAP.fire), true);
  assert.equal(isButtonMapped(7, DEFAULT_GAMEPAD_MAP.fire), true);
  assert.equal(formatMappingLabel([0, 7]), 'KNAPP 0, 7');
  assert.ok(INPUT_MAP.move.deadzone > 0 && INPUT_MAP.move.deadzone < 0.5);
});

test('Responsive UI provides 2-column desktop workspace, 3-tab segmented deck, and Firing Log modal', () => {
  assert.match(indexHtml, /@media\s*\(min-width:\s*900px\)[\s\S]*?\.simulator-workspace[\s\S]*?flex-direction:\s*row;/);
  assert.match(indexHtml, /data-deck-tab="vapen"/);
  assert.match(indexHtml, /data-deck-tab="verktyg"/);
  assert.match(indexHtml, /data-deck-tab="logg"/);
  assert.match(indexHtml, /id="firing-log-modal"/);
  assert.match(indexHtml, /@media\s*\(orientation:\s*landscape\)\s*and\s*\(max-height:\s*460px\)\s*and\s*\(pointer:\s*coarse\)/);
});

test('Desktop hides WebXR, provides WASD + Mouse walk-around controls, cleans CID icons, and scopes Function Check yellow strictly to display', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

  // Desktop hides WebXR and exposes WASD+Mouse toggle & hint
  assert.match(indexHtml, /body\.desktop-env\s+#btn-webxr[\s\S]*?display:\s*none\s*!important;/);
  assert.match(indexHtml, /id="btn-desktop-freecam"/);
  assert.match(indexHtml, /id="desktop-freecam-hint"/);
  assert.match(appJs, /toggleDesktopFreeWalk\s*\(/);
  assert.match(appJs, /updateDesktopFreeWalk\s*\(/);

  // Function Check yellow must NOT repaint surrounding device, controls, or viewport
  assert.doesNotMatch(indexHtml, /body\.function-check-active\s+\.taser-device/);
  assert.doesNotMatch(indexHtml, /body\.function-check-active\s+\.sim-controls/);
  assert.doesNotMatch(indexHtml, /body\.function-check-active\s+\.viewport::after/);
  assert.match(indexHtml, /\.display-screen\.funk-mode[\s\S]*?background-color:\s*#FCBE00\s*!important;/);

  // Removed 3 selected CID labels (12°, 3.5°, 100%) from renderIconsHTML
  const renderIconsBlock = appJs.slice(appJs.indexOf('renderIconsHTML()'), appJs.indexOf('updateDisplay()'));
  assert.doesNotMatch(renderIconsBlock, /cid-angle-tag/);
  assert.doesNotMatch(renderIconsBlock, /batt-pct/);

  // Fixed orbit camera must yield when desktopFreeWalk is active; mobile-launcher must not hijack WASD or auto-load outside VR
  const launcherJs = fs.readFileSync(new URL('../js/mobile-launcher.js', import.meta.url), 'utf8');
  const swJs = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(appJs, /if\s*\(!renderer\.xr\.isPresenting\s*&&\s*!this\.desktopFreeWalk\)/);
  assert.match(appJs, /pointerlockchange/);
  assert.match(appJs, /pointerlockerror/);
  assert.match(appJs, /_freeCamMouseLook/);
  assert.match(appJs, /\{\s*capture:\s*true\s*\}/);
  assert.match(launcherJs, /if\s*\(app\.desktopFreeWalk\)\s*return;/);
  assert.match(launcherJs, /if\s*\(appMode\s*!==\s*'vr'\)\s*return;/);
  assert.match(launcherJs, /if\s*\(appMode\s*!==\s*'vr'\s*&&\s*!isMediaKey\)\s*return;/);
  assert.match(indexHtml, /id="freecam-crosshair"/);
  assert.match(indexHtml, /id="btn-battery">Batteri</);
  assert.match(indexHtml, /id="btn-cassette">Kassett</);
  assert.doesNotMatch(indexHtml, /Batteri:\s*UR|Kassett:\s*UR/i);
  assert.match(indexHtml, /mobile-launcher\.js\?v=13/);
  assert.match(swJs, /taser7-tactical-v20/);
});

test('Authentic Axon TASER 7 FPS viewmodel, tactical range, cartridge loadouts, and guided training drills exist', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const fsmJs = fs.readFileSync(new URL('../js/fsm.js', import.meta.url), 'utf8');

  assert.match(sceneJs, /setupFPSWeaponViewmodel\s*\(/);
  assert.match(sceneJs, /setupTrainingRange\s*\(/);
  assert.match(sceneJs, /updateFPSWeapon\s*\(/);
  assert.match(fsmJs, /setCartridgeLoadout\s*\(/);
  assert.match(fsmJs, /batterySyncing/);
  assert.match(appJs, /initTrainingDrills\s*\(/);
  assert.match(appJs, /cycleCartridgeLoadout\s*\(/);
  assert.match(appJs, /toggleConsoleCollapsed\s*\(/);
  assert.match(indexHtml, /data-deck-tab="utbildning"/);
  assert.match(indexHtml, /id="training-objective-bar"/);
  assert.match(indexHtml, /id="btn-loadout"/);
  assert.match(indexHtml, /id="btn-tilt-select"/);
  assert.match(indexHtml, /id="btn-toggle-console"/);
  assert.match(sceneJs, /mannequinBackOffset/);
  assert.doesNotMatch(sceneJs, /basePos\.y\s*-\s*fallProgress\s*\*\s*0\.5/);
  assert.doesNotMatch(sceneJs, /basePos\.y\s*-\s*0\.5/);
  assert.match(sceneJs, /_fpsMuzzleAnchors/);
  assert.match(appJs, /setWeaponTilt\s*\(/);
  assert.match(indexHtml, /id="tilt-slider"/);
  assert.match(indexHtml, /id="tilt-label"/);
});

test('Copper probe wires compute vertex normals and expanded 3D threat weapons & coercive voice phrases work', async () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const { TaserVoice } = await import('../js/voice.js');

  // Copper wire normals & authentic warm copper shading
  assert.match(sceneJs, /geometry\.setAttribute\('normal'/);
  assert.match(sceneJs, /color:\s*0xd97736/);
  assert.match(sceneJs, /setupCrowbar\s*\(/);
  assert.match(sceneJs, /setupBaseballBat\s*\(/);
  assert.match(sceneJs, /setupHammer\s*\(/);
  assert.match(sceneJs, /setupAxe\s*\(/);
  assert.match(appJs, /cycleThreatWeaponPreference\s*\(/);
  assert.match(indexHtml, /id="btn-threat-weapon"/);

  // Expanded Swedish police coercive voice commands (betvingande fraser)
  const voice = new TaserVoice();
  assert.equal(voice.matchTranscript('Släpp kofoten!').command, 'SLAPP_VAPNET');
  assert.equal(voice.matchTranscript('Släpp kofoten!').mentionedWeapon, 'CROWBAR');
  assert.equal(voice.matchTranscript('Kasta ifrån dig basebollträet!').command, 'SLAPP_VAPNET');
  assert.equal(voice.matchTranscript('Kasta ifrån dig basebollträet!').mentionedWeapon, 'BASEBALL_BAT');
  assert.equal(voice.matchTranscript('Lägg ner hammaren genast!').command, 'SLAPP_VAPNET');
  assert.equal(voice.matchTranscript('Lägg ner hammaren genast!').mentionedWeapon, 'HAMMER');
  assert.equal(voice.matchTranscript('Släpp yxan nu!').command, 'SLAPP_VAPNET');
  assert.equal(voice.matchTranscript('Släpp yxan nu!').mentionedWeapon, 'AXE');
  assert.equal(voice.matchTranscript('Släpp kniven!').command, 'SLAPP_KNIVEN');
  assert.equal(voice.matchTranscript('Stanna annars skjuter jag!').command, 'VARNING_SKJUTER');
  assert.equal(voice.matchTranscript('Taser, taser!').command, 'VARNING_EL');
  assert.equal(voice.matchTranscript('Ner på knä!').command, 'NER_PA_KNA');
  assert.equal(voice.matchTranscript('Händerna på ryggen!').command, 'HANDERNA_PA_RYGGEN');
  assert.equal(voice.matchTranscript('Rör dig inte!').command, 'ROR_DIG_INTE');
  assert.equal(voice.matchTranscript('Lugna ner dig, det är över!').command, 'LUGNA_NER_DIG');
  assert.equal(voice.matchTranscript('Ta ut händerna ur fickorna!').command, 'HANDERNA_UPP');
});

test('Mobile gyro quaternion calibration handles ground-pointing and straight-ahead postures without gimbal jumps', async () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const { TaserXR } = await import('../js/xr.js');

  assert.match(indexHtml, /id="btn-mobile-calibrate-gyro"/);
  assert.match(appJs, /calibrateMobileGyro\s*\(/);
  assert.match(appJs, /_mobileGyroYawTarget/);
  assert.match(appJs, /_mobileGyroPitchTarget/);

  // Scenario A: Calibrate pointing angled down toward the ground (beta = 25°), then lift toward target
  const xrGround = new TaserXR(null);
  const g0 = xrGround.evaluateDeviceOrientationSample(120, 25, 0, 0);
  assert.equal(g0.relYawDeg, 0);
  assert.equal(g0.relPitchDeg, 0);
  assert.equal(g0.relRollDeg, 0);

  // Lift phone up toward horizontal (beta = 75°): smooth pitch increase, roll & yaw remain stable
  const gLift = xrGround.evaluateDeviceOrientationSample(120, 75, 0, 0);
  assert.ok(gLift.relPitchDeg > 45 && gLift.relPitchDeg < 55, `Expected ~+50° pitch lift, got ${gLift.relPitchDeg}`);
  assert.ok(Math.abs(gLift.relYawDeg) < 2, `Expected minimal yaw drift when lifting, got ${gLift.relYawDeg}`);
  assert.ok(Math.abs(gLift.relRollDeg) < 2, `Expected horizon-stabilized roll ~0°, got ${gLift.relRollDeg}`);

  // Turn right 40° from calibrated ground posture (alpha decreases by 40°)
  const gTurnRight = xrGround.evaluateDeviceOrientationSample(80, 25, 0, 0);
  assert.ok(gTurnRight.relYawDeg < -35 && gTurnRight.relYawDeg > -45, `Expected ~-40° right turn yaw, got ${gTurnRight.relYawDeg}`);

  // Scenario B: Calibrate straight ahead upright (beta = 88°), then cross beta=90° Euler flip (alpha+180, beta=88, gamma=180)
  const xrAhead = new TaserXR(null);
  const a0 = xrAhead.evaluateDeviceOrientationSample(10, 88, 0, 0);
  assert.equal(a0.relYawDeg, 0);
  assert.equal(a0.relPitchDeg, 0);
  assert.equal(a0.relRollDeg, 0);

  // Crossing zenith/horizon gimbal boundary (equivalent physical orientation pitched slightly past 90° to 92°):
  const aFlip = xrAhead.evaluateDeviceOrientationSample(190, 88, 180, 0);
  assert.ok(aFlip.relPitchDeg > 2 && aFlip.relPitchDeg < 6, `Expected smooth +4° pitch across beta=90° flip, got ${aFlip.relPitchDeg}`);
  assert.ok(Math.abs(aFlip.relYawDeg) < 2, `Expected ZERO 180° yaw jump across gimbal boundary, got ${aFlip.relYawDeg}`);
  assert.ok(Math.abs(aFlip.relRollDeg) < 2, `Expected ZERO roll flip across gimbal boundary, got ${aFlip.relRollDeg}`);

  // Recalibrating at current angle zeroes offsets again on next sample
  xrAhead.recalibrateGyro();
  const aReset = xrAhead.evaluateDeviceOrientationSample(190, 88, 180, 0);
  assert.equal(aReset.relYawDeg, 0);
  assert.equal(aReset.relPitchDeg, 0);
  assert.equal(aReset.relRollDeg, 0);
});

test('Mobile non-WebXR mode provides virtual FPS joystick and 360-degree free-walk around suspect', async () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(indexHtml, /id="mobile-move-joystick"/);
  assert.match(indexHtml, /id="mobile-move-knob"/);
  assert.match(appJs, /initMobileFreeWalk\s*\(/);
  assert.match(appJs, /updateMobileFreeWalk\s*\(/);
  assert.match(appJs, /resetMobileCamera\s*\(/);
  assert.match(appJs, /_mobileMoveInput/);
  assert.match(appJs, /_mobileFreeCamPos/);
  assert.match(appJs, /code\s*===\s*'KeyG'[\s\S]*?toggleScenario\s*\(/);
  assert.match(appJs, /code\s*===\s*'KeyR'[\s\S]*?resetSimulator\s*\(/);
  assert.match(indexHtml, /<kbd>G<\/kbd>\s*Angrepp/);
  assert.match(indexHtml, /<kbd>R<\/kbd>\s*Återställ/);
});

test('Attacks randomize CHARGE/CIRCLE/STRAIGHT movement, copper wires are slimmed, and 3D weapons scale to world meters', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /rollAttackMovementPattern\s*\(/);
  assert.match(appJs, /'CHARGE',\s*'CIRCLE',\s*'STRAIGHT'/);
  assert.match(appJs, /attackMovementPattern\s*===\s*'CIRCLE'/);
  assert.match(sceneJs, /createDynamicCopperWireMesh\(segments\s*=\s*24,\s*radialSides\s*=\s*6,\s*radius\s*=\s*0\.00085\)/);
  assert.match(sceneJs, /meterInHandSpace\s*=\s*1\.0\s*\/\s*avgHandScale/);
  assert.match(sceneJs, /weaponWorldScale\s*=\s*1\./);
});

test('WebXR optimizes frame rate (throttled hit-test, fast XR proxy raycast, no 2D HUD churn) and maps all TASER controls cleanly', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const tactileJs = fs.readFileSync(new URL('../js/tactile-input.js', import.meta.url), 'utf8');

  // WebXR GPU & CPU performance optimizations (native ARCore framebuffer scale; no risky 0.75x projection layer scaling)
  assert.doesNotMatch(xrJs, /setFramebufferScaleFactor\(0\.75\)/);
  assert.match(xrJs, /_lastEnvHitQueryMs/);
  assert.match(xrJs, /if\s*\(this\.xrSession\)\s*return;/);
  assert.match(sceneJs, /_xrBroadSphere/);
  assert.match(sceneJs, /_xrLaserFrameCounter/);
  assert.match(sceneJs, /xrRaycastProxies/);
  assert.match(appJs, /_hudCanvasHasContent/);
  assert.match(appJs, /_lastXrHudUpdateMs/);
  assert.match(indexHtml, /body\.webxr-mode\s+#hud-canvas[\s\S]*?display:\s*none\s*!important;/);

  // WebXR UI layout & button mappings (symmetrical grid, visible loaded-ok states, clickable safety-label & ARC wings)
  assert.match(indexHtml, /body\.ar-combat-mode\s+\.btn-grid-compact:has\(#btn-cassette\)[\s\S]*?repeat\(3,\s*1fr\)/);
  assert.match(indexHtml, /body\.ar-combat-mode\s+#btn-battery\.loaded-ok/);
  assert.match(indexHtml, /body\.ar-combat-mode\s+#btn-scenario/);
  assert.match(indexHtml, /body\.ar-combat-mode\s+\.warning-btn::after[\s\S]*?content:\s*'ARC';/);
  assert.match(appJs, /setupTactileButton\('safety-label'/);
  assert.match(tactileJs, /#safety-label/);
  assert.match(tactileJs, /#btn-scenario/);
});

test('WebXR figure placement guards against double-confirm, non-finite XR camera poses, and synchronous Voice/SkinnedMesh stalls', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

  // Cached finite XR camera pose in TaserXR + safe fallback getter in TaserApp
  assert.match(xrJs, /this\.lastCameraPos\s*=\s*new THREE\.Vector3/);
  assert.match(xrJs, /this\.hasValidCameraPose\s*=\s*true/);
  assert.match(appJs, /getSafeXRCameraPose\s*\(\)/);

  // Re-entrancy guard and text-node safe filtering on placement tap
  assert.match(appJs, /if\s*\(!this\.xr\s*\|\|\s*\(!this\.xr\.isPlacing\s*&&\s*!this\.xr\.placeMode\)\s*\|\|\s*this\._confirmingPlacement\)/);
  assert.match(appJs, /resolveEventElement\(e\.target\)/);

  // Uses upright Math.atan2 yaw instead of lookAt degeneracy and preserves startYaw in stopScenario
  assert.match(appJs, /this\.scene\.taserGroup\.userData\.startYaw\s*=\s*faceYaw/);
  assert.match(appJs, /this\.scene\.taserGroup\.userData\.startYaw\s*:/);

  // Contact shadow follows taserGroup.position.y on AR floors and SkinnedMesh disables frustum culling glitches
  assert.match(sceneJs, /this\.contactShadow\.position\.y\s*=\s*\(Number\.isFinite\(this\.taserGroup\.position\.y\)/);
  assert.match(sceneJs, /child\.frustumCulled\s*=\s*false/);
});

test('WebXR detaches green placement ring after lock, cancels hit-test source, and eliminates mobile stutter sources', async () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const poseJs = fs.readFileSync(new URL('../js/pose.js', import.meta.url), 'utf8');
  const voiceJs = fs.readFileSync(new URL('../js/voice.js', import.meta.url), 'utf8');
  const launcherJs = fs.readFileSync(new URL('../js/mobile-launcher.js', import.meta.url), 'utf8');

  // 1. Placement marker is physically detached from scene when hidden and only re-attached via showPlacementMarker()
  assert.match(sceneJs, /showPlacementMarker\s*\(\)/);
  assert.match(sceneJs, /obj\.scale\.set\(0,\s*0,\s*0\)/);
  assert.match(sceneJs, /obj\.parent\.remove\(obj\)/);
  assert.match(xrJs, /cancelHitTestSource\s*\(\)/);
  assert.match(appJs, /this\._placementConfirmedAt\s*=\s*performance\.now\(\)/);
  assert.match(appJs, /performance\.now\(\)\s*-\s*this\._placementConfirmedAt\s*<\s*420/);

  // 2. Runtime behavior: handleXRFrame cancels hit-test source, never queries getHitTestResults, and hides lingering ring when locked
  const { TaserXR } = await import('../js/xr.js');
  let hitTestCancelled = false;
  let getHitTestResultsCalled = false;
  let hideCalled = 0;
  const mockReticle = { visible: true, parent: { id: 'mock-scene' } };
  const mockScene = {
    xrReticle: mockReticle,
    placementMarker: mockReticle,
    hideAllPlacementMarkers() {
      hideCalled++;
      mockReticle.visible = false;
      mockReticle.parent = null;
    },
    renderer: {
      xr: {
        getReferenceSpace: () => ({})
      }
    }
  };
  const xr = new TaserXR(mockScene);
  xr.xrSession = { requestReferenceSpace: async () => ({}) };
  xr.isPlacing = false;
  xr.placeMode = false;
  xr.figureLocked = true;
  xr.xrHitTestSource = { cancel() { hitTestCancelled = true; } };
  xr.handleXRFrame(1000, {
    getHitTestResults() {
      getHitTestResultsCalled = true;
      return [];
    }
  }, { position: { x: 0, y: 1.5, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } });

  assert.equal(hitTestCancelled, true, 'Active xrHitTestSource must be cancelled once placement is locked');
  assert.equal(getHitTestResultsCalled, false, 'getHitTestResults must NOT run when figure is already locked');
  assert.equal(hideCalled, 1, 'Lingering placement marker must be immediately detached/hidden');
  assert.equal(mockReticle.visible, false);
  assert.equal(mockReticle.parent, null);

  // 3. Anti-stutter GPU, CPU, GC, WASM, Voice, and Gamepad optimizations
  assert.match(sceneJs, /antialias:\s*!this\.isSoftwareGl\s*&&\s*!isMobileDevice/);
  assert.match(sceneJs, /this\.placementGround\.visible\s*=\s*!isLightProfile/);
  assert.match(sceneJs, /this\.scene\.environment\s*=\s*nextProfile\s*===\s*'ar'\s*\?\s*null/);
  assert.match(sceneJs, /this\._activeEffects/);
  assert.match(sceneJs, /this\._roomHitSlots/);
  assert.match(sceneJs, /this\._laserResultObj/);
  assert.match(sceneJs, /this\._fingersAtRest/);
  assert.doesNotMatch(poseJs, /constructor\s*\([^)]*\)\s*\{[\s\S]{0,600}this\.initPoseModel\(\);/);
  assert.match(indexHtml, /function updateCIDTexture[\s\S]{0,160}if\s*\(!weaponInitialized\)\s*return;/);
  assert.match(launcherJs, /function pollGamepad\(\)\s*\{\s*if\s*\(!hasConnectedGamepad\)\s*return;/);
  assert.match(voiceJs, /\[900,\s*1600,\s*2600,\s*4200,\s*6000\]/);
  assert.match(appJs, /this\._voiceToastShown/);
  assert.match(appJs, /this\._boundCalcSpread/);

  // 4. First-person TASER viewmodel & probe wire muzzle anchors MUST stay synced to camera even when warning arc is inactive
  const updateArcBlock = sceneJs.slice(sceneJs.indexOf('updateWarningArc(activeCamera)'), sceneJs.indexOf('updateWarningArc(activeCamera)') + 450);
  const syncIdx = updateArcBlock.indexOf('this.taserModel.position.copy(activeCamera.position)');
  const returnIdx = updateArcBlock.indexOf('if (!this.warningArcActive) return;');
  assert.ok(syncIdx !== -1 && returnIdx !== -1 && syncIdx < returnIdx, 'taserModel must sync to activeCamera BEFORE early-returning on !warningArcActive');
});

test('WebXR distance HUD tracks cumulative movement against last displayed value without floor hijack, and Röstlogg logs all spoken phrases', async () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const { TaserVoice } = await import('../js/voice.js');

  // WebXR distance tracking: compares against _lastDisplayedXrDist and only overrides with laserHit when isDummyHit is true
  assert.match(appJs, /this\._lastDisplayedXrDist/);
  assert.match(appJs, /laserHit\s*&&\s*laserHit\.hit\s*&&\s*laserHit\.isDummyHit/);
  assert.match(appJs, /shownDelta\s*>=\s*0\.04/);

  // Röstlogg UI & wiring
  assert.match(indexHtml, /id="voice-log-modal"/);
  assert.match(indexHtml, /id="btn-voice-log"/);
  assert.match(indexHtml, /id="btn-voice-log-deck"/);
  assert.match(indexHtml, /id="voice-log-list"/);
  assert.match(appJs, /openVoiceLog\s*\(/);
  assert.match(appJs, /recordVoiceTranscript\s*\(/);
  assert.match(appJs, /renderVoiceLogModal\s*\(/);

  // Runtime test: TaserVoice captures both matched commands AND arbitrary free speech in transcriptHistory & onTranscript
  const captured = [];
  const voice = new TaserVoice({
    onTranscript: (entry) => captured.push(entry)
  });
  voice.processTranscript('Hej, vi behöver prata lugnt nu');
  voice.processTranscript('Polis, stanna!');
  voice.processTranscript('El, el, el!');

  assert.equal(captured.length, 3, 'All 3 spoken utterances (including free speech) must be captured');
  assert.equal(captured[0].category, 'speech');
  assert.equal(captured[0].text, 'Hej, vi behöver prata lugnt nu');
  assert.equal(captured[1].category, 'command');
  assert.equal(captured[1].command, 'POLIS_STANNA');
  assert.equal(captured[2].category, 'warning');
  assert.equal(captured[2].command, 'VARNING_EL');
  assert.equal(voice.getTranscriptHistory().length, 3);
  voice.clearTranscriptHistory();
  assert.equal(voice.getTranscriptHistory().length, 0);
});

test('Custom sculpted procedural 3D TASER 7 model is wired into FPS viewmodel, fallback builder, and service worker', async () => {
  const taserModelJs = fs.readFileSync(new URL('../js/taser7-model.js', import.meta.url), 'utf8');
  const sceneJs = fs.readFileSync(new URL('../js/scene.js', import.meta.url), 'utf8');
  const swJs = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const mod = await import('../js/taser7-model.js');

  assert.equal(typeof mod.buildTaser7WeaponModel, 'function');
  assert.equal(typeof mod.renderTaser7CIDCanvas, 'function');

  // Sculpted TASER 7 anatomy: beveled yellow receiver, stippled curved black grip, trigger guard & moving trigger, multi-barrel dual bays, 4 muzzle anchors, canted CID proud of rear bevel
  assert.match(taserModelJs, /TASER7_YellowReceiver/);
  assert.match(taserModelJs, /createStippleBumpTexture/);
  assert.match(taserModelJs, /TASER7_ErgonomicGrip/);
  assert.match(taserModelJs, /guardOuter\.holes\.push\(guardHole\)/);
  assert.match(taserModelJs, /TASER7_TriggerPivot/);
  assert.match(taserModelJs, /TASER7_CartridgeBay_/);
  assert.match(taserModelJs, /'1_top'/);
  assert.match(taserModelJs, /'1_bottom'/);
  assert.match(taserModelJs, /'2_top'/);
  assert.match(taserModelJs, /'2_bottom'/);
  assert.match(taserModelJs, /Taser7_CID_Screen/);
  assert.match(taserModelJs, /cidGroup\.position\.set\(0,\s*0\.0235,\s*0\.0838\)/);

  // Runtime test: renderTaser7CIDCanvas draws empty (dashed + slash), fired (X), loaded, funk-inverted, and cycle countdown states cleanly
  const ops = [];
  const mockCtx = {
    save() {}, restore() {}, clearRect() {},
    fillRect(...a) { ops.push(['fillRect', ...a]); },
    strokeRect(...a) { ops.push(['strokeRect', ...a]); },
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    stroke() { ops.push(['stroke']); },
    fill() { ops.push(['fill']); },
    setLineDash(d) { ops.push(['dash', d.length]); },
    fillText(t) { ops.push(['text', t]); }
  };
  mod.renderTaser7CIDCanvas(mockCtx, 512, 224, { hasBattery: true, isSafe: false, ch1: 'empty', ch2: 'fired', activeCh: 2, battBars: 4 });
  assert.ok(ops.some((o) => o[0] === 'dash' && o[1] > 0), 'Empty bay must draw dashed outline on 3D rear CID');
  ops.length = 0;
  mod.renderTaser7CIDCanvas(mockCtx, 512, 224, { hasBattery: true, isSafe: false, cycleCount: 3, cycleTag: 'SLUTEN 22Hz' });
  assert.ok(ops.some((o) => o[0] === 'text' && o[1] === '3 SEK'), 'Active cycle countdown must render on 3D rear CID');
  assert.ok(ops.some((o) => o[0] === 'text' && o[1] === 'SLUTEN 22HZ'), 'Active cycle tag must render on 3D rear CID');

  // FPS viewmodel & fallback integration
  assert.match(sceneJs, /import\s*\{\s*buildTaser7WeaponModel,\s*renderTaser7CIDCanvas\s*\}\s*from\s*'\.\/taser7-model\.js/);
  assert.match(sceneJs, /window\.buildTaser7WeaponModel\s*=\s*buildTaser7WeaponModel/);
  assert.match(sceneJs, /window\.renderTaser7CIDCanvas\s*=\s*renderTaser7CIDCanvas/);
  assert.match(sceneJs, /this\._fpsTriggerPivot\s*=\s*built\.parts\.triggerPivot/);
  assert.match(sceneJs, /this\._fpsTriggerPivot\.rotation\.x\s*=/);
  assert.match(indexHtml, /window\.buildTaser7WeaponModel/);
  assert.match(indexHtml, /window\.renderTaser7CIDCanvas/);
  assert.match(swJs, /'\.\/js\/taser7-model\.js'/);
});

test('Verbal compliance commands (lägg dig på mage, händerna på ryggen, korsa benen, titta åt höger/vänster) match accurately and drive 3D skeletal poses', async () => {
  const { TaserVoice } = await import('../js/voice.js');
  const sceneJs = fs.readFileSync(new URL('../js/scene.js', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

  const voice = new TaserVoice();
  assert.equal(voice.matchTranscript('Lägg dig på mage').command, 'LAGG_DIG_PA_MAGE');
  assert.equal(voice.matchTranscript('Lägg dig platt på magen nu!').command, 'LAGG_DIG_PA_MAGE');
  assert.equal(voice.matchTranscript('Händerna på ryggen').command, 'HANDERNA_PA_RYGGEN');
  assert.equal(voice.matchTranscript('Lägg händerna bakom ryggen!').command, 'HANDERNA_PA_RYGGEN');
  assert.equal(voice.matchTranscript('Korsa benen').command, 'KORSA_BENEN');
  assert.equal(voice.matchTranscript('Korsa fötterna!').command, 'KORSA_BENEN');
  assert.equal(voice.matchTranscript('Titta åt höger').command, 'TITTA_AT_HOGER');
  assert.equal(voice.matchTranscript('Titta åt vänster').command, 'TITTA_AT_VANSTER');
  assert.equal(voice.matchTranscript('Vrid huvudet åt vänster').command, 'TITTA_AT_VANSTER');
  assert.equal(voice.matchTranscript('Titta rakt fram').command, 'TITTA_RAKT_FRAM');
  assert.equal(voice.matchTranscript('Ställ dig upp').command, 'STALL_DIG_UPP');

  // 3D scene caches head/neck/leg bones and drives compliance poses even after prone/fallen state
  assert.match(sceneJs, /setCompliancePose\s*\(/);
  assert.match(sceneJs, /updateCompliancePosture\s*\(/);
  assert.match(sceneJs, /_blendCharSpaceRotation\s*\(/);
  assert.match(sceneJs, /this\.cachedBones\.head\s*=\s*c/);
  assert.match(sceneJs, /this\.cachedBones\.lThigh\s*=\s*c/);
  assert.match(sceneJs, /this\.cachedBones\.rCalf\s*=\s*c/);
  assert.match(sceneJs, /this\.figureFallen\s*&&\s*!this\.isTased\s*&&\s*this\.show3DModel/);

  // App allows post-ground compliance commands (unless mid-NMI shock cycle) and calls setCompliancePose
  assert.match(appJs, /postGroundComplianceCmds/);
  assert.match(appJs, /setCompliancePose\(\{\s*body:\s*'prone'\s*\}\)/);
  assert.match(appJs, /setCompliancePose\(\{\s*hands:\s*'behind_back'\s*\}\)/);
  assert.match(appJs, /setCompliancePose\(\{\s*legs:\s*'crossed'\s*\}\)/);
  assert.match(appJs, /setCompliancePose\(\{\s*headLook:\s*lookDir\s*\}\)/);
});

test('Desktop viewport stretches edge-to-edge without black letterbox sidebars', () => {
  const desktopBlock = indexHtml.slice(indexHtml.indexOf('@media (min-width: 900px)'), indexHtml.indexOf('@media (min-width: 900px)') + 1500);
  assert.match(desktopBlock, /width:\s*100vw/);
  assert.match(desktopBlock, /max-width:\s*none/);
  assert.match(desktopBlock, /padding:\s*0/);
  assert.match(desktopBlock, /#viewport[\s\S]*?border-radius:\s*0/);
});

test('3D modes render only single 3D green/red laser dots (no duplicate 2D DOM dots) with matching cant sign and K2 pulse', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const sceneJs = fs.readFileSync(new URL('../js/scene.js', import.meta.url), 'utf8');

  assert.match(appJs, /const has3DLasers = !!\(this\.scene && this\.scene\.laserDotTop && this\.scene\.laserDotBottom\)/);
  assert.match(appJs, /else if \(isVRMode \|\| isXRPresenting \|\| has3DLasers\)/);
  assert.match(appJs, /const uses3DLasers = !isLiveAR && !!\(this\.scene && this\.scene\.laserDotTop && this\.scene\.laserDotBottom\)/);
  assert.match(sceneJs, /const tiltRad = THREE\.MathUtils\.degToRad\(activeTiltDeg\);/);
  assert.match(sceneJs, /const isStandoffPulse = spreadDeg < 10;/);
});

test('3D realism PBR upgrades (high-res soft shadows, epoxy concrete PBR, physical TASER 7 & mannequin) and auto-start microphone are wired', () => {
  const appJs = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const sceneJs = fs.readFileSync(new URL('../js/scene.js', import.meta.url), 'utf8');
  const taserModelJs = fs.readFileSync(new URL('../js/taser7-model.js', import.meta.url), 'utf8');
  const voiceJs = fs.readFileSync(new URL('../js/voice.js', import.meta.url), 'utf8');

  // 3D realism: 2048px soft shadows, overhead bay spotlight, weapon 3D LED spotlight, PBR epoxy floor & acoustic hall
  assert.match(sceneJs, /dirLight\.shadow\.mapSize\.set\(shadowRes,\s*shadowRes\)/);
  assert.match(sceneJs, /this\.overheadSpot\s*=\s*overheadSpot/);
  assert.match(sceneJs, /this\.fpsFlashlightSpot\s*=\s*fpsFlashlight/);
  assert.match(sceneJs, /roughnessMap:\s*floorRoughTex/);
  assert.match(sceneJs, /bumpMap:\s*floorBumpTex/);
  assert.match(sceneJs, /bumpMap:\s*dummyBumpTex/);

  // Sculpted TASER 7 physical PBR micro-grain, brushed metal & OLED cover glass
  assert.match(taserModelJs, /createPolymerGrainBumpTexture/);
  assert.match(taserModelJs, /createBrushedMetalBumpTexture/);
  assert.match(taserModelJs, /Taser7_CID_CoverGlass/);

  // Microphone auto-starts on boot with first-gesture fallback & foreground resume
  assert.match(appJs, /this\.initAutoStartVoice\(\)/);
  assert.match(appJs, /this\.voice\.start\(\{\s*autoStart:\s*true\s*\}\)/);
  assert.match(voiceJs, /const isAutoStart = Boolean\(options\.autoStart\)/);
  assert.match(indexHtml, /id="btn-voice">🎙️ Röst: Startar\.\.\.<\/button>/);
});








