"use client";

import { useEffect, useMemo, useState } from "react";
import {
  parseUserAgent,
  resolveSceneViewerLaunchUrl,
  buildChromeIntentUrl,
} from "@/lib/device-ar";
import { resolveArLaunchMode } from "@/lib/universal-ar";
import { runPreArFloorScans } from "@/lib/floor-scan-client";
import RugARViewer from "@/components/RugARViewer";
import ARConfirmationModal from "@/components/ARConfirmationModal";
import AiRoomVisualizer from "@/components/AiRoomVisualizer";
import RugSizePicker from "@/components/RugSizePicker";
import LiveCameraRugOverlay, {
  type LiveRugSwatch,
} from "@/components/LiveCameraRugOverlay";
import { modelViewerScale, type RugSize } from "@/lib/rug-scale";

type Props = {
  glbUrl: string;
  usdzUrl?: string;
  posterUrl?: string;
  /** Halının ürün/kapak görseli — Fotoğrafta Gör için */
  coverImage?: string;
  name: string;
  price?: string;
  siblingRugs?: LiveRugSwatch[];
  merchantId: string;
  merchantName: string;
  rugId: string;
  sku: string;
  slug: string;
  widthCm: number;
  lengthCm: number;
  thicknessMm: number;
  hasARModel: boolean;
  buttonText: string;
  buttonColor: string;
  borderRadius: number;
  embed?: boolean;
  mobile?: boolean;
  /** Widget / deep-link: sayfa açılınca floor-locked WebAR kamerasını başlat */
  autoLiveCamera?: boolean;
  /** İlk açılacak sekme ("photo" = AI Öncesi/Sonrası, "ar" = 3D/Canlı Kamera AR) */
  initialTab?: Tab;
};

type Tab = "ar" | "photo";

function openSceneViewerIntent(glbUrl: string, fallbackUrl: string, ua: string) {
  const intentUrl = resolveSceneViewerLaunchUrl(ua, glbUrl, fallbackUrl);
  const anchor = document.createElement("a");
  anchor.href = intentUrl;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function openIosQuickLook(iosSrc: string) {
  const absoluteUrl = new URL(iosSrc, window.location.href).toString();
  const anchor = document.createElement("a");
  anchor.setAttribute("rel", "ar");
  anchor.setAttribute("href", absoluteUrl);
  const img = document.createElement("img");
  img.setAttribute("alt", "AR");
  anchor.appendChild(img);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function openInChrome(pageUrl: string) {
  const intentUrl = buildChromeIntentUrl(pageUrl);
  const anchor = document.createElement("a");
  anchor.href = intentUrl;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function trackEvent(
  eventType: "VIEW_3D" | "AR_STARTED" | "SHARED",
  merchantId: string,
  rugId: string
) {
  try {
    const payload = JSON.stringify({ merchantId, rugId, eventType });
    const url = "/api/v1/analytics/events";
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }));
      return;
    }
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // analytics is best-effort
  }
}

