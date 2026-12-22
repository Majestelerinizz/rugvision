/**
 * Three.js Tabanlı Evrensel WebGL Zemin AR Sahnesi
 *
 * Kamera akışının üzerine şeffaf bir WebGL katmanı oluşturur.
 * Halıyı zemin (X-Z) düzleminde gerçekçi kontak gölgesi, ışıklandırma ve
 * anizotropik doku filtreleme ile 60 FPS renderlar.
 */

import * as THREE from "three";

export interface FloorSceneOptions {
  canvas: HTMLCanvasElement;
  rugImageUrl?: string;
  widthCm: number;
  lengthCm: number;
  initialPitch?: number;
  initialRoll?: number;
}

export interface WebGLFloorSceneController {
  updateOrientation: (pitchDeg: number, rollDeg: number) => void;
  updateDeviceOrientation: (alpha: number, beta: number, gamma: number, screenAngle?: number) => void;
  placeUnderCrosshair: () => boolean;
  /** Zemin raycast veya varsayılan mesafe ile gerçek ölçüde yerleştir (scale=1). */
  autoPlaceOnFloor: () => boolean;
  updateFloorGuide: () => boolean;
  setRugVisible: (visible: boolean) => void;
  setGuideVisible: (visible: boolean) => void;
  setVerticalFov: (fovDeg: number) => void;
  setRugPositionFromScreen: (clientX: number, clientY: number, screenW: number, screenH: number) => boolean;
  applyDisplacement: (dxM: number, dzM: number) => void;
  updateDimensions: (widthCm: number, lengthCm: number) => void;
  /** Canlı kamera AR içinde halı desenini anında değiştirir. */
  updateRugTexture: (rugImageUrl: string) => void;
  /** Oda ışığından alınan RGB renk ve parlaklığı Three.js ışıklarına uygular. */
  updateAmbientLighting: (r: number, g: number, b: number) => void;
  /** Koltuk/mobilya ayaklarının altında kalan arka kenar temas gölgesini ayarlar (0..1). */
  setFurnitureEdgeBlend: (strength: number) => void;
  setGizmoVisible: (visible: boolean) => void;
  setScale: (scale: number) => void;
  setUserRotation: (deg: number) => void;
  resize: (width: number, height: number) => void;
  render: () => void;
  dispose: () => void;
}

/**
 * İki halı ölçüsü arasındaki oransal ölçek farkını hesaplar.
 */
export function calculateDimensionScaleRatio(
  fromW: number,
  fromL: number,
  toW: number,
  toL: number
): { scaleX: number; scaleZ: number } {
  const safeFromW = fromW > 0 ? fromW : 160;
  const safeFromL = fromL > 0 ? fromL : 230;
  const safeToW = toW > 0 ? toW : 160;
  const safeToL = toL > 0 ? toL : 230;

  return {
    scaleX: Number((safeToW / safeFromW).toFixed(4)),
    scaleZ: Number((safeToL / safeFromL).toFixed(4)),
  };
}

/**
 * 3D zemin gizmosu için 4 köşe L-şeklinde kılavuz çizgilerinin vertex tamponunu üretir.
 */
export function createGizmoCornerVertices(
  widthM: number,
  lengthM: number,
  bracketSizeM = 0.15
): Float32Array {
  const hw = (widthM > 0 ? widthM : 1.6) / 2;
  const hl = (lengthM > 0 ? lengthM : 2.3) / 2;
  const b = Math.min(bracketSizeM, Math.min(hw, hl) * 0.4);
  const y = 0.007; // Halının biraz üstünde

  // 4 köşe için her biri 2 çizgi segmenti (4 nokta -> 12 float) x 4 köşe = 48 float
  const vertices = [
    // 1. Sol-Üst köşe (-hw, -hl)
    -hw, y, -hl,   -hw + b, y, -hl,
    -hw, y, -hl,   -hw, y, -hl + b,

    // 2. Sağ-Üst köşe (hw, -hl)
    hw, y, -hl,    hw - b, y, -hl,
    hw, y, -hl,    hw, y, -hl + b,

    // 3. Sağ-Alt köşe (hw, hl)
    hw, y, hl,     hw - b, y, hl,
    hw, y, hl,     hw, y, hl - b,

    // 4. Sol-Alt köşe (-hw, hl)
    -hw, y, hl,    -hw + b, y, hl,
    -hw, y, hl,    -hw, y, hl - b,
  ];

  return new Float32Array(vertices);
}

