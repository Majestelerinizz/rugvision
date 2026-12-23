"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type RugSize } from "@/lib/rug-scale";
import { type LiveRugSwatch } from "@/components/LiveCameraRugOverlay";
import {
  composeRugOnRoomCanvas,
  DEFAULT_FLOOR_QUAD,
  DEFAULT_LIGHTING,
  scaleQuadForRugSize,
  type NormQuad,
  type RoomLightingHints,
} from "@/lib/photo-rug-composer";

const AI_SIZE_OPTIONS: RugSize[] = [
  { label: "100×200", widthCm: 100, lengthCm: 200 },
  { label: "100×300", widthCm: 100, lengthCm: 300 },
  { label: "160×230", widthCm: 160, lengthCm: 230 },
  { label: "200×290", widthCm: 200, lengthCm: 290 },
  { label: "240×340", widthCm: 240, lengthCm: 340 },
];

const CLEAN_SKU_SET = new Set([
  "RV-LUNA-001",
  "RV-TERRA-002",
  "RV-ARYA-003",
  "RV-NOVA-004",
  "RV-MIRA-005",
  "RV-SAFIR-006",
  "RV-ELARA-007",
  "RV-VERONA-008",
  "RV-LIVA-009",
  "RV-NARIN-010",
  "RV-DAMA-012",
  "RV-ANTRASIT-014",
]);

const BONUS_STUDIO_RUGS: LiveRugSwatch[] = [
  {
    id: "studio-dama-012",
    name: "Kahve & Siyah Dama Sisal Halı",
    sku: "RV-DAMA-012",
    price: "3299",
    widthCm: 160,
    lengthCm: 230,
    imageUrl: "/rug-textures/RV-DAMA-012.png",
  },
  {
    id: "studio-antrasit-014",
    name: "Antrasit Balıksırtı Salon Halısı",
    sku: "RV-ANTRASIT-014",
    price: "3899",
    widthCm: 200,
    lengthCm: 290,
    imageUrl: "/rug-textures/RV-ANTRASIT-014.png",
  },
];

function resolveCleanRugUrl(sku: string, fallbackUrl: string): string {
  const upper = (sku || "").toUpperCase();
  if (upper && CLEAN_SKU_SET.has(upper)) {
    return `/rug-textures/${upper}.png`;
  }
  return fallbackUrl;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Görsel yüklenemedi."));
    img.src = src;
  });
}

async function compressImageToDataUrl(file: File, maxDim = 1280): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas oluşturulamadı.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.88);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

type Props = {
  rugId?: string;
  rugSku?: string;
  rugImageUrl: string;
  rugName: string;
  rugPrice?: string;
  siblingRugs?: LiveRugSwatch[];
  widthCm: number;
  lengthCm: number;
  buttonColor?: string;
  onShared?: () => void;
  onDownloaded?: () => void;
};

type CornerKey = "tl" | "tr" | "br" | "bl";

