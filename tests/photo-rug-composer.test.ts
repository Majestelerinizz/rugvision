import test from "node:test";
import assert from "node:assert/strict";
import {
  computeUnitSquareHomography,
  DEFAULT_FLOOR_QUAD,
  projectPoint,
  scaleQuadForRugSize,
  validateAndNormalizeFloorQuad,
} from "../lib/photo-rug-composer";

test("validateAndNormalizeFloorQuad: geçerli quad'ı korur ve normalize eder", () => {
  const q = validateAndNormalizeFloorQuad({
    tl: { x: 0.2, y: 0.42 },
    tr: { x: 0.8, y: 0.42 },
    br: { x: 0.94, y: 0.9 },
    bl: { x: 0.06, y: 0.9 },
  });
  assert.equal(q.tl.x, 0.2);
  assert.equal(q.br.y, 0.9);
});

test("validateAndNormalizeFloorQuad: 0..1000 Gemini Vision ölçeğini 0..1'e çevirir", () => {
  const q = validateAndNormalizeFloorQuad({
    tl: { x: 180, y: 420 },
    tr: { x: 820, y: 420 },
    br: { x: 950, y: 910 },
    bl: { x: 50, y: 910 },
  });
  assert.equal(q.tl.x, 0.18);
  assert.equal(q.tl.y, 0.42);
  assert.equal(q.br.x, 0.95);
  assert.equal(q.br.y, 0.91);
});

test("validateAndNormalizeFloorQuad: bozuk veya çok küçük quad'da varsayılana döner", () => {
  const broken = validateAndNormalizeFloorQuad({
    tl: { x: 0.8, y: 0.5 },
    tr: { x: 0.2, y: 0.5 },
    br: { x: 0.2, y: 0.52 },
    bl: { x: 0.8, y: 0.52 },
  });
  assert.deepEqual(broken, DEFAULT_FLOOR_QUAD);
});

test("scaleQuadForRugSize: daha büyük halıda genişlik ve derinliği artırır", () => {
  const bigger = scaleQuadForRugSize(DEFAULT_FLOOR_QUAD, 160, 230, 240, 340);
  const baseTopW = DEFAULT_FLOOR_QUAD.tr.x - DEFAULT_FLOOR_QUAD.tl.x;
  const biggerTopW = bigger.tr.x - bigger.tl.x;
  assert.ok(biggerTopW > baseTopW);
});

test("computeUnitSquareHomography & projectPoint: 4 köşeyi birebir hedefe eşler", () => {
  const tl = { x: 180, y: 420 };
  const tr = { x: 780, y: 420 };
  const br = { x: 940, y: 920 };
  const bl = { x: 40, y: 920 };
  const H = computeUnitSquareHomography(tl, tr, br, bl);

  const p00 = projectPoint(H, 0, 0);
  const p10 = projectPoint(H, 1, 0);
  const p11 = projectPoint(H, 1, 1);
  const p01 = projectPoint(H, 0, 1);

  assert.ok(Math.abs(p00.x - tl.x) < 0.01 && Math.abs(p00.y - tl.y) < 0.01);
  assert.ok(Math.abs(p10.x - tr.x) < 0.01 && Math.abs(p10.y - tr.y) < 0.01);
  assert.ok(Math.abs(p11.x - br.x) < 0.01 && Math.abs(p11.y - br.y) < 0.01);
  assert.ok(Math.abs(p01.x - bl.x) < 0.01 && Math.abs(p01.y - bl.y) < 0.01);
});
