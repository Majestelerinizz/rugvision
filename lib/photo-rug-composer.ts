/**
 * Gerçek Projektif Homografi + 12×12 Mesh Alt Bölme + Oda Işığı & Temas Gölgesi
 *
 * Oda fotoğrafı üzerine halıyı 2-üçgen kırılması olmadan, kenarları cetvel gibi düz
 * perspektifle, %100 opak dokuda, alt temas gölgesi ve koltuk-altı arka kenar AO
 * gölgesiyle oturtur.
 */

export type NormPoint = { x: number; y: number };

export type NormQuad = {
  tl: NormPoint;
  tr: NormPoint;
  br: NormPoint;
  bl: NormPoint;
};

export type RoomLightingHints = {
  brightness: number; // 0.65 .. 1.18
  warmth: "cool" | "neutral" | "warm";
  lightDirection: "left" | "right" | "top" | "even";
  backEdgeShadow: number; // 0 .. 1
};

export const DEFAULT_FLOOR_QUAD: NormQuad = {
  tl: { x: 0.2, y: 0.48 },
  tr: { x: 0.8, y: 0.48 },
  br: { x: 0.94, y: 0.88 },
  bl: { x: 0.06, y: 0.88 },
};

export const DEFAULT_LIGHTING: RoomLightingHints = {
  brightness: 0.94,
  warmth: "neutral",
  lightDirection: "top",
  backEdgeShadow: 0.55,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Vision modelinden gelen normalize (0..1) 4 köşeyi doğrular ve güvenli zemin trapezine oturtur.
 */
export function validateAndNormalizeFloorQuad(
  raw: Partial<NormQuad> | null | undefined
): NormQuad {
  if (!raw || !raw.tl || !raw.tr || !raw.br || !raw.bl) {
    return { ...DEFAULT_FLOOR_QUAD };
  }

  const pts = [raw.tl, raw.tr, raw.br, raw.bl];
  for (const p of pts) {
    if (
      typeof p.x !== "number" ||
      typeof p.y !== "number" ||
      !Number.isFinite(p.x) ||
      !Number.isFinite(p.y)
    ) {
      return { ...DEFAULT_FLOOR_QUAD };
    }
  }

  // Gemini Vision bazen 0..1000 veya 0..100 ölçeğinde koordinat döner; otomatik 0..1'e çevir
  const maxVal = Math.max(...pts.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]));
  const divisor = maxVal > 100 ? 1000 : maxVal > 1.5 ? 100 : 1;

  const norm = (p: NormPoint) => ({ x: p.x / divisor, y: p.y / divisor });
  const ntl = norm(raw.tl);
  const ntr = norm(raw.tr);
  const nbr = norm(raw.br);
  const nbl = norm(raw.bl);

  const tl = { x: clamp(ntl.x, 0.02, 0.94), y: clamp(ntl.y, 0.2, 0.78) };
  const tr = { x: clamp(ntr.x, 0.06, 0.98), y: clamp(ntr.y, 0.2, 0.78) };
  const br = { x: clamp(nbr.x, 0.06, 0.99), y: clamp(nbr.y, 0.35, 0.98) };
  const bl = { x: clamp(nbl.x, 0.01, 0.94), y: clamp(nbl.y, 0.35, 0.98) };

  // Sol-sağ ve üst-alt sırası bozuksa veya çok dar/ince şerit ise güvenli varsayılana dön
  const topWidth = tr.x - tl.x;
  const bottomWidth = br.x - bl.x;
  const leftHeight = bl.y - tl.y;
  const rightHeight = br.y - tr.y;

  if (
    topWidth < 0.16 ||
    bottomWidth < 0.2 ||
    leftHeight < 0.14 ||
    rightHeight < 0.14
  ) {
    return { ...DEFAULT_FLOOR_QUAD };
  }

  return {
    tl: { x: Number(tl.x.toFixed(4)), y: Number(tl.y.toFixed(4)) },
    tr: { x: Number(tr.x.toFixed(4)), y: Number(tr.y.toFixed(4)) },
    br: { x: Number(br.x.toFixed(4)), y: Number(br.y.toFixed(4)) },
    bl: { x: Number(bl.x.toFixed(4)), y: Number(bl.y.toFixed(4)) },
  };
}

