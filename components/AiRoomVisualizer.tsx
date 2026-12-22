"use client";

import { useRef, useState } from "react";
import PhotoRugPlacer from "@/components/PhotoRugPlacer";
import { type RugSize } from "@/lib/rug-scale";

const AI_SIZE_OPTIONS: RugSize[] = [
  { label: "100×200", widthCm: 100, lengthCm: 200 },
  { label: "100×300", widthCm: 100, lengthCm: 300 },
  { label: "160×230", widthCm: 160, lengthCm: 230 },
  { label: "200×290", widthCm: 200, lengthCm: 290 },
  { label: "240×340", widthCm: 240, lengthCm: 340 },
];

type Props = {
  rugImageUrl: string;
  rugName: string;
  rugPrice?: string;
  widthCm: number;
  lengthCm: number;
  buttonColor?: string;
  onShared?: () => void;
  onDownloaded?: () => void;
};

async function compressImageToDataUrl(file: File, maxDim = 1400): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Fotoğraf okunamadı."));
      el.src = objectUrl;
    });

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

export default function AiRoomVisualizer({
  rugImageUrl,
  rugName,
  rugPrice = "",
  widthCm,
  lengthCm,
  buttonColor = "#D9603B",
  onShared,
  onDownloaded,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const compareRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const [mode, setMode] = useState<"ai" | "manual">("ai");
  const [selectedSize, setSelectedSize] = useState<RugSize>({
    label: `${widthCm}×${lengthCm}`,
    widthCm,
    lengthCm,
  });
  const [kvkkAccepted, setKvkkAccepted] = useState(true);
  const [roomDataUrl, setRoomDataUrl] = useState<string | null>(null);
  const [resultDataUrl, setResultDataUrl] = useState<string | null>(null);
  const [sliderPct, setSliderPct] = useState(50);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const accent = buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B";

  const sizeOptions: RugSize[] = AI_SIZE_OPTIONS.some(
    (s) => s.widthCm === widthCm && s.lengthCm === lengthCm
  )
    ? AI_SIZE_OPTIONS
    : [{ label: `${widthCm}×${lengthCm}`, widthCm, lengthCm }, ...AI_SIZE_OPTIONS];

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setResultDataUrl(null);
    setNeedsApiKey(false);
    try {
      const compressed = await compressImageToDataUrl(file);
      setRoomDataUrl(compressed);
    } catch {
      setErrorMsg("Fotoğraf yüklenemedi. Lütfen JPG veya PNG bir görsel seçin.");
    }
  };

  const handleGenerateAi = async () => {
    if (!roomDataUrl) {
      fileInputRef.current?.click();
      return;
    }
    if (!kvkkAccepted) {
      setErrorMsg("Lütfen KVKK onay kutusunu işaretleyin.");
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setNeedsApiKey(false);
    try {
      const res = await fetch("/api/v1/ai/visualize-rug", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomImageDataUrl: roomDataUrl,
          rugImageUrl,
          rugName,
          widthCm: selectedSize.widthCm,
          lengthCm: selectedSize.lengthCm,
          kvkkAccepted: true,
        }),
      });
      const json = (await res.json()) as {
        data?: {
          ok?: boolean;
          needsApiKey?: boolean;
          message?: string;
          resultDataUrl?: string;
        };
        error?: { message?: string };
      };

      if (!res.ok) {
        setErrorMsg(json.error?.message || "Görselleştirme sırasında bir hata oluştu.");
        return;
      }

      if (json.data?.needsApiKey) {
        setNeedsApiKey(true);
        setErrorMsg(
          json.data.message ||
            "AI servisi için Vercel ortam değişkenlerine GEMINI_API_KEY eklenmesi gerekiyor."
        );
        return;
      }

      if (json.data?.resultDataUrl) {
        setResultDataUrl(json.data.resultDataUrl);
        setSliderPct(50);
      } else {
        setErrorMsg("AI görsel çıktı üretilemedi. Farklı bir fotoğraf deneyin.");
      }
    } catch {
      setErrorMsg("Sunucuya bağlanılamadı. Lütfen tekrar deneyin.");
    } finally {
      setLoading(false);
    }
  };

  const updateSliderFromClientX = (clientX: number) => {
    if (!compareRef.current) return;
    const rect = compareRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSliderPct(pct);
  };

  const handleSaveResult = () => {
    const href = resultDataUrl || roomDataUrl;
    if (!href) return;
    const a = document.createElement("a");
    a.href = href;
    a.download = `${rugName.replace(/\s+/g, "-")}-${selectedSize.widthCm}x${selectedSize.lengthCm}.png`;
    a.click();
    onDownloaded?.();
  };

  const handleShareResult = async () => {
    if (!resultDataUrl) return;
    try {
      const blob = await (await fetch(resultDataUrl)).blob();
      const file = new File([blob], `${rugName.replace(/\s+/g, "-")}-Odanda.png`, {
        type: blob.type || "image/png",
      });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          title: `${rugName} — Odanda Gör`,
          text: `${selectedSize.widthCm}×${selectedSize.lengthCm} cm odamda nasıl durdu?`,
          files: [file],
        });
        onShared?.();
        return;
      }
      handleSaveResult();
    } catch {
      // ignore cancel
    }
  };

  if (mode === "manual") {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between rounded-2xl bg-[#efe9df] dark:bg-zinc-800 p-1">
          <button
            type="button"
            onClick={() => setMode("ai")}
            className="flex-1 rounded-xl py-2 text-xs font-semibold text-[#6b6258] dark:text-zinc-300"
          >
            ✨ AI Öncesi / Sonrası
          </button>
          <button
            type="button"
            className="flex-1 rounded-xl bg-white dark:bg-zinc-900 py-2 text-xs font-bold text-[#1c1916] dark:text-white shadow-sm"
          >
            Manuel Perspektif
          </button>
        </div>
        <PhotoRugPlacer
          rugImageUrl={rugImageUrl}
          rugName={rugName}
          widthCm={selectedSize.widthCm}
          lengthCm={selectedSize.lengthCm}
          buttonColor={accent}
          onShared={onShared}
          onDownloaded={onDownloaded}
        />
      </div>
    );
  }

  return (
    <div className="rounded-3xl border border-[#e7dfd3] dark:border-zinc-800 bg-[#faf7f2] dark:bg-zinc-950 p-4 shadow-sm flex flex-col gap-4">
      {/* Üst Başlık + Manuel geçiş */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: accent }}>
            ODANDA GÖR · AI ÖNCESİ / SONRASI
          </p>
          <h3 className="text-base font-bold text-[#1c1916] dark:text-white truncate">
            {rugName}
            {rugPrice ? (
              <span className="ml-2 text-sm font-extrabold" style={{ color: accent }}>
                ₺{new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 }).format(Number(rugPrice) || 0)}
              </span>
            ) : null}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setMode("manual")}
          className="flex-shrink-0 rounded-full border border-[#d9cfc0] dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-[#1c1916] dark:text-zinc-200 hover:bg-[#efe9df]"
        >
          Manuel mod
        </button>
      </div>

      {/* Gizli dosya seçici */}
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

      {/* Önizleme / Öncesi-Sonrası Kaydırma Alanı */}
      <div
        ref={compareRef}
        className={[
          "relative w-full overflow-hidden rounded-2xl border border-[#e7dfd3] dark:border-zinc-800 bg-[#efe9df] dark:bg-zinc-900 select-none",
          fullscreen ? "fixed inset-3 z-[12000] rounded-3xl shadow-2xl border-white/20" : "aspect-[3/4] max-h-[520px]",
        ].join(" ")}
        onPointerMove={(e) => {
          if (draggingRef.current) updateSliderFromClientX(e.clientX);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
      >
        {!roomDataUrl ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center hover:bg-[#e7dfd3]/50 transition"
          >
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
              <p className="mt-1 text-xs text-[#6b6258] dark:text-zinc-400 max-w-xs">
                Yapay zekâ eski halıyı kaldırır, seçtiğin halıyı koltuk ve masa ayaklarının
                altına kendi ışığıyla yerleştirir.
              </p>
            </div>
          </button>
        ) : (
          <>
            {/* SONRASI (AI çıktısı veya önizleme) */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={resultDataUrl || roomDataUrl}
              alt="Sonrası"
              draggable={false}
              className="absolute inset-0 h-full w-full object-cover"
            />

            {/* ÖNCESİ katmanı (clip-path ile sağdan sola kesilir) */}
            {resultDataUrl && (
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
                    className="h-full w-full object-cover"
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

                {/* Dikey kaydırma çubuğu & ↔ tutamacı */}
                <div
                  className="absolute inset-y-0 z-20 w-0.5 bg-[#e6b655] shadow-[0_0_8px_rgba(0,0,0,0.45)] cursor-ew-resize"
                  style={{ left: `${sliderPct}%` }}
                  onPointerDown={(e) => {
                    draggingRef.current = true;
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

            {/* Yükleniyor katmanı */}
            {loading && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#1c1916]/75 text-white backdrop-blur-sm">
                <div
                  className="h-10 w-10 rounded-full border-4 border-t-transparent animate-spin"
                  style={{ borderColor: `${accent} transparent ${accent} ${accent}` }}
                />
                <p className="text-sm font-bold">Halı odana yerleştiriliyor…</p>
                <p className="text-xs text-white/75">
                  Işık, gölge ve koltuk/masa altı hizalanıyor
                </p>
              </div>
            )}

            {/* Alt Kaydet / Paylaş / Tam ekran butonları */}
            <div className="absolute inset-x-3 bottom-3 z-20 flex items-center gap-2">
              {resultDataUrl && (
                <>
                  <button
                    type="button"
                    onClick={handleSaveResult}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1c1916]/88 px-3.5 py-2 text-xs font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                  >
                    ↓ Kaydet
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShareResult()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1c1916]/88 px-3.5 py-2 text-xs font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
                  >
                    Paylaş
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setFullscreen((f) => !f)}
                className="ml-auto rounded-xl bg-[#1c1916]/88 px-3 py-2 text-xs font-bold text-white backdrop-blur-md hover:bg-[#1c1916]"
              >
                {fullscreen ? "Küçült" : "⛶ Tam ekran"}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Ebat seçici haplar (odandagor.com stili) */}
      <div>
        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#6b6258] dark:text-zinc-400">
          Ebat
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
                onClick={() => setSelectedSize(size)}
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

      {/* Hata / API Anahtarı bilgilendirmesi */}
      {errorMsg && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex flex-col gap-2">
          <p>{errorMsg}</p>
          {needsApiKey && (
            <button
              type="button"
              onClick={() => setMode("manual")}
              className="self-start rounded-lg bg-[#1c1916] px-3 py-1.5 text-[11px] font-bold text-white"
            >
              Şimdilik Manuel Perspektif ile Yerleştir →
            </button>
          )}
        </div>
      )}

      {/* Ana Aksiyon Butonları */}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGenerateAi()}
          className="w-full rounded-2xl py-3.5 px-5 text-sm font-bold text-white shadow-lg transition hover:brightness-110 active:scale-[0.98] disabled:opacity-70"
          style={{ backgroundColor: accent }}
        >
          {loading
            ? "Oluşturuluyor…"
            : roomDataUrl
              ? `Bu halıyı odama yerleştir · ${selectedSize.widthCm}×${selectedSize.lengthCm}`
              : "Oda fotoğrafı seç ve AI ile yerleştir"}
        </button>

        {roomDataUrl && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full rounded-2xl border border-[#dfd5c5] dark:border-zinc-700 bg-white dark:bg-zinc-900 py-3 px-5 text-xs font-bold text-[#1c1916] dark:text-zinc-200 hover:bg-[#efe9df]"
          >
            📷 Başka oda yükle
          </button>
        )}
      </div>

      {resultDataUrl && (
        <p className="text-center text-[11px] text-[#6b6258] dark:text-zinc-400">
          <strong>{selectedSize.widthCm}×{selectedSize.lengthCm}</strong> odanda · Kıyas için
          çubuğu sağa/sola kaydır · Kaydet veya paylaş.
        </p>
      )}
    </div>
  );
}