/**
 * Videodaki perspektif zemin ızgarası için 4 köşe koordinatını döndürür (turuncu çapa noktaları).
 */
export function getFloorGridCornerPositions(
  widthM: number,
  lengthM: number,
  y = 0.006
): Array<{ x: number; y: number; z: number }> {
  const hw = (widthM > 0 ? widthM : 1.6) / 2;
  const hl = (lengthM > 0 ? lengthM : 2.3) / 2;
  return [
    { x: -hw, y, z: -hl },
    { x: hw, y, z: -hl },
    { x: hw, y, z: hl },
    { x: -hw, y, z: hl },
  ];
}

/**
 * Videodaki 3D perspektif zemin yerleşim ızgarası için dış çerçeve ve iç çizgi vertex'lerini üretir.
 */
export function createFloorGridVertices(
  widthM: number,
  lengthM: number,
  divisions = 3,
  y = 0.005
): { outer: Float32Array; inner: Float32Array } {
  const hw = (widthM > 0 ? widthM : 1.6) / 2;
  const hl = (lengthM > 0 ? lengthM : 2.3) / 2;
  const d = Math.max(2, Math.floor(divisions));

  // Dış kesikli çerçeve için kapalı çokgen
  const outer = new Float32Array([
    -hw, y, -hl,
    hw, y, -hl,
    hw, y, hl,
    -hw, y, hl,
    -hw, y, -hl,
  ]);

  // İç ızgara çizgileri (segment çiftleri)
  const innerList: number[] = [];
  for (let i = 1; i < d; i++) {
    const t = i / d;
    const x = -hw + t * widthM;
    const z = -hl + t * lengthM;
    innerList.push(x, y, -hl, x, y, hl);
    innerList.push(-hw, y, z, hw, y, z);
  }

  return { outer, inner: new Float32Array(innerList) };
}

/**
 * Dikey telefon ekranında halının 4 köşesinin de (turuncu çapa noktaları dahil)
 * kadraj içine sığacağı ideal zemin mesafesini (metre) hesaplar.
 */
export function getPortraitSafeFloorDistance(
  rugSpanX: number,
  vFovDeg = 46,
  aspect = 0.46,
  fillRatio = 0.78
): number {
  const safeSpan = rugSpanX > 0 ? rugSpanX : 1.6;
  const safeAspect = Math.max(0.35, Math.min(2.2, aspect));
  const halfVFovRad = THREE.MathUtils.degToRad(Math.max(30, Math.min(70, vFovDeg)) / 2);
  const tanHalfHFov = Math.tan(halfVFovRad) * safeAspect;
  if (tanHalfHFov <= 0.05) return 2.8;
  // İstenen yatay doluluk oranı için gereken mesafe: (halfSpan / fillRatio) / tan(hFov/2)
  const rawDist = (safeSpan * 0.5) / (fillRatio * tanHalfHFov);
  return Number(Math.max(2.2, Math.min(4.6, rawDist)).toFixed(2));
}

/**
 * Canlı kameradan örneklenen oda RGB değerini Three.js ortam ve güneş ışığına dönüştürür.
 * Aşırı karanlık veya aşırı parlak ortamlarda halının doğal görünmesini korur.
 */
export function computeAmbientLightFromRgb(
  r: number,
  g: number,
  b: number
): { ambientIntensity: number; sunIntensity: number; tintHex: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const sr = clamp(r, 0, 255);
  const sg = clamp(g, 0, 255);
  const sb = clamp(b, 0, 255);
  const luma = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255;

  // Ortam karanlıksa halıyı hafif karart, güneşliyse doğal aydınlık ver
  const ambientIntensity = Number(clamp(0.58 + luma * 0.45, 0.58, 1.05).toFixed(2));
  const sunIntensity = Number(clamp(0.45 + luma * 0.62, 0.45, 1.12).toFixed(2));

  // Oda renk sıcaklığını yumuşak şekilde beyazla harmanla (%38 ortam rengi, %62 nötr beyaz)
  const blend = (c: number) => Math.round(clamp(c * 0.38 + 255 * 0.62, 165, 255));
  const tintHex = (blend(sr) << 16) | (blend(sg) << 8) | blend(sb);

  return { ambientIntensity, sunIntensity, tintHex };
}

/**
 * Telefon eğim ve yuvarlanma açılarını (derece) Three.js radyan açılarına dönüştürür.
 */