/**
 * Seçilen yeni halı ölçüsüne göre zemin quad'ını merkezi etrafında oransal ölçekler.
 */
export function scaleQuadForRugSize(
  baseQuad: NormQuad,
  baseWidthCm: number,
  baseLengthCm: number,
  nextWidthCm: number,
  nextLengthCm: number
): NormQuad {
  const bw = baseWidthCm > 0 ? baseWidthCm : 160;
  const bl = baseLengthCm > 0 ? baseLengthCm : 230;
  const nw = nextWidthCm > 0 ? nextWidthCm : bw;
  const nl = nextLengthCm > 0 ? nextLengthCm : bl;

  // Görselde aşırı taşmayı önlemek için yumuşak oran aralığı [0.68 .. 1.32]
  const sx = clamp(nw / bw, 0.68, 1.32);
  const sy = clamp(nl / bl, 0.68, 1.32);

  // Üst kenarı (koltuk önü) referans alarak aşağı/yana doğru genişlet
  const topCenterX = (baseQuad.tl.x + baseQuad.tr.x) / 2;
  const topCenterY = (baseQuad.tl.y + baseQuad.tr.y) / 2;
  const botCenterX = (baseQuad.bl.x + baseQuad.br.x) / 2;

  const halfTopW = ((baseQuad.tr.x - baseQuad.tl.x) / 2) * sx;
  const halfBotW = ((baseQuad.br.x - baseQuad.bl.x) / 2) * sx;
  const leftDy = (baseQuad.bl.y - baseQuad.tl.y) * sy;
  const rightDy = (baseQuad.br.y - baseQuad.tr.y) * sy;

  return {
    tl: {
      x: clamp(topCenterX - halfTopW, 0.01, 0.95),
      y: clamp(baseQuad.tl.y, 0.15, 0.9),
    },
    tr: {
      x: clamp(topCenterX + halfTopW, 0.05, 0.99),
      y: clamp(baseQuad.tr.y, 0.15, 0.9),
    },
    br: {
      x: clamp(botCenterX + halfBotW, 0.05, 0.99),
      y: clamp(topCenterY + rightDy, 0.25, 0.99),
    },
    bl: {
      x: clamp(botCenterX - halfBotW, 0.01, 0.95),
      y: clamp(topCenterY + leftDy, 0.25, 0.99),
    },
  };
}

/**
 * Birim kareyi (0,0)-(1,0)-(1,1)-(0,1) hedef dörtgene eşleyen 3×3 projektif homografi matrisi.
 * Satır öncelikli 9 eleman: [h0..h8], h8 = 1.
 */
export function computeUnitSquareHomography(
  tl: NormPoint,
  tr: NormPoint,
  br: NormPoint,
  bl: NormPoint
): [number, number, number, number, number, number, number, number, number] {
  const dx1 = tr.x - br.x;
  const dx2 = bl.x - br.x;
  const dx3 = tl.x - tr.x + br.x - bl.x;

  const dy1 = tr.y - br.y;
  const dy2 = bl.y - br.y;
  const dy3 = tl.y - tr.y + br.y - bl.y;

  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-9) {
    // Paralelkenar / affine fallback
    return [
      tr.x - tl.x,
      bl.x - tl.x,
      tl.x,
      tr.y - tl.y,
      bl.y - tl.y,
      tl.y,
      0,
      0,
      1,
    ];
  }

  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;

  const a = tr.x - tl.x + g * tr.x;
  const b = bl.x - tl.x + h * bl.x;
  const c = tl.x;
  const d = tr.y - tl.y + g * tr.y;
  const e = bl.y - tl.y + h * bl.y;
  const f = tl.y;

  return [a, b, c, d, e, f, g, h, 1];
}

/** Homografi ile birim kare koordinatını (u, v) hedef koordinata dönüştürür. */
export function projectPoint(
  H: readonly number[],
  u: number,
  v: number
): NormPoint {
  const w = H[6] * u + H[7] * v + H[8];
  const invW = Math.abs(w) > 1e-9 ? 1 / w : 1;
  return {
    x: (H[0] * u + H[1] * v + H[2]) * invW,
    y: (H[3] * u + H[4] * v + H[5]) * invW,
  };
}