export default function ArViewerClient({
  glbUrl,
  usdzUrl = "",
  posterUrl = "",
  coverImage = "",
  name,
  price = "",
  siblingRugs = [],
  merchantId,
  merchantName,
  rugId,
  sku,
  slug,
  widthCm,
  lengthCm,
  thicknessMm,
  hasARModel,
  buttonText,
  buttonColor,
  borderRadius,
  embed = false,
  mobile = false,
  autoLiveCamera = false,
  initialTab = "ar",
}: Props) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [arSupported, setArSupported] = useState(true);
  const [liveCameraOpen, setLiveCameraOpen] = useState(false);
  const [floorScanning, setFloorScanning] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>(initialTab);
  const [selectedSize, setSelectedSize] = useState<RugSize>({
    label: `${widthCm}×${lengthCm}`,
    widthCm,
    lengthCm,
  });

  const viewerScale = modelViewerScale(
    widthCm,
    lengthCm,
    selectedSize.widthCm,
    selectedSize.lengthCm
  );

  const profile = useMemo(() => {
    if (typeof navigator === "undefined") return parseUserAgent("");
    return parseUserAgent(navigator.userAgent);
  }, [isMounted]);

  useEffect(() => {
    setIsMounted(true);
    trackEvent("VIEW_3D", merchantId, rugId);
  }, [merchantId, rugId]);

  // Widget ?live=1 / ?ar=1 → Universal AR (zemin tara + kamera)
  useEffect(() => {
    if (!isMounted || !autoLiveCamera) return;
    void (async () => {
      setFloorScanning(true);
      try {
        await runPreArFloorScans({
          merchantId,
          rugId,
          vendor: profile.vendor,
          maxWaitMs: 900,
          skipCamera: false,
        });
      } finally {
        setFloorScanning(false);
      }
      trackEvent("AR_STARTED", merchantId, rugId);
      setLiveCameraOpen(true);
    })();
  }, [isMounted, autoLiveCamera, merchantId, rugId, profile.vendor]);

  /**
   * Bilinen pilot halı SKU'ları için büyüteç dairelerinden arındırılmış
   * tertemiz AR dokusu (/rug-textures/<SKU>.png) kullanılır.
   * Özel yüklenmiş yeni halılar kapak görseline otomatik düşer.
   */
  const rugTextureUrl = useMemo(() => {
    const cleanSkuList = new Set([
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
    ]);
    if (sku && cleanSkuList.has(sku.toUpperCase())) {
      const cleanPath = `/rug-textures/${sku.toUpperCase()}.png`;
      if (typeof window === "undefined") return cleanPath;
      try {
        return new URL(cleanPath, window.location.origin).toString();
      } catch {
        return cleanPath;
      }
    }
    const raw = coverImage || posterUrl || "";
    if (!raw) return "";
    if (/^https?:\/\//i.test(raw)) return raw;
    if (typeof window === "undefined") return raw;
    try {
      return new URL(raw, window.location.origin).toString();
    } catch {
      return raw;
    }
  }, [sku, coverImage, posterUrl]);

  if (!isMounted) {
    return (
      <div className="w-full h-[400px] md:h-[500px] rounded-2xl bg-zinc-100 dark:bg-zinc-950 flex flex-col items-center justify-center border border-zinc-200 dark:border-zinc-800">
        <div className="w-10 h-10 border-4 border-zinc-900 dark:border-white border-t-transparent dark:border-t-transparent rounded-full animate-spin mb-3"></div>
        <p className="text-sm font-medium text-zinc-500">Yükleniyor...</p>
      </div>
    );
  }

  const handleActivateAr = async () => {
    setIsModalOpen(false);
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const mode = resolveArLaunchMode(ua, Boolean(usdzUrl));

    trackEvent("AR_STARTED", merchantId, rugId);

    // Ortak yapı: önce zemin tara → sonra native veya Universal WebAR
    setFloorScanning(true);
    try {
      await runPreArFloorScans({
        merchantId,
        rugId,
        vendor: profile.vendor,
        maxWaitMs: 900,
        skipCamera: false,
      });
    } finally {
      setFloorScanning(false);
    }

    if (mode === "quick-look" && usdzUrl) {
      openIosQuickLook(usdzUrl);
      return;
    }

    if (mode === "scene-viewer") {
      const glbAbsolute = new URL(glbUrl, window.location.href).toString();
      openSceneViewerIntent(glbAbsolute, window.location.href, ua);
      return;
    }

    // chrome-handoff bilerek yok: Xiaomi'de başka uygulamaya atlama.
    // Xiaomi / Huawei / OPPO / diğer → iPhone benzeri Universal WebAR (aynı tarayıcı)
    setLiveCameraOpen(true);
  };

  // Universal WebAR sayesinde tüm mobil cihazlarda buton görünür
  const showArButton =
    hasARModel &&
    (arSupported ||
      profile.platform === "android" ||
      profile.platform === "ios" ||
      profile.platform === "unknown");
  const insecureOrigin =
    typeof window !== "undefined" &&
    window.location.protocol === "http:" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";

  const isEmbedMode = embed || mobile;

  /* ─── Sekme çubuğu (3D / AR Gör + Fotoğrafta Gör) — video editoryal stil ─── */
  const tabBar = (
    <div className="flex rounded-2xl overflow-hidden border border-[#e7dfd3] dark:border-zinc-700 bg-[#efe9df] dark:bg-zinc-800 p-1 mb-4 gap-1">
      <button
        id="tab-ar-gor"
        onClick={() => setActiveTab("ar")}
        className={[
          "flex-1 flex items-center justify-center gap-1.5 rounded-xl py-2.5 px-3 text-xs font-semibold transition-all",
          activeTab === "ar"
            ? "bg-white dark:bg-zinc-900 shadow-sm text-[#1c1916] dark:text-zinc-50"
            : "text-[#6b6258] dark:text-zinc-400 hover:text-[#1c1916] dark:hover:text-zinc-200",
        ].join(" ")}
        aria-selected={activeTab === "ar"}
        role="tab"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9" />
        </svg>
        3D / AR Gör
      </button>

      <button
        id="tab-fotografta-gor"
        onClick={() => setActiveTab("photo")}
        className={[
          "flex-1 flex items-center justify-center gap-1.5 rounded-xl py-2.5 px-3 text-xs font-semibold transition-all",
          activeTab === "photo"
            ? "bg-white dark:bg-zinc-900 shadow-sm text-[#1c1916] dark:text-zinc-50"
            : "text-[#6b6258] dark:text-zinc-400 hover:text-[#1c1916] dark:hover:text-zinc-200",
        ].join(" ")}
        aria-selected={activeTab === "photo"}
        role="tab"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
        AI Öncesi / Sonrası
      </button>
    </div>
  );

  const httpCameraBanner = insecureOrigin && activeTab === "ar" && (
    <div className="w-full rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 px-4 py-3 text-xs text-red-800 dark:text-red-300">
      <strong>Kamera bu adreste açılmaz.</strong> Tarayıcılar <code>http://192.168…</code> üzerinde
      kamerayı engeller. Xiaomi’de denemek için <code>https://</code> gerekir (Vercel veya
      <code>npm run dev:all</code> tunnel).
    </div>
  );
  const noArBanner = !arSupported && activeTab === "ar" && profile.platform !== "android" && (
    <button
      onClick={() => setActiveTab("photo")}
      className="w-full flex items-center gap-3 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 px-4 py-3 text-xs text-amber-800 dark:text-amber-300 text-left hover:bg-amber-100 dark:hover:bg-amber-900/30 transition"
    >
      <span className="text-base">📷</span>
      <span>
        <strong>Bu cihaz AR desteklemiyor.</strong> Oda fotoğrafınıza halıyı
        perspektifle yerleştirmek için{" "}
        <span className="underline underline-offset-2 font-semibold">Fotoğrafta Gör</span>'e geçin.
      </span>
      <svg className="w-4 h-4 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );

  /* ─── EMBED / MOBİL MODU ──────────────────────────────────── */
  if (isEmbedMode) {
    return (
      <div className="relative h-[calc(100vh-24px)] w-full flex flex-col justify-between">
        {/* Sekme çubuğu */}
        <div className="px-3 pt-3">
          {tabBar}
          {httpCameraBanner}
          {noArBanner}
        </div>

        {/* 3D/AR sekmesi */}
        {activeTab === "ar" && (
          <div className="flex-1 min-h-[300px] px-3 flex flex-col gap-3">
            <RugARViewer
              productName={name}
              glbUrl={glbUrl}
              usdzUrl={usdzUrl}
              posterUrl={posterUrl}
              widthCm={selectedSize.widthCm}
              lengthCm={selectedSize.lengthCm}
              thicknessMm={thicknessMm}
              modelScale={viewerScale}
              onArSupportChange={setArSupported}
            />
            <RugSizePicker
              originalWidthCm={widthCm}
              originalLengthCm={lengthCm}
              selected={selectedSize}
              onChange={setSelectedSize}
            />
          </div>
        )}

        {/* Fotoğrafta Gör / AI Öncesi-Sonrası sekmesi */}
        {activeTab === "photo" && (
          <div className="flex-1 overflow-y-auto px-3 pb-4">
            <AiRoomVisualizer
              rugId={rugId}
              rugSku={sku}
              rugImageUrl={rugTextureUrl}
              rugName={name}
              rugPrice={price}
              siblingRugs={siblingRugs}
              widthCm={selectedSize.widthCm}
              lengthCm={selectedSize.lengthCm}
              buttonColor={buttonColor}
              onShared={() => trackEvent("SHARED", merchantId, rugId)}
              onDownloaded={() => trackEvent("SHARED", merchantId, rugId)}
            />
          </div>
        )}

        {/* AR butonu — sadece AR sekmesinde, destekleniyorsa */}
        {activeTab === "ar" && !arSupported && profile.platform !== "android" && (
          <div className="p-4 bg-amber-50 dark:bg-amber-950/20 border-t border-zinc-200 dark:border-zinc-800 text-xs text-amber-800 dark:text-amber-300 leading-normal">
            ⚠️ Bu cihaz artırılmış gerçeklik özelliğini desteklemiyor. Halıyı 3B olarak incelemeye devam edebilirsiniz.
          </div>
        )}

        {activeTab === "ar" && hasARModel && showArButton && (
          <div className="p-4 bg-[#faf7f2] dark:bg-zinc-950 border-t border-[#e7dfd3] dark:border-zinc-800 flex flex-col gap-2.5">
            {/* Videodaki tek dokunuşlu Canlı Kamera AR CTA */}
            <button
              id="btn-odamda-gor-mobile"
              type="button"
              disabled={floorScanning}
              onClick={() => setIsModalOpen(true)}
              className="w-full py-4 px-6 text-sm font-bold text-white shadow-lg shadow-[#d9603b]/25 flex items-center justify-center gap-2 transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-70"
              style={{
                backgroundColor:
                  buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B",
                borderRadius: `${Math.min(borderRadius, 18)}px`,
              }}
            >
              <span>{floorScanning ? "Zemin taranıyor…" : "Canlı Kamera AR →"}</span>
            </button>

            <p className="text-center text-[11px] text-[#6b6258] dark:text-zinc-400">
              {buttonText} · iPhone, Samsung ve Xiaomi’de tarayıcı içi zemin kilitleme.
            </p>
          </div>
        )}

        {floorScanning && (
          <div className="fixed inset-0 z-[11000] flex flex-col items-center justify-center bg-[#1c1916]/80 backdrop-blur-sm text-white gap-3">
            <div className="w-10 h-10 border-4 border-[#D9603B] border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-semibold">Zemin algılanıyor…</p>
            <p className="text-xs text-white/75">Izgara hazırlandığında halı zemine kilitlenecek</p>
          </div>
        )}

        <ARConfirmationModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          onConfirm={handleActivateAr}
        />
        <LiveCameraRugOverlay
          open={liveCameraOpen}
          onClose={() => setLiveCameraOpen(false)}
          rugId={rugId}
          rugImageUrl={rugTextureUrl}
          rugName={name}
          rugPrice={price}
          siblingRugs={siblingRugs}
          widthCm={selectedSize.widthCm}
          lengthCm={selectedSize.lengthCm}
          buttonColor={
            buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B"
          }
          quickLookMode
        />
      </div>
    );
  }

  /* ─── TAM SAYFA MODU ─────────────────────────────────────── */
  return (
    <div className="grid gap-6 md:grid-cols-3">
      {/* Sol: Viewer alanı */}
      <section className="md:col-span-2 flex flex-col gap-4">
        {/* Sekme çubuğu */}
        <div role="tablist" aria-label="Görüntüleme modu">
          {tabBar}
        </div>

        {/* GMS/AR yok banner */}
        {httpCameraBanner}
        {noArBanner}

        {/* 3D/AR sekmesi */}
        {activeTab === "ar" && (
          <div className="min-h-[400px] md:min-h-[500px] flex flex-col gap-3">
            <RugARViewer
              productName={name}
              glbUrl={glbUrl}
              usdzUrl={usdzUrl}
              posterUrl={posterUrl}
              widthCm={selectedSize.widthCm}
              lengthCm={selectedSize.lengthCm}
              thicknessMm={thicknessMm}
              modelScale={viewerScale}
              onArSupportChange={setArSupported}
            />
            <RugSizePicker
              originalWidthCm={widthCm}
              originalLengthCm={lengthCm}
              selected={selectedSize}
              onChange={setSelectedSize}
            />
          </div>
        )}

        {/* Fotoğrafta Gör / AI Öncesi-Sonrası sekmesi */}
        {activeTab === "photo" && (
          <AiRoomVisualizer
            rugId={rugId}
            rugSku={sku}
            rugImageUrl={rugTextureUrl}
            rugName={name}
            rugPrice={price}
            siblingRugs={siblingRugs}
            widthCm={selectedSize.widthCm}
            lengthCm={selectedSize.lengthCm}
            buttonColor={buttonColor}
            onShared={() => trackEvent("SHARED", merchantId, rugId)}
            onDownloaded={() => trackEvent("SHARED", merchantId, rugId)}
          />
        )}
      </section>

      {/* Sağ: Bilgi + AR tetikleyici */}
      <aside className="rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col justify-between h-fit gap-6 shadow-sm">
        <div className="space-y-4">
          <h2 className="text-xl font-semibold border-b border-zinc-100 dark:border-zinc-800 pb-2">Halı Bilgileri</h2>
          <div className="space-y-2 text-sm text-zinc-600 dark:text-zinc-400">
            <p><span className="font-medium">Mağaza:</span> {merchantName}</p>
            <p><span className="font-medium">SKU:</span> {sku}</p>
            <p><span className="font-medium">Slug:</span> {slug}</p>
            <p><span className="font-medium">Boyut:</span> {selectedSize.widthCm} x {selectedSize.lengthCm} cm</p>
            <p><span className="font-medium">Kalınlık:</span> {thicknessMm} mm</p>
          </div>
        </div>

        {/* AR desteklenmiyorsa ve AR sekmesindeyse */}
        {activeTab === "ar" && !arSupported && profile.platform !== "android" && (
          <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300 leading-normal">
            ⚠️ Bu cihaz AR özelliğini desteklemiyor.
            <button
              onClick={() => setActiveTab("photo")}
              className="mt-2 w-full text-center py-1.5 rounded-lg bg-amber-100 dark:bg-amber-900/40 font-semibold"
            >
              📷 Fotoğrafta Gör'e Geç →
            </button>
          </div>
        )}

        {/* Videodaki tek dokunuşlu Canlı Kamera AR CTA */}
        {activeTab === "ar" && hasARModel && showArButton && (
          <div className="space-y-2.5 pt-4 border-t border-zinc-100 dark:border-zinc-800">
            <button
              id="btn-odamda-gor-desktop"
              type="button"
              disabled={floorScanning}
              onClick={() => setIsModalOpen(true)}
              className="w-full py-4 px-6 text-sm font-bold text-white shadow-lg shadow-[#d9603b]/25 flex items-center justify-center gap-2 transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-70"
              style={{
                backgroundColor:
                  buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B",
                borderRadius: `${Math.min(borderRadius, 18)}px`,
              }}
            >
              <span>{floorScanning ? "Zemin taranıyor…" : "Canlı Kamera AR →"}</span>
            </button>

            <p className="text-[11px] text-[#6b6258] dark:text-zinc-400 leading-tight">
              {buttonText} · iPhone, Samsung ve Xiaomi’de önce perspektif zemin ızgarası
              açılır, sonra halı gerçek ölçü ve ışıkla zemine kilitlenir.
            </p>
          </div>
        )}

        {/* Fotoğraf sekmesindeyse kısa ipucu */}
        {activeTab === "photo" && (
          <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 leading-relaxed">
            💡 Oda fotoğrafınıza halıyı perspektifle yerleştirin, ardından indirin veya paylaşın.
          </div>
        )}

        {floorScanning && (
          <div className="fixed inset-0 z-[11000] flex flex-col items-center justify-center bg-[#1c1916]/80 backdrop-blur-sm text-white gap-3">
            <div className="w-10 h-10 border-4 border-[#D9603B] border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-semibold">Zemin algılanıyor…</p>
            <p className="text-xs text-white/75">Izgara hazırlandığında halı zemine kilitlenecek</p>
          </div>
        )}

        <ARConfirmationModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          onConfirm={handleActivateAr}
        />
        <LiveCameraRugOverlay
          open={liveCameraOpen}
          onClose={() => setLiveCameraOpen(false)}
          rugId={rugId}
          rugImageUrl={rugTextureUrl}
          rugName={name}
          rugPrice={price}
          siblingRugs={siblingRugs}
          widthCm={selectedSize.widthCm}
          lengthCm={selectedSize.lengthCm}
          buttonColor={
            buttonColor && buttonColor !== "#111827" ? buttonColor : "#D9603B"
          }
          quickLookMode
        />
      </aside>
    </div>
  );
}