export function calculateCameraRotation(pitchDeg: number, rollDeg: number): { pitchRad: number; rollRad: number } {
  const pitchRad = -THREE.MathUtils.degToRad(Math.max(10, Math.min(85, pitchDeg)));
  const rollRad = THREE.MathUtils.degToRad(Math.max(-45, Math.min(45, rollDeg)));
  return { pitchRad, rollRad };
}

/**
 * Santimetre cinsinden ebatları Three.js dünya birimlerine (metre) dönüştürür.
 */
/**
 * Telefon kamerasının dikey görüş açısı.
 * Video yatay kadrajda gelir; object-cover ile ekranda görünen yükseklik bu açıdır.
 * 60° sanal kamera halıyı yerdeki halıdan büyük/küçük bir resim gibi gösterir.
 */
export function estimatePhoneVerticalFov(
  videoWidth: number,
  videoHeight: number,
  horizontalFovDeg = 67
): number {
  if (videoWidth <= 0 || videoHeight <= 0) return 46;
  const aspect = videoWidth / videoHeight;
  const halfH = (horizontalFovDeg * Math.PI) / 360;
  const vRad = 2 * Math.atan(Math.tan(halfH) / aspect);
  const vDeg = (vRad * 180) / Math.PI;
  return Number(Math.max(36, Math.min(62, vDeg)).toFixed(1));
}

export function calculateRugMeshDimensions(widthCm: number, lengthCm: number): { widthM: number; lengthM: number } {
  const w = widthCm > 0 ? widthCm / 100 : 1.6;
  const l = lengthCm > 0 ? lengthCm / 100 : 2.3;
  return { widthM: Number(w.toFixed(2)), lengthM: Number(l.toFixed(2)) };
}

/**
 * Telefon yönelimini arka kameranın baktığı yöne çevirir.
 * Halı Y=0 zemininde kalır; telefon dönünce halı odada sabit durur.
 * Three.js DeviceOrientationControls ile aynı dönüş: kamera cihazın arkasından bakar.
 */
export function applyRearCameraOrientation(
  camera: THREE.PerspectiveCamera,
  alpha: number,
  beta: number,
  gamma: number,
  screenAngle = 0
): void {
  const deg = THREE.MathUtils.degToRad;
  const euler = new THREE.Euler();
  const q0 = new THREE.Quaternion();
  const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
  euler.set(deg(beta), deg(alpha), deg(-gamma), "YXZ");
  camera.quaternion.setFromEuler(euler);
  camera.quaternion.multiply(q1);
  camera.quaternion.multiply(q0.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -deg(screenAngle)));
  camera.updateMatrixWorld(true);
}

/** Test için: arka kameranın dünya uzayındaki bakış yönü. */
export function rearCameraLookDirection(
  alpha: number,
  beta: number,
  gamma: number,
  screenAngle = 0
): { x: number; y: number; z: number } {
  const camera = new THREE.PerspectiveCamera();
  applyRearCameraOrientation(camera, alpha, beta, gamma, screenAngle);
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  return {
    x: Number(dir.x.toFixed(3)),
    y: Number(dir.y.toFixed(3)),
    z: Number(dir.z.toFixed(3)),
  };
}

/**
 * Ekrandaki dokunma noktasından (Normalized Device Coordinates: -1..1)
 * Zemin (Y=0) düzlemine ışın fırlatarak zemin koordinatını (X, Z) hesaplar.
 */
export function raycastFloorIntersection(
  ndcX: number,
  ndcY: number,
  cameraY: number,
  cameraPitchRad: number,
  fovDeg = 60,
  aspect = 9 / 16
): { x: number; z: number } | null {
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const rayDirCam = new THREE.Vector3(
    ndcX * tanHalfFov * aspect,
    ndcY * tanHalfFov,
    -1
  ).normalize();

  const cosPitch = Math.cos(cameraPitchRad);
  const sinPitch = Math.sin(cameraPitchRad);

  const rayDirWorld = new THREE.Vector3(
    rayDirCam.x,
    rayDirCam.y * cosPitch - rayDirCam.z * sinPitch,
    rayDirCam.y * sinPitch + rayDirCam.z * cosPitch
  ).normalize();

  if (Math.abs(rayDirWorld.y) < 1e-4) return null;

  const t = -cameraY / rayDirWorld.y;
  if (t <= 0) return null;

  return {
    x: Number((rayDirWorld.x * t).toFixed(3)),
    z: Number((rayDirWorld.z * t).toFixed(3)),
  };
}

/**
 * Halı dokusu için gradient yumuşak kontak gölgesi canvas'ı üretir.
 */
