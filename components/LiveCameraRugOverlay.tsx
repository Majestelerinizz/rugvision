"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  calculateFloorPitch,
  calculateFloorRoll,
  applyLowPassFilter,
  buildRugCssTransform,
  lerpAngleDeg,
  requestDeviceOrientationPermission,
} from "@/lib/sensor-fusion";
import {
  estimatePhoneVerticalFov,
  initWebGLFloorScene,
  type WebGLFloorSceneController,
} from "@/lib/webgl-floor-scene";
import { FloorOdometryTracker } from "@/lib/floor-odometry";
import {
  detectFloorPlane,
  sampleBottomRegionStats,
  sampleRoomAmbientLight,
} from "@/lib/ai-detection";
import {
  RUG_SIZE_PRESETS,
  formatRugSize,
  isSameRugSize,
  type RugSize,
} from "@/lib/rug-scale";

export type LiveRugSwatch = {
  id: string;
  name: string;
  sku: string;
  price: string;
  widthCm: number;
  lengthCm: number;
  imageUrl: string;
};

function resolveCleanTextureUrl(sku: string, fallbackUrl: string): string {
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
  const upper = (sku || "").toUpperCase();
  if (upper && cleanSkuList.has(upper)) {
    const rel = `/rug-textures/${upper}.png`;
    if (typeof window !== "undefined") {
      try {
        return new URL(rel, window.location.origin).toString();
      } catch {
        return rel;
      }
    }
    return rel;
  }
  if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) return fallbackUrl;
  if (fallbackUrl && typeof window !== "undefined") {
    try {
      return new URL(fallbackUrl, window.location.origin).toString();
    } catch {
      return fallbackUrl;
    }
  }
  return fallbackUrl;
}

function formatTryPrice(raw?: string): string {
  if (!raw) return "";
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return raw;
  return `₺${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 }).format(num)}`;
}

type Props = {
  open: boolean;
  onClose: () => void;
  rugId?: string;
  rugImageUrl: string;
  rugName: string;
  rugPrice?: string;
  siblingRugs?: LiveRugSwatch[];
  widthCm: number;
  lengthCm: number;
  buttonColor?: string;
  /**
   * iPhone Quick Look benzeri mod:
   * - Halı zemin algılanana kadar gizli
   * - Perspektif ızgara ile oturur, dokunarak koltuk altına hizalanabilir
   * - Videodaki minimal editoryal HUD
   */
  quickLookMode?: boolean;
};

/**
 * Three.js WebGL, Sensör Füzyonu, Perspektif Izgara & Oda Işığı Eşleştirme AR Motoru.
 * Xiaomi / Redmi / POCO / HyperOS / Huawei / iPhone / Samsung tarayıcılarında ARCore gerekmeden çalışır.
 */