/**
 * Tek bir mikro-üçgeni dokudan hedefe affine dönüşümle çizer (+0.45px taşma ile dikişsiz).
 */
function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement,
  d0: NormPoint,
  d1: NormPoint,
  d2: NormPoint,
  s0: NormPoint,
  s1: NormPoint,
  s2: NormPoint
) {
  // Mikro dikiş boşluğunu kapatmak için üçgeni merkezinden 0.45px dışa genişlet
  const cx = (d0.x + d1.x + d2.x) / 3;
  const cy = (d0.y + d1.y + d2.y) / 3;
  const expand = (p: NormPoint): NormPoint => {
    const vx = p.x - cx;
    const vy = p.y - cy;
    const len = Math.hypot(vx, vy) || 1;
    return { x: p.x + (vx / len) * 0.45, y: p.y + (vy / len) * 0.45 };
  };
  const e0 = expand(d0);
  const e1 = expand(d1);
  const e2 = expand(d2);

  const sx1 = s1.x - s0.x;
  const sy1 = s1.y - s0.y;
  const sx2 = s2.x - s0.x;
  const sy2 = s2.y - s0.y;
  const det = sx1 * sy2 - sx2 * sy1;
  if (Math.abs(det) < 1e-8) return;

  const dx1 = d1.x - d0.x;
  const dy1 = d1.y - d0.y;
  const dx2 = d2.x - d0.x;
  const dy2 = d2.y - d0.y;

  const a = (dx1 * sy2 - dx2 * sy1) / det;
  const b = (dx2 * sx1 - dx1 * sx2) / det;
  const c = d0.x - a * s0.x - b * s0.y;
  const d = (dy1 * sy2 - dy2 * sy1) / det;
  const e = (dy2 * sx1 - dy1 * sx2) / det;
  const f = d0.y - d * s0.x - e * s0.y;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(e0.x, e0.y);
  ctx.lineTo(e1.x, e1.y);
  ctx.lineTo(e2.x, e2.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, d, b, e, c, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/**
 * Oda fotoğrafı üzerine halıyı 12×12 gerçek projektif mesh, zemin temas gölgesi,
 * oda ışığı uyumu ve koltuk-altı arka kenar AO gölgesiyle çizer.
 */
export function composeRugOnRoomCanvas(
  canvas: HTMLCanvasElement,
  roomImg: HTMLImageElement,
  rugImg: HTMLImageElement,
  quad: NormQuad,
  lighting: RoomLightingHints = DEFAULT_LIGHTING,
  subdivisions = 12
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);
  ctx.drawImage(roomImg, 0, 0, cw, ch);

  const tl = { x: quad.tl.x * cw, y: quad.tl.y * ch };
  const tr = { x: quad.tr.x * cw, y: quad.tr.y * ch };
  const br = { x: quad.br.x * cw, y: quad.br.y * ch };
  const bl = { x: quad.bl.x * cw, y: quad.bl.y * ch };

  // 1) Zemin alt temas gölgesi (halının parkeye doğal oturması için)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.shadowColor = "rgba(15, 10, 6, 0.45)";
  ctx.shadowBlur = Math.max(8, cw * 0.018);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(2, ch * 0.005);
  ctx.fillStyle = "rgba(25, 18, 12, 0.35)";
  ctx.fill();
  ctx.restore();

  // 2) Gerçek projektif 12×12 subdivided mesh ile %100 opak halı çizimi
  const H = computeUnitSquareHomography(tl, tr, br, bl);
  const sw = rugImg.naturalWidth || rugImg.width;
  const sh = rugImg.naturalHeight || rugImg.height;
  const n = Math.max(4, Math.min(20, subdivisions));

  const gridDst: NormPoint[][] = [];
  for (let row = 0; row <= n; row++) {
    const v = row / n;
    const rowPts: NormPoint[] = [];
    for (let col = 0; col <= n; col++) {
      const u = col / n;
      rowPts.push(projectPoint(H, u, v));
    }
    gridDst.push(rowPts);
  }

  for (let row = 0; row < n; row++) {
    const v0 = (row / n) * sh;
    const v1 = ((row + 1) / n) * sh;
    for (let col = 0; col < n; col++) {
      const u0 = (col / n) * sw;
      const u1 = ((col + 1) / n) * sw;

      const p00 = gridDst[row][col];
      const p10 = gridDst[row][col + 1];
      const p11 = gridDst[row + 1][col + 1];
      const p01 = gridDst[row + 1][col];

      drawTexturedTriangle(
        ctx,
        rugImg,
        p00,
        p10,
        p11,
        { x: u0, y: v0 },
        { x: u1, y: v0 },
        { x: u1, y: v1 }
      );
      drawTexturedTriangle(
        ctx,
        rugImg,
        p00,
        p11,
        p01,
        { x: u0, y: v0 },
        { x: u1, y: v1 },
        { x: u0, y: v1 }
      );
    }
  }

  // 3) Halı sınırına kırpılmış oda ışığı, renk sıcaklığı ve koltuk-altı temas gölgesi (AO)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.clip();

  // 3a) Ortam parlaklığı ve renk sıcaklığı tonlaması
  const b = clamp(lighting.brightness, 0.65, 1.18);
  if (b < 0.98) {
    ctx.fillStyle = `rgba(18, 15, 12, ${(1 - b) * 0.62})`;
    ctx.fillRect(0, 0, cw, ch);
  } else if (b > 1.03) {
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = `rgba(255, 250, 242, ${(b - 1) * 0.45})`;
    ctx.fillRect(0, 0, cw, ch);
    ctx.globalCompositeOperation = "source-over";
  }

  if (lighting.warmth === "warm") {
    ctx.fillStyle = "rgba(255, 210, 155, 0.08)";
    ctx.fillRect(0, 0, cw, ch);
  } else if (lighting.warmth === "cool") {
    ctx.fillStyle = "rgba(185, 212, 245, 0.08)";
    ctx.fillRect(0, 0, cw, ch);
  }

  // 3b) Pencere / oda ışık yönü yumuşak gradyanı
  const topMidX = (tl.x + tr.x) / 2;
  const topMidY = (tl.y + tr.y) / 2;
  const botMidX = (bl.x + br.x) / 2;
  const botMidY = (bl.y + br.y) / 2;

  if (lighting.lightDirection === "left" || lighting.lightDirection === "right") {
    const leftX = Math.min(tl.x, bl.x);
    const rightX = Math.max(tr.x, br.x);
    const g = ctx.createLinearGradient(
      lighting.lightDirection === "left" ? leftX : rightX,
      topMidY,
      lighting.lightDirection === "left" ? rightX : leftX,
      botMidY
    );
    g.addColorStop(0, "rgba(255, 252, 244, 0.08)");
    g.addColorStop(0.55, "rgba(0, 0, 0, 0)");
    g.addColorStop(1, "rgba(15, 12, 8, 0.16)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, cw, ch);
  }

  // 3c) Arka kenar (koltuk/yatak önü) temas AO gölgesi
  const ao = clamp(lighting.backEdgeShadow, 0, 1);
  if (ao > 0.02) {
    const aoEndX = topMidX + (botMidX - topMidX) * 0.24;
    const aoEndY = topMidY + (botMidY - topMidY) * 0.24;
    const aoGrad = ctx.createLinearGradient(topMidX, topMidY, aoEndX, aoEndY);
    aoGrad.addColorStop(0, `rgba(12, 9, 6, ${(ao * 0.56).toFixed(2)})`);
    aoGrad.addColorStop(0.38, `rgba(12, 9, 6, ${(ao * 0.22).toFixed(2)})`);
    aoGrad.addColorStop(1, "rgba(12, 9, 6, 0)");
    ctx.fillStyle = aoGrad;
    ctx.fillRect(0, 0, cw, ch);
  }

  // 3d) İnce dokuma kenar derinliği (kâğıt gibi keskin kenarı yumuşatır)
  ctx.strokeStyle = "rgba(20, 14, 10, 0.28)";
  ctx.lineWidth = Math.max(1.5, cw * 0.0025);
  ctx.stroke();

  ctx.restore();
}
