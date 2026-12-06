/**
 * TASER 7 Tactical 3D Viewport & Simulation Scene
 * Three.js r160+ rendering engine with PBR lighting, procedural fallback, and wire dynamics.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildTaser7WeaponModel, renderTaser7CIDCanvas } from './taser7-model.js?v=14';

if (typeof window !== 'undefined') {
  window.buildTaser7WeaponModel = buildTaser7WeaponModel;
  window.renderTaser7CIDCanvas = renderTaser7CIDCanvas;
}

export class TaserScene {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.options = options;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.pmremGenerator = null;

    this.taserGroup = null;
    this.dummyBody = null;
    this.knifeMesh = null;
    this.batonMesh = null;
    this.crowbarMesh = null;
    this.baseballBatMesh = null;
    this.hammerMesh = null;
    this.axeMesh = null;
    this.threatWeaponMeshes = {};
    this.placementGround = null;
    this.placementMarker = null;

    this.activeWires = [];
    this.activeDarts = [];
    this.wiresVisible = false;
    this.muzzlePoint = null;
    this.figureFallen = false;
    this.isTased = false;
    this.fallVelocity = 0.0;
    this.groundImpactDone = false;
    this.onGroundImpactCallback = null;
    this.show3DModel = true;
    this.fallInterval = null;

    // Skeletal Animation System (Mixamo / UE Mannequin Pipeline)
    this.clock = new THREE.Clock();
    this.mixer = null;
    this.actions = {};
    this.activeAction = null;
    this.walkSpeed = 0.80; // Mathematically synchronized forward velocity (0.80 m/s = 1.20m stride / (1.2s clip / 0.80 timeScale)) to eliminate foot sliding
    this.aiPose = null; // AI-Based Person Pose & Dynamic Hitbox Engine

    // Procedural Bone Manipulation (Late Update arm override & threat posing)
    this.activeThreatWeapon = 'KNIFE'; // 'KNIFE' | 'CROWBAR' | 'BASEBALL_BAT' | 'BATON' | 'HAMMER' | 'AXE' | 'FISTS'
    this.armOverrideWeight = 0.0; // 0.0 = pure walk/idle animation, 1.0 = full attack posture
    this.proceduralTime = 0.0;
    this.cachedBones = {
      pelvis: null,
      spine: null,
      neck: null,
      head: null,
      rUpperArm: null,
      rForearm: null,
      rHand: null,
      lUpperArm: null,
      lForearm: null,
      lHand: null,
      lThigh: null,
      lCalf: null,
      lFoot: null,
      rThigh: null,
      rCalf: null,
      rFoot: null,
      fingers: []
    };

    // Verbal Compliance Posture State (prone, kneeling, hands behind back / up, crossed legs, head left/right)
    this.compliancePose = {
      body: 'standing',   // 'standing' | 'kneeling' | 'prone'
      hands: 'neutral',   // 'neutral' | 'behind_back' | 'up'
      legs: 'neutral',    // 'neutral' | 'crossed'
      headLook: 'center'  // 'center' | 'right' | 'left'
    };
    this._complianceWeights = {
      prone: 0,
      kneel: 0,
      handsBack: 0,
      handsUp: 0,
      legsCrossed: 0,
      headYaw: 0
    };
    this._proneFromSupine = false;
    this._returningToStand = false;
    this._complianceYaw = 0;

    this.isSoftwareGl = false;
    this.raycaster = new THREE.Raycaster();
    this.placementRaycaster = new THREE.Raycaster();
    this.xrManager = null;

    // Reusable math vectors and quaternions to ensure zero GC in animation loop
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._qBase = new THREE.Quaternion();
    this._qTarget = new THREE.Quaternion();
    this._qDelta = new THREE.Quaternion();
    this._qChar = new THREE.Quaternion();
    this._qChar2 = new THREE.Quaternion();
    this._qParent = new THREE.Quaternion();
    this._qBodyTarget = new THREE.Quaternion();
    this._euler = new THREE.Euler();

    this._wireOrigin = new THREE.Vector3();
    this._wireEnd = new THREE.Vector3();
    this._wireChord = new THREE.Vector3();
    this._wireTemp = new THREE.Vector3();
    this._wireTemp2 = new THREE.Vector3();
    this._wireAccel = new THREE.Vector3();
    this._wirePt = new THREE.Vector3();
    this._wireTan = new THREE.Vector3();
    this._wireN = new THREE.Vector3();
    this._wireB = new THREE.Vector3();
    this._wireUp = new THREE.Vector3(0, 1, 0);
    this._wireAltUp = new THREE.Vector3(1, 0, 0);
    this._wireCamPos = new THREE.Vector3();
    this._wireCamQuat = new THREE.Quaternion();
    this._rayDir1 = new THREE.Vector3();
    this._rayDir2 = new THREE.Vector3();
    this._rayPitchAxis = new THREE.Vector3();
    this._ndcVec = new THREE.Vector2();

    // Pre-allocated zero-GC buffers for per-frame room surface & laser raycasts
    this._roomHitSlots = [
      { point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0), distance: 3.0, isRoomHit: false },
      { point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0), distance: 3.0, isRoomHit: false }
    ];
    this._laserResultObj = { hit: false, isDummyHit: false, isRoomHit: false, distance: 3.0, spreadMeters: 0, point: null };
    this._activeEffects = [];
    this._fingersAtRest = true;
    this._lastWarningArcRebuildMs = 0;

    this.init();
  }

  detectSoftwareGl() {
    try {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    } catch (e) {
      return false;
    }
  }

  init() {
    this.isSoftwareGl = this.detectSoftwareGl();

    this.scene = new THREE.Scene();
    this.defaultBackground = new THREE.Color(0x0b0f17);
    this.defaultFog = new THREE.FogExp2(0x0b0f17, 0.036);
    this.scene.background = this.defaultBackground;
    this.scene.fog = this.defaultFog;

    const width = this.container.clientWidth || 320;
    const height = this.container.clientHeight || 320;

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.03, 100);
    this.camera.position.set(0, 1.38, 3.0);
    this.camera.lookAt(0, 1.35, 0);

    this._perfProfile = 'standard';
    const isMobileDevice = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    this.isMobileDevice = isMobileDevice;
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl && !isMobileDevice,
      alpha: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, isMobileDevice ? 1.5 : 1.75));
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0x0b0f17, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.xr.enabled = true;

    if (!this.isSoftwareGl) {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    this.container.appendChild(this.renderer.domElement);

    // Studio Environment Lighting (dispose temporary PMREMGenerator immediately to save GPU memory)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this._envRenderTarget = this.pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this._envRenderTarget.texture;
    if ('environmentIntensity' in this.scene) {
      this.scene.environmentIntensity = 0.92;
    }
    roomEnv.dispose();
    this.pmremGenerator.dispose();
    this.pmremGenerator = null;

    // 3-Point Tactical Studio Lighting + Overhead Arena Bay Pool
    const hemiLight = new THREE.HemisphereLight(0xa6ccf5, 0x1a202c, 0.78);
    hemiLight.position.set(0, 12, 0);
    this.scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff3df, 2.45);
    dirLight.position.set(4.2, 9.2, 6.2);
    if (!this.isSoftwareGl) {
      dirLight.castShadow = true;
      const shadowRes = isMobileDevice ? 1024 : 2048;
      dirLight.shadow.mapSize.set(shadowRes, shadowRes);
      dirLight.shadow.radius = 3;
      dirLight.shadow.camera.top = 4.4;
      dirLight.shadow.camera.bottom = -4.4;
      dirLight.shadow.camera.left = -4.4;
      dirLight.shadow.camera.right = 4.4;
      dirLight.shadow.camera.near = 0.5;
      dirLight.shadow.camera.far = 28;
      dirLight.shadow.bias = -0.0004;
      dirLight.shadow.normalBias = 0.022;
    }
    this.dirLight = dirLight;
    this.scene.add(dirLight);

    const rimLight = new THREE.DirectionalLight(0x6cb8ff, 0.95);
    rimLight.position.set(-4.2, 5.2, -6.4);
    this.scene.add(rimLight);

    // Overhead indoor range bay spotlight pooling realistic crisp light on target & floor lane
    const overheadSpot = new THREE.SpotLight(0xedf5ff, 14.0, 18.0, Math.PI / 3.1, 0.72, 1.75);
    overheadSpot.position.set(0, 4.35, 0.85);
    overheadSpot.target.position.set(0, 0.85, 0);
    this.scene.add(overheadSpot);
    this.scene.add(overheadSpot.target);
    this.overheadSpot = overheadSpot;

    // Tactical Target Group
    this.taserGroup = new THREE.Group();
    this.taserGroup.rotation.order = 'YXZ';
    this.taserGroup.userData.startPos = new THREE.Vector3(0, 0, 0);
    this.mannequinBackOffset = 0.18;
    this.scene.add(this.taserGroup);

    // First-Person TASER Weapon Model Group (Camera-synced local space)
    this.taserModel = new THREE.Group();
    this.taserModel.name = 'Taser7_FirstPersonModel';
    this.scene.add(this.taserModel);

    // Real 3D weapon-mounted LED tactical flashlight cone (lights mannequin & floor when LED is ON)
    const fpsFlashlight = new THREE.SpotLight(0xfff9eb, 0.0, 14.0, Math.PI / 5.4, 0.68, 1.55);
    fpsFlashlight.position.set(0.10, -0.14, -0.44);
    fpsFlashlight.target.position.set(0.0, -0.04, -5.0);
    fpsFlashlight.visible = false;
    this.taserModel.add(fpsFlashlight);
    this.taserModel.add(fpsFlashlight.target);
    this.fpsFlashlightSpot = fpsFlashlight;

    // Composite Procedural Dummy Mannequin (Fallback + Zones)
    this.setupFallbackMannequin();

    // Setup Threat Weapons (Knife, Crowbar, Baseball Bat, Baton, Hammer, Axe)
    this.setupThreatWeapons();

    // Floor, Tactical Training Range & Placement Marker
    this.setupGroundAndMarker();
    this.setupTrainingRange();

    // High-Voltage Warning Arc (Three.js 3D Dynamic Arc)
    this.setupWarningArc();

    // Composite 12-Part First-Person 3D TASER 7 Viewmodel (FPS mode on Desktop & Mobile)
    this.setupFPSWeaponViewmodel();

    // 3D Laser Raycast Sights (Dynamic dual green dots in WebXR AR space)
    this.setup3DLaserSights();

    // Load Retopologized UE Mannequin if available
    this.loadGLBMannequin();

    // Window & container resize observer
    window.addEventListener('resize', this.onResize.bind(this));
    window.addEventListener('orientationchange', () => setTimeout(() => this.onResize(), 100));
    if (typeof ResizeObserver !== 'undefined' && this.container) {
      const ro = new ResizeObserver(() => this.onResize());
      ro.observe(this.container);
      if (this.container.parentElement) ro.observe(this.container.parentElement);
    }
    // Mobile layout calibration
    requestAnimationFrame(() => this.onResize());
    setTimeout(() => this.onResize(), 120);
  }

  setupFallbackMannequin() {
    const greenMat = new THREE.MeshStandardMaterial({
      color: 0x219653,
      roughness: 0.88,
      metalness: 0.05
    });
    const dummyBody = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.4, 0.3), greenMat);
    dummyBody.position.set(0, 0.7, 0);
    dummyBody.castShadow = true;
    dummyBody.receiveShadow = true;
    dummyBody.name = 'Godkand_Zon';
    this.taserGroup.add(dummyBody);
    this.dummyBody = dummyBody;

    // Invisible Hitbox Material for Raycasting ballistics:
    // visible = true so Three.js Raycaster still traverses the geometry and detects hits on
    // 'Huvud/Hals', 'Hjärttrakten', and 'Genitalier', but transparent: true with opacity: 0 and colorWrite: false
    // ensures ABSOLUTELY ZERO pixels are rendered to the screen (no floating balloons or boxes).
    const createInvisibleHitboxMat = () => new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      colorWrite: false
    });

    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 16), createInvisibleHitboxMat());
    headMesh.position.set(0, 1.63, 0.0);
    headMesh.name = 'Huvud/Hals';
    headMesh.userData.isHitbox = true;
    headMesh.castShadow = false;
    this.taserGroup.add(headMesh);
    this.headHitbox = headMesh;

    // Upper Chest / Cardiac Danger Zone (strictly heart/sternum, completely clear of shoulders and abdomen)
    // Width 0.13m (X: -0.065 to +0.065m), Height 0.17m (Y: 1.275 to 1.445m), Depth 0.14m (Z: 0.00 to 0.14m)
    const chestMesh = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.17, 0.14), createInvisibleHitboxMat());
    chestMesh.position.set(0, 1.36, 0.07);
    chestMesh.name = 'Hjärttrakten';
    chestMesh.userData.isHitbox = true;
    chestMesh.castShadow = false;
    this.taserGroup.add(chestMesh);
    this.chestHitbox = chestMesh;

    // Groin / Genitalier Danger Zone (compact pubic triangle cup, completely clear of hips, thighs, and abdomen)
    // Width 0.07m (X: -0.035 to +0.035m), Height 0.08m (Y: 0.80 to 0.88m), Depth 0.08m (Z: 0.01 to 0.09m)
    const groinMesh = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.08), createInvisibleHitboxMat());
    groinMesh.position.set(0, 0.84, 0.05);
    groinMesh.name = 'Genitalier';
    groinMesh.userData.isHitbox = true;
    groinMesh.castShadow = false;
    this.taserGroup.add(groinMesh);
    this.groinHitbox = groinMesh;

    // Lightweight invisible body proxies for ultra-fast WebXR laser raycasting
    // (avoids expensive per-frame CPU vertex skinning of the 10,806-triangle GLB SkinnedMesh)
    const torsoProxy = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.72, 0.26), createInvisibleHitboxMat());
    torsoProxy.position.set(0, 1.18, 0.0);
    torsoProxy.name = 'Godkand_Zon';
    torsoProxy.userData.isHitbox = true;
    torsoProxy.userData.isRaycastProxy = true;
    torsoProxy.castShadow = false;
    this.taserGroup.add(torsoProxy);

    const legsProxy = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.84, 0.24), createInvisibleHitboxMat());
    legsProxy.position.set(0, 0.42, 0.0);
    legsProxy.name = 'Godkand_Zon';
    legsProxy.userData.isHitbox = true;
    legsProxy.userData.isRaycastProxy = true;
    legsProxy.castShadow = false;
    this.taserGroup.add(legsProxy);

    this.xrRaycastProxies = [headMesh, chestMesh, groinMesh, torsoProxy, legsProxy];
  }

  tagThreatWeaponGroup(group) {
    group.userData.isThreatWeapon = true;
    group.traverse((child) => {
      child.userData.isThreatWeapon = true;
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = false;
      }
    });
    return group;
  }

  setupThreatWeapons() {
    this.threatWeaponMeshes = {};
    this.setupKnife();
    this.setupBaton();
    this.setupCrowbar();
    this.setupBaseballBat();
    this.setupHammer();
    this.setupAxe();
  }

  setupKnife() {
    const knifeGroup = new THREE.Group();
    knifeGroup.name = 'TacticalKnife';

    const handleMat = new THREE.MeshStandardMaterial({
      color: 0x262f3b,
      roughness: 0.82,
      metalness: 0.12
    });
    const guardMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.28,
      metalness: 0.85,
      emissive: 0x334155,
      emissiveIntensity: 0.22
    });
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.16,
      metalness: 0.88,
      emissive: 0x475569,
      emissiveIntensity: 0.34
    });

    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.028, 0.17, 10),
      handleMat
    );
    handle.scale.set(0.85, 1, 1.3);
    handle.position.y = -0.055;
    knifeGroup.add(handle);

    const pommel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.030, 0.026, 0.028, 10),
      guardMat
    );
    pommel.position.y = -0.145;
    knifeGroup.add(pommel);

    const guard = new THREE.Mesh(
      new THREE.BoxGeometry(0.042, 0.026, 0.125),
      guardMat
    );
    guard.position.y = 0.035;
    knifeGroup.add(guard);

    // Broad, sturdy combat knife blade clearly visible from 3-7m
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(0, 0);
    bladeShape.lineTo(0.068, 0);
    bladeShape.lineTo(0.062, 0.25);
    bladeShape.lineTo(0.016, 0.38);
    bladeShape.lineTo(0, 0.34);
    bladeShape.closePath();

    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.012,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.004,
      bevelSegments: 2
    });
    bladeGeo.translate(-0.032, 0.046, -0.006);
    bladeGeo.rotateY(Math.PI / 2);
    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    knifeGroup.add(blade);

    knifeGroup.userData.weaponWorldScale = 1.24;
    knifeGroup.scale.set(1.24, 1.24, 1.24);
    knifeGroup.position.set(0.5, 1.2, 0.5);
    knifeGroup.visible = false;

    this.tagThreatWeaponGroup(knifeGroup);
    this.knifeMesh = knifeGroup;
    this.threatWeaponMeshes.KNIFE = knifeGroup;
    this.taserGroup.add(knifeGroup);
  }

  setupBaton() {
    const batonGroup = new THREE.Group();
    batonGroup.name = 'TacticalBaton';

    const gripMat = new THREE.MeshStandardMaterial({
      color: 0x1e2530,
      roughness: 0.88,
      metalness: 0.08
    });
    const shaftMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.26,
      metalness: 0.84,
      emissive: 0x334155,
      emissiveIntensity: 0.28
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.18,
      metalness: 0.92,
      emissive: 0x475569,
      emissiveIntensity: 0.32
    });

    const grip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.030, 0.033, 0.22, 14),
      gripMat
    );
    grip.position.y = -0.02;
    batonGroup.add(grip);

    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.040, 0.035, 0.034, 14),
      tipMat
    );
    collar.position.y = 0.095;
    batonGroup.add(collar);

    const midShaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.026, 0.029, 0.25, 14),
      shaftMat
    );
    midShaft.position.y = 0.22;
    batonGroup.add(midShaft);

    const midBand = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 0.025, 14),
      tipMat
    );
    midBand.position.y = 0.34;
    batonGroup.add(midBand);

    const topShaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.025, 0.24, 14),
      shaftMat
    );
    topShaft.position.y = 0.46;
    batonGroup.add(topShaft);

    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 14, 14),
      tipMat
    );
    tip.position.y = 0.59;
    batonGroup.add(tip);

    batonGroup.userData.weaponWorldScale = 1.28;
    batonGroup.scale.set(1.28, 1.28, 1.28);
    batonGroup.position.set(0.5, 1.2, 0.5);
    batonGroup.visible = false;

    this.tagThreatWeaponGroup(batonGroup);
    this.batonMesh = batonGroup;
    this.threatWeaponMeshes.BATON = batonGroup;
    this.taserGroup.add(batonGroup);
  }

  setupCrowbar() {
    const crowbarGroup = new THREE.Group();
    crowbarGroup.name = 'TacticalCrowbar';

    const forgedRedMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626, // Tydlig smidd röd kofot synlig på långt håll
      roughness: 0.38,
      metalness: 0.48,
      emissive: 0x5c1111,
      emissiveIntensity: 0.30
    });
    const bareSteelMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.20,
      metalness: 0.90,
      emissive: 0x475569,
      emissiveIntensity: 0.32
    });

    // Heavy hexagonal steel shaft + bold curved gooseneck J-hook
    const hookCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.16, 0),
      new THREE.Vector3(0, 0.06, 0),
      new THREE.Vector3(0, 0.48, 0),
      new THREE.Vector3(0, 0.62, 0.065),
      new THREE.Vector3(0, 0.60, 0.175),
      new THREE.Vector3(0, 0.49, 0.195)
    ]);
    const barGeo = new THREE.TubeGeometry(hookCurve, 26, 0.024, 6, false);
    const barMesh = new THREE.Mesh(barGeo, forgedRedMat);
    crowbarGroup.add(barMesh);

    // Flattened bare steel claw prying tip (two thick prongs on hook end)
    const clawLeft = new THREE.Mesh(
      new THREE.BoxGeometry(0.015, 0.082, 0.028),
      bareSteelMat
    );
    clawLeft.position.set(-0.016, 0.46, 0.205);
    clawLeft.rotation.x = 0.28;
    crowbarGroup.add(clawLeft);

    const clawRight = new THREE.Mesh(
      new THREE.BoxGeometry(0.015, 0.082, 0.028),
      bareSteelMat
    );
    clawRight.position.set(0.016, 0.46, 0.205);
    clawRight.rotation.x = 0.28;
    crowbarGroup.add(clawRight);

    // Angled bare steel chisel tip at lower end
    const chisel = new THREE.Mesh(
      new THREE.BoxGeometry(0.048, 0.105, 0.018),
      bareSteelMat
    );
    chisel.position.set(0, -0.20, -0.018);
    chisel.rotation.x = 0.35;
    crowbarGroup.add(chisel);

    crowbarGroup.userData.weaponWorldScale = 1.26;
    crowbarGroup.scale.set(1.26, 1.26, 1.26);
    crowbarGroup.position.set(0.5, 1.2, 0.5);
    crowbarGroup.visible = false;

    this.tagThreatWeaponGroup(crowbarGroup);
    this.crowbarMesh = crowbarGroup;
    this.threatWeaponMeshes.CROWBAR = crowbarGroup;
    this.taserGroup.add(crowbarGroup);
  }

  setupBaseballBat() {
    const batGroup = new THREE.Group();
    batGroup.name = 'TacticalBaseballBat';

    const ashWoodMat = new THREE.MeshStandardMaterial({
      color: 0xe2b174, // Ljus tydlig askträ-finish
      roughness: 0.42,
      metalness: 0.04,
      emissive: 0x4a2f12,
      emissiveIntensity: 0.24
    });
    const gripTapeMat = new THREE.MeshStandardMaterial({
      color: 0x1a1f28,
      roughness: 0.90,
      metalness: 0.05
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.44,
      metalness: 0.08,
      emissive: 0x450a0a,
      emissiveIntensity: 0.22
    });

    // Heavy turned baseball bat profile via LatheGeometry
    const lathePts = [
      new THREE.Vector2(0.002, -0.15),
      new THREE.Vector2(0.036, -0.145),
      new THREE.Vector2(0.037, -0.12),
      new THREE.Vector2(0.022, -0.10),
      new THREE.Vector2(0.024, 0.09),
      new THREE.Vector2(0.036, 0.27),
      new THREE.Vector2(0.054, 0.47),
      new THREE.Vector2(0.058, 0.67),
      new THREE.Vector2(0.055, 0.74),
      new THREE.Vector2(0.030, 0.77),
      new THREE.Vector2(0.001, 0.78)
    ];
    const batGeo = new THREE.LatheGeometry(lathePts, 18);
    const batMesh = new THREE.Mesh(batGeo, ashWoodMat);
    batGroup.add(batMesh);

    // Athletic black grip tape around handle
    const gripWrap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0265, 0.0255, 0.22, 14),
      gripTapeMat
    );
    gripWrap.position.y = -0.005;
    batGroup.add(gripWrap);

    // Barrel identification ring band
    const barrelRing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.056, 0.054, 0.045, 16),
      stripeMat
    );
    barrelRing.position.y = 0.50;
    batGroup.add(barrelRing);

    batGroup.userData.weaponWorldScale = 1.24;
    batGroup.scale.set(1.24, 1.24, 1.24);
    batGroup.position.set(0.5, 1.2, 0.5);
    batGroup.visible = false;

    this.tagThreatWeaponGroup(batGroup);
    this.baseballBatMesh = batGroup;
    this.threatWeaponMeshes.BASEBALL_BAT = batGroup;
    this.taserGroup.add(batGroup);
  }

  setupHammer() {
    const hammerGroup = new THREE.Group();
    hammerGroup.name = 'TacticalHammer';

    const woodHandleMat = new THREE.MeshStandardMaterial({
      color: 0xcf9352, // Tydligt hickory-skaft
      roughness: 0.54,
      metalness: 0.04,
      emissive: 0x3b240c,
      emissiveIntensity: 0.22
    });
    const rubberGripMat = new THREE.MeshStandardMaterial({
      color: 0x181c24,
      roughness: 0.90,
      metalness: 0.05
    });
    const steelHeadMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.20,
      metalness: 0.88,
      emissive: 0x475569,
      emissiveIntensity: 0.32
    });

    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.025, 0.48, 12),
      woodHandleMat
    );
    handle.scale.set(0.85, 1, 1.25);
    handle.position.y = 0.16;
    hammerGroup.add(handle);

    const grip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.030, 0.18, 12),
      rubberGripMat
    );
    grip.scale.set(0.88, 1, 1.25);
    grip.position.y = -0.02;
    hammerGroup.add(grip);

    // Beefy center socket / head body
    const headCore = new THREE.Mesh(
      new THREE.BoxGeometry(0.064, 0.068, 0.12),
      steelHeadMat
    );
    headCore.position.set(0, 0.40, 0.015);
    hammerGroup.add(headCore);

    // Cylindrical striking bell/face (+Z)
    const strikeFace = new THREE.Mesh(
      new THREE.CylinderGeometry(0.038, 0.031, 0.088, 14),
      steelHeadMat
    );
    strikeFace.rotation.x = Math.PI / 2;
    strikeFace.position.set(0, 0.40, 0.11);
    hammerGroup.add(strikeFace);

    // Curved twin claw prongs (-Z)
    const clawL = new THREE.Mesh(
      new THREE.BoxGeometry(0.020, 0.028, 0.11),
      steelHeadMat
    );
    clawL.position.set(-0.019, 0.382, -0.092);
    clawL.rotation.x = 0.42;
    hammerGroup.add(clawL);

    const clawR = new THREE.Mesh(
      new THREE.BoxGeometry(0.020, 0.028, 0.11),
      steelHeadMat
    );
    clawR.position.set(0.019, 0.382, -0.092);
    clawR.rotation.x = 0.42;
    hammerGroup.add(clawR);

    hammerGroup.userData.weaponWorldScale = 1.30;
    hammerGroup.scale.set(1.30, 1.30, 1.30);
    hammerGroup.position.set(0.5, 1.2, 0.5);
    hammerGroup.visible = false;

    this.tagThreatWeaponGroup(hammerGroup);
    this.hammerMesh = hammerGroup;
    this.threatWeaponMeshes.HAMMER = hammerGroup;
    this.taserGroup.add(hammerGroup);
  }

  setupAxe() {
    const axeGroup = new THREE.Group();
    axeGroup.name = 'TacticalAxe';

    const haftMat = new THREE.MeshStandardMaterial({
      color: 0xc27e42,
      roughness: 0.56,
      metalness: 0.04,
      emissive: 0x38200a,
      emissiveIntensity: 0.22
    });
    const darkForgedMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.32,
      metalness: 0.84,
      emissive: 0x263142,
      emissiveIntensity: 0.26
    });
    const edgeSteelMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.14,
      metalness: 0.92,
      emissive: 0x475569,
      emissiveIntensity: 0.35
    });

    const haft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.024, 0.029, 0.62, 12),
      haftMat
    );
    haft.scale.set(0.78, 1, 1.38);
    haft.position.y = 0.20;
    axeGroup.add(haft);

    const buttKnob = new THREE.Mesh(
      new THREE.BoxGeometry(0.042, 0.048, 0.072),
      haftMat
    );
    buttKnob.position.set(0, -0.11, -0.01);
    axeGroup.add(buttKnob);

    // Forged axe socket/poll
    const poll = new THREE.Mesh(
      new THREE.BoxGeometry(0.058, 0.092, 0.105),
      darkForgedMat
    );
    poll.position.set(0, 0.48, -0.006);
    axeGroup.add(poll);

    // Wide bearded hatchet/axe blade (clearly recognizable from 4-7m)
    const axeShape = new THREE.Shape();
    axeShape.moveTo(0, -0.042);
    axeShape.lineTo(0.155, -0.105);
    axeShape.quadraticCurveTo(0.182, 0.0, 0.150, 0.098);
    axeShape.lineTo(0, 0.044);
    axeShape.closePath();

    const axeBladeGeo = new THREE.ExtrudeGeometry(axeShape, {
      depth: 0.018,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.005,
      bevelSegments: 2
    });
    axeBladeGeo.translate(0.025, 0, -0.009);
    axeBladeGeo.rotateY(-Math.PI / 2);
    const axeBlade = new THREE.Mesh(axeBladeGeo, edgeSteelMat);
    axeBlade.position.set(0, 0.48, 0.024);
    axeGroup.add(axeBlade);

    axeGroup.userData.weaponWorldScale = 1.28;
    axeGroup.scale.set(1.28, 1.28, 1.28);
    axeGroup.position.set(0.5, 1.2, 0.5);
    axeGroup.visible = false;

    this.tagThreatWeaponGroup(axeGroup);
    this.axeMesh = axeGroup;
    this.threatWeaponMeshes.AXE = axeGroup;
    this.taserGroup.add(axeGroup);
  }

  setThreatWeapon(type = 'KNIFE') {
    this.activeThreatWeapon = (type || 'KNIFE').toUpperCase();
    this.updateWeaponVisibility(this._isAttackArmed || false);
  }

  updateWeaponVisibility(isAttackArmed = false) {
    this._isAttackArmed = !!isAttackArmed;
    const canShow = !!this.show3DModel && !this.isTased && !this.figureFallen && this._isAttackArmed;
    const activeKey = (this.activeThreatWeapon || 'KNIFE').toUpperCase();

    if (this.threatWeaponMeshes) {
      for (const [key, mesh] of Object.entries(this.threatWeaponMeshes)) {
        if (mesh) {
          mesh.visible = canShow && activeKey === key;
        }
      }
    }
  }

  setupGroundAndMarker() {
    this.placementGround = new THREE.Mesh(
      new THREE.PlaneGeometry(100, 100),
      new THREE.ShadowMaterial({ opacity: 0.5 })
    );
    this.placementGround.rotation.x = -Math.PI / 2;
    this.placementGround.receiveShadow = true;
    this.placementGround.name = 'Environment';
    this.scene.add(this.placementGround);

    // Subtle dark tactical floor grid (kept faint so the PBR concrete floor texture & markings stay prominent)
    this.floorGrid = new THREE.GridHelper(16, 32, 0x2b3545, 0x151a24);
    this.floorGrid.position.y = 0.002;
    this.floorGrid.name = 'TacticalFloorGrid';
    this.floorGrid.material.transparent = true;
    this.floorGrid.material.opacity = 0.14;
    this.scene.add(this.floorGrid);

    // Rensa eventuell tidigare markörring så att endast EN enda reticle instansieras i scenen
    const staleMarkers = [];
    this.scene.traverse((obj) => {
      if (
        obj === this.placementMarker ||
        obj === this.reticle ||
        obj.name === 'PlacementMarker' ||
        obj.name === 'PlacementRing' ||
        obj.userData?.isPlacementMarker ||
        (obj.isMesh && obj.geometry && obj.geometry.type === 'RingGeometry')
      ) {
        staleMarkers.push(obj);
      }
    });
    for (const stale of staleMarkers) {
      if (stale.parent) stale.parent.remove(stale);
      else this.scene.remove(stale);
      if (stale.geometry) stale.geometry.dispose();
      if (stale.material) stale.material.dispose();
    }
    this.placementMarker = null;
    this.reticle = null;

    const reticleGeo = new THREE.RingGeometry(0.15, 0.21, 36);
    reticleGeo.rotateX(-Math.PI / 2);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false
    });

    this.placementMarker = new THREE.Mesh(reticleGeo, reticleMat);
    this.placementMarker.name = 'PlacementMarker';
    this.placementMarker.userData.isPlacementMarker = true;
    this.placementMarker.renderOrder = 20;
    this.placementMarker.position.y = 0.015;
    this.placementMarker.visible = false;
    this.reticle = this.placementMarker;
    this.xrReticle = this.placementMarker;
    // Start detached from scene graph — only attached while actively placing a figure
  }

  ensureSinglePlacementMarker() {
    if (!this.scene) return this.placementMarker;
    const duplicates = [];
    this.scene.traverse((obj) => {
      if (obj === this.placementMarker) return;
      if (
        obj.name === 'PlacementMarker' ||
        obj.name === 'PlacementRing' ||
        obj.name === 'xrReticle' ||
        obj.userData?.isPlacementMarker ||
        (obj.isMesh && obj.geometry && obj.geometry.type === 'RingGeometry')
      ) {
        duplicates.push(obj);
      }
    });
    for (const dup of duplicates) {
      if (dup.parent) dup.parent.remove(dup);
      else this.scene.remove(dup);
      if (dup.geometry) dup.geometry.dispose();
      if (dup.material) dup.material.dispose();
    }
    this.reticle = this.placementMarker;
    this.xrReticle = this.placementMarker;
    return this.placementMarker;
  }

  showPlacementMarker() {
    const marker = this.ensureSinglePlacementMarker();
    if (!marker || !this.scene) return null;
    if (marker.parent !== this.scene) {
      this.scene.add(marker);
    }
    marker.scale.set(1, 1, 1);
    marker.visible = true;
    return marker;
  }

  hideAllPlacementMarkers() {
    const detachAndHide = (obj) => {
      if (!obj) return;
      obj.visible = false;
      if (obj.scale && typeof obj.scale.set === 'function') {
        obj.scale.set(0, 0, 0);
      }
      if (obj.parent) {
        obj.parent.remove(obj);
      } else if (this.scene && obj !== this.scene) {
        this.scene.remove(obj);
      }
    };
    detachAndHide(this.placementMarker);
    if (this.reticle && this.reticle !== this.placementMarker) detachAndHide(this.reticle);
    if (this.xrReticle && this.xrReticle !== this.placementMarker) detachAndHide(this.xrReticle);
    if (!this.scene) return;
    const stale = [];
    this.scene.traverse((obj) => {
      if (
        obj.name === 'PlacementMarker' ||
        obj.name === 'PlacementRing' ||
        obj.name === 'xrReticle' ||
        obj.userData?.isPlacementMarker ||
        (obj.isMesh && obj.geometry && obj.geometry.type === 'RingGeometry')
      ) {
        stale.push(obj);
      }
    });
    for (let i = 0; i < stale.length; i++) {
      detachAndHide(stale[i]);
    }
  }

  setPlacementFromScreen(x, y) {
    if (!this._ndc) this._ndc = new THREE.Vector2();
    this._ndc.set(x, y);
    this.placementRaycaster.setFromCamera(this._ndc, this.camera);
    return this.placementRaycaster.intersectObject(this.placementGround, true);
  }

  loadGLBMannequin() {
    const loader = new GLTFLoader();
    loader.load(
      './ue_mannequin_retopology.glb',
      (gltf) => {
        const dummy = gltf.scene;
        dummy.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(dummy);
        const modelHeight = box.max.y - box.min.y;
        const scale = 1.8 / (modelHeight || 1.8);
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrixWorld(true);

        const scaledBox = new THREE.Box3().setFromObject(dummy);
        dummy.position.y = -scaledBox.min.y;
        // Back thickness behind local z = 0: when rotating -90° around X, local z maps to world y.
        // Lifting by at least (-scaledBox.min.z + clearance) guarantees the mannequin lands ON TOP of y = 0.
        this.mannequinBackOffset = Math.min(0.35, Math.max(0.16, -scaledBox.min.z + 0.04));

        // Check if the GLTF contains multiple distinct sub-meshes or a monolithic SkinnedMesh
        let meshCount = 0;
        dummy.traverse((c) => {
          if (c.isMesh) meshCount++;
        });

        // Procedural molded ballistic-rubber micro-grain bump texture for realistic police training dummy skin
        let dummyBumpTex = null;
        if (typeof document !== 'undefined') {
          const bCanvas = document.createElement('canvas');
          bCanvas.width = 256;
          bCanvas.height = 256;
          const bCtx = bCanvas.getContext('2d');
          if (bCtx) {
            const img = bCtx.createImageData(256, 256);
            const d = img.data;
            for (let i = 0; i < 256 * 256; i++) {
              const x = i & 255;
              const y = i >> 8;
              const h1 = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
              const h2 = Math.sin((x >> 1) * 39.346 + (y >> 1) * 11.135) * 24634.6345;
              const n = (h1 - Math.floor(h1)) * 0.55 + (h2 - Math.floor(h2)) * 0.45;
              const v = Math.floor(108 + n * 42);
              d[i * 4] = v;
              d[i * 4 + 1] = v;
              d[i * 4 + 2] = v;
              d[i * 4 + 3] = 255;
            }
            bCtx.putImageData(img, 0, 0);
            dummyBumpTex = new THREE.CanvasTexture(bCanvas);
            dummyBumpTex.wrapS = THREE.RepeatWrapping;
            dummyBumpTex.wrapT = THREE.RepeatWrapping;
            dummyBumpTex.repeat.set(8, 8);
          }
        }

        // Physical molded-elastomer materials (tactile police training dummy with subtle sheen & micro-grain)
        const PhysicalMat = THREE.MeshPhysicalMaterial || THREE.MeshStandardMaterial;
        const greenTrainingMat = new PhysicalMat({
          color: 0x1e8e4c, // Tactical Training Green
          roughness: 0.76,
          metalness: 0.04,
          clearcoat: 0.14,
          clearcoatRoughness: 0.62,
          sheen: 0.18,
          sheenRoughness: 0.75,
          sheenColor: new THREE.Color(0xcbd5e1),
          bumpMap: dummyBumpTex,
          bumpScale: dummyBumpTex ? 0.0022 : 0,
          envMapIntensity: 0.85
        });

        const yellowDangerMat = new PhysicalMat({
          color: 0xeab308, // Safety Yellow
          roughness: 0.74,
          metalness: 0.04,
          clearcoat: 0.16,
          clearcoatRoughness: 0.58,
          sheen: 0.16,
          sheenRoughness: 0.72,
          sheenColor: new THREE.Color(0xfef3c7),
          bumpMap: dummyBumpTex,
          bumpScale: dummyBumpTex ? 0.0022 : 0,
          envMapIntensity: 0.85
        });

        // Sanitize bone names and configure mesh materials directly on the 3D model
        dummy.traverse((child) => {
          if (child.name) {
            child.name = child.name.replace(/\s+/g, '_');
          }

          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            child.frustumCulled = false;

            if (meshCount > 1) {
              // CASE A: Model with separate sub-meshes for limbs/head/torso/pelvis
              const nameLower = (child.name || '').toLowerCase();
              const isDangerZone = /head|huvud|neck|hals|chest|torso|spine|bröst|hjärta|heart|pelvis|hip|groin|ljumske|skrev/i.test(nameLower);

              if (isDangerZone) {
                child.material = yellowDangerMat.clone();
                child.name = 'Farlig_Zon';
              } else {
                child.material = greenTrainingMat.clone();
                child.name = 'Godkand_Zon';
              }
            } else {
              // CASE B: Monolithic SkinnedMesh (e.g. Unreal Engine Retopology Mannequin)
              // Paint anatomical target zones + subtle baked anatomical crevice AO directly into vertex colors
              const geometry = child.geometry;
              if (geometry && geometry.attributes && geometry.attributes.position) {
                const pos = geometry.attributes.position;
                const norm = geometry.attributes.normal || null;
                const count = pos.count;
                const colors = new Float32Array(count * 3);

                const greenR = 0.118, greenG = 0.556, greenB = 0.298; // #1e8e4c (Tactical Training Green)
                const yellowR = 0.918, yellowG = 0.702, yellowB = 0.031; // #eab308 (Safety Yellow)

                for (let i = 0; i < count; i++) {
                  const x = pos.getX(i);
                  const y = pos.getY(i);
                  const z = pos.getZ(i);

                  // 1. Head & Neck:
                  const isHead = (y > 156) || (y >= 147 && y <= 156 && Math.abs(x) < 8.5 && Math.abs(z) < 9.0);

                  // 2. Upper Chest / Cardiac Triangle (Taser 7 target bib):
                  const chestHalfWidth = (y > 143) ? 8.5 : ((y > 132) ? 11.0 : 8.5);
                  const isChest = (y >= 127 && y < 147 && Math.abs(x) < chestHalfWidth && z > 4.0);

                  // 3. Groin / Pubic cup:
                  const isGroin = (y >= 80 && y <= 89 && Math.abs(x) < 4.2 && z > 3.5);

                  // Subtle anatomical ambient occlusion (crevices: under chin, underarms, inner legs, feet grounding)
                  let ao = 1.0;
                  if (y < 14) ao *= 0.76 + (y / 14) * 0.24; // Subtle floor contact darkening at ankles/soles
                  if (y >= 146 && y <= 156 && Math.abs(x) < 8.5) ao *= 0.86; // Neck/under-chin crease
                  if (y >= 122 && y <= 140 && Math.abs(x) > 13 && Math.abs(x) < 22) ao *= 0.85; // Underarm cavity
                  if (y >= 40 && y <= 82 && Math.abs(x) < 6.5) ao *= 0.84; // Inner thigh / knee crease
                  if (norm) {
                    const ny = norm.getY(i);
                    // Slight realistic top-lit bounce gradient without flattening crevices
                    ao *= (0.93 + Math.max(-0.5, Math.min(0.6, ny)) * 0.10);
                  }

                  if (isHead || isChest || isGroin) {
                    colors[i * 3] = Math.min(1, yellowR * ao);
                    colors[i * 3 + 1] = Math.min(1, yellowG * ao);
                    colors[i * 3 + 2] = Math.min(1, yellowB * ao);
                  } else {
                    colors[i * 3] = Math.min(1, greenR * ao);
                    colors[i * 3 + 1] = Math.min(1, greenG * ao);
                    colors[i * 3 + 2] = Math.min(1, greenB * ao);
                  }
                }

                geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
              }

              child.material = new PhysicalMat({
                vertexColors: true,
                roughness: 0.76,
                metalness: 0.04,
                clearcoat: 0.14,
                clearcoatRoughness: 0.62,
                sheen: 0.18,
                sheenRoughness: 0.75,
                sheenColor: new THREE.Color(0xcbd5e1),
                bumpMap: dummyBumpTex,
                bumpScale: dummyBumpTex ? 0.0022 : 0,
                envMapIntensity: 0.85
              });
              child.name = 'Godkand_Zon';
            }
          }
        });

        // Cache bones for Procedural Bone Manipulation (Late Update)
        this.cacheBones(dummy);

        // 1. SÄKER TRAVERSERING AV HÄNDER
        let handBone = null;
        dummy.traverse((c) => {
          if (!handBone && c.name) {
            const raw = c.name;
            const normalized = raw.replace(/\s+/g, '_').toLowerCase();
            if (
              normalized.includes('mixamorigrighthand') ||
              normalized.includes('r_hand') ||
              normalized.includes('rhand') ||
              normalized.includes('right_hand') ||
              normalized.includes('righthand') ||
              normalized.includes('hand_r') ||
              normalized.includes('handr')
            ) {
              handBone = c;
              console.log('[TaserScene] Confirmed right hand bone via traverse:', raw);
            }
          }
        });

        const weaponList = Object.values(this.threatWeaponMeshes || {}).filter(Boolean);
        if (handBone) {
          // Beräkna handbenets verkliga världsskala (UE-mannequin är i cm -> scale ~0.01, så 1m = 100 lokala enheter!)
          dummy.updateMatrixWorld(true);
          const handWorldScale = new THREE.Vector3();
          handBone.getWorldScale(handWorldScale);
          const avgHandScale = Math.max(0.001, (handWorldScale.x + handWorldScale.y + handWorldScale.z) / 3);
          const meterInHandSpace = 1.0 / avgHandScale;

          for (const wMesh of weaponList) {
            if (wMesh.parent) wMesh.parent.remove(wMesh);
            const worldMult = (wMesh.userData && wMesh.userData.weaponWorldScale) || 1.25;
            const localScale = worldMult * meterInHandSpace;
            wMesh.scale.set(localScale, localScale, localScale);
            wMesh.position.set(0.025 * meterInHandSpace, 0.05 * meterInHandSpace, 0.02 * meterInHandSpace);
            wMesh.visible = false;
            handBone.add(wMesh);
          }
        } else {
          // Fallback: If right hand bone cannot be confirmed, keep weapons safely in root group (meter space)
          console.warn('[TaserScene] Right hand bone NOT confirmed! Keeping weapons in figure root group.');
          for (const wMesh of weaponList) {
            if (wMesh.parent) wMesh.parent.remove(wMesh);
            const worldMult = (wMesh.userData && wMesh.userData.weaponWorldScale) || 1.25;
            wMesh.scale.set(worldMult, worldMult, worldMult);
            wMesh.position.set(0.45, 1.25, 0.35);
            wMesh.visible = false;
            this.taserGroup.add(wMesh);
          }
        }
        this.updateWeaponVisibility(false);

        this.glbDummy = dummy;
        this.hasGLBMannequin = true;
        this.taserGroup.add(dummy);
        if (this.dummyBody) this.dummyBody.visible = false;

        // Setup Skeletal Animations (Mixamo/UE Pipeline)
        this.setupAnimations(dummy, gltf.animations || []);
        console.log('[TaserScene] UE Mannequin retopology 3D model with skeletal animations and procedural bone rigging loaded.');
      },
      undefined,
      (err) => {
        console.warn('[TaserScene] GLB model not found or failed, using composite procedural mannequin:', err);
        if (this.dummyBody) this.dummyBody.visible = true;
        if (this.taserGroup) this.taserGroup.visible = true;
      }
    );
  }

  setupAnimations(root, animations = []) {
    // 1. Check for existing 'Idle' and 'Walk' clips in GLTF or generate them
    let idleClip = THREE.AnimationClip.findByName(animations, 'Idle');
    let walkClip = THREE.AnimationClip.findByName(animations, 'Walk');

    if (!idleClip || !walkClip) {
      const generated = this.generateSkeletalClips(root);
      if (!idleClip) idleClip = generated.idleClip;
      if (!walkClip) walkClip = generated.walkClip;
      animations.push(idleClip, walkClip);
    }

    // 2. Initialize AnimationMixer on root model
    this.mixer = new THREE.AnimationMixer(root);

    // 3. Register clips and configure looping actions
    this.actions = {};
    if (idleClip) {
      const action = this.mixer.clipAction(idleClip);
      action.loop = THREE.LoopRepeat;
      this.actions['Idle'] = action;
    }

    if (walkClip) {
      const action = this.mixer.clipAction(walkClip);
      action.loop = THREE.LoopRepeat;
      action.timeScale = 0.80; // Calibrated with 1.20m stride to eliminate foot sliding (0.80 m/s)
      this.actions['Walk'] = action;
    }

    // 4. Play 'Idle' as default stance
    if (this.actions['Idle']) {
      this.actions['Idle'].play();
      this.activeAction = this.actions['Idle'];
    }
  }

  generateSkeletalClips(root) {
    const bones = {};
    root.traverse((c) => {
      if (c.name) bones[c.name] = c;
    });

    const zAxis = new THREE.Vector3(0, 0, 1);
    const xAxis = new THREE.Vector3(1, 0, 0);
    const yAxis = new THREE.Vector3(0, 1, 0);

    const makeRotTrack = (boneName, times, angles, axis = zAxis) => {
      const bone = bones[boneName];
      if (!bone) return null;
      const values = [];
      const qRest = bone.quaternion;
      for (let i = 0; i < angles.length; i++) {
        const q = qRest.clone().multiply(new THREE.Quaternion().setFromAxisAngle(axis, angles[i]));
        values.push(q.x, q.y, q.z, q.w);
      }
      return new THREE.QuaternionKeyframeTrack(bone.name + '.quaternion', times, values);
    };

    const makeEulerTrack = (boneName, times, eulers) => {
      const bone = bones[boneName];
      if (!bone) return null;
      const values = [];
      const qRest = bone.quaternion;
      const tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
      const tmpQuat = new THREE.Quaternion();
      for (let i = 0; i < eulers.length; i++) {
        const [rx, ry, rz] = eulers[i];
        tmpEuler.set(rx, ry, rz, 'XYZ');
        tmpQuat.setFromEuler(tmpEuler);
        const q = qRest.clone().multiply(tmpQuat);
        values.push(q.x, q.y, q.z, q.w);
      }
      return new THREE.QuaternionKeyframeTrack(bone.name + '.quaternion', times, values);
    };

    const makePosTrack = (boneName, times, offsets) => {
      const bone = bones[boneName];
      if (!bone) return null;
      const values = [];
      const pRest = bone.position;
      for (let i = 0; i < offsets.length; i++) {
        values.push(pRest.x + offsets[i][0], pRest.y + offsets[i][1], pRest.z + offsets[i][2]);
      }
      return new THREE.VectorKeyframeTrack(bone.name + '.position', times, values);
    };

    // ==========================================
    // 1. IDLE CLIP (2.4s loop: grounded stance, natural breathing, symmetric relaxed arms)
    // ==========================================
    const timesIdle = [0.0, 0.6, 1.2, 1.8, 2.4];
    const idleTracks = [];

    // Pelvis breathing & micro-sway
    const pIdlePos = makePosTrack('Bip001_Pelvis_03', timesIdle, [
      [0, 0, 0], [0, 0.005, 0], [0, 0, 0], [0, -0.003, 0], [0, 0, 0]
    ]);
    if (pIdlePos) idleTracks.push(pIdlePos);

    // Lower & upper spine natural breathing expansion
    const sIdleRot = makeEulerTrack('Bip001_Spine_04', timesIdle, [
      [0, 0, 0.01], [0, 0, -0.015], [0, 0, 0.01], [0, 0, 0.02], [0, 0, 0.01]
    ]);
    if (sIdleRot) idleTracks.push(sIdleRot);
    const s1IdleRot = makeEulerTrack('Bip001_Spine1_05', timesIdle, [
      [0, 0.01, 0.01], [0, 0, -0.02], [0, -0.01, 0.01], [0, 0, 0.015], [0, 0.01, 0.01]
    ]);
    if (s1IdleRot) idleTracks.push(s1IdleRot);

    // Head subtle alert scanning
    const hIdleRot = makeEulerTrack('Bip001_Head_055', timesIdle, [
      [0, 0.0, 0], [0, 0.035, -0.01], [0, 0.0, 0], [0, -0.035, 0.01], [0, 0.0, 0]
    ]);
    if (hIdleRot) idleTracks.push(hIdleRot);

    // Symmetric relaxed arms hanging naturally by hips with subtle breathing sway
    // (UE Biped axes: L_Upper +Y adducts down, R_Upper -Y adducts down; -Z swings forward; Forearm -Z flexes forward)
    const rArmIdle = makeEulerTrack('Bip001_R_UpperArm_032', timesIdle, [
      [-0.22, -0.58, 0.04],
      [-0.22, -0.56, 0.02],
      [-0.22, -0.58, 0.04],
      [-0.22, -0.59, 0.06],
      [-0.22, -0.58, 0.04]
    ]);
    if (rArmIdle) idleTracks.push(rArmIdle);
    const rForearmIdle = makeRotTrack('Bip001_R_Forearm_033', timesIdle, [
      0.12, 0.10, 0.12, 0.14, 0.12
    ], zAxis);
    if (rForearmIdle) idleTracks.push(rForearmIdle);

    const lArmIdle = makeEulerTrack('Bip001_L_UpperArm_08', timesIdle, [
      [0.22, 0.58, 0.04],
      [0.22, 0.56, 0.02],
      [0.22, 0.58, 0.04],
      [0.22, 0.59, 0.06],
      [0.22, 0.58, 0.04]
    ]);
    if (lArmIdle) idleTracks.push(lArmIdle);
    const lForearmIdle = makeRotTrack('Bip001_L_Forearm_09', timesIdle, [
      0.12, 0.10, 0.12, 0.14, 0.12
    ], zAxis);
    if (lForearmIdle) idleTracks.push(lForearmIdle);

    // Grounded stance legs (soft knees, wide stable base)
    const lThighIdle = makeRotTrack('Bip001_L_Thigh_057', timesIdle, [0.04, 0.04, 0.04, 0.04, 0.04], zAxis);
    if (lThighIdle) idleTracks.push(lThighIdle);
    const rThighIdle = makeRotTrack('Bip001_R_Thigh_061', timesIdle, [-0.04, -0.04, -0.04, -0.04, -0.04], zAxis);
    if (rThighIdle) idleTracks.push(rThighIdle);
    const lCalfIdle = makeRotTrack('Bip001_L_Calf_058', timesIdle, [-0.08, -0.08, -0.08, -0.08, -0.08], zAxis);
    if (lCalfIdle) idleTracks.push(lCalfIdle);
    const rCalfIdle = makeRotTrack('Bip001_R_Calf_062', timesIdle, [-0.08, -0.08, -0.08, -0.08, -0.08], zAxis);
    if (rCalfIdle) idleTracks.push(rCalfIdle);

    const idleClip = new THREE.AnimationClip('Idle', 2.4, idleTracks.filter(Boolean));

    // ==========================================
    // 2. WALK CLIP (1.2s loop: 2-step bipedal gait cycle, 1.20m stride)
    // Synchronized at 0.80 timeScale (1.50s effective duration -> v = 0.80 m/s)
    // ==========================================
    const timesWalk = [0.0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1.05, 1.2];
    const walkTracks = [];

    // Pelvis vertical bounce (dip at double support, rise at midstance)
    const pelvisPos = makePosTrack('Bip001_Pelvis_03', timesWalk, [
      [0, -0.018, 0], [0, 0.008, 0], [0, 0.02, 0], [0, 0.0, 0],
      [0, -0.018, 0], [0, 0.008, 0], [0, 0.02, 0], [0, 0.0, 0], [0, -0.018, 0]
    ]);
    if (pelvisPos) walkTracks.push(pelvisPos);

    // Pelvis yaw swivel (hip forward with swinging leg)
    const pelvisYaw = makeRotTrack('Bip001_Pelvis_03', timesWalk, [
      0.07, 0.03, 0.0, -0.04, -0.07, -0.03, 0.0, 0.04, 0.07
    ], yAxis);
    if (pelvisYaw) walkTracks.push(pelvisYaw);

    // Left Thigh (Sagittal pitch on Z: heel strike -> stance -> toe off -> swing)
    const lThighWalk = makeRotTrack('Bip001_L_Thigh_057', timesWalk, [
      0.36, 0.19, 0.0, -0.20, -0.28, -0.14, 0.12, 0.34, 0.36
    ], zAxis);
    if (lThighWalk) walkTracks.push(lThighWalk);

    // Right Thigh (Phase shifted by 0.6s)
    const rThighWalk = makeRotTrack('Bip001_R_Thigh_061', timesWalk, [
      -0.28, -0.14, 0.12, 0.34, 0.36, 0.19, 0.0, -0.20, -0.28
    ], zAxis);
    if (rThighWalk) walkTracks.push(rThighWalk);

    // Left Calf (Knee flexion <= 0 on Z to avoid knee hyper-extension on heel strike)
    const lCalfWalk = makeRotTrack('Bip001_L_Calf_058', timesWalk, [
      -0.04, -0.08, -0.04, -0.14, -0.35, -0.78, -0.86, -0.18, -0.04
    ], zAxis);
    if (lCalfWalk) walkTracks.push(lCalfWalk);

    // Right Calf (Phase shifted by 0.6s)
    const rCalfWalk = makeRotTrack('Bip001_R_Calf_062', timesWalk, [
      -0.35, -0.78, -0.86, -0.18, -0.04, -0.08, -0.04, -0.14, -0.35
    ], zAxis);
    if (rCalfWalk) walkTracks.push(rCalfWalk);

    // Left Foot (Ankle pitch on Z: heel strike dorsiflexion -> flat -> push-off)
    const lFootWalk = makeRotTrack('Bip001_L_Foot_059', timesWalk, [
      0.14, 0.0, 0.0, -0.14, -0.28, 0.04, 0.0, 0.12, 0.14
    ], zAxis);
    if (lFootWalk) walkTracks.push(lFootWalk);

    // Right Foot (Phase shifted)
    const rFootWalk = makeRotTrack('Bip001_R_Foot_063', timesWalk, [
      -0.28, 0.04, 0.0, 0.12, 0.14, 0.0, 0.0, -0.14, -0.28
    ], zAxis);
    if (rFootWalk) walkTracks.push(rFootWalk);

    // Combined Spine forward lean + counter-swivel yaw in ONE quaternion track (prevents track overwrite)
    const spineWalk = makeEulerTrack('Bip001_Spine_04', timesWalk, [
      [0, -0.05, 0.06],
      [0, -0.02, 0.05],
      [0,  0.00, 0.04],
      [0,  0.03, 0.05],
      [0,  0.05, 0.06],
      [0,  0.02, 0.05],
      [0,  0.00, 0.04],
      [0, -0.03, 0.05],
      [0, -0.05, 0.06]
    ]);
    if (spineWalk) walkTracks.push(spineWalk);

    // Upper chest subtle counter-rotation for fluid shoulder motion
    const spine1Walk = makeEulerTrack('Bip001_Spine1_05', timesWalk, [
      [0, -0.04, 0.02],
      [0, -0.02, 0.01],
      [0,  0.00, 0.01],
      [0,  0.02, 0.01],
      [0,  0.04, 0.02],
      [0,  0.02, 0.01],
      [0,  0.00, 0.01],
      [0, -0.02, 0.01],
      [0, -0.04, 0.02]
    ]);
    if (spine1Walk) walkTracks.push(spine1Walk);

    // Head stabilized towards target
    const headWalk = makeRotTrack('Bip001_Head_055', timesWalk, [
      0.02, 0.0, -0.02, 0.0, 0.02, 0.0, -0.02, 0.0, 0.02
    ], yAxis);
    if (headWalk) walkTracks.push(headWalk);

    // Right Arm: Natural counter-swing (forward at t=0.0 when left leg strikes, back at t=0.6)
    const rArmWalk = makeEulerTrack('Bip001_R_UpperArm_032', timesWalk, [
      [-0.25, -0.56, -0.30],
      [-0.24, -0.57, -0.14],
      [-0.22, -0.58,  0.06],
      [-0.22, -0.58,  0.22],
      [-0.22, -0.58,  0.32],
      [-0.22, -0.58,  0.18],
      [-0.23, -0.57, -0.02],
      [-0.24, -0.56, -0.20],
      [-0.25, -0.56, -0.30]
    ]);
    if (rArmWalk) walkTracks.push(rArmWalk);
    const rForearmWalk = makeRotTrack('Bip001_R_Forearm_033', timesWalk, [
      -0.26, -0.14, 0.02, 0.14, 0.20, 0.12, -0.02, -0.18, -0.26
    ], zAxis);
    if (rForearmWalk) walkTracks.push(rForearmWalk);

    // Left Arm: Symmetric opposite-phase counter-swing (back at t=0.0, forward at t=0.6)
    const lArmWalk = makeEulerTrack('Bip001_L_UpperArm_08', timesWalk, [
      [0.22, 0.58,  0.32],
      [0.22, 0.58,  0.18],
      [0.23, 0.57, -0.02],
      [0.24, 0.56, -0.20],
      [0.25, 0.56, -0.30],
      [0.24, 0.57, -0.14],
      [0.22, 0.58,  0.06],
      [0.22, 0.58,  0.22],
      [0.22, 0.58,  0.32]
    ]);
    if (lArmWalk) walkTracks.push(lArmWalk);
    const lForearmWalk = makeRotTrack('Bip001_L_Forearm_09', timesWalk, [
      0.20, 0.12, -0.02, -0.18, -0.26, -0.14, 0.02, 0.14, 0.20
    ], zAxis);
    if (lForearmWalk) walkTracks.push(lForearmWalk);

    const walkClip = new THREE.AnimationClip('Walk', 1.2, walkTracks.filter(Boolean));

    return { idleClip, walkClip };
  }

  setAnimation(name, duration = 0.8) {
    if (!this.actions || !this.actions[name]) return;
    const nextAction = this.actions[name];
    const prevAction = this.activeAction;
    if (prevAction === nextAction) return;

    // Reset and enable incoming action
    nextAction.reset();
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(name === 'Walk' ? 0.80 : 1.0);
    nextAction.setEffectiveWeight(1.0);

    // Smoothly blend from previous action with warp: true for realistic weight transfer and synchronized phase
    if (prevAction) {
      prevAction.crossFadeTo(nextAction, duration, true);
    } else {
      nextAction.fadeIn(duration);
    }

    nextAction.play();
    this.activeAction = nextAction;
  }

  cacheBones(root) {
    this.cachedBones = {
      pelvis: null,
      spine: null,
      neck: null,
      head: null,
      rUpperArm: null,
      rForearm: null,
      rHand: null,
      lUpperArm: null,
      lForearm: null,
      lHand: null,
      lThigh: null,
      lCalf: null,
      lFoot: null,
      rThigh: null,
      rCalf: null,
      rFoot: null,
      fingers: []
    };

    if (this.taserGroup) {
      this.taserGroup.updateMatrixWorld(true);
    } else {
      root.updateMatrixWorld(true);
    }

    const rootWorldQInv = new THREE.Quaternion();
    if (this.taserGroup) {
      this.taserGroup.getWorldQuaternion(rootWorldQInv).invert();
    } else {
      root.getWorldQuaternion(rootWorldQInv).invert();
    }

    const storeBoneRest = (bone) => {
      bone.userData.restQuaternion = bone.quaternion.clone();
      bone.userData.restPosition = bone.position.clone();
      const parentWorldQ = new THREE.Quaternion();
      if (bone.parent) {
        bone.parent.getWorldQuaternion(parentWorldQ);
      }
      const parentInChar = rootWorldQInv.clone().multiply(parentWorldQ);
      bone.userData.parentCharQuat = parentInChar;
      bone.userData.parentCharQuatInv = parentInChar.clone().invert();
    };

    root.traverse((c) => {
      const rawName = c.name || '';
      const name = rawName.replace(/\s+/g, '_');

      // Core torso & head chain
      if (!this.cachedBones.pelvis && (name === 'mixamorigHips' || name.includes('Pelvis') || name === 'Hips')) {
        this.cachedBones.pelvis = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.spine && (name === 'mixamorigSpine' || /^Bip001_Spine_/.test(name) || name === 'Spine')) {
        this.cachedBones.spine = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.neck && (name === 'mixamorigNeck' || name.includes('Neck'))) {
        this.cachedBones.neck = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.head && (name === 'mixamorigHead' || (name.includes('Head') && !/Nub|End/i.test(name)))) {
        this.cachedBones.head = c;
        storeBoneRest(c);
      }

      // Right arm chain (supports Mixamo, UE Biped, and Generic rigs)
      if (!this.cachedBones.rUpperArm && (name === 'mixamorigRightArm' || name.includes('R_UpperArm') || name === 'RightArm')) {
        this.cachedBones.rUpperArm = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.rForearm && (name === 'mixamorigRightForeArm' || name.includes('R_Forearm') || name === 'RightForeArm')) {
        this.cachedBones.rForearm = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.rHand && (name === 'mixamorigRightHand' || name.includes('R_Hand') || name === 'RightHand')) {
        this.cachedBones.rHand = c;
        storeBoneRest(c);
      }

      // Left arm chain
      if (!this.cachedBones.lUpperArm && (name === 'mixamorigLeftArm' || name.includes('L_UpperArm') || name === 'LeftArm')) {
        this.cachedBones.lUpperArm = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.lForearm && (name === 'mixamorigLeftForeArm' || name.includes('L_Forearm') || name === 'LeftForeArm')) {
        this.cachedBones.lForearm = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.lHand && (name === 'mixamorigLeftHand' || name.includes('L_Hand') || name === 'LeftHand')) {
        this.cachedBones.lHand = c;
        storeBoneRest(c);
      }

      // Left leg chain
      if (!this.cachedBones.lThigh && (name === 'mixamorigLeftUpLeg' || name.includes('L_Thigh') || name === 'LeftUpLeg')) {
        this.cachedBones.lThigh = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.lCalf && (name === 'mixamorigLeftLeg' || name.includes('L_Calf') || name === 'LeftLeg')) {
        this.cachedBones.lCalf = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.lFoot && (name === 'mixamorigLeftFoot' || name.includes('L_Foot') || name === 'LeftFoot')) {
        this.cachedBones.lFoot = c;
        storeBoneRest(c);
      }

      // Right leg chain
      if (!this.cachedBones.rThigh && (name === 'mixamorigRightUpLeg' || name.includes('R_Thigh') || name === 'RightUpLeg')) {
        this.cachedBones.rThigh = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.rCalf && (name === 'mixamorigRightLeg' || name.includes('R_Calf') || name === 'RightLeg')) {
        this.cachedBones.rCalf = c;
        storeBoneRest(c);
      }
      if (!this.cachedBones.rFoot && (name === 'mixamorigRightFoot' || name.includes('R_Foot') || name === 'RightFoot')) {
        this.cachedBones.rFoot = c;
        storeBoneRest(c);
      }

      // Finger bones for tight clenched fists
      if (rawName && /Finger[0-9]/i.test(rawName) && !/Nub/i.test(rawName)) {
        this.cachedBones.fingers.push(c);
        c.userData.restQuaternion = c.quaternion.clone();
      }
    });

    console.log('[TaserScene] Cached skeletal bones for procedural & compliance manipulation:', {
      head: this.cachedBones.head?.name,
      neck: this.cachedBones.neck?.name,
      rUpperArm: this.cachedBones.rUpperArm?.name,
      lUpperArm: this.cachedBones.lUpperArm?.name,
      lThigh: this.cachedBones.lThigh?.name,
      rThigh: this.cachedBones.rThigh?.name,
      fingersCount: this.cachedBones.fingers.length
    });
  }

  /**
   * Set verbal compliance posture directives independently so commands compose naturally:
   * e.g. "Lägg dig på mage" -> "Händerna på ryggen" -> "Korsa benen" -> "Titta åt höger/vänster".
   */
  setCompliancePose(partial = {}) {
    if (!this.compliancePose) {
      this.compliancePose = { body: 'standing', hands: 'neutral', legs: 'neutral', headLook: 'center' };
    }

    const prevBody = this.compliancePose.body;
    if (partial.body) this.compliancePose.body = partial.body;
    if (partial.hands) this.compliancePose.hands = partial.hands;
    if (partial.legs) this.compliancePose.legs = partial.legs;
    if (partial.headLook) this.compliancePose.headLook = partial.headLook;

    if (partial.body === 'prone') {
      const wasSupine = (this.isTased || (this.taserGroup && this.taserGroup.rotation.x < -0.5)) && prevBody !== 'prone';
      this._proneFromSupine = wasSupine;
      this._returningToStand = false;
      this.isTased = false;
      this.figureFallen = true;
      this.armOverrideWeight = 0;
      this.updateWeaponVisibility(false);

      if (this.taserGroup) {
        this._complianceYaw = this.taserGroup.rotation.y || 0;
        if (!this.taserGroup.userData.preFallPos) {
          this.taserGroup.userData.preFallPos = this.taserGroup.position.clone();
        } else if (prevBody === 'standing' && !wasSupine) {
          this.taserGroup.userData.preFallPos.copy(this.taserGroup.position);
        }
      }
      if (this.mixer) {
        this.mixer.timeScale = 0.0;
      }
    } else if (partial.body === 'kneeling') {
      this._proneFromSupine = false;
      this._returningToStand = false;
      this.isTased = false;
      this.figureFallen = false;
      this.armOverrideWeight = 0;
      this.updateWeaponVisibility(false);
      if (this.taserGroup) {
        this._complianceYaw = this.taserGroup.rotation.y || 0;
        if (!this.taserGroup.userData.preFallPos) {
          this.taserGroup.userData.preFallPos = this.taserGroup.position.clone();
        } else if (prevBody === 'standing') {
          this.taserGroup.userData.preFallPos.copy(this.taserGroup.position);
        }
      }
      if (this.mixer) {
        this.mixer.timeScale = 1.0;
      }
      this.setAnimation('Idle', 0.3);
    } else if (partial.body === 'standing') {
      this._proneFromSupine = false;
      this._returningToStand = prevBody !== 'standing' || this.figureFallen;
      this.isTased = false;
      this.figureFallen = false;
      if (this.mixer) {
        this.mixer.timeScale = 1.0;
      }
      this.setAnimation('Idle', 0.35);
    }

    // If the suspect was lying supine after NMI and receives a limb/head command, keep their pose responsive
    if (this.isTased && (partial.hands || partial.legs || partial.headLook)) {
      this.isTased = false;
    }

    return { ...this.compliancePose };
  }

  /**
   * Apply a rig-independent character-space rotation (char axes: +X = left, +Y = up, +Z = forward)
   * onto a bone relative to `baseQuat`, blended by `weight`.
   */
  _blendCharSpaceRotation(bone, baseQuat, charQuat, weight) {
    if (!bone || !baseQuat || weight <= 0.001) return;
    const pInv = bone.userData.parentCharQuatInv;
    const pFwd = bone.userData.parentCharQuat;
    if (!pInv || !pFwd) return;
    // qParent = pInv * charQuat * pFwd  =>  qTarget = qParent * baseQuat
    this._qParent.copy(pInv).multiply(charQuat).multiply(pFwd);
    this._qTarget.copy(this._qParent).multiply(baseQuat);
    bone.quaternion.slerp(this._qTarget, Math.min(1.0, weight));
  }

  updateCompliancePosture(delta) {
    if (!this.show3DModel || !this.taserGroup || this.isTased) return;
    const dt = Math.min(Math.max(delta || 0.016, 0.001), 0.05);
    const pose = this.compliancePose;
    const w = this._complianceWeights;

    const targetProne = pose.body === 'prone' ? 1.0 : 0.0;
    const targetKneel = pose.body === 'kneeling' ? 1.0 : 0.0;
    const targetHandsBack = pose.hands === 'behind_back' ? 1.0 : 0.0;
    const targetHandsUp = pose.hands === 'up' ? 1.0 : 0.0;
    const targetLegsCrossed = pose.legs === 'crossed' ? 1.0 : 0.0;
    const targetHeadYaw = pose.headLook === 'right' ? -1.0 : (pose.headLook === 'left' ? 1.0 : 0.0);

    w.prone = THREE.MathUtils.damp(w.prone, targetProne, 5.0, dt);
    w.kneel = THREE.MathUtils.damp(w.kneel, targetKneel, 5.5, dt);
    w.handsBack = THREE.MathUtils.damp(w.handsBack, targetHandsBack, 6.0, dt);
    w.handsUp = THREE.MathUtils.damp(w.handsUp, targetHandsUp, 6.0, dt);
    w.legsCrossed = THREE.MathUtils.damp(w.legsCrossed, targetLegsCrossed, 5.5, dt);
    w.headYaw = THREE.MathUtils.damp(w.headYaw, targetHeadYaw, 7.0, dt);

    const anyActive = (
      w.prone > 0.002 ||
      w.kneel > 0.002 ||
      w.handsBack > 0.002 ||
      w.handsUp > 0.002 ||
      w.legsCrossed > 0.002 ||
      Math.abs(w.headYaw) > 0.002 ||
      this._returningToStand
    );
    if (!anyActive) return;

    const basePos = this.taserGroup.userData.preFallPos || this.taserGroup.userData.startPos || this._v2.set(0, 0, 0);
    const yaw = this._complianceYaw || 0;
    const bodyLerp = Math.min(1.0, dt * 5.2);

    // 1. WHOLE-BODY TRANSFORM: Prone face-down on stomach / Kneeling / Standing return
    if (pose.body === 'prone') {
      const frontOffset = Math.max(0.14, (this.mannequinBackOffset || 0.18) * 0.88);
      this._qBodyTarget.setFromAxisAngle(this._v1.set(0, 1, 0), yaw);
      if (this._proneFromSupine) {
        // Smooth sideways roll from supine onto stomach (head stays away, face turns down to floor)
        this._qDelta.setFromAxisAngle(this._v1.set(1, 0, 0), -Math.PI / 2);
        this._qBodyTarget.multiply(this._qDelta);
        this._qDelta.setFromAxisAngle(this._v1.set(0, 1, 0), Math.PI);
        this._qBodyTarget.multiply(this._qDelta);
        this.taserGroup.position.x = THREE.MathUtils.damp(this.taserGroup.position.x, basePos.x - Math.sin(yaw) * 0.12, 5.2, dt);
        this.taserGroup.position.z = THREE.MathUtils.damp(this.taserGroup.position.z, basePos.z - Math.cos(yaw) * 0.12, 5.2, dt);
      } else {
        // Smoothly lay forward flat onto stomach (face-down, back visible upward)
        this._qDelta.setFromAxisAngle(this._v1.set(1, 0, 0), Math.PI / 2);
        this._qBodyTarget.multiply(this._qDelta);
        this.taserGroup.position.x = THREE.MathUtils.damp(this.taserGroup.position.x, basePos.x + Math.sin(yaw) * 0.08, 5.2, dt);
        this.taserGroup.position.z = THREE.MathUtils.damp(this.taserGroup.position.z, basePos.z + Math.cos(yaw) * 0.08, 5.2, dt);
      }
      this.taserGroup.quaternion.slerp(this._qBodyTarget, bodyLerp);
      this.taserGroup.position.y = THREE.MathUtils.damp(this.taserGroup.position.y, basePos.y + frontOffset, 5.2, dt);
    } else if (pose.body === 'kneeling') {
      this._qBodyTarget.setFromAxisAngle(this._v1.set(0, 1, 0), yaw);
      this.taserGroup.quaternion.slerp(this._qBodyTarget, bodyLerp);
      this.taserGroup.position.y = THREE.MathUtils.damp(this.taserGroup.position.y, basePos.y - 0.36, 5.5, dt);
    } else if (this._returningToStand) {
      this._qBodyTarget.setFromAxisAngle(this._v1.set(0, 1, 0), yaw);
      this.taserGroup.quaternion.slerp(this._qBodyTarget, bodyLerp);
      this.taserGroup.position.x = THREE.MathUtils.damp(this.taserGroup.position.x, basePos.x, 5.5, dt);
      this.taserGroup.position.y = THREE.MathUtils.damp(this.taserGroup.position.y, basePos.y, 5.5, dt);
      this.taserGroup.position.z = THREE.MathUtils.damp(this.taserGroup.position.z, basePos.z, 5.5, dt);
      if (this.taserGroup.quaternion.angleTo(this._qBodyTarget) < 0.02 && Math.abs(this.taserGroup.position.y - basePos.y) < 0.01) {
        this.taserGroup.quaternion.copy(this._qBodyTarget);
        this.taserGroup.position.copy(basePos);
        this._returningToStand = false;
      }
    }

    // 2. SKELETAL BONE COMPLIANCE POSES (works identically on UE Biped & Mixamo rigs)
    const bones = this.cachedBones;
    if (!bones || (!bones.rUpperArm && !bones.head && !bones.lThigh)) return;

    const isMixamo = ((bones.rUpperArm && bones.rUpperArm.name) || '').toLowerCase().includes('mixamo');
    const isProne = w.prone > 0.25;

    // When prone (mixer paused), reset bones gently toward neutral hanging pose before applying compliance layers
    if (pose.body === 'prone') {
      const relaxSpeed = Math.min(1.0, dt * 6.5);
      const resetList = [bones.head, bones.neck, bones.lThigh, bones.rThigh, bones.lCalf, bones.rCalf, bones.lFoot, bones.rFoot];
      for (let i = 0; i < resetList.length; i++) {
        const b = resetList[i];
        if (b && b.userData.restQuaternion) {
          b.quaternion.slerp(b.userData.restQuaternion, relaxSpeed);
        }
      }
      // Neutral prone arms relaxed beside body (if neither handsBack nor handsUp is active)
      if (w.handsBack < 0.05 && w.handsUp < 0.05) {
        if (bones.rUpperArm && bones.rUpperArm.userData.restQuaternion) {
          if (isMixamo) {
            bones.rUpperArm.quaternion.slerp(bones.rUpperArm.userData.restQuaternion, relaxSpeed);
          } else {
            this._euler.set(-0.22, -0.58, 0.04, 'XYZ');
            this._qDelta.setFromEuler(this._euler);
            this._qTarget.copy(bones.rUpperArm.userData.restQuaternion).multiply(this._qDelta);
            bones.rUpperArm.quaternion.slerp(this._qTarget, relaxSpeed);
          }
        }
        if (bones.lUpperArm && bones.lUpperArm.userData.restQuaternion) {
          if (isMixamo) {
            bones.lUpperArm.quaternion.slerp(bones.lUpperArm.userData.restQuaternion, relaxSpeed);
          } else {
            this._euler.set(0.22, 0.58, 0.04, 'XYZ');
            this._qDelta.setFromEuler(this._euler);
            this._qTarget.copy(bones.lUpperArm.userData.restQuaternion).multiply(this._qDelta);
            bones.lUpperArm.quaternion.slerp(this._qTarget, relaxSpeed);
          }
        }
        if (bones.rForearm && bones.rForearm.userData.restQuaternion) {
          bones.rForearm.quaternion.slerp(bones.rForearm.userData.restQuaternion, relaxSpeed);
        }
        if (bones.lForearm && bones.lForearm.userData.restQuaternion) {
          bones.lForearm.quaternion.slerp(bones.lForearm.userData.restQuaternion, relaxSpeed);
        }
      }
    }

    // 2A. HEAD & NECK TURN ("Titta åt höger" / "Titta åt vänster")
    const effectiveHeadYaw = Math.abs(w.headYaw) > 0.01
      ? w.headYaw * 1.08
      : (isProne ? 0.52 * w.prone : 0);
    const proneHeadLift = isProne ? -0.22 * w.prone : 0;

    if (Math.abs(effectiveHeadYaw) > 0.005 || Math.abs(proneHeadLift) > 0.005) {
      if (bones.neck && bones.neck.userData.restQuaternion) {
        this._qChar.setFromAxisAngle(this._v1.set(0, 1, 0), effectiveHeadYaw * 0.30);
        if (Math.abs(proneHeadLift) > 0.005) {
          this._qChar2.setFromAxisAngle(this._v1.set(1, 0, 0), proneHeadLift * 0.5);
          this._qChar.multiply(this._qChar2);
        }
        this._blendCharSpaceRotation(bones.neck, bones.neck.userData.restQuaternion, this._qChar, 0.92);
      }
      if (bones.head && bones.head.userData.restQuaternion) {
        this._qChar.setFromAxisAngle(this._v1.set(0, 1, 0), effectiveHeadYaw * 0.72);
        if (Math.abs(proneHeadLift) > 0.005) {
          this._qChar2.setFromAxisAngle(this._v1.set(1, 0, 0), proneHeadLift * 0.6);
          this._qChar.multiply(this._qChar2);
        }
        this._blendCharSpaceRotation(bones.head, bones.head.userData.restQuaternion, this._qChar, 0.95);
      }
    }

    // Helper: compute hanging-by-sides upper arm base quaternion (so character-space arm deltas start from clean -Y)
    const getHangingArmBase = (bone, side) => {
      const restQ = bone.userData.restQuaternion || bone.quaternion;
      if (isMixamo) {
        return this._qBase.copy(restQ);
      }
      this._euler.set(side === 'R' ? -0.22 : 0.22, side === 'R' ? -0.58 : 0.58, 0.04, 'XYZ');
      this._qDelta.setFromEuler(this._euler);
      return this._qBase.copy(restQ).multiply(this._qDelta);
    };

    // 2B. HANDS BEHIND BACK ("Händerna på ryggen")
    if (w.handsBack > 0.005) {
      const hb = w.handsBack;
      if (bones.rUpperArm && bones.rUpperArm.userData.restQuaternion) {
        const baseR = getHangingArmBase(bones.rUpperArm, 'R');
        // Pull arm back behind torso (+X), adduct slightly (+Z), internal shoulder rotation (+Y)
        this._euler.set(0.62, 1.15, 0.20, 'YXZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.rUpperArm, baseR, this._qChar, hb);
      }
      if (bones.lUpperArm && bones.lUpperArm.userData.restQuaternion) {
        const baseL = getHangingArmBase(bones.lUpperArm, 'L');
        this._euler.set(0.62, -1.15, -0.20, 'YXZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.lUpperArm, baseL, this._qChar, hb);
      }
      // Elbow flexion folds both forearms cleanly across the small of the back
      if (bones.rForearm && bones.rForearm.userData.restQuaternion) {
        this._euler.set(0, isMixamo ? 1.42 : 0, isMixamo ? 0 : -1.42, 'XYZ');
        this._qDelta.setFromEuler(this._euler);
        this._qTarget.copy(bones.rForearm.userData.restQuaternion).multiply(this._qDelta);
        bones.rForearm.quaternion.slerp(this._qTarget, hb);
      }
      if (bones.lForearm && bones.lForearm.userData.restQuaternion) {
        this._euler.set(0, isMixamo ? -1.42 : 0, isMixamo ? 0 : -1.42, 'XYZ');
        this._qDelta.setFromEuler(this._euler);
        this._qTarget.copy(bones.lForearm.userData.restQuaternion).multiply(this._qDelta);
        bones.lForearm.quaternion.slerp(this._qTarget, hb);
      }
    }

    // 2C. HANDS UP ("Händerna upp")
    if (w.handsUp > 0.005) {
      const hu = w.handsUp;
      if (bones.rUpperArm && bones.rUpperArm.userData.restQuaternion) {
        const baseR = getHangingArmBase(bones.rUpperArm, 'R');
        this._euler.set(-0.35, 0.25, -2.28, 'ZXY');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.rUpperArm, baseR, this._qChar, hu);
      }
      if (bones.lUpperArm && bones.lUpperArm.userData.restQuaternion) {
        const baseL = getHangingArmBase(bones.lUpperArm, 'L');
        this._euler.set(-0.35, -0.25, 2.28, 'ZXY');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.lUpperArm, baseL, this._qChar, hu);
      }
      if (bones.rForearm && bones.rForearm.userData.restQuaternion) {
        this._euler.set(0, isMixamo ? 0.58 : 0, isMixamo ? 0 : -0.58, 'XYZ');
        this._qDelta.setFromEuler(this._euler);
        this._qTarget.copy(bones.rForearm.userData.restQuaternion).multiply(this._qDelta);
        bones.rForearm.quaternion.slerp(this._qTarget, hu);
      }
      if (bones.lForearm && bones.lForearm.userData.restQuaternion) {
        this._euler.set(0, isMixamo ? -0.58 : 0, isMixamo ? 0 : -0.58, 'XYZ');
        this._qDelta.setFromEuler(this._euler);
        this._qTarget.copy(bones.lForearm.userData.restQuaternion).multiply(this._qDelta);
        bones.lForearm.quaternion.slerp(this._qTarget, hu);
      }
    }

    // 2D. CROSSED LEGS ("Korsa benen")
    if (w.legsCrossed > 0.005) {
      const lc = w.legsCrossed;
      if (isProne) {
        // Prone police arrest leg-cross: knees bent up, left ankle/shin crossed clearly over right ankle
        if (bones.rThigh && bones.rThigh.userData.restQuaternion) {
          this._euler.set(0.06, 0.0, 0.16, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.rThigh, bones.rThigh.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.rCalf && bones.rCalf.userData.restQuaternion) {
          this._euler.set(0.86, 0.0, 0.08, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.rCalf, bones.rCalf.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.lThigh && bones.lThigh.userData.restQuaternion) {
          this._euler.set(0.14, 0.0, -0.24, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.lThigh, bones.lThigh.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.lCalf && bones.lCalf.userData.restQuaternion) {
          this._euler.set(1.18, 0.0, -0.18, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.lCalf, bones.lCalf.userData.restQuaternion, this._qChar, lc);
        }
      } else {
        // Upright crossed ankles/legs
        if (bones.rThigh && bones.rThigh.userData.restQuaternion) {
          this._euler.set(0.08, 0.0, 0.12, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.rThigh, bones.rThigh.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.rCalf && bones.rCalf.userData.restQuaternion) {
          this._euler.set(0.12, 0.0, 0.0, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.rCalf, bones.rCalf.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.lThigh && bones.lThigh.userData.restQuaternion) {
          this._euler.set(-0.20, 0.0, -0.26, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.lThigh, bones.lThigh.userData.restQuaternion, this._qChar, lc);
        }
        if (bones.lCalf && bones.lCalf.userData.restQuaternion) {
          this._euler.set(0.32, 0.0, -0.06, 'XYZ');
          this._qChar.setFromEuler(this._euler);
          this._blendCharSpaceRotation(bones.lCalf, bones.lCalf.userData.restQuaternion, this._qChar, lc);
        }
      }
    } else if (w.kneel > 0.005) {
      // 2E. KNEELING ("Ner på knä")
      const kn = w.kneel;
      if (bones.lThigh && bones.lThigh.userData.restQuaternion) {
        this._euler.set(-0.14, 0.0, -0.06, 'XYZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.lThigh, bones.lThigh.userData.restQuaternion, this._qChar, kn);
      }
      if (bones.rThigh && bones.rThigh.userData.restQuaternion) {
        this._euler.set(-0.14, 0.0, 0.06, 'XYZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.rThigh, bones.rThigh.userData.restQuaternion, this._qChar, kn);
      }
      if (bones.lCalf && bones.lCalf.userData.restQuaternion) {
        this._euler.set(1.48, 0.0, 0.0, 'XYZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.lCalf, bones.lCalf.userData.restQuaternion, this._qChar, kn);
      }
      if (bones.rCalf && bones.rCalf.userData.restQuaternion) {
        this._euler.set(1.48, 0.0, 0.0, 'XYZ');
        this._qChar.setFromEuler(this._euler);
        this._blendCharSpaceRotation(bones.rCalf, bones.rCalf.userData.restQuaternion, this._qChar, kn);
      }
    }
  }

  applyProceduralArmPoses(delta, scenarioState = {}) {
    if (!this.cachedBones.rUpperArm) return;

    const rUpper = this.cachedBones.rUpperArm;
    const rFore = this.cachedBones.rForearm;
    const lUpper = this.cachedBones.lUpperArm;
    const lFore = this.cachedBones.lForearm;

    const restRU = rUpper.userData.restQuaternion || rUpper.quaternion;
    const restRF = rFore ? (rFore.userData.restQuaternion || rFore.quaternion) : null;
    const restLU = lUpper ? (lUpper.userData.restQuaternion || lUpper.quaternion) : null;
    const restLF = lFore ? (lFore.userData.restQuaternion || lFore.quaternion) : null;

    const isMixamo = (rUpper.name || '').toLowerCase().includes('mixamo');
    const isTasedOrFallen = this.isTased || this.figureFallen;

    const blendBoneEuler = (bone, restQ, rx, ry, rz, weight) => {
      if (!bone || !restQ) return;
      this._euler.set(rx, ry, rz, 'XYZ');
      this._qDelta.setFromEuler(this._euler);
      this._qTarget.copy(restQ).multiply(this._qDelta);
      bone.quaternion.slerp(this._qTarget, weight);
    };

    // 1. NMI / VILA / FALLET: Släpp attacken och för ner armarna naturligt längs sidorna
    if (isTasedOrFallen) {
      this.armOverrideWeight = THREE.MathUtils.damp(this.armOverrideWeight, 0.0, 10.0, delta);
      this.updateWeaponVisibility(false);

      const returnSpeed = Math.min(1.0, 8.5 * delta);
      if (isMixamo) {
        rUpper.quaternion.slerp(restRU, returnSpeed);
        if (rFore && restRF) rFore.quaternion.slerp(restRF, returnSpeed);
        if (lUpper && restLU) lUpper.quaternion.slerp(restLU, returnSpeed);
        if (lFore && restLF) lFore.quaternion.slerp(restLF, returnSpeed);
      } else {
        // Naturliga armar längs kroppen vid NMI-fall (istället för stel A-pose)
        blendBoneEuler(rUpper, restRU, -0.22, -0.58, 0.04, returnSpeed);
        blendBoneEuler(rFore, restRF, 0.0, 0.0, 0.14, returnSpeed);
        blendBoneEuler(lUpper, restLU, 0.22, 0.58, 0.04, returnSpeed);
        blendBoneEuler(lFore, restLF, 0.0, 0.0, 0.14, returnSpeed);
      }

      if (this.cachedBones.fingers && this.cachedBones.fingers.length > 0) {
        for (let i = 0; i < this.cachedBones.fingers.length; i++) {
          const f = this.cachedBones.fingers[i];
          if (f.userData.restQuaternion) {
            f.quaternion.slerp(f.userData.restQuaternion, returnSpeed);
          }
        }
      }
      return;
    }

    if (!this.show3DModel) {
      this.armOverrideWeight = 0;
      this.updateWeaponVisibility(false);
      return;
    }

    const isScenarioActive = !!scenarioState.isScenarioActive;
    const threatLevel = typeof scenarioState.threatLevel === 'number' ? scenarioState.threatLevel : 0;
    const isAttackActive = isScenarioActive && threatLevel >= 2;
    const isWeaponDrawn = isScenarioActive && threatLevel >= 3;
    const targetWeight = isAttackActive ? 1.0 : 0.0;

    this.armOverrideWeight = THREE.MathUtils.damp(this.armOverrideWeight, targetWeight, 6.0, delta);
    this.updateWeaponVisibility(isWeaponDrawn);

    // När inget attackläge är aktivt låter vi Idle/Walk-animationerna styra armarna helt utan att skriva över dem med A-pose
    if (this.armOverrideWeight < 0.001) {
      if (!this._fingersAtRest && this.cachedBones.fingers && this.cachedBones.fingers.length > 0) {
        const restSpeed = Math.min(1.0, 6.0 * delta);
        let maxDiff = 0;
        for (let i = 0; i < this.cachedBones.fingers.length; i++) {
          const f = this.cachedBones.fingers[i];
          if (f.userData.restQuaternion) {
            f.quaternion.slerp(f.userData.restQuaternion, restSpeed);
            const dot = Math.abs(f.quaternion.dot(f.userData.restQuaternion));
            if (1 - dot > maxDiff) maxDiff = 1 - dot;
          }
        }
        if (maxDiff < 0.0002) {
          this._fingersAtRest = true;
        }
      }
      return;
    }

    this._fingersAtRest = false;
    const weapon = (scenarioState.threatWeapon || this.activeThreatWeapon || 'KNIFE').toUpperCase();
    const tSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    const microBreath = Math.sin(tSec * 3.2) * 0.035;
    const microTension = Math.cos(tSec * 2.4) * 0.025;

    // =========================================================================
    // 1. KNYTNÄVAR / OBEVÄPNAD (SYMMETRISK BOXARGARD PÅ BÅDA SIDOR)
    // =========================================================================
    if (weapon === 'FISTS') {
      if (isMixamo) {
        blendBoneEuler(rUpper, restRU, 0.85 + microBreath, -0.35, -0.20, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.0, 1.65, 0.0, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.85 - microBreath, 0.35, 0.20, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, -1.65, 0.0, this.armOverrideWeight);
      } else {
        // UE Mannequin Biped Rig: symmetrisk, naturlig boxargard framför bröst/haka
        blendBoneEuler(rUpper, restRU, -0.55, -0.42, -0.68 + microBreath, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.0, 0.0, -1.10 + microTension, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.55, 0.42, -0.68 - microBreath, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, 0.0, -1.10 - microTension, this.armOverrideWeight);
      }

      // Knytnävar (Stängda fingrar)
      if (this.cachedBones.fingers && this.cachedBones.fingers.length > 0) {
        for (let i = 0; i < this.cachedBones.fingers.length; i++) {
          const f = this.cachedBones.fingers[i];
          const restF = f.userData.restQuaternion || f.quaternion;
          this._qDelta.setFromAxisAngle(this._v1.set(0, 0, 1), -0.65);
          this._qTarget.copy(restF).multiply(this._qDelta);
          f.quaternion.slerp(this._qTarget, this.armOverrideWeight);
        }
      }

    } else if (weapon === 'CROWBAR' || weapon === 'BASEBALL_BAT' || weapon === 'HAMMER' || weapon === 'AXE' || weapon === 'BATON') {
      // =========================================================================
      // 2. SLAGVAPEN / TILLHYGGE (KOFOT, BASEBOLLTRÄ, HAMMARE, YXA, BATONG)
      // Höger arm höjd i slag-/hotställning med lätt gungning, vänster arm i balansgard
      // =========================================================================
      const swingBob = Math.sin(tSec * 4.2) * 0.065;
      if (isMixamo) {
        blendBoneEuler(rUpper, restRU, 0.92 + swingBob, -0.32, -0.22, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.28, 0.95 + microTension, 0.0, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.42 - microBreath, 0.25, 0.15, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, -0.88, 0.0, this.armOverrideWeight);
      } else {
        blendBoneEuler(rUpper, restRU, -0.58, -0.44, -1.08 + swingBob, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.0, 0.0, -0.88 + microTension, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.46, 0.45, -0.45 - microBreath, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, 0.0, -0.78 - microTension, this.armOverrideWeight);
      }

      if (this.cachedBones.fingers && this.cachedBones.fingers.length > 0) {
        for (let i = 0; i < this.cachedBones.fingers.length; i++) {
          const f = this.cachedBones.fingers[i];
          const restF = f.userData.restQuaternion || f.quaternion;
          this._qDelta.setFromAxisAngle(this._v1.set(0, 0, 1), -0.55);
          this._qTarget.copy(restF).multiply(this._qDelta);
          f.quaternion.slerp(this._qTarget, this.armOverrideWeight);
        }
      }

    } else {
      // =========================================================================
      // 3. STICKVAPEN (KNIV)
      // Höger arm höjd framåt med kniven riktad mot målet, vänster arm i defensiv gard
      // =========================================================================
      if (isMixamo) {
        blendBoneEuler(rUpper, restRU, 0.55 + microBreath, -0.20, -0.12, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.35, 0.65, 0.0, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.45 - microBreath, 0.25, 0.15, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, -0.95, 0.0, this.armOverrideWeight);
      } else {
        blendBoneEuler(rUpper, restRU, -0.42, -0.36, -0.78 + microBreath, this.armOverrideWeight);
        blendBoneEuler(rFore, restRF, 0.0, 0.0, -0.65 + microTension, this.armOverrideWeight);
        blendBoneEuler(lUpper, restLU, 0.48, 0.48, -0.48 - microBreath, this.armOverrideWeight);
        blendBoneEuler(lFore, restLF, 0.0, 0.0, -0.82 - microTension, this.armOverrideWeight);
      }

      if (this.cachedBones.fingers && this.cachedBones.fingers.length > 0) {
        for (let i = 0; i < this.cachedBones.fingers.length; i++) {
          const f = this.cachedBones.fingers[i];
          if (f.userData.restQuaternion) {
            f.quaternion.slerp(f.userData.restQuaternion, Math.min(1.0, 6.0 * delta));
          }
        }
      }
    }
  }

  update(delta, scenarioState = {}) {
    if (this.isTased && this.taserGroup) {
      // PROCEDURAL STIFF FALL (TRÄDFALLET)
      // When NMI is triggered, mixer is frozen (timeScale = 0).
      // Rotate whole taserGroup backwards around heels smoothly with gravitational acceleration:
      this.updateStiffFall(delta);

      // Smoothly relax arms to neutral resting pose flat along torso sides so they don't point up in the air
      this.applyProceduralArmPoses(delta, scenarioState);
    } else if (this.mixer && !this.figureFallen && this.show3DModel) {
      // 1. Advance base keyframe skeletal animation
      this.mixer.update(delta);

      // 2. PROCEDURAL BONE MANIPULATION (LATE UPDATE)
      // Runs EXPLICITLY after mixer.update(delta) has evaluated animation clips,
      // but BEFORE scene rendering, safely blending the arms into attack poses
      // while lower body walking/stride continues uninterrupted!
      this.applyProceduralArmPoses(delta, scenarioState);

      // 3. Verbal compliance postures (hands behind back / up, crossed legs, kneeling, head look right/left)
      this.updateCompliancePosture(delta);
    } else if (this.figureFallen && !this.isTased && this.show3DModel) {
      // Prone / ground compliance animations (lay on stomach, hands behind back, crossed legs, head turns)
      this.updateCompliancePosture(delta);
    } else if (!this.mixer && !this.figureFallen && this.show3DModel && this.dummyBody && this.dummyBody.visible) {
      // Fallback procedural mannequin attack feedback if GLB has not loaded
      const isScenarioActive = !!scenarioState.isScenarioActive;
      const threatLevel = typeof scenarioState.threatLevel === 'number' ? scenarioState.threatLevel : 0;
      this.updateWeaponVisibility(isScenarioActive && threatLevel >= 3);
      if (isScenarioActive && threatLevel >= 3) {
        this.proceduralTime += delta * 6.5;
        this.dummyBody.position.y = Math.abs(Math.sin(this.proceduralTime)) * 0.045;
        this.dummyBody.rotation.z = Math.sin(this.proceduralTime) * 0.03;
      } else {
        this.dummyBody.position.y = 0;
        this.dummyBody.rotation.z = 0;
      }
      this.updateCompliancePosture(delta);
    }
    if (this.contactShadow && this.taserGroup && this.trainingRangeGroup && this.trainingRangeGroup.visible) {
      const yaw = (this.compliancePose && this.compliancePose.body !== 'standing')
        ? (this._complianceYaw || 0)
        : (this.taserGroup.rotation.y || 0);
      const fallFrac = Math.max(
        this._complianceWeights ? this._complianceWeights.prone : 0,
        Math.min(1.0, Math.abs(this.taserGroup.rotation.x || 0) / (Math.PI / 2))
      );
      const lieDir = (this.compliancePose && this.compliancePose.body === 'prone' && !this._proneFromSupine) ? 1 : -1;
      const lieCenterShift = fallFrac * 0.85 * lieDir;
      this.contactShadow.position.x = this.taserGroup.position.x + Math.sin(yaw) * lieCenterShift;
      this.contactShadow.position.z = this.taserGroup.position.z + Math.cos(yaw) * lieCenterShift;
      this.contactShadow.position.y = (Number.isFinite(this.taserGroup.position.y) ? this.taserGroup.position.y : 0) + 0.006;
      this.contactShadow.rotation.set(-Math.PI / 2, 0, yaw);
      this.contactShadow.scale.set(1.0, 1.0 + fallFrac * 1.15, 1.0);
      this.contactShadow.visible = !!this.taserGroup.visible;
    }
    if (this._activeEffects && this._activeEffects.length > 0) {
      for (let i = this._activeEffects.length - 1; i >= 0; i--) {
        const alive = this._activeEffects[i](delta);
        if (!alive) {
          this._activeEffects.splice(i, 1);
        }
      }
    }
    if (this.aiPose && this.aiPose.isActive) {
      this.aiPose.update(delta);
    }
  }

  spawnSparks(point, isHit = true) {
    const sparkGroup = new THREE.Group();
    this.scene.add(sparkGroup);

    // Tactical micro-flash confirmation (bright electric cyan on hit, amber on miss)
    const flashColor = isHit ? 0x70d6ff : 0xffaa00;
    const flashLight = new THREE.PointLight(flashColor, isHit ? 3.0 : 1.2, 1.2);
    flashLight.position.copy(point);
    this.scene.add(flashLight);

    const colors = isHit ? [0xffffff, 0x70d6ff, 0x00f0ff, 0xffea00] : [0xffaa00, 0xff5500, 0xdddddd];
    const particleCount = isHit ? 14 : 7;
    const sparkGeo = new THREE.SphereGeometry(0.004, 4, 4);
    const sparkMaterials = colors.map((c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 1.0 }));

    for (let i = 0; i < particleCount; i++) {
      const sparkMat = sparkMaterials[i % sparkMaterials.length];
      const spark = new THREE.Mesh(sparkGeo, sparkMat);
      spark.position.copy(point);
      spark.userData.velocity = new THREE.Vector3(
        (Math.random() - 0.5) * 0.14,
        (Math.random() - 0.3) * 0.12,
        (Math.random() - 0.5) * 0.14
      );
      sparkGroup.add(spark);
    }

    let elapsed = 0;
    const maxDuration = 0.40;
    this._activeEffects.push((dt) => {
      const stepScale = Math.min(2.0, (dt || 0.016) / 0.02);
      elapsed += (dt || 0.016);
      const children = sparkGroup.children;
      for (let i = 0; i < children.length; i++) {
        const spark = children[i];
        const vel = spark.userData.velocity;
        spark.position.addScaledVector(vel, stepScale);
        vel.y -= 0.006 * stepScale;
        spark.scale.multiplyScalar(Math.pow(0.92, stepScale));
      }
      const nextOpacity = Math.max(0, 1.0 - (elapsed / 0.36));
      for (let m = 0; m < sparkMaterials.length; m++) {
        sparkMaterials[m].opacity = nextOpacity;
      }
      if (flashLight.intensity > 0) {
        flashLight.intensity = Math.max(0, flashLight.intensity - 0.35 * stepScale);
      }

      if (elapsed >= maxDuration) {
        this.scene.remove(sparkGroup);
        this.scene.remove(flashLight);
        sparkGeo.dispose();
        for (let m = 0; m < sparkMaterials.length; m++) {
          sparkMaterials[m].dispose();
        }
        return false;
      }
      return true;
    });
  }

  spawnElectricArc(p1, p2, bothHitTarget = true) {
    if (!bothHitTarget) return;

    // Tactical high-voltage electric arc between probes confirming NMI circuit
    const segments = 10;
    const positions = new Float32Array((segments + 1) * 3);
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const arcMat = new THREE.LineBasicMaterial({
      color: 0x00f7ff,
      linewidth: 2,
      transparent: true,
      opacity: 0.95
    });

    const arcLine = new THREE.Line(arcGeo, arcMat);
    this.scene.add(arcLine);

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([35, 25, 45]); } catch (_) {}
    }

    const a = p1.clone();
    const b = p2.clone();
    let elapsed = 0;
    const maxDuration = 0.24;
    this._activeEffects.push((dt) => {
      elapsed += (dt || 0.016);
      const posArr = arcGeo.attributes.position.array;
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        posArr[i * 3] = a.x + (b.x - a.x) * t + (i > 0 && i < segments ? (Math.random() - 0.5) * 0.045 : 0);
        posArr[i * 3 + 1] = a.y + (b.y - a.y) * t + (i > 0 && i < segments ? (Math.random() - 0.5) * 0.045 : 0);
        posArr[i * 3 + 2] = a.z + (b.z - a.z) * t + (i > 0 && i < segments ? (Math.random() - 0.5) * 0.045 : 0);
      }
      arcGeo.attributes.position.needsUpdate = true;
      arcMat.opacity = Math.random() * 0.5 + 0.5;

      if (elapsed >= maxDuration) {
        this.scene.remove(arcLine);
        arcGeo.dispose();
        arcMat.dispose();
        return false;
      }
      return true;
    });
  }

  isValidRaycastHit(hit, allowRaycastProxy = false) {
    const obj = hit && hit.object;
    if (!obj || !obj.visible) return false;
    if (obj.userData && (obj.userData.isWire || obj.userData.isDart)) return false;
    if (!allowRaycastProxy && obj.userData && obj.userData.isRaycastProxy) return false;
    const name = obj.name || '';
    return name !== 'PlacementMarker' &&
      !name.includes('Helper') &&
      !name.includes('Laser') &&
      !name.includes('Arc');
  }

  getActiveTiltDeg(explicitTiltDeg = null) {
    if (typeof explicitTiltDeg === 'number' && !isNaN(explicitTiltDeg)) {
      return explicitTiltDeg;
    }
    if (typeof window !== 'undefined' && window.taserApp && typeof window.taserApp.getEffectiveTiltDeg === 'function') {
      return window.taserApp.getEffectiveTiltDeg();
    }
    if (typeof window !== 'undefined' && window.state && typeof window.state.tilt === 'number') {
      return window.state.tilt;
    }
    return 0;
  }

  computeDualRayDirections({
    activeCamera,
    chamber = 1,
    aimNDC = { x: 0, y: 0 },
    ndc2 = null,
    fallbackDistance = 3.0,
    tiltDeg = null,
    angleDeg = null
  }) {
    const isVRMode = (typeof window !== 'undefined') && (window.appMode === 'vr' || document.body.classList.contains('vr-active'));
    const rawMuzzle = this.muzzlePoint || (typeof window !== 'undefined' ? window.muzzlePoint : null);
    const isHandWeaponVisible = (typeof window !== 'undefined' && window.weaponGroup) ? !!window.weaponGroup.visible : false;
    const muzzle = ((isVRMode || !this.renderer.xr.isPresenting) && isHandWeaponVisible) ? rawMuzzle : null;

    const origin = this._v1;
    const dir1 = this._rayDir1;
    const dir2 = this._rayDir2;
    const spreadDeg = (typeof angleDeg === 'number' && !isNaN(angleDeg))
      ? angleDeg
      : (chamber === 2 ? 3.5 : 12.0);
    const safeDist = Math.max(0.5, Number(fallbackDistance) || 3.0);
    const gravDropDeg = safeDist > 3.0 ? Math.pow(safeDist - 3.0, 2) * 0.12 : 0;
    const spreadRad = THREE.MathUtils.degToRad(spreadDeg + gravDropDeg);
    const activeTiltDeg = this.getActiveTiltDeg(tiltDeg);

    if (muzzle) {
      muzzle.updateWorldMatrix(true, false);
      muzzle.getWorldPosition(origin);
      muzzle.getWorldQuaternion(this._qTarget);

      dir1.set(0, 0, -1).applyQuaternion(this._qTarget).normalize();
      dir2.set(0, -Math.sin(spreadRad), -Math.cos(spreadRad)).applyQuaternion(this._qTarget).normalize();
      return { origin, dir1, dir2, muzzle };
    }

    this._ndcVec.set(aimNDC ? (aimNDC.x || 0) : 0, aimNDC ? (aimNDC.y || 0) : 0);
    this.raycaster.setFromCamera(this._ndcVec, activeCamera);
    origin.copy(this.raycaster.ray.origin);
    dir1.copy(this.raycaster.ray.direction).normalize();

    // Always use true 3D angular divergence (12° CQ / 3.5° SO) around camera pitch axis tilted by weapon cant
    // so both laser dots and physical probe hits match distance * tan(angleDeg) on every screen size.
    // Right-hand rule around dir1 (-Z): +activeTiltDeg tilts clockwise (top right, bottom grip left -> red laser down-left).
    activeCamera.getWorldQuaternion(this._wireCamQuat);
    const tiltRad = THREE.MathUtils.degToRad(activeTiltDeg);
    this._rayPitchAxis.set(1, 0, 0)
      .applyQuaternion(this._wireCamQuat)
      .applyAxisAngle(dir1, tiltRad)
      .normalize();
    dir2.copy(dir1).applyAxisAngle(this._rayPitchAxis, -spreadRad).normalize();

    return { origin, dir1, dir2, muzzle: null };
  }

  resolveRoomSurfaceHit(origin, dir, fallbackDistance = 3.0, slotIndex = 0) {
    const out = this._roomHitSlots[slotIndex & 1];
    const isXR = !!(this.renderer && this.renderer.xr && this.renderer.xr.isPresenting);
    const envHit = (isXR && this.xrManager) ? this.xrManager.latestEnvHit : null;

    // 1. WebXR Hit-Test verklig rumsyta (vägg, golv, bord, möbel)
    if (envHit && envHit.point && envHit.normal) {
      const denom = dir.dot(envHit.normal);
      if (Math.abs(denom) > 0.08) {
        const t = this._wireTemp.subVectors(envHit.point, origin).dot(envHit.normal) / denom;
        const maxRange = Math.max(10.0, (envHit.distance || 3.0) * 2.4 + 1.5);
        if (t >= 0.35 && t <= maxRange) {
          out.point.copy(origin).addScaledVector(dir, t);
          out.normal.copy(envHit.normal);
          out.distance = t;
          out.isRoomHit = true;
          return out;
        }
      }
    }

    // 2. Golvplan (analytisk plan-skärning mot y = floorY utan tung mesh-raycast i WebXR)
    const floorY = (isXR && this.taserGroup && Number.isFinite(this.taserGroup.position.y))
      ? this.taserGroup.position.y
      : 0;
    if (dir.y < -0.05) {
      const tFloor = (floorY - origin.y) / dir.y;
      if (Number.isFinite(tFloor) && tFloor >= 0.35 && tFloor <= 9.5) {
        out.point.copy(origin).addScaledVector(dir, tFloor);
        out.normal.set(0, 1, 0);
        out.distance = tFloor;
        out.isRoomHit = true;
        return out;
      }
    }

    // 3. Fallback: Projicera längs laserns exakta stråle i 3D-världen på aktuellt rumsavstånd
    const envDist = (envHit && typeof envHit.distance === 'number' && !isNaN(envHit.distance))
      ? envHit.distance
      : null;
    const projDist = Math.max(1.2, Math.min(8.5, envDist || Number(fallbackDistance) || 3.5));
    out.point.copy(origin).addScaledVector(dir, projDist);
    out.normal.copy(dir).negate();
    out.distance = projDist;
    out.isRoomHit = false;
    return out;
  }

  getWireMuzzleOrigin(wire, activeCamera, muzzle, tiltDeg, targetVec) {
    if (muzzle) {
      const yOff = wire.slot === 'top' ? 0.004 : -0.004;
      const localOff = this._wireTemp.set(0, yOff, 0).applyQuaternion(this._qTarget);
      return targetVec.copy(this._v2).add(localOff);
    }

    // När vår 3D FPS TASER 7-modell är synlig: förankra koppartrådarna exakt i kassetternas frontluckor (Bay 1 / Bay 2)
    if (this.fpsWeaponGroup && this.fpsWeaponGroup.visible && this._fpsMuzzleAnchors) {
      const chKey = wire.chamber === 2 ? '2' : '1';
      const slotKey = wire.slot === 'bottom' ? 'bottom' : 'top';
      const anchor = this._fpsMuzzleAnchors[`${chKey}_${slotKey}`];
      if (anchor) {
        if (this.taserModel) this.taserModel.updateMatrixWorld(true);
        anchor.updateWorldMatrix(true, false);
        return anchor.getWorldPosition(targetVec);
      }
    }

    activeCamera.getWorldPosition(this._wireCamPos);
    activeCamera.getWorldQuaternion(this._wireCamQuat);

    const chamberX = wire.chamber === 1 ? -0.024 : 0.024;
    const slotY = wire.slot === 'top' ? -0.092 : -0.108;
    const tiltRad = THREE.MathUtils.degToRad(-tiltDeg);
    const cosT = Math.cos(tiltRad);
    const sinT = Math.sin(tiltRad);

    // Rotera mynningspositionen i kamera-planet så trådarna följer vapnets tilt/lutning
    const rotX = chamberX * cosT - slotY * sinT;
    const rotY = chamberX * sinT + slotY * cosT;

    this._wireTemp.set(rotX, rotY, -0.26).applyQuaternion(this._wireCamQuat);
    return targetVec.copy(this._wireCamPos).add(this._wireTemp);
  }

  createDynamicCopperWireMesh(segments = 24, radialSides = 6, radius = 0.00085) {
    const ringCount = segments + 1;
    const vertexCount = ringCount * radialSides;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const indices = [];

    for (let s = 0; s < segments; s++) {
      const rowA = s * radialSides;
      const rowB = (s + 1) * radialSides;
      for (let r = 0; r < radialSides; r++) {
        const nextR = (r + 1) % radialSides;
        const a = rowA + r;
        const b = rowA + nextR;
        const c = rowB + nextR;
        const d = rowB + r;
        indices.push(a, b, c, a, c, d);
      }
    }

    // Förberäkna trigonometriska vikter för rundad kopparkärna (noll allokering per frame)
    const ringCos = new Float32Array(radialSides);
    const ringSin = new Float32Array(radialSides);
    for (let r = 0; r < radialSides; r++) {
      const angle = (r / radialSides) * Math.PI * 2;
      ringCos[r] = Math.cos(angle);
      ringSin[r] = Math.sin(angle);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(indices);

    const material = new THREE.MeshStandardMaterial({
      color: 0xd97736, // Äkta tunn blank koppartråd (TASER 7)
      metalness: 0.72,
      roughness: 0.24,
      emissive: 0x8a3d12, // Diskret varm kopparlyster så den tunna tråden syns tydligt mot mörkt golv
      emissiveIntensity: 0.54,
      envMapIntensity: 1.5,
      side: THREE.DoubleSide
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'Taser7_CopperWire';
    mesh.frustumCulled = false;
    mesh.userData.isWire = true;

    const controlPoints = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3()
    ];
    const curve = new THREE.CatmullRomCurve3(controlPoints, false, 'centripetal', 0.5);

    return {
      mesh,
      curve,
      controlPoints,
      segments,
      radialSides,
      ringCos,
      ringSin,
      radius
    };
  }

  updateCopperTubeGeometry(wire, launchFraction = 1.0) {
    const posAttr = wire.mesh.geometry.attributes.position;
    const normAttr = wire.mesh.geometry.attributes.normal;
    const posArr = posAttr.array;
    const normArr = normAttr ? normAttr.array : null;
    const segs = wire.segments;
    const sides = wire.radialSides;
    const radius = wire.radius;
    const ringCos = wire.ringCos;
    const ringSin = wire.ringSin;
    const maxU = Math.max(0.03, Math.min(1.0, launchFraction));

    for (let s = 0; s <= segs; s++) {
      const u = (s / segs) * maxU;
      wire.curve.getPoint(u, this._wirePt);
      wire.curve.getTangent(u, this._wireTan);

      if (this._wireTan.lengthSq() < 1e-8) {
        this._wireTan.subVectors(wire.controlPoints[4], wire.controlPoints[0]);
      }
      if (this._wireTan.lengthSq() < 1e-8) {
        this._wireTan.set(0, 0, -1);
      } else {
        this._wireTan.normalize();
      }

      const refUp = Math.abs(this._wireTan.dot(this._wireUp)) > 0.92 ? this._wireAltUp : this._wireUp;
      this._wireN.crossVectors(this._wireTan, refUp);
      if (this._wireN.lengthSq() < 1e-8) {
        this._wireN.set(1, 0, 0);
      } else {
        this._wireN.normalize();
      }
      this._wireB.crossVectors(this._wireTan, this._wireN).normalize();

      const baseIdx = s * sides * 3;
      const nx = this._wireN.x;
      const ny = this._wireN.y;
      const nz = this._wireN.z;
      const bx = this._wireB.x;
      const by = this._wireB.y;
      const bz = this._wireB.z;
      const px = this._wirePt.x;
      const py = this._wirePt.y;
      const pz = this._wirePt.z;

      for (let r = 0; r < sides; r++) {
        const c = ringCos ? ringCos[r] : Math.cos((r / sides) * Math.PI * 2);
        const sn = ringSin ? ringSin[r] : Math.sin((r / sides) * Math.PI * 2);
        const dirX = nx * c + bx * sn;
        const dirY = ny * c + by * sn;
        const dirZ = nz * c + bz * sn;
        const idx = baseIdx + r * 3;

        posArr[idx] = px + dirX * radius;
        posArr[idx + 1] = py + dirY * radius;
        posArr[idx + 2] = pz + dirZ * radius;

        if (normArr) {
          normArr[idx] = dirX;
          normArr[idx + 1] = dirY;
          normArr[idx + 2] = dirZ;
        }
      }
    }

    posAttr.needsUpdate = true;
    if (normAttr) normAttr.needsUpdate = true;
  }

  createProbeMesh() {
    const dartGroup = new THREE.Group();
    dartGroup.userData.isDart = true;

    // Stålnål & pilkropp längs Z-axeln (spets i z = -0.015, kropp ut mot +Z så lookAt(muzzlePos) pekar bakåt mot skytten)
    const tipGeo = new THREE.CylinderGeometry(0.001, 0.0038, 0.032, 8);
    tipGeo.rotateX(-Math.PI / 2);
    tipGeo.translate(0, 0, -0.002);
    const tipMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.2 });
    const tipMesh = new THREE.Mesh(tipGeo, tipMat);
    tipMesh.userData.isDart = true;
    dartGroup.add(tipMesh);

    const collarGeo = new THREE.CylinderGeometry(0.0052, 0.0046, 0.036, 8);
    collarGeo.rotateX(-Math.PI / 2);
    collarGeo.translate(0, 0, 0.028);
    const collarMat = new THREE.MeshStandardMaterial({
      color: 0xd97736,
      metalness: 0.78,
      roughness: 0.24,
      emissive: 0x5c280b,
      emissiveIntensity: 0.30
    });
    const collarMesh = new THREE.Mesh(collarGeo, collarMat);
    collarMesh.userData.isDart = true;
    dartGroup.add(collarMesh);

    const wireAnchor = new THREE.Object3D();
    wireAnchor.position.set(0, 0, 0.046);
    dartGroup.add(wireAnchor);

    return { dartGroup, wireAnchor };
  }

  fireDarts({ ndc1, ndc2, chamber, distance = 3.0, tiltDeg = null, angleDeg = null }) {
    const activeCamera = this.renderer.xr.isPresenting
      ? this.renderer.xr.getCamera(this.camera)
      : this.camera;

    // Determine active target group: Live AI Human Hitboxes (Live-AR only) or 3D Target
    const isLiveAIHitboxActive = !this.renderer.xr.isPresenting &&
      !this.show3DModel &&
      this.aiPose &&
      (typeof this.aiPose.isLiveARModeActive === 'function' ? this.aiPose.isLiveARModeActive() : this.aiPose.isActive) &&
      this.aiPose.isPersonDetected;
    const activeTargetGroup = isLiveAIHitboxActive
      ? this.aiPose.hitboxGroup
      : (this.taserGroup && this.taserGroup.visible ? this.taserGroup : null);

    const { origin, dir1, dir2, muzzle } = this.computeDualRayDirections({
      activeCamera,
      chamber,
      aimNDC: ndc1 || { x: 0, y: 0 },
      ndc2,
      fallbackDistance: distance,
      tiltDeg,
      angleDeg
    });

    const muzzlePos = origin.clone();

    // Raycast 1: Övre (grön) laserstråle mot 3D-dummy
    let hit1 = null;
    if (activeTargetGroup) {
      this.raycaster.set(muzzlePos, dir1);
      const rawHits1 = this.raycaster.intersectObject(activeTargetGroup, true);
      hit1 = rawHits1.find((h) => this.isValidRaycastHit(h)) || null;
    }

    let hitWall1 = false;
    let endPoint1;
    if (hit1) {
      endPoint1 = hit1.point.clone();
    } else {
      hitWall1 = true;
      const roomHit1 = this.resolveRoomSurfaceHit(muzzlePos, dir1, distance, 0);
      endPoint1 = roomHit1.point.clone();
    }

    // Raycast 2: Undre (röd) laserstråle mot 3D-dummy
    let hit2 = null;
    if (activeTargetGroup) {
      this.raycaster.set(muzzlePos, dir2);
      const rawHits2 = this.raycaster.intersectObject(activeTargetGroup, true);
      hit2 = rawHits2.find((h) => this.isValidRaycastHit(h)) || null;
    }

    let hitWall2 = false;
    let endPoint2;
    if (hit2) {
      endPoint2 = hit2.point.clone();
    } else {
      hitWall2 = true;
      const roomHit2 = this.resolveRoomSurfaceHit(muzzlePos, dir2, distance, 1);
      endPoint2 = roomHit2.point.clone();
    }

    // Fäst pil 1: på 3D-dummyn (följer med i rörelse/fall) eller direkt i världsrummet (vägg/golv)
    const { dartGroup: d1, wireAnchor: anchor1 } = this.createProbeMesh();
    const attachGroup1 = (!hitWall1 && !isLiveAIHitboxActive && this.taserGroup)
      ? this.taserGroup
      : ((!hitWall1 && hit1 && hit1.object) ? hit1.object : this.scene);
    attachGroup1.updateMatrixWorld(true);
    d1.position.copy(attachGroup1.worldToLocal(endPoint1.clone()));
    d1.lookAt(attachGroup1.worldToLocal(muzzlePos.clone()));
    attachGroup1.add(d1);
    d1.updateMatrixWorld(true);
    this.activeDarts.push(d1);

    // Fäst pil 2: på 3D-dummyn eller direkt i världsrummet (vägg/golv)
    const { dartGroup: d2, wireAnchor: anchor2 } = this.createProbeMesh();
    const attachGroup2 = (!hitWall2 && !isLiveAIHitboxActive && this.taserGroup)
      ? this.taserGroup
      : ((!hitWall2 && hit2 && hit2.object) ? hit2.object : this.scene);
    attachGroup2.updateMatrixWorld(true);
    d2.position.copy(attachGroup2.worldToLocal(endPoint2.clone()));
    d2.lookAt(attachGroup2.worldToLocal(muzzlePos.clone()));
    attachGroup2.add(d2);
    d2.updateMatrixWorld(true);
    this.activeDarts.push(d2);

    // Instant visual feedback: subtle spark burst + micro-flash + electric arc confirmation
    this.spawnSparks(endPoint1, !hitWall1);
    this.spawnSparks(endPoint2, !hitWall2);
    this.spawnElectricArc(endPoint1, endPoint2, !hitWall1 && !hitWall2);

    // Skapa dynamiska 24-segments koppartrådar (#B87333) med gravitation & dämpad fjäderfysik
    this.wiresVisible = true;
    const effectiveTiltDeg = this.getActiveTiltDeg(tiltDeg);
    if (muzzle) {
      muzzle.getWorldPosition(this._v2);
      muzzle.getWorldQuaternion(this._qTarget);
    }

    const spawnWireEntry = (dart, wireAnchor, slot) => {
      const wireObj = this.createDynamicCopperWireMesh(24, 6, 0.00085);
      this.scene.add(wireObj.mesh);

      const wireEntry = {
        ...wireObj,
        chamber,
        dart,
        wireAnchor,
        slot,
        age: 0,
        phaseOffset: slot === 'top' ? 0.0 : 1.9,
        prevOrigin: new THREE.Vector3(),
        prevEnd: new THREE.Vector3(),
        swayOffset: new THREE.Vector3(slot === 'top' ? -0.025 : 0.025, 0.015, 0),
        swayVel: new THREE.Vector3(
          slot === 'top' ? -0.55 : 0.55,
          slot === 'top' ? 0.35 : -0.25,
          (Math.random() - 0.5) * 0.3
        )
      };

      this.getWireMuzzleOrigin(wireEntry, activeCamera, muzzle, effectiveTiltDeg, wireEntry.prevOrigin);
      wireAnchor.getWorldPosition(wireEntry.prevEnd);
      this.activeWires.push(wireEntry);
    };

    spawnWireEntry(d1, anchor1, 'top');
    spawnWireEntry(d2, anchor2, 'bottom');

    // Uppdatera trådarnas initiala kurvgeometri omedelbart
    this.updateWireDynamics(activeCamera, 0.016);

    return { hit1, hit2, hitWall1, hitWall2 };
  }

  triggerNMI(onImpact) {
    if (this.isTased) return;
    this.isTased = true;
    this.figureFallen = true;
    this.groundImpactDone = false;
    this.fallVelocity = 0.0;
    this.onGroundImpactCallback = onImpact;

    // 1. FREEZE ANIMATION MIXER IMMEDIATELY (Muskellåsning)
    // Tetanic muscle lock: freeze animation in the exact current frame (boxer guard, knife thrust, running)
    if (this.mixer) {
      this.mixer.timeScale = 0.0;
    }

    // 2. Cache starting position before fall
    if (this.taserGroup) {
      if (!this.taserGroup.userData.preFallPos) {
        this.taserGroup.userData.preFallPos = this.taserGroup.position.clone();
      } else {
        this.taserGroup.userData.preFallPos.copy(this.taserGroup.position);
      }
    }
  }

  updateStiffFall(delta) {
    if (!this.isTased || !this.taserGroup) return;

    this.taserGroup.rotation.order = 'YXZ';
    const targetAngle = -Math.PI / 2; // Flat on back (-90 degrees)
    const currentAngle = this.taserGroup.rotation.x;
    const basePos = this.taserGroup.userData.preFallPos || this.taserGroup.userData.startPos || this._v1.set(0, 0, 0);
    const backOffset = this.mannequinBackOffset || 0.18;
    const yaw = this.taserGroup.rotation.y || 0;

    if (currentAngle > targetAngle + 0.005) {
      // Gravitational acceleration: angular velocity increases as center of mass shifts backwards
      const progress = Math.abs(currentAngle) / (Math.PI / 2); // 0 to 1
      const gravAccel = 4.2 + Math.sin(progress * Math.PI * 0.5) * 11.5; // rad/s^2
      this.fallVelocity += gravAccel * delta;

      let nextAngle = currentAngle - this.fallVelocity * delta;
      if (nextAngle <= targetAngle) {
        nextAngle = targetAngle;
        if (!this.groundImpactDone) {
          this.groundImpactDone = true;
          this.onGroundImpact();
        }
      }
      this.taserGroup.rotation.x = nextAngle;

      // Korrekt golvkollision: eftersom fötterna sitter vid y = 0 och ryggen bakom z = 0 (-backOffset),
      // lyfter vi gruppen med +sin(|angle|) * backOffset så rygg, skuldror och huvud landar plant OVANPÅ golvet (y >= 0).
      const absAngle = Math.abs(nextAngle);
      const fallProgress = Math.min(1.0, absAngle / (Math.PI / 2));
      this.taserGroup.position.y = basePos.y + Math.sin(absAngle) * backOffset;

      const backShift = fallProgress * 0.12;
      this.taserGroup.position.x = basePos.x - Math.sin(yaw) * backShift;
      this.taserGroup.position.z = basePos.z - Math.cos(yaw) * backShift;
    } else {
      // Fully settled flat on top of the floor (zero clipping)
      this.taserGroup.rotation.x = targetAngle;
      this.taserGroup.position.y = basePos.y + backOffset;
      this.taserGroup.position.x = basePos.x - Math.sin(yaw) * 0.12;
      this.taserGroup.position.z = basePos.z - Math.cos(yaw) * 0.12;
    }
  }

  onGroundImpact() {
    // Tactile haptic floor impact
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([60, 30, 80]); } catch (_) {}
    }
    if (this.onGroundImpactCallback) {
      this.onGroundImpactCallback();
    }
  }

  collapseTarget(onImpact) {
    this.triggerNMI(onImpact);
  }

  resetTarget() {
    if (this.fallInterval) {
      clearInterval(this.fallInterval);
      this.fallInterval = null;
    }
    this.isTased = false;
    this.figureFallen = false;
    this.groundImpactDone = false;
    this.fallVelocity = 0.0;
    this.armOverrideWeight = 0;
    this.compliancePose = { body: 'standing', hands: 'neutral', legs: 'neutral', headLook: 'center' };
    this._complianceWeights = { prone: 0, kneel: 0, handsBack: 0, handsUp: 0, legsCrossed: 0, headYaw: 0 };
    this._proneFromSupine = false;
    this._returningToStand = false;
    this._complianceYaw = 0;
    this.updateWeaponVisibility(false);

    if (this.taserGroup) {
      this.taserGroup.rotation.set(0, 0, 0);
      this.taserGroup.quaternion.identity();
      const startPos = this.taserGroup.userData.startPos || new THREE.Vector3(0, 0, 0);
      this.taserGroup.position.copy(startPos);
      if (this.taserGroup.userData.preFallPos) {
        this.taserGroup.userData.preFallPos.copy(startPos);
      }
    }
    this.clearWiresAndDarts();
    if (this.laserDotTop) this.laserDotTop.visible = false;
    if (this.laserDotBottom) this.laserDotBottom.visible = false;
    if (this.laserBeamTop) this.laserBeamTop.visible = false;
    if (this.laserBeamBottom) this.laserBeamBottom.visible = false;

    // 5. Återställning: Dra ur pilar, nollställ fall och sätt igång AnimationMixer igen (timeScale = 1.0)
    if (this.mixer) {
      this.mixer.timeScale = 1.0;
    }

    // Reset all cached bones explicitly to cached rest quaternions
    if (this.cachedBones) {
      const boneKeys = ['pelvis', 'spine', 'neck', 'head', 'rUpperArm', 'rForearm', 'rHand', 'lUpperArm', 'lForearm', 'lHand', 'lThigh', 'lCalf', 'lFoot', 'rThigh', 'rCalf', 'rFoot'];
      for (let i = 0; i < boneKeys.length; i++) {
        const b = this.cachedBones[boneKeys[i]];
        if (b && b.userData.restQuaternion) {
          b.quaternion.copy(b.userData.restQuaternion);
        }
      }
    }

    // Reset skeletal animation back to 'Idle'
    this.setAnimation('Idle', 0.2);
    if (this.actions['Idle']) {
      this.actions['Idle'].reset().play();
      this.activeAction = this.actions['Idle'];
    }
  }

  disposeMaterial(material) {
    if (!material) return;
    if (Array.isArray(material)) {
      for (let i = 0; i < material.length; i++) {
        this.disposeMaterial(material[i]);
      }
      return;
    }
    const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap'];
    for (let i = 0; i < texKeys.length; i++) {
      const tex = material[texKeys[i]];
      if (tex && typeof tex.dispose === 'function') {
        tex.dispose();
      }
    }
    if (typeof material.dispose === 'function') {
      material.dispose();
    }
  }

  disposeObject3D(rootObj) {
    if (!rootObj) return;
    if (rootObj.parent) {
      rootObj.parent.remove(rootObj);
    } else if (this.scene && rootObj !== this.scene) {
      this.scene.remove(rootObj);
    }
    if (typeof rootObj.traverse === 'function') {
      rootObj.traverse((node) => {
        if (node.geometry && typeof node.geometry.dispose === 'function') {
          node.geometry.dispose();
        }
        if (node.material) {
          this.disposeMaterial(node.material);
        }
      });
    } else {
      if (rootObj.geometry && typeof rootObj.geometry.dispose === 'function') {
        rootObj.geometry.dispose();
      }
      if (rootObj.material) {
        this.disposeMaterial(rootObj.material);
      }
    }
  }

  setPerformanceProfile(profile = 'standard') {
    const nextProfile = (profile === 'ar' || profile === 'vr') ? profile : 'standard';
    if (this._perfProfile === nextProfile && this.renderer) return;
    this._perfProfile = nextProfile;

    if (!this.renderer) return;
    const rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const isLightProfile = nextProfile === 'ar' || nextProfile === 'vr';
    const targetDpr = this.isSoftwareGl
      ? 1
      : Math.min(rawDpr, isLightProfile ? 1.25 : 1.75);

    if (!this.renderer.xr || !this.renderer.xr.isPresenting) {
      try {
        this.renderer.setPixelRatio(targetDpr);
      } catch (_) {}
    }

    const enableShadows = !this.isSoftwareGl && !isLightProfile;
    this.renderer.shadowMap.enabled = enableShadows;
    this.renderer.shadowMap.autoUpdate = enableShadows;
    if (this.dirLight) {
      this.dirLight.castShadow = enableShadows;
    }
    if (this.placementGround) {
      this.placementGround.visible = !isLightProfile;
    }
    // Skip expensive PMREM cubemap IBL shader lookup & indoor hall spotlights in mobile WebXR AR
    if (this.scene && this._envRenderTarget) {
      this.scene.environment = nextProfile === 'ar' ? null : this._envRenderTarget.texture;
    }
    if (this.overheadSpot) {
      this.overheadSpot.visible = nextProfile !== 'ar';
    }
    if (this.fpsFlashlightSpot && nextProfile === 'ar') {
      this.fpsFlashlightSpot.visible = false;
      this.fpsFlashlightSpot.intensity = 0;
    }
    if (isLightProfile) {
      if (this.floorGrid) this.floorGrid.visible = false;
      if (this.trainingRangeGroup) this.trainingRangeGroup.visible = false;
    }
  }

  clearWiresAndDarts() {
    this.wiresVisible = false;
    this.activeWires.forEach((w) => {
      if (w.mesh) {
        w.mesh.visible = false;
        this.disposeObject3D(w.mesh);
      }
      if (w.line) {
        w.line.visible = false;
        this.disposeObject3D(w.line);
      }
    });
    this.activeWires = [];

    this.activeDarts.forEach((d) => {
      this.disposeObject3D(d);
    });
    this.activeDarts = [];
  }

  dispose() {
    this.clearWiresAndDarts();
    if (typeof this.stopWarningArc === 'function') {
      try { this.stopWarningArc(); } catch (_) {}
    }
    if (this._envRenderTarget && typeof this._envRenderTarget.dispose === 'function') {
      this._envRenderTarget.dispose();
      this._envRenderTarget = null;
    }
    if (this.renderer && typeof this.renderer.dispose === 'function') {
      try { this.renderer.setAnimationLoop(null); } catch (_) {}
      this.renderer.dispose();
    }
  }

  updateWireDynamics(activeCamera, delta = 0.016) {
    if (this.activeWires.length === 0) return;
    if (!this.wiresVisible) {
      for (let i = 0; i < this.activeWires.length; i++) {
        if (this.activeWires[i].mesh) this.activeWires[i].mesh.visible = false;
        if (this.activeWires[i].line) this.activeWires[i].line.visible = false;
      }
      return;
    }

    const dt = Math.min(Math.max(Number(delta) || 0.016, 0.001), 0.05);
    const isVRMode = (typeof window !== 'undefined') && (window.appMode === 'vr' || document.body.classList.contains('vr-active'));
    const rawMuzzle = this.muzzlePoint || (typeof window !== 'undefined' ? window.muzzlePoint : null);
    const isHandWeaponVisible = (typeof window !== 'undefined' && window.weaponGroup) ? !!window.weaponGroup.visible : false;
    const muzzle = ((isVRMode || !this.renderer.xr.isPresenting) && isHandWeaponVisible) ? rawMuzzle : null;
    if (muzzle) {
      muzzle.updateWorldMatrix(true, false);
      muzzle.getWorldPosition(this._v2);
      muzzle.getWorldQuaternion(this._qTarget);
    }

    const tiltDeg = this.getActiveTiltDeg(null);
    const clampVal = (v, lim) => (v > lim ? lim : (v < -lim ? -lim : v));

    for (let i = 0; i < this.activeWires.length; i++) {
      const wire = this.activeWires[i];
      if (wire.mesh) wire.mesh.visible = true;

      this.getWireMuzzleOrigin(wire, activeCamera, muzzle, tiltDeg, this._wireOrigin);
      if (wire.wireAnchor) {
        wire.wireAnchor.getWorldPosition(this._wireEnd);
      } else {
        wire.dart.getWorldPosition(this._wireEnd);
      }

      wire.age = (wire.age || 0) + dt;
      const launchFraction = Math.min(1.0, wire.age / 0.11);

      this._wireChord.subVectors(this._wireEnd, this._wireOrigin);
      const chordDist = this._wireChord.length();

      // Tröghet från telefonens/vapnets rörelse och från fallets ryck i målpunkten
      const dOrigX = clampVal((this._wireOrigin.x - wire.prevOrigin.x) / dt, 6.0);
      const dOrigY = clampVal((this._wireOrigin.y - wire.prevOrigin.y) / dt, 6.0);
      const dOrigZ = clampVal((this._wireOrigin.z - wire.prevOrigin.z) / dt, 6.0);

      const dEndX = clampVal((this._wireEnd.x - wire.prevEnd.x) / dt, 6.0);
      const dEndY = clampVal((this._wireEnd.y - wire.prevEnd.y) / dt, 6.0);
      const dEndZ = clampVal((this._wireEnd.z - wire.prevEnd.z) / dt, 6.0);

      // Dämpad fjäder/pendelfysik för svaj på mittpunkterna
      const stiffness = 24.0;
      const damping = 3.8;
      let ax = -stiffness * wire.swayOffset.x - damping * wire.swayVel.x - dOrigX * 1.45 - dEndX * 0.85;
      let ay = -stiffness * wire.swayOffset.y - damping * wire.swayVel.y - dOrigY * 1.45 - dEndY * 0.85;
      let az = -stiffness * wire.swayOffset.z - damping * wire.swayVel.z - dOrigZ * 1.45 - dEndZ * 0.85;

      // Realistisk utskjutnings- och strömcykelvibration i luften
      if (wire.age < 1.4 || this.isTased) {
        const vibAmp = (this.isTased ? 0.18 : 0.45 * Math.exp(-wire.age * 2.2)) * Math.min(1.0, chordDist * 0.4);
        ax += Math.sin(wire.age * 36.0 + wire.phaseOffset) * vibAmp;
        ay += Math.cos(wire.age * 43.0 + wire.phaseOffset * 1.7) * vibAmp * 0.7;
      }

      wire.swayVel.x += ax * dt;
      wire.swayVel.y += ay * dt;
      wire.swayVel.z += az * dt;

      wire.swayOffset.x += wire.swayVel.x * dt;
      wire.swayOffset.y += wire.swayVel.y * dt;
      wire.swayOffset.z += wire.swayVel.z * dt;

      const maxSway = Math.max(0.08, chordDist * 0.35);
      const swayLenSq = wire.swayOffset.lengthSq();
      if (swayLenSq > maxSway * maxSway) {
        wire.swayOffset.multiplyScalar(maxSway / Math.sqrt(swayLenSq));
      }

      // Gravitationellt häng (catenary sag) baserat på avståndet
      const gravSag = Math.min(0.65, Math.max(0.045, chordDist * 0.085 + chordDist * chordDist * 0.018));
      const whipAmp = wire.age < 0.85 ? Math.exp(-wire.age * 3.6) * 0.045 * Math.min(1.2, chordDist * 0.4) : 0;
      const whipSign = wire.slot === 'top' ? 1 : -1;

      // Uppdatera de 5 kontrollpunkterna längs Catmull-Rom-kurvan (0, 0.25, 0.5, 0.75, 1.0)
      for (let k = 0; k < 5; k++) {
        const t = k * 0.25;
        const arch = 4.0 * t * (1.0 - t); // 0 vid ändpunkterna, 1.0 i mitten
        const pt = wire.controlPoints[k];
        pt.lerpVectors(this._wireOrigin, this._wireEnd, t);
        pt.y -= gravSag * arch;
        pt.x += wire.swayOffset.x * arch + Math.sin(t * Math.PI * 2.0 + wire.age * 16.0) * whipAmp * whipSign;
        pt.y += wire.swayOffset.y * arch;
        pt.z += wire.swayOffset.z * arch;
      }

      wire.prevOrigin.copy(this._wireOrigin);
      wire.prevEnd.copy(this._wireEnd);

      this.updateCopperTubeGeometry(wire, launchFraction);
    }
  }

  enableARMode() {
    this.scene.background = null;
    if (this.renderer) {
      this.renderer.setClearColor(0x000000, 0);
    }
    const isVR = (typeof window !== 'undefined' && (window.appMode === 'vr' || window.appMode === 'vr-headset' || document.body.classList.contains('vr-active')));
    this.setPerformanceProfile(isVR ? 'vr' : 'ar');
    setTimeout(() => this.onResize(), 50);
  }

  disableARMode() {
    const isVR = (typeof window !== 'undefined' && (window.appMode === 'vr' || window.appMode === 'vr-headset' || document.body.classList.contains('vr-active')));
    if (isVR) {
      this.scene.background = null;
      if (this.renderer) {
        this.renderer.setClearColor(0x000000, 0);
      }
      this.setPerformanceProfile('vr');
    } else {
      if (!this.defaultBackground) this.defaultBackground = new THREE.Color(0x050505);
      this.scene.background = this.defaultBackground;
      if (this.renderer) {
        this.renderer.setClearColor(0x050505, 1);
      }
      this.setPerformanceProfile('standard');
    }
    setTimeout(() => this.onResize(), 50);
  }

  set3DVisibility(isVisible) {
    this.show3DModel = isVisible;
    if (this.taserGroup) {
      this.taserGroup.visible = isVisible;
      this.taserGroup.traverse((child) => {
        if (child.isMesh) {
          // Keep Raycasting hitboxes & XR proxies 100% invisible to the user at all times
          if (child.userData && (child.userData.isHitbox || child.userData.isRaycastProxy)) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            for (let i = 0; i < mats.length; i++) {
              const m = mats[i];
              if (!m) continue;
              m.transparent = true;
              m.opacity = 0.0;
              m.colorWrite = false;
              m.depthWrite = false;
            }
            return;
          }
          // If GLTF mannequin is loaded, keep the procedural box dummyBody hidden
          if (this.hasGLBMannequin && child === this.dummyBody) {
            child.visible = false;
            return;
          }
          // Threat weapons visibility is controlled separately by threat escalation
          if (
            (child.userData && child.userData.isThreatWeapon) ||
            (child.parent && child.parent.userData && child.parent.userData.isThreatWeapon)
          ) {
            return;
          }
          child.visible = isVisible;
        }
      });
      this.updateWeaponVisibility(false);
    }
  }

  createArcGlowTexture() {
    if (this._arcGlowTexture) return this._arcGlowTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.2, 'rgba(180, 245, 255, 0.95)');
    grad.addColorStop(0.45, 'rgba(0, 220, 255, 0.6)');
    grad.addColorStop(0.8, 'rgba(0, 160, 255, 0.15)');
    grad.addColorStop(1.0, 'rgba(0, 120, 255, 0.0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);

    this._arcGlowTexture = new THREE.CanvasTexture(canvas);
    this._arcGlowTexture.colorSpace = THREE.SRGBColorSpace;
    return this._arcGlowTexture;
  }

  setupWarningArc() {
    this.warningArcActive = false;
    this.warningArcSegments = 14;

    // Pre-allocated Vector3 curve points for zero heap allocation in render loop
    this.curvePoints = Array.from({ length: this.warningArcSegments + 1 }, () => new THREE.Vector3());

    // 1. Procedural TASER 7 Muzzle Housing & Physical Electrode Pins
    // Local coordinates: positioned at x = ±0.045, y = -0.038, z = -0.22 in front of camera
    this.muzzleModel = new THREE.Group();
    this.muzzleModel.name = 'Taser7_MuzzleAssembly';
    this.muzzleModel.frustumCulled = false;

    const pinGeo = new THREE.CylinderGeometry(0.003, 0.003, 0.016, 8);
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0xeeeeee,
      metalness: 0.95,
      roughness: 0.15,
      depthTest: false,
      depthWrite: false
    });

    const leftPin = new THREE.Mesh(pinGeo, pinMat);
    leftPin.position.set(-0.045, -0.038, -0.22);
    leftPin.rotation.x = Math.PI / 2;
    leftPin.frustumCulled = false;
    leftPin.renderOrder = 998;
    this.muzzleModel.add(leftPin);

    const rightPin = new THREE.Mesh(pinGeo, pinMat);
    rightPin.position.set(0.045, -0.038, -0.22);
    rightPin.rotation.x = Math.PI / 2;
    rightPin.frustumCulled = false;
    rightPin.renderOrder = 998;
    this.muzzleModel.add(rightPin);

    // Yellow cartridge bay hoods
    const hoodMat = new THREE.MeshStandardMaterial({
      color: 0xf1c40f,
      roughness: 0.35,
      metalness: 0.25,
      depthTest: false,
      depthWrite: false
    });
    const leftHood = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.018, 0.022), hoodMat);
    leftHood.position.set(-0.045, -0.048, -0.224);
    leftHood.frustumCulled = false;
    leftHood.renderOrder = 998;
    this.muzzleModel.add(leftHood);

    const rightHood = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.018, 0.022), hoodMat);
    rightHood.position.set(0.045, -0.048, -0.224);
    rightHood.frustumCulled = false;
    rightHood.renderOrder = 998;
    this.muzzleModel.add(rightHood);

    // Matte black composite frame bridge
    const bridgeMat = new THREE.MeshStandardMaterial({
      color: 0x1a1a1a,
      roughness: 0.8,
      metalness: 0.2,
      depthTest: false,
      depthWrite: false
    });
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.014, 0.02), bridgeMat);
    bridge.position.set(0, -0.048, -0.226);
    bridge.frustumCulled = false;
    bridge.renderOrder = 998;
    this.muzzleModel.add(bridge);

    this.muzzleModel.visible = false;
    this.taserModel.add(this.muzzleModel);

    // 2. Initial Straight Baseline Curve Points
    const xL = -0.045, yL = -0.038, zL = -0.22;
    const xR = 0.045, yR = -0.038, zR = -0.22;
    for (let i = 0; i <= this.warningArcSegments; i++) {
      const t = i / this.warningArcSegments;
      this.curvePoints[i].set(xL + (xR - xL) * t, yL, zL);
    }
    const initialCurve = new THREE.CatmullRomCurve3(this.curvePoints);

    // 3. Volumetric Outer Cyan Glow Tube (THREE.Mesh + THREE.TubeGeometry)
    // Physical 3D volume (8.4mm diameter) completely bypasses WebGL 1-pixel line restriction!
    this.warningArcTubeGeo = new THREE.TubeGeometry(initialCurve, 14, 0.0042, 8, false);
    this.warningArcTubeMat = new THREE.MeshBasicMaterial({
      color: 0x00f7ff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide
    });
    this.warningArcTubeMesh = new THREE.Mesh(this.warningArcTubeGeo, this.warningArcTubeMat);
    this.warningArcTubeMesh.visible = false;
    this.warningArcTubeMesh.renderOrder = 999;
    this.warningArcTubeMesh.frustumCulled = false;
    this.taserModel.add(this.warningArcTubeMesh);

    // 4. Volumetric Inner Pure White Plasma Core Tube (4.4mm diameter)
    // Uses NormalBlending with opacity 1.0 to guarantee solid 1.0 alpha write for WebXR alpha compositing
    this.warningArcCoreTubeGeo = new THREE.TubeGeometry(initialCurve, 14, 0.0022, 8, false);
    this.warningArcCoreTubeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      blending: THREE.NormalBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide
    });
    this.warningArcCoreTubeMesh = new THREE.Mesh(this.warningArcCoreTubeGeo, this.warningArcCoreTubeMat);
    this.warningArcCoreTubeMesh.visible = false;
    this.warningArcCoreTubeMesh.renderOrder = 1000;
    this.warningArcCoreTubeMesh.frustumCulled = false;
    this.taserModel.add(this.warningArcCoreTubeMesh);

    // 5. High-Voltage Corona Sprite Cluster (Lysande THREE.Sprite orbs)
    this.arcSpriteGroup = new THREE.Group();
    this.arcSpriteGroup.name = 'ArcGlowSpriteCluster';
    this.arcSpriteGroup.frustumCulled = false;
    this.arcSpriteGroup.visible = false;

    const glowTex = this.createArcGlowTexture();
    this.arcSpriteMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xaaffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });

    this.arcSprites = [];
    const spriteCount = 5;
    for (let s = 0; s < spriteCount; s++) {
      const sprite = new THREE.Sprite(this.arcSpriteMat);
      sprite.scale.set(0.035, 0.035, 1.0);
      sprite.renderOrder = 1001;
      sprite.frustumCulled = false;
      this.arcSpriteGroup.add(sprite);
      this.arcSprites.push(sprite);
    }
    this.taserModel.add(this.arcSpriteGroup);

    // 6. Dynamic flickering PointLight at muzzle
    this.warningArcLight = new THREE.PointLight(0x70d6ff, 0, 3.5, 2.0);
    this.warningArcLight.position.set(0, yL, zL + 0.01);
    this.taserModel.add(this.warningArcLight);
  }

  startWarningArc() {
    this.warningArcActive = true;
    if (this.warningArcTubeMesh) this.warningArcTubeMesh.visible = true;
    if (this.warningArcCoreTubeMesh) this.warningArcCoreTubeMesh.visible = true;
    if (this.muzzleModel) this.muzzleModel.visible = true;
    if (this.arcSpriteGroup) this.arcSpriteGroup.visible = true;
  }

  stopWarningArc() {
    this.warningArcActive = false;
    if (this.warningArcTubeMesh) this.warningArcTubeMesh.visible = false;
    if (this.warningArcCoreTubeMesh) this.warningArcCoreTubeMesh.visible = false;
    if (this.muzzleModel) this.muzzleModel.visible = false;
    if (this.arcSpriteGroup) this.arcSpriteGroup.visible = false;
    if (this.warningArcLight) this.warningArcLight.intensity = 0;
  }

  updateWarningArc(activeCamera) {
    if (activeCamera && this.taserModel) {
      this.taserModel.position.copy(activeCamera.position);
      this.taserModel.quaternion.copy(activeCamera.quaternion);
      this.taserModel.updateMatrixWorld(true);
    }

    if (!this.warningArcActive) return;

    // Throttle jagged spline TubeGeometry rebuilds to ~25 Hz (authentic 22 PPS strobe & 65% less GC/GPU upload)
    const nowArcMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowArcMs - this._lastWarningArcRebuildMs < 40) {
      return;
    }
    this._lastWarningArcRebuildMs = nowArcMs;

    // Local electrode coordinates on the Taser 7 muzzle
    const xL = -0.045;
    const yL = -0.038;
    const zL = -0.22;

    const xR = 0.045;
    const yR = -0.038;
    const zR = -0.22;

    const dx = xR - xL;
    const segs = this.warningArcSegments;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      let x = xL + dx * t;
      let y = yL;
      let z = zL;

      // Jitter intermediate discharge vertices with electrical convection rise
      if (i > 0 && i < segs) {
        const envelope = Math.sin(t * Math.PI); // 0 at electrodes, peak at midpoint
        const jitterMag = 0.016 * envelope;
        const jx = (Math.random() - 0.5) * (jitterMag * 0.45);
        const jy = (Math.random() - 0.5) * jitterMag + (Math.random() * 0.007 * envelope);
        const jz = (Math.random() - 0.5) * (jitterMag * 0.5);

        x += jx;
        y += jy;
        z += jz;
      }

      this.curvePoints[i].set(x, y, z);
    }

    const curve = new THREE.CatmullRomCurve3(this.curvePoints);

    // Dispose old tube geometries to prevent WebGL GPU memory leaks
    if (this.warningArcTubeMesh.geometry) {
      this.warningArcTubeMesh.geometry.dispose();
    }
    if (this.warningArcCoreTubeMesh.geometry) {
      this.warningArcCoreTubeMesh.geometry.dispose();
    }

    // Recreate volumetric 3D tubes with new jagged spline curve
    const tubeGeo = new THREE.TubeGeometry(curve, 14, 0.0042, 8, false);
    tubeGeo.computeBoundingSphere();
    this.warningArcTubeMesh.geometry = tubeGeo;
    this.warningArcTubeMesh.frustumCulled = false;

    const coreGeo = new THREE.TubeGeometry(curve, 14, 0.0022, 8, false);
    coreGeo.computeBoundingSphere();
    this.warningArcCoreTubeMesh.geometry = coreGeo;
    this.warningArcCoreTubeMesh.frustumCulled = false;

    // Position corona billboard sprites at discharge nodes
    if (this.arcSprites && this.arcSprites.length > 0) {
      const nodeIndices = [0, 3, 7, 11, 14];
      for (let s = 0; s < this.arcSprites.length; s++) {
        const pIdx = nodeIndices[s];
        if (this.curvePoints[pIdx]) {
          this.arcSprites[s].position.copy(this.curvePoints[pIdx]);
          const scale = (s === 0 || s === this.arcSprites.length - 1)
            ? (Math.random() * 0.01 + 0.035) // intense electrode contact flare
            : (Math.random() * 0.015 + 0.028); // high-voltage spark orb
          this.arcSprites[s].scale.set(scale, scale, 1.0);
          this.arcSprites[s].material.opacity = Math.random() * 0.3 + 0.7;
          this.arcSprites[s].frustumCulled = false;
        }
      }
    }

    // High-voltage flicker: intensity fluctuates dynamically between 4.0 and 8.0
    this.warningArcLight.position.set(0, yL, zL + 0.01);
    this.warningArcLight.intensity = Math.random() * 4.0 + 4.0;
    this.warningArcLight.color.setHex(Math.random() > 0.2 ? 0x70d6ff : 0xffffff);

    // Modulate opacity slightly for authentic strobe feel
    this.warningArcTubeMat.opacity = Math.random() * 0.25 + 0.75;
  }

  setup3DLaserSights() {
    // Endast 3D-laserpunkter (SphereGeometry) – inga synliga laserstrålar/cylindrar genom luften
    const dotGeo = new THREE.SphereGeometry(0.022, 16, 16);

    const topMat = new THREE.MeshBasicMaterial({
      color: 0x00ff00, // Övre punkt: alltid grön (#00ff00)
      depthTest: false,
      transparent: true,
      opacity: 0.98,
      toneMapped: false
    });
    this.laserDotTop = new THREE.Mesh(dotGeo, topMat);
    this.laserDotTop.name = '3D_Laser_Dot_Top';
    this.laserDotTop.renderOrder = 9999;
    this.laserDotTop.frustumCulled = false;
    this.laserDotTop.visible = false;
    this.scene.add(this.laserDotTop);

    const bottomMat = new THREE.MeshBasicMaterial({
      color: 0xff0000, // Undre punkt: alltid röd (#ff0000)
      depthTest: false,
      transparent: true,
      opacity: 0.98,
      toneMapped: false
    });
    this.laserDotBottom = new THREE.Mesh(dotGeo.clone(), bottomMat);
    this.laserDotBottom.name = '3D_Laser_Dot_Bottom';
    this.laserDotBottom.renderOrder = 9999;
    this.laserDotBottom.frustumCulled = false;
    this.laserDotBottom.visible = false;
    this.scene.add(this.laserDotBottom);
  }

  updateDynamicLaserRaycast(camera, aimNDC = { x: 0, y: 0 }, activeCartridge = 1, calculateSpreadFn = null, shouldShow = true, fallbackDistance = 3.0, customNdcBottom = null) {
    const isVRMode = (typeof window !== 'undefined') && (window.appMode === 'vr' || document.body.classList.contains('vr-active'));
    const handDetected = (typeof window !== 'undefined') ? !!window.handDetected : false;
    const weaponGroupVisible = (typeof window !== 'undefined' && window.weaponGroup)
      ? !!window.weaponGroup.visible
      : ((typeof window !== 'undefined' && window.weaponMesh) ? !!window.weaponMesh.visible : false);

    const isPlacingNow = !!(this.xrManager && (this.xrManager.isPlacing || this.xrManager.placeMode)) ||
      (typeof window !== 'undefined' && !!window.isPlacing);

    if (!shouldShow || isPlacingNow || !(activeCartridge > 0) || !this.laserDotTop || !this.laserDotBottom) {
      if (this.laserDotTop) this.laserDotTop.visible = false;
      if (this.laserDotBottom) this.laserDotBottom.visible = false;
      this._xrLastLaserResult = null;
      return null;
    }

    if (isVRMode && (!handDetected || !weaponGroupVisible)) {
      this.laserDotTop.visible = false;
      this.laserDotBottom.visible = false;
      this._xrLastLaserResult = null;
      return null;
    }

    const isXRPresenting = !!(this.renderer && this.renderer.xr && this.renderer.xr.isPresenting);
    if (isXRPresenting) {
      this._xrLaserFrameCounter = ((this._xrLaserFrameCounter || 0) + 1) & 1;
      if (this._xrLaserFrameCounter === 1 && this._xrLastLaserResult) {
        return this._xrLastLaserResult;
      }
    }

    const isLiveAIHitboxActive = !isXRPresenting &&
      !this.show3DModel &&
      this.aiPose &&
      (typeof this.aiPose.isLiveARModeActive === 'function' ? this.aiPose.isLiveARModeActive() : this.aiPose.isActive) &&
      this.aiPose.isPersonDetected;
    const activeTargetGroup = isLiveAIHitboxActive
      ? this.aiPose.hitboxGroup
      : (this.taserGroup && this.taserGroup.visible ? this.taserGroup : null);

    const spreadDeg = (typeof calculateSpreadFn === 'function')
      ? calculateSpreadFn(fallbackDistance, activeCartridge).angleDeg
      : (activeCartridge === 2 ? 3.5 : 12.0);
    const spreadRad = THREE.MathUtils.degToRad(spreadDeg);

    const { origin, dir1: dirTop, dir2: dirBottom } = this.computeDualRayDirections({
      activeCamera: camera,
      chamber: activeCartridge,
      aimNDC,
      ndc2: customNdcBottom,
      fallbackDistance,
      angleDeg: spreadDeg
    });

    // Broad-phase bounding sphere check so off-target rays skip expensive CPU SkinnedMesh intersection
    let canIntersectTargetTop = !!activeTargetGroup;
    let canIntersectTargetBottom = !!activeTargetGroup;
    if (activeTargetGroup && activeTargetGroup === this.taserGroup) {
      if (!this._xrBroadSphere) {
        this._xrBroadSphere = new THREE.Sphere(new THREE.Vector3(), 1.35);
      }
      const tp = this.taserGroup.position;
      this._xrBroadSphere.center.set(tp.x, tp.y + 0.95, tp.z);
      this.raycaster.set(origin, dirTop);
      canIntersectTargetTop = this.raycaster.ray.intersectsSphere(this._xrBroadSphere);
      this.raycaster.set(origin, dirBottom);
      canIntersectTargetBottom = this.raycaster.ray.intersectsSphere(this._xrBroadSphere);
    }

    const useFastXRProxies = isXRPresenting &&
      activeTargetGroup === this.taserGroup &&
      Array.isArray(this.xrRaycastProxies) &&
      this.xrRaycastProxies.length > 0;

    // Raycast 1: Övre laserpunkt (grön #00ff00) mot 3D-dummy (eller snabba proxy-hitboxes i WebXR)
    let topHit = null;
    if (canIntersectTargetTop) {
      this.raycaster.set(origin, dirTop);
      const hits1 = useFastXRProxies
        ? this.raycaster.intersectObjects(this.xrRaycastProxies, false)
        : this.raycaster.intersectObject(activeTargetGroup, true);
      topHit = hits1.find((h) => this.isValidRaycastHit(h, useFastXRProxies)) || null;
    }

    // Raycast 2: Undre laserpunkt (röd #ff0000) mot 3D-dummy (eller snabba proxy-hitboxes i WebXR)
    let bottomHit = null;
    if (canIntersectTargetBottom) {
      this.raycaster.set(origin, dirBottom);
      const hits2 = useFastXRProxies
        ? this.raycaster.intersectObjects(this.xrRaycastProxies, false)
        : this.raycaster.intersectObject(activeTargetGroup, true);
      bottomHit = hits2.find((h) => this.isValidRaycastHit(h, useFastXRProxies)) || null;
    }

    // Både kassett 1 och kassett 2 använder grön (#00ff00) övre punkt och röd (#ff0000) undre punkt
    // K2 Standoff (3.5°) har autentisk pulserande röd laserpunkt på TASER 7
    const isStandoffPulse = spreadDeg < 10;
    const pulseWave = isStandoffPulse ? (0.5 + 0.5 * Math.sin(performance.now() * 0.022)) : 1.0;
    this.laserDotTop.material.color.setHex(0x00ff00);
    this.laserDotTop.material.opacity = 0.98;
    this.laserDotBottom.material.color.setHex(0xff0000);
    this.laserDotBottom.material.opacity = isStandoffPulse ? (0.3 + 0.7 * pulseWave) : 0.98;

    let dist = Math.max(1.2, Math.min(7.5, Number(fallbackDistance) || 3.0));
    let topRoomHit = null;
    let topPoint;
    if (topHit) {
      dist = origin.distanceTo(topHit.point);
      topPoint = topHit.point;
      const hitNormal = topHit.face
        ? this._wireTemp.copy(topHit.face.normal).transformDirection(topHit.object.matrixWorld).normalize()
        : this._wireTemp.set(0, 0, 1);
      this.laserDotTop.position.copy(topHit.point).addScaledVector(hitNormal, 0.005);
    } else {
      topRoomHit = this.resolveRoomSurfaceHit(origin, dirTop, fallbackDistance, 0);
      dist = topRoomHit.distance;
      topPoint = topRoomHit.point;
      this.laserDotTop.position.copy(topRoomHit.point).addScaledVector(topRoomHit.normal, 0.005);
    }
    const dotScaleTop = Math.max(0.45, Math.min(1.5, dist * 0.24));
    this.laserDotTop.scale.set(dotScaleTop, dotScaleTop, dotScaleTop);
    this.laserDotTop.visible = true;

    let distBottom = dist;
    let bottomRoomHit = null;
    let bottomPoint;
    if (bottomHit) {
      distBottom = origin.distanceTo(bottomHit.point);
      bottomPoint = bottomHit.point;
      const hitNormalB = bottomHit.face
        ? this._wireTemp.copy(bottomHit.face.normal).transformDirection(bottomHit.object.matrixWorld).normalize()
        : this._wireTemp.set(0, 0, 1);
      this.laserDotBottom.position.copy(bottomHit.point).addScaledVector(hitNormalB, 0.005);
    } else {
      bottomRoomHit = this.resolveRoomSurfaceHit(origin, dirBottom, dist, 1);
      distBottom = bottomRoomHit.distance;
      bottomPoint = bottomRoomHit.point;
      this.laserDotBottom.position.copy(bottomRoomHit.point).addScaledVector(bottomRoomHit.normal, 0.005);
    }
    const baseBotScale = Math.max(0.45, Math.min(1.5, distBottom * 0.24));
    const dotScaleBot = isStandoffPulse ? baseBotScale * (0.85 + 0.25 * pulseWave) : baseBotScale;
    this.laserDotBottom.scale.set(dotScaleBot, dotScaleBot, dotScaleBot);
    this.laserDotBottom.visible = true;

    const isDummyHit = !!topHit;
    const isRoomHit = !topHit && !!(topRoomHit && topRoomHit.isRoomHit);
    const res = this._laserResultObj;
    if (isDummyHit || isRoomHit) {
      const spreadMeters = (topPoint && bottomPoint) ? topPoint.distanceTo(bottomPoint) : dist * Math.tan(spreadRad);
      res.hit = true;
      res.isDummyHit = isDummyHit;
      res.isRoomHit = isRoomHit;
      res.distance = dist;
      res.spreadMeters = spreadMeters;
      res.point = topPoint;
      if (isXRPresenting) this._xrLastLaserResult = res;
      return res;
    }
    res.hit = false;
    res.isDummyHit = false;
    res.isRoomHit = false;
    res.point = null;
    if (isXRPresenting) this._xrLastLaserResult = res;
    return res;
  }

  setupTrainingRange() {
    this.trainingRangeGroup = new THREE.Group();
    this.trainingRangeGroup.name = 'TacticalTrainingHall';
    const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;

    // 1. Procedural PBR Epoxy-Sealed Tactical Concrete Floor (Color + Roughness + Bump Maps)
    const size = this.isMobileDevice ? 1024 : 2048;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = 512;
    roughCanvas.height = 512;
    const rCtx = roughCanvas.getContext('2d');

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 512;
    bumpCanvas.height = 512;
    const bCtx = bumpCanvas.getContext('2d');

    const cx = size / 2;
    const cy = size / 2;
    const floorSizeMeters = 22;
    const pxPerMeter = size / floorSizeMeters;

    // Concrete slab base with realistic arena illumination falloff
    const bgGrad = ctx.createRadialGradient(cx, cy, size * 0.04, cx, cy, size * 0.54);
    bgGrad.addColorStop(0, '#252d3b');
    bgGrad.addColorStop(0.45, '#1a202c');
    bgGrad.addColorStop(1, '#0c1018');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size, size);

    // Procedural aggregate concrete grain & subtle epoxy mottling
    for (let i = 0; i < 4200; i++) {
      const h1 = Math.sin(i * 12.9898) * 43758.5453;
      const h2 = Math.sin(i * 78.233 + 1.7) * 24634.6345;
      const fx = (h1 - Math.floor(h1)) * size;
      const fy = (h2 - Math.floor(h2)) * size;
      const rad = 2 + (i % 9) * (size / 1024);
      const bright = (i & 1) === 0;
      ctx.fillStyle = bright ? 'rgba(220, 232, 250, 0.024)' : 'rgba(4, 7, 12, 0.05)';
      ctx.fillRect(fx, fy, rad, rad);
    }

    // Subtle training boot scuff tracks along central firing lane
    ctx.save();
    for (let s = 0; s < 28; s++) {
      const sx = cx + ((Math.sin(s * 7.3) * 1.15) * pxPerMeter);
      const sy = cy + (0.9 + (s * 0.24)) * pxPerMeter;
      ctx.fillStyle = 'rgba(7, 10, 15, 0.16)';
      ctx.beginPath();
      ctx.ellipse(sx, sy, 4 * (size / 1024), 11 * (size / 1024), Math.sin(s) * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Concrete expansion joints (2m × 2m slabs with dark bevel + subtle highlight lip)
    const slabStep = pxPerMeter * 2.0;
    for (let x = 0; x <= size; x += slabStep) {
      ctx.strokeStyle = 'rgba(4, 6, 10, 0.45)';
      ctx.lineWidth = 2 * (size / 1024);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
      ctx.strokeStyle = 'rgba(200, 215, 240, 0.05)';
      ctx.lineWidth = 1 * (size / 1024);
      ctx.beginPath(); ctx.moveTo(x + 2, 0); ctx.lineTo(x + 2, size); ctx.stroke();
    }
    for (let y = 0; y <= size; y += slabStep) {
      ctx.strokeStyle = 'rgba(4, 6, 10, 0.45)';
      ctx.lineWidth = 2 * (size / 1024);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
      ctx.strokeStyle = 'rgba(200, 215, 240, 0.05)';
      ctx.lineWidth = 1 * (size / 1024);
      ctx.beginPath(); ctx.moveTo(0, y + 2); ctx.lineTo(size, y + 2); ctx.stroke();
    }

    // Painted tactical range distance circles (no RingGeometry — drawn directly on procedural floor texture!)
    const rings = [
      { m: 1.2, label: '1.2M CQ MIN', color: 'rgba(252, 190, 0, 0.56)', dash: [10, 7] },
      { m: 3.5, label: '3.5M SO 3.5°', color: 'rgba(56, 189, 248, 0.52)', dash: [12, 7] },
      { m: 5.0, label: '5.0M', color: 'rgba(148, 163, 184, 0.36)', dash: [8, 9] },
      { m: 7.6, label: '7.6M MAX (25 FT)', color: 'rgba(239, 68, 68, 0.62)', dash: [] }
    ];
    const scaleRatio = size / 1024;
    ctx.font = `bold ${Math.round(18 * scaleRatio)}px monospace`;
    ctx.textAlign = 'center';
    rings.forEach((r) => {
      const rad = r.m * pxPerMeter;
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.lineWidth = (r.m === 7.6 ? 3.5 : 2.2) * scaleRatio;
      ctx.setLineDash(r.dash.map((v) => v * scaleRatio));
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = r.color;
      ctx.fillText(r.label, cx, cy + rad - 7 * scaleRatio);
      ctx.restore();
    });

    // Center firing lane guideline + tactical lane boundary hashes
    ctx.strokeStyle = 'rgba(252, 190, 0, 0.24)';
    ctx.lineWidth = 2.2 * scaleRatio;
    ctx.beginPath();
    ctx.moveTo(cx, cy + 0.5 * pxPerMeter);
    ctx.lineTo(cx, cy + 7.6 * pxPerMeter);
    ctx.stroke();

    // Roughness & Bump maps (semi-gloss sealed epoxy concrete with rougher scuffed patches + recessed slab seams)
    if (rCtx && bCtx) {
      rCtx.fillStyle = '#9e9e9e'; // ~0.62 base epoxy satin sheen
      rCtx.fillRect(0, 0, 512, 512);
      bCtx.fillStyle = '#808080';
      bCtx.fillRect(0, 0, 512, 512);

      for (let i = 0; i < 2400; i++) {
        const h1 = Math.sin(i * 19.19) * 43758.5453;
        const h2 = Math.sin(i * 91.73) * 19134.1234;
        const rx = (h1 - Math.floor(h1)) * 512;
        const ry = (h2 - Math.floor(h2)) * 512;
        const rv = 115 + ((i * 29) % 105); // varied glossy-to-matte concrete wear
        rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rCtx.fillRect(rx, ry, 4 + (i % 10), 4 + (i % 10));

        const bv = 104 + ((i * 43) % 48);
        bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
        bCtx.fillRect(rx, ry, 2, 2);
      }
      // Slab joints in bump & roughness maps
      const mapSlab = (512 / floorSizeMeters) * 2.0;
      rCtx.strokeStyle = '#ececec';
      bCtx.strokeStyle = '#303030';
      rCtx.lineWidth = 2;
      bCtx.lineWidth = 2;
      for (let p = 0; p <= 512; p += mapSlab) {
        rCtx.beginPath(); rCtx.moveTo(p, 0); rCtx.lineTo(p, 512); rCtx.stroke();
        rCtx.beginPath(); rCtx.moveTo(0, p); rCtx.lineTo(512, p); rCtx.stroke();
        bCtx.beginPath(); bCtx.moveTo(p, 0); bCtx.lineTo(p, 512); bCtx.stroke();
        bCtx.beginPath(); bCtx.moveTo(0, p); bCtx.lineTo(512, p); bCtx.stroke();
      }
    }

    const floorTex = new THREE.CanvasTexture(canvas);
    floorTex.colorSpace = THREE.SRGBColorSpace;
    floorTex.anisotropy = maxAniso;

    const floorRoughTex = new THREE.CanvasTexture(roughCanvas);
    floorRoughTex.anisotropy = maxAniso;

    const floorBumpTex = new THREE.CanvasTexture(bumpCanvas);
    floorBumpTex.anisotropy = maxAniso;

    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughnessMap: floorRoughTex,
      bumpMap: floorBumpTex,
      bumpScale: 0.012,
      roughness: 0.92,
      metalness: 0.10,
      envMapIntensity: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });
    const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(floorSizeMeters, floorSizeMeters), floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = -0.002;
    floorMesh.receiveShadow = true;
    floorMesh.name = 'TacticalRangeFloor';
    this.trainingRangeGroup.add(floorMesh);

    // 2. Procedural Ribbed Ballistic Acoustic Baffle Texture for Backstop & Side Walls
    const wallCanvas = document.createElement('canvas');
    wallCanvas.width = 512;
    wallCanvas.height = 512;
    const wCtx = wallCanvas.getContext('2d');
    const wallBumpCanvas = document.createElement('canvas');
    wallBumpCanvas.width = 512;
    wallBumpCanvas.height = 512;
    const wbCtx = wallBumpCanvas.getContext('2d');

    if (wCtx && wbCtx) {
      // Lower concrete dado (bottom 35%) + upper ribbed acoustic ballistic panels
      wCtx.fillStyle = '#151b26';
      wCtx.fillRect(0, 0, 512, 512);
      wCtx.fillStyle = '#1d2432';
      wCtx.fillRect(0, 340, 512, 172);
      wbCtx.fillStyle = '#808080';
      wbCtx.fillRect(0, 0, 512, 512);

      // Vertical ballistic rubber ribs
      for (let x = 0; x < 512; x += 16) {
        wCtx.fillStyle = 'rgba(255,255,255,0.035)';
        wCtx.fillRect(x, 0, 7, 336);
        wCtx.fillStyle = 'rgba(0,0,0,0.28)';
        wCtx.fillRect(x + 12, 0, 4, 336);

        wbCtx.fillStyle = '#b4b4b4';
        wbCtx.fillRect(x, 0, 8, 336);
        wbCtx.fillStyle = '#404040';
        wbCtx.fillRect(x + 11, 0, 5, 336);
      }
      // Subtle concrete horizontal form lines on lower dado
      wCtx.strokeStyle = 'rgba(0,0,0,0.32)';
      wCtx.lineWidth = 3;
      wCtx.beginPath(); wCtx.moveTo(0, 340); wCtx.lineTo(512, 340); wCtx.stroke();
      wCtx.beginPath(); wCtx.moveTo(0, 426); wCtx.lineTo(512, 426); wCtx.stroke();
    }

    const wallTex = new THREE.CanvasTexture(wallCanvas);
    wallTex.colorSpace = THREE.SRGBColorSpace;
    wallTex.wrapS = THREE.RepeatWrapping;
    wallTex.wrapT = THREE.ClampToEdgeWrapping;
    wallTex.repeat.set(3, 1);
    wallTex.anisotropy = maxAniso;

    const wallBumpTex = new THREE.CanvasTexture(wallBumpCanvas);
    wallBumpTex.wrapS = THREE.RepeatWrapping;
    wallBumpTex.wrapT = THREE.ClampToEdgeWrapping;
    wallBumpTex.repeat.set(3, 1);

    // Architectural Indoor Police Tactical Training Hall Materials
    const wallMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      bumpMap: wallBumpTex,
      bumpScale: 0.025,
      roughness: 0.84,
      metalness: 0.14
    });
    const steelColumnMat = new THREE.MeshStandardMaterial({
      color: 0x263042,
      roughness: 0.42,
      metalness: 0.68
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x161c26,
      roughness: 0.52,
      metalness: 0.58
    });
    const concreteCurbMat = new THREE.MeshStandardMaterial({
      color: 0x2d3544,
      roughness: 0.88,
      metalness: 0.06
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xfcbe00,
      roughness: 0.42,
      metalness: 0.12,
      emissive: 0x3a2800,
      emissiveIntensity: 0.25
    });
    const lightStripMat = new THREE.MeshStandardMaterial({
      color: 0xf8fbff,
      emissive: 0xdbeafe,
      emissiveIntensity: 1.65,
      roughness: 0.15,
      metalness: 0.05
    });

    // Backstop ballistic baffle wall behind mannequin + concrete safety curb + yellow hazard line
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(14.8, 4.6, 0.35), wallMat);
    backWall.position.set(0, 2.3, -9.8);
    backWall.receiveShadow = true;
    this.trainingRangeGroup.add(backWall);

    const backCurb = new THREE.Mesh(new THREE.BoxGeometry(14.6, 0.24, 0.45), concreteCurbMat);
    backCurb.position.set(0, 0.12, -9.55);
    backCurb.receiveShadow = true;
    this.trainingRangeGroup.add(backCurb);

    const yellowStripe = new THREE.Mesh(new THREE.BoxGeometry(14.4, 0.075, 0.04), accentMat);
    yellowStripe.position.set(0, 1.38, -9.61);
    this.trainingRangeGroup.add(yellowStripe);

    // Side acoustic concrete walls enclosing the training hall at x = ±7.2m
    const sideWallGeo = new THREE.BoxGeometry(0.32, 4.6, 20.0);
    const sideStripeGeo = new THREE.BoxGeometry(0.04, 0.075, 19.6);
    [-7.25, 7.25].forEach((sideX) => {
      const sWall = new THREE.Mesh(sideWallGeo, wallMat);
      sWall.position.set(sideX, 2.3, 0.0);
      sWall.receiveShadow = true;
      this.trainingRangeGroup.add(sWall);

      const sStripe = new THREE.Mesh(sideStripeGeo, accentMat);
      sStripe.position.set(sideX > 0 ? sideX - 0.17 : sideX + 0.17, 1.38, 0.0);
      this.trainingRangeGroup.add(sStripe);
    });

    // Structural Steel I-Beam Columns with bolted floor base plates + Overhead Ceiling Trusses & LED Bays
    const colGeo = new THREE.BoxGeometry(0.26, 4.6, 0.28);
    const basePlateGeo = new THREE.BoxGeometry(0.46, 0.05, 0.48);
    const trussGeo = new THREE.BoxGeometry(14.6, 0.22, 0.22);
    const fixtureHousingGeo = new THREE.BoxGeometry(2.95, 0.09, 0.36);
    const diffuserGeo = new THREE.BoxGeometry(2.8, 0.03, 0.26);

    [-7.0, -3.2, 0.6, 4.4, 8.2].forEach((zPos) => {
      [-6.95, 6.95].forEach((sideX) => {
        const col = new THREE.Mesh(colGeo, steelColumnMat);
        col.position.set(sideX, 2.3, zPos);
        col.castShadow = false;
        col.receiveShadow = true;
        this.trainingRangeGroup.add(col);

        const base = new THREE.Mesh(basePlateGeo, darkSteelMat);
        base.position.set(sideX, 0.025, zPos);
        this.trainingRangeGroup.add(base);

        const colBand = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.30), accentMat);
        colBand.position.set(sideX, 1.38, zPos);
        this.trainingRangeGroup.add(colBand);
      });

      const truss = new THREE.Mesh(trussGeo, darkSteelMat);
      truss.position.set(0, 4.46, zPos);
      this.trainingRangeGroup.add(truss);

      // Overhead industrial LED light fixture housing + glowing diffuser
      if (zPos >= -6.5 && zPos <= 5.5) {
        const housing = new THREE.Mesh(fixtureHousingGeo, darkSteelMat);
        housing.position.set(0, 4.30, zPos);
        this.trainingRangeGroup.add(housing);

        const diffuser = new THREE.Mesh(diffuserGeo, lightStripMat);
        diffuser.position.set(0, 4.24, zPos);
        this.trainingRangeGroup.add(diffuser);
      }
    });

    // Side Tactical Cover Props (well outside central firing lane so zero target/raycast interference)
    const barrierBodyGeo = new THREE.BoxGeometry(0.95, 1.15, 0.22);
    const barrierBaseGeo = new THREE.BoxGeometry(1.05, 0.14, 0.52);
    const bollardGeo = new THREE.CylinderGeometry(0.085, 0.095, 0.95, 16);
    const bollardRingGeo = new THREE.CylinderGeometry(0.092, 0.092, 0.09, 16);

    [
      { x: -4.6, z: -2.6, rotY: 0.24 },
      { x: 4.6, z: -2.6, rotY: -0.24 }
    ].forEach((b) => {
      const barricade = new THREE.Group();
      const base = new THREE.Mesh(barrierBaseGeo, concreteCurbMat);
      base.position.y = 0.07;
      base.castShadow = true;
      base.receiveShadow = true;
      barricade.add(base);

      const shield = new THREE.Mesh(barrierBodyGeo, steelColumnMat);
      shield.position.y = 0.68;
      shield.castShadow = true;
      shield.receiveShadow = true;
      barricade.add(shield);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.07, 0.24), accentMat);
      stripe.position.y = 1.06;
      barricade.add(stripe);

      barricade.position.set(b.x, 0, b.z);
      barricade.rotation.y = b.rotY;
      this.trainingRangeGroup.add(barricade);
    });

    [-4.8, 4.8].forEach((bx) => {
      [2.2, 5.2].forEach((bz) => {
        const bollard = new THREE.Group();
        const post = new THREE.Mesh(bollardGeo, darkSteelMat);
        post.position.y = 0.475;
        post.castShadow = true;
        post.receiveShadow = true;
        bollard.add(post);

        const cap = new THREE.Mesh(bollardRingGeo, accentMat);
        cap.position.y = 0.80;
        bollard.add(cap);

        bollard.position.set(bx, 0, bz);
        this.trainingRangeGroup.add(bollard);
      });
    });

    this.scene.add(this.trainingRangeGroup);

    // 3. Soft radial contact shadow directly beneath the mannequin so it stays firmly grounded
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 128;
    shCanvas.height = 128;
    const sCtx = shCanvas.getContext('2d');
    const sGrad = sCtx.createRadialGradient(64, 64, 6, 64, 64, 60);
    sGrad.addColorStop(0, 'rgba(0, 0, 0, 0.68)');
    sGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.30)');
    sGrad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    sCtx.fillStyle = sGrad;
    sCtx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shCanvas);
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.02, 1.02),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.88 })
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.006;
    contactShadow.name = 'MannequinContactShadow';
    this.trainingRangeGroup.add(contactShadow);
    this.contactShadow = contactShadow;
  }

  setupFPSWeaponViewmodel() {
    // Kinematics state (smooth spring/damping — zero snapping)
    this._fpsBobPhase = 0;
    this._fpsRecoil = 0;
    this._fpsTiltRoll = 0;
    this._fpsTiltVelocity = 0;
    this._fpsCantRad = 0;
    this._fpsArmedBlend = 0;
    this._fpsLastCidSig = '';

    // Build custom sculpted 3D Axon TASER 7 (beveled yellow body, stippled ergonomic black grip,
    // trigger guard, moving trigger, multi-barrel dual-bay smart cartridges, CID OLED & fiber sights)
    const built = buildTaser7WeaponModel(THREE, { name: 'FPS_Taser7_Viewmodel' });
    this.fpsWeaponGroup = built.group;
    this._fpsBatteryMesh = built.parts.batteryMesh;
    this._fpsSafetyGroup = built.parts.safetyGroup;
    this._fpsArmedDot = built.parts.armedDot;
    this._fpsLedMat = built.parts.ledMat;
    this._fpsTriggerPivot = built.parts.triggerPivot;
    this._fpsBay1Mesh = built.parts.bay1Mesh;
    this._fpsBay1Mat = built.parts.bay1Mat;
    this._fpsBay2Mesh = built.parts.bay2Mesh;
    this._fpsBay2Mat = built.parts.bay2Mat;
    this._fpsMuzzleAnchors = built.parts.muzzleAnchors;
    this._fpsCidCanvas = built.parts.cidCanvas;
    this._fpsCidTexture = built.parts.cidTexture;

    // Base FPS stance position (bottom-right tactical viewmodel)
    this.fpsWeaponGroup.position.set(0.135, -0.142, -0.315);
    this.taserModel.add(this.fpsWeaponGroup);
    this.update3DCIDTexture({});
  }

  triggerWeaponRecoil() {
    this._fpsRecoil = 1.0;
  }

  triggerTiltSelectAnim(direction = 1) {
    this._fpsTiltVelocity = direction * 6.8;
  }

  update3DCIDTexture(state = {}) {
    if (!this._fpsCidCanvas || !this._fpsCidTexture) return;
    const sig = `${!!state.hasBattery}|${!!state.isSafe}|${!!state.isFunk}|${!!state.stealth}|${state.ch1}|${state.ch2}|${state.activeCh}|${state.battBars}|${state.cycleCount}|${state.cycleTag || ''}|${!!state.cycleExtended}|${!!state.syncing}|${state.firmwareVersion || ''}`;
    if (sig === this._fpsLastCidSig) return;
    this._fpsLastCidSig = sig;

    const ctx = this._fpsCidCanvas.getContext('2d');
    renderTaser7CIDCanvas(ctx, this._fpsCidCanvas.width, this._fpsCidCanvas.height, state);
    this._fpsCidTexture.needsUpdate = true;
  }

  updateFPSWeapon(delta, state = {}) {
    if (!this.fpsWeaponGroup) return;
    const dt = Math.min(Math.max(delta || 0.016, 0.001), 0.05);

    const visible = Boolean(state.visible);
    this.fpsWeaponGroup.visible = visible;
    if (!visible) return;

    const armedTarget = (state.hasBattery && !state.isSafe) ? 1.0 : 0.0;
    this._fpsArmedBlend = THREE.MathUtils.damp(this._fpsArmedBlend, armedTarget, 9, dt);

    // Smooth walking bob & breathing sway
    const walkSpeed = state.isMoving ? (state.isSprinting ? 11.5 : 8.0) : 1.7;
    this._fpsBobPhase += dt * walkSpeed;
    const bobAmpX = state.isMoving ? 0.0085 : 0.0016;
    const bobAmpY = state.isMoving ? 0.0065 : 0.0022;
    const swayX = Math.cos(this._fpsBobPhase * 0.5) * bobAmpX;
    const swayY = Math.abs(Math.sin(this._fpsBobPhase * 0.5)) * bobAmpY;

    // Recoil spring decay
    this._fpsRecoil = THREE.MathUtils.damp(this._fpsRecoil, 0, 14, dt);

    // Tilt Select wrist-flick spring + kontinuerlig vapenlutning (cant/roll)
    this._fpsTiltRoll += this._fpsTiltVelocity * dt;
    this._fpsTiltVelocity = THREE.MathUtils.damp(this._fpsTiltVelocity, -this._fpsTiltRoll * 28, 12, dt);
    this._fpsTiltRoll = THREE.MathUtils.damp(this._fpsTiltRoll, 0, 7, dt);

    const targetCantRad = THREE.MathUtils.degToRad(-(Number(state.tiltDeg) || 0));
    this._fpsCantRad = THREE.MathUtils.damp(this._fpsCantRad || 0, targetCantRad, 12, dt);

    // Low-ready when SAFE, raised tactical alignment when ARMED
    const baseX = THREE.MathUtils.lerp(0.145, 0.115, this._fpsArmedBlend);
    const baseY = THREE.MathUtils.lerp(-0.165, -0.128, this._fpsArmedBlend);
    const baseZ = THREE.MathUtils.lerp(-0.305, -0.325, this._fpsArmedBlend) + this._fpsRecoil * 0.028;

    this.fpsWeaponGroup.position.set(baseX + swayX, baseY - swayY + this._fpsRecoil * 0.012, baseZ);
    this.fpsWeaponGroup.rotation.set(
      THREE.MathUtils.lerp(-0.22, 0.01, this._fpsArmedBlend) + this._fpsRecoil * 0.18,
      THREE.MathUtils.lerp(0.14, 0.045, this._fpsArmedBlend),
      THREE.MathUtils.lerp(-0.08, 0.0, this._fpsArmedBlend) + this._fpsCantRad + this._fpsTiltRoll * 0.35
    );
    if (this.taserModel) {
      this.taserModel.updateMatrixWorld(true);
    }

    // Physical hardware parts synced to live FSM state
    if (this._fpsBatteryMesh) {
      this._fpsBatteryMesh.visible = !!state.hasBattery;
    }
    if (this._fpsSafetyGroup) {
      this._fpsSafetyGroup.rotation.x = THREE.MathUtils.lerp(-0.45, 0.45, this._fpsArmedBlend);
    }
    if (this._fpsTriggerPivot) {
      this._fpsTriggerPivot.rotation.x = this._fpsRecoil * 0.42;
    }
    if (this._fpsArmedDot) {
      this._fpsArmedDot.visible = !!(state.hasBattery && !state.isSafe);
    }
    const ledOn = !!(state.hasBattery && !state.isSafe && state.ledEnabled && !state.stealth);
    if (this._fpsLedMat) {
      this._fpsLedMat.emissiveIntensity = ledOn ? 2.6 : 0.0;
    }
    if (this.fpsFlashlightSpot) {
      const canLight3D = ledOn && this._perfProfile !== 'ar' && !this.isSoftwareGl;
      this.fpsFlashlightSpot.visible = canLight3D;
      this.fpsFlashlightSpot.intensity = canLight3D ? 18.0 : 0.0;
    }

    // Cartridge bay visuals (Empty vs Loaded vs Fired + Loadout colors: CQ Black / SO Gray / HALT Blue)
    const isHalt = state.loadout === 'halt';
    const isDualCQ = state.loadout === 'dual_cq';
    const bay1Color = isHalt ? 0x2563eb : 0x181b22;
    const bay2Color = isHalt ? 0x2563eb : (isDualCQ ? 0x181b22 : 0x64748b);
    if (this._fpsBay1Mesh) {
      this._fpsBay1Mesh.visible = state.ch1 !== 'empty';
      this._fpsBay1Mat.color.setHex(state.ch1 === 'fired' ? 0x0b0c10 : bay1Color);
      this._fpsBay1Mesh.position.z = state.ch1 === 'fired' ? -0.130 : -0.138;
    }
    if (this._fpsBay2Mesh) {
      this._fpsBay2Mesh.visible = state.ch2 !== 'empty';
      this._fpsBay2Mat.color.setHex(state.ch2 === 'fired' ? 0x0b0c10 : bay2Color);
      this._fpsBay2Mesh.position.z = state.ch2 === 'fired' ? -0.130 : -0.138;
    }

    this.update3DCIDTexture(state);
  }

  onResize() {
    if (!this.container || !this.renderer || !this.camera) return;
    if (this.renderer.xr && this.renderer.xr.isPresenting) return;
    const width = this.container.clientWidth || (this.container.parentElement ? this.container.parentElement.clientWidth : 0);
    const height = this.container.clientHeight || (this.container.parentElement ? this.container.parentElement.clientHeight : 0);
    if (width <= 0 || height <= 0) return;

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, true);

    if (typeof window !== 'undefined' && window.taserApp && window.taserApp.isStereoVR && window.taserApp.stereoEffect) {
      window.taserApp.stereoEffect.setSize(width, height);
    }
  }
}