export default function LiveCameraRugOverlay({
  open,
  onClose,
  rugId = "",
  rugImageUrl,
  rugName,
  rugPrice = "",
  siblingRugs = [],
  widthCm,
  lengthCm,
  buttonColor = "#D9603B",
  quickLookMode = true,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sceneControllerRef = useRef<WebGLFloorSceneController | null>(null);
  const odometryTrackerRef = useRef<FloorOdometryTracker | null>(null);
  const frameCounterRef = useRef<number>(0);
  const gizmoTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [webglActive, setWebglActive] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  // Aktif halı (desen karşılaştırma çubuğuyla anında değişir)
  const [activeRug, setActiveRug] = useState<{
    id: string;
    name: string;
    price: string;
    imageUrl: string;
  }>({
    id: rugId,
    name: rugName,
    price: rugPrice,
    imageUrl: rugImageUrl,
  });
  const [edgeBlend, setEdgeBlend] = useState<number>(0.62);
  const edgeBlendRef = useRef<number>(0.62);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    setActiveRug({
      id: rugId,
      name: rugName,
      price: rugPrice,
      imageUrl: rugImageUrl,
    });
  }, [rugId, rugName, rugPrice, rugImageUrl]);

  // Halı Ölçü ve Boyut Durumu
  const [selectedSize, setSelectedSize] = useState<RugSize>({
    label: formatRugSize(widthCm, lengthCm),
    widthCm,
    lengthCm,
  });
  const [showSizePicker, setShowSizePicker] = useState<boolean>(false);
  const [snapshotFeedback, setSnapshotFeedback] = useState<string | null>(null);

  // Ölçek sabit 1 = ürün cm ölçüsü (elle büyütme yok)
  const [scale, setScale] = useState<number>(1);
  const [userRotation, setUserRotation] = useState<number>(0);

  // Görsel Odometri Durumu
  const [trackedPoints, setTrackedPoints] = useState<number>(0);
  const [odometryEnabled, setOdometryEnabled] = useState<boolean>(true);

  // Jiroskop ve sensör açıları
  const [pitch, setPitch] = useState<number>(55);
  const [roll, setRoll] = useState<number>(0);
  const [sensorActive, setSensorActive] = useState<boolean>(false);
  const [needsIosPermission, setNeedsIosPermission] = useState<boolean>(false);
  const [manualTiltMode, setManualTiltMode] = useState<boolean>(false);

  // Ref'ler (animasyon ve pointer takibi için)
  const orientationRef = useRef<{
    pitch: number;
    roll: number;
    alpha: number;
    beta: number;
    gamma: number;
    hasOrientation: boolean;
  }>({ pitch: 55, roll: 0, alpha: 0, beta: 55, gamma: 0, hasOrientation: false });
  const floorAnchoredRef = useRef(false);
  const [floorAnchored, setFloorAnchored] = useState(false);
  const alignFramesRef = useRef(0);
  const openStartedAtRef = useRef(0);
  const floorSampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFloorSampleRef = useRef(0);
  const floorConfidenceRef = useRef(0);
  const fovAppliedRef = useRef(false);
  const coachRef = useRef<"ayarla" | "eg" | "algila">("algila");
  const [coach, setCoach] = useState<"ayarla" | "eg" | "algila">("algila");

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  // 1. Kamera Başlatma
  useEffect(() => {
    if (!open) {
      stopCamera();
      setReady(false);
      setError(null);
      setSensorActive(false);
      setFloorAnchored(false);
      floorAnchoredRef.current = false;
      alignFramesRef.current = 0;
      floorConfidenceRef.current = 0;
      lastFloorSampleRef.current = 0;
      fovAppliedRef.current = false;
      coachRef.current = "algila";
      setCoach("algila");
      orientationRef.current.hasOrientation = false;
      odometryTrackerRef.current = null;
      return;
    }

    openStartedAtRef.current = performance.now();
    let cancelled = false;

    // iOS: sensör iznini kamera ile birlikte iste (otomatik zemin hizası için).
    void requestDeviceOrientationPermission().then((granted) => {
      if (cancelled) return;
      if (granted) {
        setNeedsIosPermission(false);
        setSensorActive(true);
      }
    });

    async function start() {
      if (typeof window !== "undefined" && window.location.protocol === "http:") {
        const host = window.location.hostname;
        if (host !== "localhost" && host !== "127.0.0.1") {
          setError("Kamera için HTTPS gerekir. Bu sayfayı https:// ile açın.");
          return;
        }
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Bu tarayıcı kamerayı açamıyor. Google Chrome veya Safari ile deneyin.");
        return;
      }

      const constraints: MediaStreamConstraints[] = [
        {
          audio: false,
          video: {
            facingMode: { exact: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        },
        {
          audio: false,
          video: { facingMode: { ideal: "environment" } },
        },
        { audio: false, video: true },
      ];

      let lastErr: unknown = null;
      for (const constraint of constraints) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraint);
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          const video = videoRef.current;
          if (!video) return;
          video.srcObject = stream;
          video.muted = true;
          video.setAttribute("playsinline", "true");
          video.setAttribute("webkit-playsinline", "true");
          await video.play();

          // Odometri motorunu başlat
          odometryTrackerRef.current = new FloorOdometryTracker(160, 120);

          setReady(true);
          setError(null);
          return;
        } catch (err) {
          lastErr = err;
        }
      }

      if (cancelled) return;
      const name = lastErr instanceof Error ? lastErr.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setError("Kamera izni reddedildi. Tarayıcı ayarlarından kameraya izin verip sayfayı yenileyin.");
      } else {
        setError("Kamera açılamadı. Lütfen kamera iznini kontrol edin.");
      }
    }

    void start();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, stopCamera]);

  // 2. Sayfa kaydırmasını kilitle
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // 3. Three.js WebGL Zemin AR Sahnesi Başlatma
  useEffect(() => {
    if (!open || !ready || !canvasRef.current) return;

    try {
      const controller = initWebGLFloorScene({
        canvas: canvasRef.current,
        rugImageUrl,
        widthCm: selectedSize.widthCm,
        lengthCm: selectedSize.lengthCm,
        initialPitch: orientationRef.current.pitch,
        initialRoll: orientationRef.current.roll,
      });

      sceneControllerRef.current = controller;
      floorAnchoredRef.current = false;
      alignFramesRef.current = 0;
      floorConfidenceRef.current = 0;
      setFloorAnchored(false);
      coachRef.current = "algila";
      setCoach("algila");
      setWebglActive(true);
      // Videodaki akış: önce perspektif ızgara, zemin algılanınca halı kilitlenir.
      controller.updateDimensions(selectedSize.widthCm, selectedSize.lengthCm);
      controller.setFurnitureEdgeBlend(edgeBlendRef.current);
      controller.setScale(1);
      controller.setRugVisible(false);
      controller.setGuideVisible(true);

      const handleResize = () => {
        if (canvasRef.current && controller) {
          controller.resize(canvasRef.current.clientWidth || window.innerWidth, canvasRef.current.clientHeight || window.innerHeight);
        }
      };
      window.addEventListener("resize", handleResize);

      return () => {
        window.removeEventListener("resize", handleResize);
        controller.dispose();
        sceneControllerRef.current = null;
        setWebglActive(false);
      };
    } catch {
      setWebglActive(false);
    }
  }, [open, ready, rugImageUrl, selectedSize.widthCm, selectedSize.lengthCm]);

  // 4. Sensör, Görsel Odometri ve 60 FPS Render Döngüsü
  useEffect(() => {
    if (!open) return;

    // iOS 13+ kontrolü
    if (
      typeof window !== "undefined" &&
      typeof (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> })
        .requestPermission === "function"
    ) {
      setNeedsIosPermission(true);
    }

    let animFrameId: number;

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.beta === null) return;

      const beta = e.beta;
      const gamma = e.gamma ?? 0;
      const alpha = e.alpha ?? orientationRef.current.alpha;
      const current = orientationRef.current;

      if (!current.hasOrientation) {
        current.alpha = alpha;
        current.beta = beta;
        current.gamma = gamma;
        current.hasOrientation = true;
      } else {
        current.alpha = lerpAngleDeg(current.alpha, alpha, 0.22);
        current.beta = applyLowPassFilter(current.beta, beta, 0.22);
        current.gamma = applyLowPassFilter(current.gamma, gamma, 0.22);
      }

      const targetPitch = calculateFloorPitch(current.beta);
      const targetRoll = calculateFloorRoll(current.gamma);
      current.pitch = applyLowPassFilter(current.pitch, targetPitch, 0.16);
      current.roll = applyLowPassFilter(current.roll, targetRoll, 0.16);

      setSensorActive(true);
      setNeedsIosPermission(false);
    };

    // 60 FPS senkron render döngüsü
    const updateLoop = () => {
      const curPitch = Number(orientationRef.current.pitch.toFixed(1));
      const curRoll = Number(orientationRef.current.roll.toFixed(1));

      if (!manualTiltMode) {
        setPitch(curPitch);
        setRoll(curRoll);
      }

      const gyroDriving = !manualTiltMode && orientationRef.current.hasOrientation;

      // Quick Look modunda halı dünyada sabit — odometri ile kaydırılmaz (iPhone hissi).
      frameCounterRef.current++;
      if (
        !quickLookMode &&
        !gyroDriving &&
        odometryEnabled &&
        frameCounterRef.current % 2 === 0 &&
        videoRef.current &&
        ready &&
        odometryTrackerRef.current &&
        sceneControllerRef.current
      ) {
        const odom = odometryTrackerRef.current.processFrame(videoRef.current, curPitch);
        if (odom.trackedCount > 0) {
          setTrackedPoints(odom.trackedCount);
        }
        if (odom.confidence >= 0.45 && (Math.abs(odom.dxMeters) > 0.001 || Math.abs(odom.dzMeters) > 0.001)) {
          sceneControllerRef.current.applyDisplacement(odom.dxMeters, odom.dzMeters);
        }
      }

      if (sceneControllerRef.current) {
        if (gyroDriving) {
          const screenAngle =
            typeof screen !== "undefined" && screen.orientation
              ? screen.orientation.angle
              : Number((window as Window & { orientation?: number }).orientation ?? 0);
          sceneControllerRef.current.updateDeviceOrientation(
            orientationRef.current.alpha,
            orientationRef.current.beta,
            orientationRef.current.gamma,
            screenAngle
          );
        } else {
          sceneControllerRef.current.updateOrientation(curPitch, curRoll);
        }

        const video = videoRef.current;
        if (!fovAppliedRef.current && video && video.videoWidth > 0) {
          sceneControllerRef.current.setVerticalFov(
            estimatePhoneVerticalFov(video.videoWidth, video.videoHeight)
          );
          fovAppliedRef.current = true;
        }

        // Oda ışığını gerçek zamanlı örnekle ve halıyı "kendi ışığında" zemine uyumla.
        if (
          video &&
          video.readyState >= 2 &&
          frameCounterRef.current % 18 === 0
        ) {
          try {
            const sampleW = 64;
            const sampleH = 48;
            if (!floorSampleCanvasRef.current) {
              floorSampleCanvasRef.current = document.createElement("canvas");
            }
            const sc = floorSampleCanvasRef.current;
            sc.width = sampleW;
            sc.height = sampleH;
            const sctx = sc.getContext("2d", { willReadFrequently: true });
            if (sctx) {
              sctx.drawImage(video, 0, 0, sampleW, sampleH);
              const px = sctx.getImageData(0, 0, sampleW, sampleH).data;
              const amb = sampleRoomAmbientLight(px, sampleW, sampleH);
              sceneControllerRef.current.updateAmbientLighting(amb.r, amb.g, amb.b);
            }
          } catch {
            // ışık örnekleme best-effort
          }
        }

        if (!floorAnchoredRef.current) {
          sceneControllerRef.current.setRugVisible(false);
          sceneControllerRef.current.setScale(1);
          sceneControllerRef.current.updateDimensions(
            selectedSize.widthCm,
            selectedSize.lengthCm
          );
          const onFloor = sceneControllerRef.current.updateFloorGuide();
          const lookDown = orientationRef.current.pitch;
          const elapsed = performance.now() - openStartedAtRef.current;

          // Kameradan zemin bölgesi örnekle (otomatik algılama).
          if (
            video &&
            video.readyState >= 2 &&
            frameCounterRef.current - lastFloorSampleRef.current >= 8
          ) {
            lastFloorSampleRef.current = frameCounterRef.current;
            try {
              const sampleW = 96;
              const sampleH = 72;
              if (!floorSampleCanvasRef.current) {
                floorSampleCanvasRef.current = document.createElement("canvas");
              }
              const sc = floorSampleCanvasRef.current;
              sc.width = sampleW;
              sc.height = sampleH;
              const sctx = sc.getContext("2d", { willReadFrequently: true });
              if (sctx) {
                sctx.drawImage(video, 0, 0, sampleW, sampleH);
                const pixels = sctx.getImageData(0, 0, sampleW, sampleH).data;
                const stats = sampleBottomRegionStats(pixels, sampleW, sampleH);
                const floorHit = detectFloorPlane({
                  platform: typeof navigator !== "undefined" ? navigator.userAgent : "",
                  hasGyroscope: orientationRef.current.hasOrientation,
                  imageBottomLuma: stats.luma,
                  imageBottomVariance: stats.variance,
                });
                floorConfidenceRef.current = floorHit.confidence;
              }
            } catch {
              // örnekleme best-effort
            }
          }

          // iPhone Quick Look gibi: zemin netleşmeden halı gelmez.
          const floorSeen = floorConfidenceRef.current >= 0.52;
          const lookingDown = lookDown >= 38;
          const gyroOk = orientationRef.current.hasOrientation;
          const readyToDrop = quickLookMode
            ? (lookingDown && (onFloor || floorSeen) && (gyroOk || elapsed > 800)) ||
              (floorSeen && lookingDown) ||
              (!gyroOk && elapsed > 1600 && onFloor)
            : (lookingDown && (onFloor || floorSeen)) ||
              floorSeen ||
              (!gyroOk && elapsed > 350) ||
              elapsed > 1200;

          const nextCoach: "ayarla" | "eg" | "algila" =
            !lookingDown && !floorSeen
              ? "ayarla"
              : floorSeen || onFloor
                ? "algila"
                : "eg";
          if (nextCoach !== coachRef.current) {
            coachRef.current = nextCoach;
            setCoach(nextCoach);
          }

          if (readyToDrop) {
            alignFramesRef.current += 1;
          } else {
            alignFramesRef.current = 0;
          }

          const framesNeeded = quickLookMode ? 10 : 4;
          if (alignFramesRef.current >= framesNeeded) {
            const placed = sceneControllerRef.current.autoPlaceOnFloor();
            if (placed) {
              floorAnchoredRef.current = true;
              setFloorAnchored(true);
              setScale(1);
              setOdometryEnabled(false);
              setSnapshotFeedback(
                `Halı yerde · ${selectedSize.widthCm}×${selectedSize.lengthCm} cm`
              );
              setTimeout(() => setSnapshotFeedback(null), 2400);
            }
          }
        } else {
          sceneControllerRef.current.setRugVisible(true);
          sceneControllerRef.current.setGuideVisible(false);
          // Gerçek ürün ölçüsü — elle büyütme/küçültme yok.
          sceneControllerRef.current.setScale(1);
        }
        sceneControllerRef.current.setUserRotation(userRotation);
        sceneControllerRef.current.render();
      }

      animFrameId = requestAnimationFrame(updateLoop);
    };

    window.addEventListener("deviceorientation", handleOrientation, { passive: true });
    animFrameId = requestAnimationFrame(updateLoop);

    return () => {
      window.removeEventListener("deviceorientation", handleOrientation);
      cancelAnimationFrame(animFrameId);
    };
  }, [
    open,
    manualTiltMode,
    scale,
    userRotation,
    odometryEnabled,
    ready,
    selectedSize.widthCm,
    selectedSize.lengthCm,
    quickLookMode,
  ]);

  // iOS İzin Talebi
  const handleEnableSensor = async () => {
    const granted = await requestDeviceOrientationPermission();
    if (granted) {
      setNeedsIosPermission(false);
      setSensorActive(true);
    } else {
      setManualTiltMode(true);
    }
  };

  // Ölçü Değiştirme
  const anchorRugToFloor = () => {
    odometryTrackerRef.current?.reset();
    sceneControllerRef.current?.updateDimensions(
      selectedSize.widthCm,
      selectedSize.lengthCm
    );
    sceneControllerRef.current?.setScale(1);
    const placed = sceneControllerRef.current?.autoPlaceOnFloor() ?? false;
    if (placed) {
      floorAnchoredRef.current = true;
      setFloorAnchored(true);
      setScale(1);
      setSnapshotFeedback(
        `Halı yerde · ${selectedSize.widthCm}×${selectedSize.lengthCm} cm`
      );
    } else {
      setSnapshotFeedback("Zemin algılanamadı — tekrar dene");
    }
    setTimeout(() => setSnapshotFeedback(null), 2200);
  };

  const handleSelectSize = (size: RugSize) => {
    setSelectedSize(size);
    setShowSizePicker(false);
    if (sceneControllerRef.current) {
      sceneControllerRef.current.updateDimensions(size.widthCm, size.lengthCm);
      sceneControllerRef.current.setGizmoVisible(true);
      if (gizmoTimeoutRef.current) clearTimeout(gizmoTimeoutRef.current);
      gizmoTimeoutRef.current = setTimeout(() => {
        sceneControllerRef.current?.setGizmoVisible(false);
      }, 1800);
    }
  };

  const handleSelectSwatch = (swatch: LiveRugSwatch) => {
    const resolvedUrl = resolveCleanTextureUrl(swatch.sku, swatch.imageUrl);
    setActiveRug({
      id: swatch.id,
      name: swatch.name,
      price: swatch.price,
      imageUrl: resolvedUrl,
    });
    setImageFailed(false);
    if (sceneControllerRef.current) {
      if (resolvedUrl) {
        sceneControllerRef.current.updateRugTexture(resolvedUrl);
      }
      sceneControllerRef.current.updateDimensions(swatch.widthCm, swatch.lengthCm);
      sceneControllerRef.current.setGizmoVisible(true);
      if (gizmoTimeoutRef.current) clearTimeout(gizmoTimeoutRef.current);
      gizmoTimeoutRef.current = setTimeout(() => {
        sceneControllerRef.current?.setGizmoVisible(false);
      }, 1200);
    }
    setSelectedSize({
      label: formatRugSize(swatch.widthCm, swatch.lengthCm),
      widthCm: swatch.widthCm,
      lengthCm: swatch.lengthCm,
    });
  };

  const handleFloorPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!floorAnchored || !sceneControllerRef.current) return;
    isDraggingRef.current = true;
    sceneControllerRef.current.setRugPositionFromScreen(
      e.clientX,
      e.clientY,
      window.innerWidth,
      window.innerHeight
    );
  };

  const handleFloorPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || !floorAnchored || !sceneControllerRef.current) return;
    sceneControllerRef.current.setRugPositionFromScreen(
      e.clientX,
      e.clientY,
      window.innerWidth,
      window.innerHeight
    );
  };

  const handleFloorPointerUp = () => {
    isDraggingRef.current = false;
  };

  const handleCycleEdgeBlend = () => {
    const next = edgeBlend >= 0.85 ? 0.0 : edgeBlend >= 0.55 ? 0.95 : 0.62;
    edgeBlendRef.current = next;
    setEdgeBlend(next);
    sceneControllerRef.current?.setFurnitureEdgeBlend(next);
    setSnapshotFeedback(
      next === 0
        ? "Koltuk altı gölge: Kapalı"
        : next >= 0.9
          ? "Koltuk altı gölge: Derin"
          : "Koltuk altı gölge: Doğal"
    );
    setTimeout(() => setSnapshotFeedback(null), 1600);
  };

  // 5. Fotoğraf Çekme & Paylaşma (Snapshot & Web Share API)
  const handleCaptureSnapshot = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    setSnapshotFeedback("Hazırlanıyor…");

    try {
      const video = videoRef.current;
      const webgl = canvasRef.current;
      const captureCanvas = document.createElement("canvas");
      captureCanvas.width = video.videoWidth || 1280;
      captureCanvas.height = video.videoHeight || 720;
      const ctx = captureCanvas.getContext("2d");
      if (!ctx) return;

      // 1. Arka plan kamerasını çiz
      ctx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);

      // 2. 3D WebGL katmanını üstüne çiz
      ctx.drawImage(webgl, 0, 0, captureCanvas.width, captureCanvas.height);

      // 3. Marka Filigranı & Ölçü Bilgisi
      ctx.save();
      ctx.fillStyle = "rgba(0, 0, 0, 0.65)";
      ctx.beginPath();
      ctx.roundRect(24, captureCanvas.height - 68, 260, 44, 12);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 15px sans-serif";
      ctx.fillText(`RugVision • ${activeRug.name}`, 38, captureCanvas.height - 42);

      ctx.fillStyle = "#D9603B";
      ctx.font = "bold 12px sans-serif";
      ctx.fillText(
        `${selectedSize.widthCm}×${selectedSize.lengthCm} cm${activeRug.price ? ` · ${formatTryPrice(activeRug.price)}` : ""}`,
        38,
        captureCanvas.height - 28
      );
      ctx.restore();

      // 4. PNG Blob oluştur
      const blob = await new Promise<Blob | null>((resolve) =>
        captureCanvas.toBlob(resolve, "image/png")
      );
      if (!blob) return;

      const filename = `${activeRug.name ? activeRug.name.replace(/\s+/g, "-") : "Hali"}-Odamda.png`;
      const file = new File([blob], filename, { type: "image/png" });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `${activeRug.name} — Odamda Gör`,
          text: `Bu halı odamda nasıl durdu? (${selectedSize.widthCm}×${selectedSize.lengthCm} cm)`,
          files: [file],
        });
        setSnapshotFeedback("Paylaşıldı! ✅");
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        setSnapshotFeedback("Fotoğraf indirildi! 📥");
      }
    } catch {
      setSnapshotFeedback(null);
    } finally {
      setTimeout(() => setSnapshotFeedback(null), 2500);
    }
  };

  if (!open) return null;

  const aspect = selectedSize.widthCm > 0 && selectedSize.lengthCm > 0
    ? selectedSize.widthCm / selectedSize.lengthCm
    : 160 / 230;

  // Mevcut ebat seçenekleri (Orijinal + standart presetler)
  const availableSizes: RugSize[] = [
    { label: `${widthCm}×${lengthCm}`, widthCm, lengthCm },
    ...RUG_SIZE_PRESETS.filter((p) => p.widthCm !== widthCm || p.lengthCm !== lengthCm),
  ];

  return (
    <div
      className="fixed inset-0 z-[10000] bg-black select-none overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="3D WebGL Zemin AR Sahnesi"
    >
      {/* 1. Arka Plan Kamera Akışı */}
      <video
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover pointer-events-none"
        playsInline
        muted
        autoPlay
      />

      {/* 2. Three.js Şeffaf WebGL Zemin Katmanı */}
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 h-full w-full z-10 pointer-events-none ${
          webglActive ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* 2.5 Dokunarak / Sürükleyerek Koltuk Altına Hizalama Katmanı */}
      {floorAnchored && !error && (
        <div
          className="absolute inset-0 z-15 touch-none cursor-grab active:cursor-grabbing"
          onPointerDown={handleFloorPointerDown}
          onPointerMove={handleFloorPointerMove}
          onPointerUp={handleFloorPointerUp}
          onPointerCancel={handleFloorPointerUp}
          aria-label="Halıyı koltuk altına hizalamak için dokun veya sürükle"
        />
      )}

      {/* 3. CSS Fallback Katmanı — WebGL yoksa devreye girer */}
      {!webglActive && !error && floorAnchored && (
        <div
          className="absolute left-1/2 bottom-[18%] z-10 pointer-events-none will-change-transform"
          style={{
            width: `min(76vw, 320px)`,
            aspectRatio: `${aspect}`,
            transform: buildRugCssTransform({
              offsetX: 0,
              offsetY: 0,
              scale: 1,
              pitchDeg: pitch,
              rollDeg: roll,
              userRotationDeg: userRotation,
            }),
            transformOrigin: "center bottom",
          }}
        >
          <div className="relative h-full w-full">
            <div className="absolute -inset-2 -bottom-4 bg-black/40 blur-md rounded-lg pointer-events-none" />
            {activeRug.imageUrl && !imageFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={activeRug.imageUrl}
                alt={activeRug.name}
                draggable={false}
                onError={() => setImageFailed(true)}
                className="relative h-full w-full object-fill rounded-sm shadow-2xl ring-1 ring-white/15"
              />
            ) : (
              <div
                className="relative h-full w-full rounded-sm border-2 border-amber-100/70 shadow-2xl"
                style={{
                  background:
                    "repeating-linear-gradient(45deg, #8a5a2b 0 14px, #a8703a 14px 28px)",
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* Hata Bildirimi */}
      {error && (
        <div className="absolute inset-x-4 top-1/3 z-20 rounded-2xl bg-zinc-900/95 p-6 text-center text-sm text-white shadow-xl border border-white/10">
          <p className="font-medium">{error}</p>
        </div>
      )}

      {/* Yükleniyor Göstergesi */}
      {!ready && !error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/65 text-sm text-white gap-3">
          <div className="w-8 h-8 border-3 border-white border-t-transparent rounded-full animate-spin" />
          <p className="font-medium">Kamera açılıyor — zemin taranacak…</p>
        </div>
      )}

      {!floorAnchored && ready && !error && (
        <div className="pointer-events-none absolute inset-x-5 top-20 z-40 text-center">
          <div className="mx-auto max-w-xs rounded-2xl bg-[#1c1916]/84 px-4 py-2.5 text-white shadow-2xl backdrop-blur-md border border-white/10">
            <p className="text-xs font-semibold">
              <span className="text-[#D9603B]">
                {coach === "algila"
                  ? "Izgara hazır"
                  : coach === "eg"
                    ? "Biraz daha yere bak"
                    : "Zemini tara"}
              </span>{" "}
              <span className="text-white/95">
                {coach === "algila"
                  ? "— halı koltuk önüne kilitleniyor."
                  : "— telefonu koltuk ayaklarının önüne tut."}
              </span>
            </p>
          </div>
        </div>
      )}

      {/* Fotoğraf Bildirim Rozeti (Toast) */}
      {snapshotFeedback && (
        <div className="absolute top-44 left-1/2 -translate-x-1/2 z-50 rounded-full bg-[#1c1916]/92 text-white border border-white/15 px-4 py-1.5 text-xs font-semibold shadow-2xl">
          {snapshotFeedback}
        </div>
      )}

      {/* Üst Bilgi & Video Stili HUD Çubuğu */}
      <div className="absolute inset-x-0 top-0 z-30 flex flex-col gap-2.5 p-4 pt-5 pointer-events-none">
        {/* 1) Üst koyu hap çubuk: ● CANLI KAMERA AR   |   200 × 290 cm */}
        <div className="flex items-center gap-2 pointer-events-auto">
          <div className="flex-1 flex items-center justify-between rounded-full bg-[#1c1916]/88 backdrop-blur-md px-4 py-2 border border-white/10 shadow-xl">
            <div className="inline-flex items-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full animate-pulse"
                style={{ backgroundColor: buttonColor || "#D9603B" }}
              />
              <span className="text-[11px] font-bold tracking-wider uppercase text-white">
                CANLI KAMERA AR
              </span>
            </div>
            <span
              className="text-xs font-bold tabular-nums"
              style={{ color: buttonColor || "#D9603B" }}
            >
              {selectedSize.widthCm} × {selectedSize.lengthCm} cm
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[#1c1916]/88 backdrop-blur-md px-3.5 py-2 text-xs font-semibold text-white border border-white/15 active:scale-95 transition-transform shadow-xl"
          >
            Kapat
          </button>
        </div>

        {/* 2) Halı kilitlenince görünen beyaz yüzen ürün kartı (video 0:15 stili) */}
        {floorAnchored && (
          <div className="rounded-2xl bg-[#faf7f2]/96 backdrop-blur-md px-4 py-3 shadow-2xl border border-black/5 flex items-center justify-between gap-3 pointer-events-auto">
            <div className="min-w-0">
              <p className="text-sm font-bold text-[#1c1916] truncate">
                {activeRug.name}
              </p>
              <p className="text-xs font-medium text-[#3d6b4f] flex items-center gap-1 mt-0.5">
                <span>✓</span>
                <span>Zemine kilitlendi</span>
              </p>
            </div>
            {activeRug.price && (
              <p
                className="text-base font-extrabold tabular-nums flex-shrink-0"
                style={{ color: buttonColor || "#D9603B" }}
              >
                {formatTryPrice(activeRug.price)}
              </p>
            )}
          </div>
        )}

        {/* 3) Hızlı ebat seçici haplar (video 0:19–0:23 stili) */}
        {floorAnchored && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none pointer-events-auto">
            {availableSizes.slice(0, 4).map((size) => {
              const active = isSameRugSize(size, selectedSize);
              return (
                <button
                  key={`top-${size.widthCm}x${size.lengthCm}`}
                  type="button"
                  onClick={() => handleSelectSize(size)}
                  className={`flex-1 min-w-[92px] px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all border shadow-md ${
                    active
                      ? "text-white border-white/30 scale-[1.02]"
                      : "bg-[#1c1916]/84 text-white/90 border-white/10 hover:bg-[#1c1916]"
                  }`}
                  style={
                    active
                      ? { backgroundColor: buttonColor || "#D9603B" }
                      : undefined
                  }
                >
                  {size.widthCm} × {size.lengthCm}
                </button>
              );
            })}
          </div>
        )}

        {/* iOS sensör izni */}
        {needsIosPermission && !sensorActive && !manualTiltMode && (
          <button
            type="button"
            onClick={handleEnableSensor}
            className="self-start pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-amber-500/95 text-black font-semibold px-3.5 py-1.5 text-xs shadow-lg active:scale-95 transition-transform"
          >
            🧭 Sensörü Etkinleştir
          </button>
        )}
      </div>

      {/* Canlı Desen Karşılaştırma Çubuğu (video 0:18–0:23 stili) */}
      {floorAnchored && siblingRugs.length > 1 && (
        <div className="absolute inset-x-0 bottom-24 z-30 flex justify-center px-4 pointer-events-none">
          <div className="pointer-events-auto inline-flex items-center gap-2.5 rounded-full bg-[#1c1916]/82 backdrop-blur-md px-3.5 py-2 border border-white/15 shadow-2xl overflow-x-auto max-w-full scrollbar-none">
            {siblingRugs.slice(0, 6).map((swatch) => {
              const active = swatch.id === activeRug.id;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  onClick={() => handleSelectSwatch(swatch)}
                  title={`${swatch.name} (${swatch.widthCm}×${swatch.lengthCm} cm)`}
                  className={`relative w-11 h-11 rounded-full overflow-hidden flex-shrink-0 transition-transform active:scale-95 ${
                    active ? "scale-110 ring-2 ring-[#D9603B] ring-offset-2 ring-offset-[#1c1916]" : "opacity-85 hover:opacity-100 ring-1 ring-white/25"
                  }`}
                >
                  {swatch.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={resolveCleanTextureUrl(swatch.sku, swatch.imageUrl)}
                      alt={swatch.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="flex w-full h-full items-center justify-center bg-[#8a5a2b] text-[10px] font-bold text-white">
                      {swatch.sku.slice(-3)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Ölçü Seçici Açılır Çubuğu */}
      {showSizePicker && (
        <div className="absolute inset-x-4 bottom-24 z-40 bg-zinc-900/95 backdrop-blur-xl border border-white/15 rounded-2xl p-3 shadow-2xl flex flex-col gap-2 pointer-events-auto">
          <div className="flex items-center justify-between text-xs text-zinc-400 px-1">
            <span>Halı Ölçüsü Seçin:</span>
            <button
              type="button"
              onClick={() => setShowSizePicker(false)}
              className="text-white hover:text-zinc-300 font-bold text-xs"
            >
              ✕
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
            {availableSizes.map((size) => {
              const active = isSameRugSize(size, selectedSize);
              return (
                <button
                  key={`${size.widthCm}x${size.lengthCm}`}
                  type="button"
                  onClick={() => handleSelectSize(size)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                    active
                      ? "bg-white text-black shadow-lg scale-105"
                      : "bg-black/50 text-white/80 border border-white/15 hover:bg-white/20"
                  }`}
                >
                  {size.widthCm}×{size.lengthCm} cm
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Manuel Eğim Sürgüsü */}
      {manualTiltMode && (
        <div className="absolute inset-x-6 bottom-24 z-30 flex items-center gap-3 bg-black/65 backdrop-blur-md px-4 py-2.5 rounded-full border border-white/15 pointer-events-auto">
          <span className="text-xs text-white/80 whitespace-nowrap">Zemin Açısı:</span>
          <input
            type="range"
            min="20"
            max="75"
            value={pitch}
            onChange={(e) => {
              const val = Number(e.target.value);
              setPitch(val);
              orientationRef.current.pitch = val;
            }}
            className="w-full accent-white h-1.5 bg-zinc-700 rounded-lg cursor-pointer"
          />
          <span className="text-xs text-white font-mono w-8">{Math.round(pitch)}°</span>
        </div>
      )}

      {/* Alt Hızlı Kontrol Düğmeleri */}
      <div className="absolute inset-x-0 bottom-0 z-30 flex items-center justify-between gap-1.5 p-3 pb-[max(env(safe-area-inset-bottom),20px)] bg-gradient-to-t from-[#1c1916]/95 via-[#1c1916]/55 to-transparent pointer-events-auto">
        {/* Ölçü Seçici Düğmesi */}
        <button
          type="button"
          onClick={() => setShowSizePicker((prev) => !prev)}
          className="flex items-center gap-1 rounded-full bg-[#1c1916]/85 backdrop-blur-md border border-white/20 px-2.5 py-2 text-[11px] font-semibold text-white active:scale-95 transition-transform"
        >
          <span>📐 {selectedSize.widthCm}×{selectedSize.lengthCm}</span>
        </button>

        {/* Koltuk Altı Gölge (AO) */}
        <button
          type="button"
          onClick={handleCycleEdgeBlend}
          className="flex items-center gap-1 rounded-full bg-[#1c1916]/85 backdrop-blur-md border border-white/20 px-2.5 py-2 text-[11px] font-semibold text-white active:scale-95 transition-transform"
          title="Koltuk altı temas gölgesi"
        >
          <span>Gölge</span>
        </button>

        {/* 45° Çevir Düğmesi */}
        <button
          type="button"
          onClick={() => setUserRotation((r) => (r + 45) % 360)}
          className="flex items-center gap-1 rounded-full bg-[#1c1916]/85 backdrop-blur-md border border-white/20 px-2.5 py-2 text-[11px] font-semibold text-white active:scale-95 transition-transform"
        >
          🔄 45°
        </button>

        {/* Fotoğraf Çek / Paylaş Butonu */}
        <button
          type="button"
          onClick={handleCaptureSnapshot}
          className="flex items-center gap-1 rounded-full text-white font-bold text-[11px] px-3 py-2 shadow-lg active:scale-95 transition-transform"
          style={{ backgroundColor: buttonColor || "#D9603B" }}
        >
          <span>📸 Paylaş</span>
        </button>

        {/* Yeniden algıla */}
        <button
          type="button"
          onClick={() => {
            floorAnchoredRef.current = false;
            setFloorAnchored(false);
            alignFramesRef.current = 0;
            setScale(1);
            anchorRugToFloor();
          }}
          className="rounded-full bg-[#faf7f2] text-[#1c1916] px-2.5 py-2 text-[11px] font-bold active:scale-95 transition-transform"
        >
          Hizala
        </button>
      </div>
    </div>
  );
}