function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Yumuşak kontak gölgesi — yerdeki halıyla uyumlu, sert kenar yok
    const gradient = ctx.createRadialGradient(128, 128, 40, 128, 128, 128);
    gradient.addColorStop(0, "rgba(20, 14, 8, 0.42)");
    gradient.addColorStop(0.45, "rgba(20, 14, 8, 0.22)");
    gradient.addColorStop(0.78, "rgba(20, 14, 8, 0.08)");
    gradient.addColorStop(1, "rgba(20, 14, 8, 0)");

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 256);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Koltuk/mobilya ayaklarının altına giren arka kenar için yumuşak Ambient Occlusion şeridi.
 * Halının arka kenarını zemine ve koltuk gölgesine doğal şekilde bağlar.
 */
function createBackEdgeAoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, "rgba(18, 12, 8, 0.62)");
    grad.addColorStop(0.28, "rgba(18, 12, 8, 0.28)");
    grad.addColorStop(0.62, "rgba(18, 12, 8, 0.08)");
    grad.addColorStop(1, "rgba(18, 12, 8, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 128);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Mobil WebGL'de 1px inceliğe düşen LineDashedMaterial yerine,
 * keskin beyaz kesikli çerçeve + iç 3x3 ızgara + sıcak dolguyu tek yüksek çözünürlüklü
 * CanvasTexture üzerinde çizer. Desenli halı ve parke üstünde bile net görünür.
 */
function createFloorGridOverlayTexture(): THREE.CanvasTexture {
  const size = 1024;
  const pad = 42;
  const inner = size - pad * 2;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Hafif sıcak yarı saydam zemin dolgu (video 0:14 stili)
    ctx.fillStyle = "rgba(255, 248, 238, 0.16)";
    ctx.fillRect(pad, pad, inner, inner);

    // İç 3x3 kılavuz çizgileri
    ctx.strokeStyle = "rgba(255, 255, 255, 0.62)";
    ctx.lineWidth = 4;
    for (let i = 1; i < 3; i++) {
      const p = pad + (inner * i) / 3;
      ctx.beginPath();
      ctx.moveTo(p, pad);
      ctx.lineTo(p, pad + inner);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pad, p);
      ctx.lineTo(pad + inner, p);
      ctx.stroke();
    }

    // Dış kesikli beyaz çerçeve (koyu gölgeli — her zeminde okunaklı)
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.32)";
    ctx.lineWidth = 14;
    ctx.setLineDash([34, 24]);
    ctx.strokeRect(pad, pad, inner, inner);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
    ctx.lineWidth = 9;
    ctx.setLineDash([34, 24]);
    ctx.strokeRect(pad, pad, inner, inner);
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Turuncu (#D9603B) iç dolgulu, beyaz dış halkalı çapa noktası (video 0:14 stili).
 */
function createAnchorDotTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Yumuşak gölge
    ctx.beginPath();
    ctx.arc(64, 66, 46, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
    ctx.fill();

    // Beyaz dış halka
    ctx.beginPath();
    ctx.arc(64, 64, 42, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    // Terracotta / turuncu merkez
    ctx.beginPath();
    ctx.arc(64, 64, 29, 0, Math.PI * 2);
    ctx.fillStyle = "#D9603B";
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Three.js Sahnesi ve WebGL Renderer başlatıcı
 */
export function initWebGLFloorScene(options: FloorSceneOptions): WebGLFloorSceneController {
  const { canvas, rugImageUrl, widthCm, lengthCm, initialPitch = 55, initialRoll = 0 } = options;

  // 1. WebGL Renderer
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // 2. Sahne & Kamera
  const scene = new THREE.Scene();

  const aspect = (canvas.clientWidth || window.innerWidth) / (canvas.clientHeight || window.innerHeight);
  const camera = new THREE.PerspectiveCamera(46, aspect, 0.1, 50);

  const cameraHeight = 1.3;
  camera.position.set(0, cameraHeight, 0);

  const initialRot = calculateCameraRotation(initialPitch, initialRoll);
  camera.rotation.order = "YXZ";
  camera.rotation.x = initialRot.pitchRad;
  camera.rotation.z = initialRot.rollRad;

  // 3. Işıklandırma — oda zeminiyle uyumlu, sert “sticker” hissi yok
  const ambientLight = new THREE.AmbientLight(0xf5f0e8, 0.88);
  scene.add(ambientLight);

  const sunLight = new THREE.DirectionalLight(0xfff4e6, 0.95);
  sunLight.position.set(1.2, 3.6, 0.8);
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0xe8eef5, 0.35);
  fillLight.position.set(-1.4, 2.2, -0.6);
  scene.add(fillLight);

  // 4. Halı Geometrisi & Materyali
  let currentDimensions = calculateRugMeshDimensions(widthCm, lengthCm);
  let rugGeometry = new THREE.PlaneGeometry(
    currentDimensions.widthM,
    currentDimensions.lengthM,
    1,
    1
  );
  rugGeometry.rotateX(-Math.PI / 2);

  let rugMaterial: THREE.MeshStandardMaterial;

  if (rugImageUrl) {
    const textureLoader = new THREE.TextureLoader();
    textureLoader.setCrossOrigin("anonymous");
    const rugTexture = textureLoader.load(
      rugImageUrl,
      () => {
        rugTexture.colorSpace = THREE.SRGBColorSpace;
        rugTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
        rugTexture.wrapS = THREE.ClampToEdgeWrapping;
        rugTexture.wrapT = THREE.ClampToEdgeWrapping;
        rugTexture.needsUpdate = true;
      },
      undefined,
      () => {}
    );

    rugMaterial = new THREE.MeshStandardMaterial({
      map: rugTexture,
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
      // Zemine yapışık hissi; z-fighting yok
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      // Hafif çevresel karışım — fotoğraf gibi uçmaz
      envMapIntensity: 0.15,
    });
  } else {
    rugMaterial = new THREE.MeshStandardMaterial({
      color: 0x965a28,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }

  // Halı her zaman zemin düzleminde (Y≈0). Havada yükseltilmez.
  const rugGroup = new THREE.Group();
  const RUG_FLOOR_Y = 0.0015;
  rugGroup.position.set(0, RUG_FLOOR_Y, -1.6);
  rugGroup.visible = false;

  const rugMesh = new THREE.Mesh(rugGeometry, rugMaterial);
  rugGroup.add(rugMesh);

  // Kontak gölgesi — yerdeki halıyla yumuşak uyum
  const shadowTexture = createContactShadowTexture();
  let shadowGeometry = new THREE.PlaneGeometry(
    currentDimensions.widthM * 1.08,
    currentDimensions.lengthM * 1.08
  );
  shadowGeometry.rotateX(-Math.PI / 2);
  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  const shadowMesh = new THREE.Mesh(shadowGeometry, shadowMaterial);
  shadowMesh.position.y = -0.0008;
  rugGroup.add(shadowMesh);

  // Koltuk altı / mobilya ön-ayak temas gölgesi (arka kenar AO)
  const backAoTexture = createBackEdgeAoTexture();
  let backAoGeometry = new THREE.PlaneGeometry(
    currentDimensions.widthM,
    Math.min(0.45, currentDimensions.lengthM * 0.22)
  );
  backAoGeometry.rotateX(-Math.PI / 2);
  const backAoMaterial = new THREE.MeshBasicMaterial({
    map: backAoTexture,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const backAoMesh = new THREE.Mesh(backAoGeometry, backAoMaterial);
  backAoMesh.position.set(
    0,
    0.003,
    -currentDimensions.lengthM / 2 + Math.min(0.45, currentDimensions.lengthM * 0.22) / 2
  );
  rugGroup.add(backAoMesh);

  // 3D Zemin Gizmosu (Köşe Kılavuzları — Terracotta / Video Stili)
  let gizmoGeometry = new THREE.BufferGeometry();
  gizmoGeometry.setAttribute(
    "position",
    new THREE.BufferAttribute(createGizmoCornerVertices(currentDimensions.widthM, currentDimensions.lengthM), 3)
  );
  const gizmoMaterial = new THREE.LineBasicMaterial({
    color: 0xd9603b,
    transparent: true,
    opacity: 0.9,
  });
  const gizmoMesh = new THREE.LineSegments(gizmoGeometry, gizmoMaterial);
  gizmoMesh.visible = false; // Başlangıçta gizli, ölçü değişince görünür
  rugGroup.add(gizmoMesh);

  scene.add(rugGroup);

  // Videodaki 3D perspektif zemin ızgarası (kesikli beyaz çerçeve + iç çizgiler + 4 turuncu köşe noktası)
  const guide = new THREE.Group();
  guide.position.set(0, 0.004, -1.6);

  let guideFillGeometry = new THREE.PlaneGeometry(
    currentDimensions.widthM,
    currentDimensions.lengthM
  );
  guideFillGeometry.rotateX(-Math.PI / 2);
  const guideOverlayTexture = createFloorGridOverlayTexture();
  const guideFillMaterial = new THREE.MeshBasicMaterial({
    map: guideOverlayTexture,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.98,
    depthWrite: false,
  });
  const guideFillMesh = new THREE.Mesh(guideFillGeometry, guideFillMaterial);
  guide.add(guideFillMesh);

  const initialGrid = createFloorGridVertices(currentDimensions.widthM, currentDimensions.lengthM, 3, 0.004);
  let guideOuterGeometry = new THREE.BufferGeometry();
  guideOuterGeometry.setAttribute("position", new THREE.BufferAttribute(initialGrid.outer, 3));
  const guideOuterMaterial = new THREE.LineDashedMaterial({
    color: 0xffffff,
    dashSize: 0.12,
    gapSize: 0.08,
    transparent: true,
    opacity: 0.0,
  });
  const guideOuterLine = new THREE.Line(guideOuterGeometry, guideOuterMaterial);
  guideOuterLine.computeLineDistances();
  guide.add(guideOuterLine);

  let guideInnerGeometry = new THREE.BufferGeometry();
  guideInnerGeometry.setAttribute("position", new THREE.BufferAttribute(initialGrid.inner, 3));
  const guideInnerMaterial = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.0,
  });
  const guideInnerLines = new THREE.LineSegments(guideInnerGeometry, guideInnerMaterial);
  guide.add(guideInnerLines);

  const anchorDotTexture = createAnchorDotTexture();
  const anchorDotGeometry = new THREE.PlaneGeometry(0.2, 0.2);
  anchorDotGeometry.rotateX(-Math.PI / 2);
  const anchorDotMaterial = new THREE.MeshBasicMaterial({
    map: anchorDotTexture,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const anchorDotMeshes: THREE.Mesh[] = getFloorGridCornerPositions(
    currentDimensions.widthM,
    currentDimensions.lengthM,
    0.007
  ).map((pos) => {
    const dot = new THREE.Mesh(anchorDotGeometry, anchorDotMaterial);
    dot.position.set(pos.x, pos.y, pos.z);
    guide.add(dot);
    return dot;
  });

  function syncGuideGeometry(widthM: number, lengthM: number) {
    guideFillGeometry.dispose();
    guideFillGeometry = new THREE.PlaneGeometry(widthM, lengthM);
    guideFillGeometry.rotateX(-Math.PI / 2);
    guideFillMesh.geometry = guideFillGeometry;

    const nextGrid = createFloorGridVertices(widthM, lengthM, 3, 0.004);
    guideOuterGeometry.dispose();
    guideOuterGeometry = new THREE.BufferGeometry();
    guideOuterGeometry.setAttribute("position", new THREE.BufferAttribute(nextGrid.outer, 3));
    guideOuterLine.geometry = guideOuterGeometry;
    guideOuterLine.computeLineDistances();

    guideInnerGeometry.dispose();
    guideInnerGeometry = new THREE.BufferGeometry();
    guideInnerGeometry.setAttribute("position", new THREE.BufferAttribute(nextGrid.inner, 3));
    guideInnerLines.geometry = guideInnerGeometry;

    const corners = getFloorGridCornerPositions(widthM, lengthM, 0.006);
    corners.forEach((pos, idx) => {
      if (anchorDotMeshes[idx]) {
        anchorDotMeshes[idx].position.set(pos.x, pos.y, pos.z);
      }
    });
  }

  scene.add(guide);

  // Zemin Düzlemi (Raycaster)
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const raycaster = new THREE.Raycaster();

  function placeRugOnFloor(ndcX: number, ndcY: number): boolean {
    camera.updateMatrixWorld(true);
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const intersection = new THREE.Vector3();
    const hit = raycaster.ray.intersectPlane(floorPlane, intersection);
    if (!hit) return false;

    const dist = Math.hypot(
      intersection.x - camera.position.x,
      intersection.z - camera.position.z
    );
    // Çok yakın veya ufka yakın vuruş halıyı havada gibi gösterir.
    if (dist < 0.35 || dist > 5.5) return false;

    rugGroup.position.set(intersection.x, RUG_FLOOR_Y, intersection.z);
    return true;
  }

  function commitFloorPlacement(): boolean {
    rugGroup.scale.set(1, 1, 1);
    rugGroup.visible = true;
    guide.visible = false;
    return true;
  }

  // 5. Kontrolcü Metotları
  return {
    updateOrientation(pitchDeg: number, rollDeg: number) {
      const rot = calculateCameraRotation(pitchDeg, rollDeg);
      camera.rotation.order = "YXZ";
      camera.rotation.x = rot.pitchRad;
      camera.rotation.z = rot.rollRad;
      camera.rotation.y = 0;
      camera.updateMatrixWorld(true);
    },

    updateDeviceOrientation(alpha: number, beta: number, gamma: number, screenAngle = 0) {
      applyRearCameraOrientation(camera, alpha, beta, gamma, screenAngle);
    },

    updateFloorGuide() {
      camera.updateMatrixWorld(true);
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      const flat = new THREE.Vector3(forward.x, 0, forward.z);
      if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
      flat.normalize();

      const safeDist = getPortraitSafeFloorDistance(
        currentDimensions.widthM,
        camera.fov,
        camera.aspect,
        0.78
      );

      raycaster.setFromCamera(new THREE.Vector2(0, -0.22), camera);
      const intersection = new THREE.Vector3();
      const hit = raycaster.ray.intersectPlane(floorPlane, intersection);
      if (!hit) {
        guide.visible = false;
        return false;
      }
      const dist = Math.hypot(
        intersection.x - camera.position.x,
        intersection.z - camera.position.z
      );
      if (dist < 0.45 || dist > 5.5) {
        guide.visible = false;
        return false;
      }
      // Tüm 4 turuncu köşe noktasının ekrana sığması için güvenli mesafede tut.
      const placeDist = Math.max(safeDist, Math.min(4.4, dist));
      guide.visible = true;
      guide.position.set(
        camera.position.x + flat.x * placeDist,
        0.004,
        camera.position.z + flat.z * placeDist
      );
      guide.rotation.y = rugGroup.rotation.y;
      return true;
    },

    setRugVisible(visible: boolean) {
      rugGroup.visible = visible;
    },

    setGuideVisible(visible: boolean) {
      guide.visible = visible;
    },

    setVerticalFov(fovDeg: number) {
      camera.fov = Math.max(36, Math.min(62, fovDeg));
      camera.updateProjectionMatrix();
    },

    placeUnderCrosshair() {
      const placed = placeRugOnFloor(0, -0.2);
      if (!placed) return false;
      return commitFloorPlacement();
    },

    autoPlaceOnFloor() {
      // Telefon–halı mesafesini portre ekranda 4 köşe görünecek şekilde hesapla.
      camera.updateMatrixWorld(true);
      const safeDist = getPortraitSafeFloorDistance(
        currentDimensions.widthM,
        camera.fov,
        camera.aspect,
        0.78
      );

      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      const flat = new THREE.Vector3(forward.x, 0, forward.z);
      if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
      flat.normalize();

      raycaster.setFromCamera(new THREE.Vector2(0, -0.22), camera);
      const hit = new THREE.Vector3();
      const intersected = raycaster.ray.intersectPlane(floorPlane, hit);
      if (intersected) {
        const dist = Math.hypot(hit.x - camera.position.x, hit.z - camera.position.z);
        if (dist >= 1.2 && dist <= 5.2) {
          const push = Math.max(safeDist, Math.min(4.4, dist));
          const dirX = hit.x - camera.position.x;
          const dirZ = hit.z - camera.position.z;
          const len = Math.hypot(dirX, dirZ) || 1;
          rugGroup.position.set(
            camera.position.x + (dirX / len) * push,
            RUG_FLOOR_Y,
            camera.position.z + (dirZ / len) * push
          );
          return commitFloorPlacement();
        }
      }

      rugGroup.position.set(
        camera.position.x + flat.x * safeDist,
        RUG_FLOOR_Y,
        camera.position.z + flat.z * safeDist
      );
      return commitFloorPlacement();
    },

    setRugPositionFromScreen(clientX: number, clientY: number, screenW: number, screenH: number): boolean {
      if (screenW <= 0 || screenH <= 0) return false;
      const ndcX = (clientX / screenW) * 2 - 1;
      const ndcY = -(clientY / screenH) * 2 + 1;
      return placeRugOnFloor(ndcX, ndcY);
    },

    applyDisplacement(dxM: number, dzM: number) {
      const newX = rugGroup.position.x - dxM;
      const newZ = rugGroup.position.z - dzM;
      if (newZ < -0.3 && newZ > -7.0 && Math.abs(newX) < 4.0) {
        rugGroup.position.x = Number(newX.toFixed(3));
        rugGroup.position.z = Number(newZ.toFixed(3));
      }
    },

    updateDimensions(newWidthCm: number, newLengthCm: number) {
      currentDimensions = calculateRugMeshDimensions(newWidthCm, newLengthCm);

      // Eski geometrileri temizle ve yenilerini oluştur
      rugGeometry.dispose();
      rugGeometry = new THREE.PlaneGeometry(currentDimensions.widthM, currentDimensions.lengthM);
      rugGeometry.rotateX(-Math.PI / 2);
      rugMesh.geometry = rugGeometry;

      shadowGeometry.dispose();
      shadowGeometry = new THREE.PlaneGeometry(currentDimensions.widthM * 1.15, currentDimensions.lengthM * 1.15);
      shadowGeometry.rotateX(-Math.PI / 2);
      shadowMesh.geometry = shadowGeometry;

      const aoDepth = Math.min(0.45, currentDimensions.lengthM * 0.22);
      backAoGeometry.dispose();
      backAoGeometry = new THREE.PlaneGeometry(currentDimensions.widthM, aoDepth);
      backAoGeometry.rotateX(-Math.PI / 2);
      backAoMesh.geometry = backAoGeometry;
      backAoMesh.position.set(0, 0.003, -currentDimensions.lengthM / 2 + aoDepth / 2);

      gizmoGeometry.dispose();
      gizmoGeometry = new THREE.BufferGeometry();
      gizmoGeometry.setAttribute(
        "position",
        new THREE.BufferAttribute(createGizmoCornerVertices(currentDimensions.widthM, currentDimensions.lengthM), 3)
      );
      gizmoMesh.geometry = gizmoGeometry;

      syncGuideGeometry(currentDimensions.widthM, currentDimensions.lengthM);
    },

    updateRugTexture(nextImageUrl: string) {
      if (!nextImageUrl) return;
      const textureLoader = new THREE.TextureLoader();
      textureLoader.setCrossOrigin("anonymous");
      textureLoader.load(
        nextImageUrl,
        (nextTex) => {
          nextTex.colorSpace = THREE.SRGBColorSpace;
          nextTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
          nextTex.wrapS = THREE.ClampToEdgeWrapping;
          nextTex.wrapT = THREE.ClampToEdgeWrapping;
          nextTex.needsUpdate = true;
          const oldMap = rugMaterial.map;
          rugMaterial.map = nextTex;
          rugMaterial.needsUpdate = true;
          if (oldMap && oldMap !== nextTex) {
            oldMap.dispose();
          }
        },
        undefined,
        () => {}
      );
    },

    updateAmbientLighting(r: number, g: number, b: number) {
      const { ambientIntensity, sunIntensity, tintHex } = computeAmbientLightFromRgb(r, g, b);
      ambientLight.intensity = ambientIntensity;
      ambientLight.color.setHex(tintHex);
      sunLight.intensity = sunIntensity;
    },

    setFurnitureEdgeBlend(strength: number) {
      const s = Math.max(0, Math.min(1, strength));
      backAoMaterial.opacity = Number((s * 0.72).toFixed(2));
      backAoMesh.visible = s > 0.02;
    },

    setGizmoVisible(visible: boolean) {
      gizmoMesh.visible = visible;
    },

    setScale(scale: number) {
      const s = Math.max(0.4, Math.min(2.8, scale));
      rugGroup.scale.set(s, 1, s);
    },

    setUserRotation(deg: number) {
      const rad = THREE.MathUtils.degToRad(deg);
      rugGroup.rotation.y = rad;
      guide.rotation.y = rad;
    },

    resize(width: number, height: number) {
      if (width <= 0 || height <= 0) return;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    },

    render() {
      renderer.render(scene, camera);
    },

    dispose() {
      guideFillGeometry.dispose();
      guideFillMaterial.dispose();
      guideOverlayTexture.dispose();
      guideOuterGeometry.dispose();
      guideOuterMaterial.dispose();
      guideInnerGeometry.dispose();
      guideInnerMaterial.dispose();
      anchorDotGeometry.dispose();
      anchorDotMaterial.dispose();
      anchorDotTexture.dispose();
      backAoGeometry.dispose();
      backAoMaterial.dispose();
      backAoTexture.dispose();
      rugGeometry.dispose();
      rugMaterial.dispose();
      shadowGeometry.dispose();
      shadowMaterial.dispose();
      shadowTexture.dispose();
      gizmoGeometry.dispose();
      gizmoMaterial.dispose();
      renderer.dispose();
    },
  };
}