export default function AiRoomVisualizer({
  rugId = "",
  rugSku = "",
  rugImageUrl,
  rugName,
  rugPrice = "",
  siblingRugs = [],
  widthCm,
  lengthCm,
  buttonColor = "#D9603B",
  onShared,
  onDownloaded,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const compareRef = useRef<HTMLDivElement>(null);
  const draggingSliderRef = useRef(false);
  const draggingCornerRef = useRef<CornerKey | null>(null);
  const roomImgRef = useRef<HTMLImageElement | null>(null);
  const rugImgRef = useRef<HTMLImageElement | null>(null);

  const [activeRug, setActiveRug] = useState<{
    id: string;
    sku: string;
    name: string;
    price: string;
    imageUrl: string;
  }>({
    id: rugId,
    sku: rugSku,
    name: rugName,
    price: rugPrice,
    imageUrl: resolveCleanRugUrl(rugSku, rugImageUrl),
  });

  const [selectedSize, setSelectedSize] = useState<RugSize>({
    label: `${widthCm}×${lengthCm}`,
    widthCm,
    lengthCm,
  });
  const [baseSize, setBaseSize] = useState<{ widthCm: number; lengthCm: number }>({
    widthCm,
    lengthCm,
  });

  const [kvkkAccepted, setKvkkAccepted] = useState(true);
  const [roomDataUrl, setRoomDataUrl] = useState<string | null>(null);
  const [roomAspect, setRoomAspect] = useState<number>(3 / 4);
  const [resultDataUrl, setResultDataUrl] = useState<string | null>(null);
  const [baseQuad, setBaseQuad] = useState<NormQuad | null>(null);
  const [quad, setQuad] = useState<NormQuad | null>(null);
  const [lighting, setLighting] = useState<RoomLightingHints>(DEFAULT_LIGHTING);
  const [activeEngineLabel, setActiveEngineLabel] = useState<string>("");
  const [editingCorners, setEditingCorners] = useState(false);

  const [sliderPct, setSliderPct] = useState(50);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  const accent = buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B";

  const sizeOptions: RugSize[] = AI_SIZE_OPTIONS.some(
    (s) => s.widthCm === widthCm && s.lengthCm === lengthCm
  )
    ? AI_SIZE_OPTIONS
    : [{ label: `${widthCm}×${lengthCm}`, widthCm, lengthCm }, ...AI_SIZE_OPTIONS];

  // Mağaza halıları + yeni stüdyo halıları (tekrarsız)
  const allSwatches: LiveRugSwatch[] = [
    ...siblingRugs,
    ...BONUS_STUDIO_RUGS.filter(
      (b) => !siblingRugs.some((s) => s.sku.toUpperCase() === b.sku.toUpperCase())
    ),
  ];

  /** Verilen quad + ışık + aktif halı ile PNG dataURL üret */
  const renderComposite = useCallback(
    async (
      nextQuad: NormQuad,
      nextLighting: RoomLightingHints,
      nextRugUrl?: string
    ) => {
      const roomImg = roomImgRef.current;
      if (!roomImg) return;

      const targetRugUrl = nextRugUrl || activeRug.imageUrl;
      let rugImg = rugImgRef.current;
      if (!rugImg || rugImg.dataset.srcKey !== targetRugUrl) {
        rugImg = await loadHtmlImage(targetRugUrl);
        rugImg.dataset.srcKey = targetRugUrl;
        rugImgRef.current = rugImg;
      }

      const canvas = document.createElement("canvas");
      canvas.width = roomImg.naturalWidth || 960;
      canvas.height = roomImg.naturalHeight || 1280;
      composeRugOnRoomCanvas(canvas, roomImg, rugImg, nextQuad, nextLighting, 12);
      setResultDataUrl(canvas.toDataURL("image/jpeg", 0.92));
    },
    [activeRug.imageUrl]
  );

  // Quad veya ışık değiştikçe (ör. köşe sürüklerken veya gölge değişince) anında yeniden çiz
  useEffect(() => {
    if (!quad || !roomImgRef.current) return;
    let cancelled = false;
    void renderComposite(quad, lighting).catch(() => {
      if (!cancelled) setErrorMsg("Halı dokusu çizilirken bir sorun oluştu.");
    });
    return () => {
      cancelled = true;
    };
  }, [quad, lighting, renderComposite]);

  const runVisionPlacement = useCallback(
    async (
      targetRoomDataUrl: string,
      targetSize: RugSize,
      targetRug: { name: string; imageUrl: string }
    ) => {
      setLoading(true);
      setErrorMsg(null);
      setEditingCorners(false);

      try {
        const res = await fetch("/api/v1/ai/visualize-rug", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomImageDataUrl: targetRoomDataUrl,
            rugImageUrl: targetRug.imageUrl,
            rugName: targetRug.name,
            widthCm: targetSize.widthCm,
            lengthCm: targetSize.lengthCm,
            kvkkAccepted: true,
          }),
        });

        const json = (await res.json()) as {
          data?: {
            ok?: boolean;
            mode?: "generative-ai" | "vision-perspective";
            model?: string;
            resultDataUrl?: string;
            quad?: NormQuad;
            lighting?: RoomLightingHints;
          };
          error?: { message?: string };
        };

        if (!res.ok || !json.data?.ok) {
          throw new Error(json.error?.message || "Zemin analizi tamamlanamadı.");
        }

        if (json.data.mode === "generative-ai" && json.data.resultDataUrl) {
          setResultDataUrl(json.data.resultDataUrl);
          setQuad(null);
          setBaseQuad(null);
          setActiveEngineLabel(`AI Görsel (${json.data.model || "Gemini"})`);
          setSliderPct(50);
          return;
        }

        const nextQuad = json.data.quad || DEFAULT_FLOOR_QUAD;
        const nextLighting = json.data.lighting || DEFAULT_LIGHTING;
        setBaseQuad(nextQuad);
        setBaseSize({ widthCm: targetSize.widthCm, lengthCm: targetSize.lengthCm });
        setLighting(nextLighting);
        setQuad(nextQuad);
        setSliderPct(50);
        setActiveEngineLabel(
          json.data.model && json.data.model !== "local-perspective"
            ? `Gemini Vision (${json.data.model}) · Ücretsiz`
            : "Akıllı Perspektif"
        );
      } catch (err) {
        // Sunucu/ağ hatası olsa bile yerel varsayılan perspektifle hemen çiz
        setBaseQuad(DEFAULT_FLOOR_QUAD);
        setBaseSize({ widthCm: targetSize.widthCm, lengthCm: targetSize.lengthCm });
        setLighting(DEFAULT_LIGHTING);
        setQuad(DEFAULT_FLOOR_QUAD);
        setSliderPct(50);
        setActiveEngineLabel("Akıllı Perspektif");
        setErrorMsg(
          err instanceof Error
            ? `${err.message} — Standart zemin açısıyla yerleştirildi, köşelerden ince ayar yapabilirsin.`
            : "Standart zemin açısıyla yerleştirildi."
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (!kvkkAccepted) {
      setErrorMsg("Lütfen önce KVKK onay kutusunu işaretleyin.");
      return;
    }
    setErrorMsg(null);
    setResultDataUrl(null);
    setQuad(null);
    setBaseQuad(null);

    try {
      const compressed = await compressImageToDataUrl(file);
      const roomImg = await loadHtmlImage(compressed);
      roomImgRef.current = roomImg;
      setRoomAspect(
        roomImg.naturalWidth && roomImg.naturalHeight
          ? roomImg.naturalWidth / roomImg.naturalHeight
          : 3 / 4
      );
      setRoomDataUrl(compressed);

      // Fotoğraf yüklenir yüklenmez ücretsiz Gemini Vision ile otomatik yerleştir!
      await runVisionPlacement(compressed, selectedSize, activeRug);
    } catch {
      setErrorMsg("Fotoğraf yüklenemedi. Lütfen JPG veya PNG bir görsel seçin.");
    }
  };

  const handleSizeClick = (size: RugSize) => {
    setSelectedSize(size);
    if (baseQuad) {
      const scaled = scaleQuadForRugSize(
        baseQuad,
        baseSize.widthCm,
        baseSize.lengthCm,
        size.widthCm,
        size.lengthCm
      );
      setQuad(scaled);
    }
  };

  const handleSwatchClick = (swatch: LiveRugSwatch) => {
    const cleanUrl = resolveCleanRugUrl(swatch.sku, swatch.imageUrl);
    const nextRug = {
      id: swatch.id,
      sku: swatch.sku,
      name: swatch.name,
      price: swatch.price,
      imageUrl: cleanUrl,
    };
    setActiveRug(nextRug);
    if (quad && roomImgRef.current) {
      void renderComposite(quad, lighting, cleanUrl);
    }
  };

  const handleCycleShadow = () => {
    setLighting((prev) => ({
      ...prev,
      backEdgeShadow:
        prev.backEdgeShadow >= 0.8 ? 0.0 : prev.backEdgeShadow >= 0.45 ? 0.92 : 0.58,
    }));
  };

  const updateSliderFromClientX = (clientX: number) => {
    if (!compareRef.current) return;
    const rect = compareRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSliderPct(pct);
  };

  const updateCornerFromClient = (corner: CornerKey, clientX: number, clientY: number) => {
    if (!compareRef.current) return;
    const rect = compareRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0.01, Math.min(0.99, (clientX - rect.left) / rect.width));
    const ny = Math.max(0.05, Math.min(0.99, (clientY - rect.top) / rect.height));
    setQuad((prev) => {
      if (!prev) return prev;
      const next = { ...prev, [corner]: { x: nx, y: ny } };
      setBaseQuad(next);
      setBaseSize({ widthCm: selectedSize.widthCm, lengthCm: selectedSize.lengthCm });
      return next;
    });
  };

  const handleSaveResult = () => {
    const href = resultDataUrl || roomDataUrl;
    if (!href) return;
    const a = document.createElement("a");
    a.href = href;
    a.download = `${activeRug.name.replace(/\s+/g, "-")}-${selectedSize.widthCm}x${selectedSize.lengthCm}.jpg`;
    a.click();
    onDownloaded?.();
  };

  const handleShareResult = async () => {
    if (!resultDataUrl) return;
    try {
      const blob = await (await fetch(resultDataUrl)).blob();
      const file = new File([blob], `${activeRug.name.replace(/\s+/g, "-")}-Odanda.jpg`, {
        type: blob.type || "image/jpeg",
      });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: `${activeRug.name} — Odanda Gör`,
          text: `${selectedSize.widthCm}×${selectedSize.lengthCm} cm odamda nasıl durdu?`,
          files: [file],
        });
        onShared?.();
        return;
      }
      handleSaveResult();
    } catch {
      // Kullanıcı iptal etti
    }
  };

  return (
    <div className="rounded-3xl border border-[#e7dfd3] dark:border-zinc-800 bg-[#faf7f2] dark:bg-zinc-950 p-4 shadow-sm flex flex-col gap-3.5">
      {/* Üst Başlık */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: accent }}>
            ODANDA GÖR · AI ÖNCESİ / SONRASI
          </p>
          <h3 className="text-base font-bold text-[#1c1916] dark:text-white truncate">
            {activeRug.name}
            {activeRug.price ? (
              <span className="ml-2 text-sm font-extrabold" style={{ color: accent }}>
                ₺
                {new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 }).format(
                  Number(activeRug.price) || 0
                )}
              </span>
            ) : null}
          </h3>
        </div>
        {activeEngineLabel && (
          <span className="flex-shrink-0 rounded-full bg-[#efe9df] dark:bg-zinc-800 px-2.5 py-1 text-[10px] font-semibold text-[#5a5147] dark:text-zinc-300">
            ✓ {activeEngineLabel}
          </span>
        )}
      </div>

      {/* Gizli dosya & kamera seçicileri */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleFileChange(e.target.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFileChange(e.target.files?.[0]);
          e.currentTarget.value = "";
        }}
      />

      {/* Önizleme / Öncesi-Sonrası Kaydırma & 4 Köşe İnce Ayar Alanı */}
      <div
        ref={compareRef}
        className={[
          "relative w-full overflow-hidden rounded-2xl border border-[#e7dfd3] dark:border-zinc-800 bg-[#efe9df] dark:bg-zinc-900 select-none touch-none",
          fullscreen
            ? "fixed inset-3 z-[12000] rounded-3xl shadow-2xl border-white/20"
            : "mx-auto max-h-[540px]",
        ].join(" ")}
        style={fullscreen ? undefined : { aspectRatio: `${roomAspect}` }}
        onPointerMove={(e) => {
          if (draggingCornerRef.current) {
            updateCornerFromClient(draggingCornerRef.current, e.clientX, e.clientY);
          } else if (draggingSliderRef.current) {
            updateSliderFromClientX(e.clientX);
          }
        }}
        onPointerUp={() => {
          draggingSliderRef.current = false;
          draggingCornerRef.current = null;
        }}
        onPointerCancel={() => {
          draggingSliderRef.current = false;
          draggingCornerRef.current = null;
        }}
      >
        {!roomDataUrl ? (
          <div className="flex h-full min-h-[300px] w-full flex-col items-center justify-center gap-3.5 p-6 text-center">
            <span
              className="flex h-14 w-14 items-center justify-center rounded-full text-2xl text-white shadow-lg"
              style={{ backgroundColor: accent }}
            >
              📷
            </span>
            <div>
              <p className="text-sm font-bold text-[#1c1916] dark:text-white">
                Odanın fotoğrafını yükle veya çek
              </p>
              <p className="mt-1 text-xs text-[#6b6258] dark:text-zinc-400 max-w-xs leading-relaxed">
                Gemini Vision odanın zemin açısını, koltuk önünü ve ışığını otomatik algılar;
                halıyı gerçek perspektifle yerleştirir.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="rounded-full px-4 py-2.5 text-xs font-bold text-white shadow-md active:scale-95 transition"
                style={{ backgroundColor: accent }}
              >
                📷 Kamerayla Çek
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-full border border-[#d6cbb9] bg-white dark:bg-zinc-900 dark:border-zinc-700 px-4 py-2.5 text-xs font-bold text-[#1c1916] dark:text-zinc-100 active:scale-95 transition"
              >
                🖼️ Galeriden Seç
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* SONRASI (yerleştirilmiş halı) */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={resultDataUrl || roomDataUrl}
              alt="Sonrası"
              draggable={false}
              className="absolute inset-0 h-full w-full object-contain bg-black/5"
            />

            {/* ÖNCESİ / SONRASI kaydırmalı karşılaştırma (köşe düzenleme kapalıyken) */}
            {resultDataUrl && !editingCorners && (
              <>
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - sliderPct}% 0 0)` }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={roomDataUrl}
                    alt="Öncesi"
                    draggable={false}
                    className="h-full w-full object-contain"
                  />
                </div>

                {/* Üst ÖNCESİ / SONRASI rozetleri */}
                <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-between">
                  <span className="rounded-full bg-[#1c1916]/82 px-3 py-1 text-[11px] font-bold tracking-wide text-white backdrop-blur-md">
                    ÖNCESİ
                  </span>
                  <span className="rounded-full bg-[#1c1916]/82 px-3 py-1 text-[11px] font-bold tracking-wide text-white backdrop-blur-md">
                    SONRASI
                  </span>
                </div>

                {/* Dikey altın/terracotta kaydırma çubuğu & ↔ tutamacı */}
                <div
                  className="absolute inset-y-0 z-20 w-0.5 bg-[#e6b655] shadow-[0_0_8px_rgba(0,0,0,0.45)] cursor-ew-resize"
                  style={{ left: `${sliderPct}%` }}
                  onPointerDown={(e) => {
                    draggingSliderRef.current = true;
                    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                    updateSliderFromClientX(e.clientX);
                  }}
                >
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full border-2 border-[#e6b655] bg-[#1c1916]/90 text-sm font-bold text-[#e6b655] shadow-xl">
                    ↔
                  </div>
                </div>
              </>
            )}

            {/* 4 Köşe İnce Ayar Tutamaçları (köşe düzenleme açıkken) */}
            {editingCorners && quad && (
              <>
                <svg
                  className="pointer-events-none absolute inset-0 z-20 h-full w-full"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <polygon
                    points={`${quad.tl.x * 100},${quad.tl.y * 100} ${quad.tr.x * 100},${quad.tr.y * 100} ${quad.br.x * 100},${quad.br.y * 100} ${quad.bl.x * 100},${quad.bl.y * 100}`}
                    fill="rgba(217, 96, 59, 0.08)"
                    stroke="#ffffff"
                    strokeWidth="0.6"
                    strokeDasharray="2 1.5"
                  />
                </svg>
                {(
                  [
                    ["tl", "1"],
                    ["tr", "2"],
                    ["br", "3"],
                    ["bl", "4"],
                  ] as Array<[CornerKey, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={`Köşe ${label}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      draggingCornerRef.current = key;
                      (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
                    }}
                    style={{
                      left: `${quad[key].x * 100}%`,
                      top: `${quad[key].y * 100}%`,
                      backgroundColor: accent,
                    }}
                    className="absolute z-30 -translate-x-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full border-2 border-white text-[11px] font-bold text-white shadow-xl cursor-grab active:cursor-grabbing active:scale-110"
                  >
                    {label}
                  </button>
                ))}
                <div className="pointer-events-none absolute inset-x-3 top-3 text-center">
                  <span className="inline-block rounded-full bg-[#1c1916]/85 px-3.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md">
                    Turuncu köşeleri sürükleyip koltuk / masa önüne hizala
                  </span>
                </div>
              </>
            )}

            {/* Yükleniyor katmanı */}
            {loading && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#1c1916]/75 text-white backdrop-blur-sm">
                <div
                  className="h-10 w-10 rounded-full border-4 border-t-transparent animate-spin"
                  style={{ borderColor: `${accent} transparent ${accent} ${accent}` }}
                />
                <p className="text-sm font-bold">Zemin ve koltuk önü algılanıyor…</p>
                <p className="text-xs text-white/75">
                  Gemini Vision perspektif ve oda ışığını hesaplıyor
                </p>
              </div>
            )}

            {/* Alt Kaydet / Paylaş / Köşe İnce Ayar / Tam ekran butonları */}
            {resultDataUrl && (
              <div className="absolute inset-x-2.5 bottom-2.5 z-20 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleSaveResult}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#1c1916]/88 px-3 py-2 text-[11px] font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                >
                  ↓ Kaydet
                </button>
                <button
                  type="button"
                  onClick={() => void handleShareResult()}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#1c1916]/88 px-3 py-2 text-[11px] font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                >
                  Paylaş
                </button>
                {quad && (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditingCorners((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-xl px-3 py-2 text-[11px] font-bold text-white backdrop-blur-md shadow"
                      style={{
                        backgroundColor: editingCorners ? accent : "rgba(28, 25, 22, 0.88)",
                      }}
                    >
                      {editingCorners ? "✓ Kilitle" : "✎ Köşeleri Ayarla"}
                    </button>
                    <button
                      type="button"
                      onClick={handleCycleShadow}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#1c1916]/88 px-2.5 py-2 text-[11px] font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                    >
                      Gölge
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setFullscreen((f) => !f)}
                  className="ml-auto rounded-xl bg-[#1c1916]/88 px-2.5 py-2 text-[11px] font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                >
                  {fullscreen ? "Küçült" : "⛶"}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Canlı Desen Değiştirme Çubuğu (fotoğraf üstünde anında halı kıyasla!) */}
      {allSwatches.length > 1 && (
        <div>
          <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#6b6258] dark:text-zinc-400">
            Desenleri Anında Kıyasla
          </p>
          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
            {allSwatches.slice(0, 10).map((swatch) => {
              const isSelected =
                swatch.id === activeRug.id ||
                (swatch.sku && swatch.sku.toUpperCase() === activeRug.sku.toUpperCase());
              const thumbUrl = resolveCleanRugUrl(swatch.sku, swatch.imageUrl);
              return (
                <button
                  key={swatch.id}
                  type="button"
                  onClick={() => handleSwatchClick(swatch)}
                  title={swatch.name}
                  className={[
                    "relative h-12 w-12 flex-shrink-0 overflow-hidden rounded-full border-2 transition active:scale-95",
                    isSelected
                      ? "scale-105 border-[#D9603B] ring-2 ring-[#D9603B]/35"
                      : "border-white dark:border-zinc-700 opacity-85 hover:opacity-100",
                  ].join(" ")}
                >
                  {thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={thumbUrl}
                      alt={swatch.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center bg-[#8a5a2b] text-[10px] font-bold text-white">
                      {swatch.sku.slice(-3)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Ebat seçici haplar (odandagor.com stili) */}
      <div>
        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#6b6258] dark:text-zinc-400">
          Ebat (cm)
        </p>
        <div className="flex flex-wrap gap-1.5">
          {sizeOptions.map((size) => {
            const active =
              size.widthCm === selectedSize.widthCm &&
              size.lengthCm === selectedSize.lengthCm;
            return (
              <button
                key={`${size.widthCm}x${size.lengthCm}`}
                type="button"
                onClick={() => handleSizeClick(size)}
                className={[
                  "rounded-xl px-3 py-2 text-xs font-bold border transition",
                  active
                    ? "text-white border-transparent shadow-sm"
                    : "bg-white dark:bg-zinc-900 text-[#1c1916] dark:text-zinc-200 border-[#e0d6c6] dark:border-zinc-700 hover:border-[#b9ab97]",
                ].join(" ")}
                style={active ? { backgroundColor: accent } : undefined}
              >
                {size.widthCm}×{size.lengthCm}
              </button>
            );
          })}
        </div>
      </div>

      {/* KVKK onayı */}
      <label className="flex items-start gap-2 text-xs text-[#6b6258] dark:text-zinc-400 cursor-pointer">
        <input
          type="checkbox"
          checked={kvkkAccepted}
          onChange={(e) => setKvkkAccepted(e.target.checked)}
          className="mt-0.5 accent-[#D9603B]"
        />
        <span>Oda fotoğrafımın görselleştirme için işlenmesini kabul ediyorum (KVKK).</span>
      </label>

      {errorMsg && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          {errorMsg}
        </div>
      )}

      {/* Ana Aksiyon Butonları */}
      <div className="flex flex-col gap-2">
        {roomDataUrl ? (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void runVisionPlacement(roomDataUrl, selectedSize, activeRug)}
              className="rounded-2xl py-3 px-4 text-xs font-bold text-white shadow-md transition hover:brightness-110 active:scale-[0.98] disabled:opacity-70"
              style={{ backgroundColor: accent }}
            >
              {loading ? "Algılanıyor…" : "✨ Yeniden Algıla"}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-2xl border border-[#dfd5c5] dark:border-zinc-700 bg-white dark:bg-zinc-900 py-3 px-4 text-xs font-bold text-[#1c1916] dark:text-zinc-200 hover:bg-[#efe9df]"
            >
              📷 Başka Oda Yükle
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={loading}
            onClick={() => fileInputRef.current?.click()}
            className="w-full rounded-2xl py-3.5 px-5 text-sm font-bold text-white shadow-lg transition hover:brightness-110 active:scale-[0.98] disabled:opacity-70"
            style={{ backgroundColor: accent }}
          >
            Oda Fotoğrafı Seç ve Yerleştir · {selectedSize.widthCm}×{selectedSize.lengthCm}
          </button>
        )}
      </div>

      {resultDataUrl && (
        <p className="text-center text-[11px] text-[#6b6258] dark:text-zinc-400">
          <strong>{selectedSize.widthCm}×{selectedSize.lengthCm} cm</strong> · Kıyas için
          çubuğu kaydır · Köşeleri ince ayarlamak için <strong>Köşeleri Ayarla</strong>’ya bas.
        </p>
      )}
    </div>
  );
}
