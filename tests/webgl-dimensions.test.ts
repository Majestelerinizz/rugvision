import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateDimensionScaleRatio,
  computeAmbientLightFromRgb,
  createFloorGridVertices,
  createGizmoCornerVertices,
  calculateRugMeshDimensions,
  getFloorGridCornerPositions,
  getPortraitSafeFloorDistance,
} from "../lib/webgl-floor-scene";
import { sampleRoomAmbientLight } from "../lib/ai-detection";

test("calculateDimensionScaleRatio: iki ölçü arasındaki oransal değişimi doğru hesaplar", () => {
  // 160x230 -> 80x150
  const ratio = calculateDimensionScaleRatio(160, 230, 80, 150);
  assert.equal(ratio.scaleX, 0.5); // 80 / 160 = 0.5
  assert.equal(ratio.scaleZ, Number((150 / 230).toFixed(4)));

  // Büyüme: 160x230 -> 200x300
  const grow = calculateDimensionScaleRatio(160, 230, 200, 300);
  assert.ok(grow.scaleX > 1);
  assert.ok(grow.scaleZ > 1);
});

test("calculateDimensionScaleRatio: sıfır ve geçersiz değerlerde varsayılanları kullanır", () => {
  const fallback = calculateDimensionScaleRatio(0, 0, 160, 230);
  assert.equal(fallback.scaleX, 1);
  assert.equal(fallback.scaleZ, 1);
});

test("createGizmoCornerVertices: 4 köşe L-çizgileri için 48 elemanlı vertex tamponu üretir", () => {
  const vertices = createGizmoCornerVertices(1.6, 2.3, 0.15);

  // 4 köşe * 2 çizgi * 2 nokta * 3 koordinat (x,y,z) = 48 eleman
  assert.equal(vertices.length, 48);

  // Zemin üstü Y koordinatı (~0.007m) pozitif olmalı
  for (let i = 1; i < vertices.length; i += 3) {
    assert.ok(Math.abs(vertices[i] - 0.007) < 1e-4);
  }

  // Köşe sınırları 1.6m genişlik (hw=0.8) ve 2.3m uzunluk (hl=1.15) içinde kalmalı
  for (let i = 0; i < vertices.length; i += 3) {
    assert.ok(Math.abs(vertices[i]) <= 0.81, `X sınırı aşıldı: ${vertices[i]}`);
    assert.ok(Math.abs(vertices[i + 2]) <= 1.16, `Z sınırı aşıldı: ${vertices[i + 2]}`);
  }
});

test("calculateRugMeshDimensions: geçerli metre ebatları döner", () => {
  const dim = calculateRugMeshDimensions(200, 300);
  assert.equal(dim.widthM, 2.0);
  assert.equal(dim.lengthM, 3.0);
});

test("createFloorGridVertices: dış çerçeve ve iç 3x3 ızgara vertex'leri üretir", () => {
  const grid = createFloorGridVertices(2.0, 2.9, 3);
  // Kapalı 4 kenar = 5 nokta * 3 = 15 float
  assert.equal(grid.outer.length, 15);
  // 2 dikey + 2 yatay iç çizgi = 4 segment * 2 nokta * 3 = 24 float
  assert.equal(grid.inner.length, 24);
});

test("getFloorGridCornerPositions: 4 köşe turuncu çapa noktasını doğru konumlandırır", () => {
  const corners = getFloorGridCornerPositions(2.0, 2.9, 0.006);
  assert.equal(corners.length, 4);
  assert.deepEqual(corners[0], { x: -1, y: 0.006, z: -1.45 });
  assert.deepEqual(corners[2], { x: 1, y: 0.006, z: 1.45 });
});

test("computeAmbientLightFromRgb: karanlık ve aydınlık odalar için dengeli ışık üretir", () => {
  const dark = computeAmbientLightFromRgb(30, 28, 25);
  const bright = computeAmbientLightFromRgb(235, 224, 210);
  assert.ok(dark.ambientIntensity < bright.ambientIntensity);
  assert.ok(dark.sunIntensity < bright.sunIntensity);
  assert.ok(bright.ambientIntensity <= 1.05);
  assert.ok(dark.ambientIntensity >= 0.58);
});

test("sampleRoomAmbientLight: RGB dizisinden ortalama oda ışığını çıkarır", () => {
  const w = 10;
  const h = 10;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    pixels[i] = 220;
    pixels[i + 1] = 200;
    pixels[i + 2] = 180;
    pixels[i + 3] = 255;
  }
  const amb = sampleRoomAmbientLight(pixels, w, h);
  assert.equal(amb.r, 220);
  assert.equal(amb.g, 200);
  assert.equal(amb.b, 180);
  assert.ok(amb.luma > 195 && amb.luma < 210);
});

test("getPortraitSafeFloorDistance: dikey telefonda 4 köşe kadraja sığacak mesafeyi döner", () => {
  const smallDist = getPortraitSafeFloorDistance(1.2, 46, 0.46);
  const largeDist = getPortraitSafeFloorDistance(2.0, 46, 0.46);
  assert.ok(smallDist >= 2.2 && smallDist < largeDist);
  assert.ok(largeDist <= 4.6);
});
