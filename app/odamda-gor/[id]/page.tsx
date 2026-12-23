import Link from "next/link";
import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/prisma";
import {
  ODAMDA_GOR_CACHE_TAG,
  ODAMDA_GOR_REVALIDATE_SEC,
} from "@/lib/cache-tags";
import ArViewerClient from "./ar-viewer-client";
import { buildIosSrc, buildViewerGlbSrc } from "@/lib/model-urls";

const FALLBACK_MODEL_URL = "https://modelviewer.dev/shared-assets/models/Astronaut.glb";

async function loadRugForViewer(id: string) {
  const includeMerchant = {
    merchant: {
      select: {
        id: true,
        name: true,
        widgetSettings: true,
      },
    },
  };

  // 1. Direct match by Rug ID
  const direct = await prisma.rug.findUnique({
    where: { id },
    include: includeMerchant,
  });
  if (direct) return direct;

  // 2. Match by SKU
  const bySku = await prisma.rug.findFirst({
    where: { sku: id },
    include: includeMerchant,
  });
  if (bySku) return bySku;

  // 3. Match by Slug
  const bySlug = await prisma.rug.findFirst({
    where: { slug: id },
    include: includeMerchant,
  });
  if (bySlug) return bySlug;

  // 4. Fallback: If id is a merchantId (e.g. cmqgswc5a000004lanqoxc666), load their first active rug
  const byMerchant = await prisma.rug.findFirst({
    where: { merchantId: id, status: "ACTIVE" },
    include: includeMerchant,
    orderBy: { createdAt: "asc" },
  });
  if (byMerchant) return byMerchant;

  // 5. Ultimate fallback: load first active rug so public link never dead-ends
  return prisma.rug.findFirst({
    where: { status: "ACTIVE" },
    include: includeMerchant,
    orderBy: { createdAt: "asc" },
  });
}

const getRugForViewer = process.env.NODE_ENV === "development"
  ? loadRugForViewer
  : unstable_cache(loadRugForViewer, ["odamda-gor-rug"], {
      revalidate: ODAMDA_GOR_REVALIDATE_SEC,
      tags: [ODAMDA_GOR_CACHE_TAG],
    });

export default async function OdamdaGorPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ embed?: string; mobile?: string; live?: string; tab?: string }>;
}) {
  const { id } = await params;
  const { embed, mobile, live, tab } = await searchParams;
  const isMobile = mobile === "1" || mobile === "true";
  const isEmbed = embed === "1" || embed === "true" || isMobile;
  const autoLiveCamera = live === "1" || live === "true";
  const initialTab = tab === "photo" || tab === "ai" ? "photo" : "ar";

  const rug = await getRugForViewer(id);

  if (!rug) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-12">
        <h1 className="text-2xl font-semibold">Hali bulunamadi</h1>
        <p className="mt-3 text-zinc-600 dark:text-zinc-300">
          Bu urun silinmis veya gecersiz bir baglanti olabilir.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex rounded-md bg-black px-4 py-2 text-white dark:bg-white dark:text-black"
        >
          Ana sayfaya don
        </Link>
      </main>
    );
  }

  // Prioritize new model fields if they exist, fallback to model3dUrl.
  // GLB/USDZ always via same-origin proxy for Quick Look + Scene Viewer.
  const sourceGlb = rug.modelGlbUrl || rug.model3dUrl || FALLBACK_MODEL_URL;
  const glbUrl = buildViewerGlbSrc(sourceGlb);
  const usdzUrl =
    buildIosSrc(sourceGlb) ||
    (rug.modelUsdzUrl
      ? rug.modelUsdzUrl.startsWith("/models/")
        ? `/api/v1/ar/usdz/${rug.modelUsdzUrl.split("/").pop()}`
        : rug.modelUsdzUrl
      : undefined);
  const posterUrl = rug.modelPosterUrl || rug.coverImage || "";
  const thicknessMm = rug.thicknessMm || 8;
  const hasARModel = rug.hasARModel ?? !!(rug.model3dUrl || rug.modelGlbUrl);

  const isFallbackModel = !rug.model3dUrl && !rug.modelGlbUrl;
  const buttonText = rug.merchant.widgetSettings?.buttonText || "HEMEN ODANDA GÖR";
  const buttonColor = rug.merchant.widgetSettings?.buttonColor || "#111827";
  const borderRadius = rug.merchant.widgetSettings?.borderRadius ?? 9999;

  const siblingRows = await prisma.rug.findMany({
    where: { merchantId: rug.merchant.id, status: "ACTIVE" },
    select: {
      id: true,
      name: true,
      sku: true,
      price: true,
      widthCm: true,
      lengthCm: true,
      coverImage: true,
      modelPosterUrl: true,
    },
    orderBy: { createdAt: "asc" },
    take: 8,
  });

  const siblingRugs = siblingRows.map((item) => ({
    id: item.id,
    name: item.name,
    sku: item.sku,
    price: item.price.toString(),
    widthCm: item.widthCm,
    lengthCm: item.lengthCm,
    imageUrl: item.coverImage || item.modelPosterUrl || "",
  }));

  const viewer = (
    <ArViewerClient
      glbUrl={glbUrl}
      usdzUrl={usdzUrl}
      posterUrl={posterUrl}
      coverImage={rug.coverImage || undefined}
      name={rug.name}
      price={rug.price.toString()}
      siblingRugs={siblingRugs}
      merchantId={rug.merchant.id}
      merchantName={rug.merchant.name}
      rugId={rug.id}
      sku={rug.sku}
      slug={rug.slug}
      widthCm={rug.widthCm}
      lengthCm={rug.lengthCm}
      thicknessMm={thicknessMm}
      hasARModel={hasARModel}
      buttonText={buttonText}
      buttonColor={buttonColor}
      borderRadius={borderRadius}
      embed={isEmbed}
      mobile={isMobile}
      autoLiveCamera={autoLiveCamera}
      initialTab={initialTab}
    />
  );

  if (isEmbed) {
    return <main className="min-h-screen p-3">{viewer}</main>;
  }

  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <div className="mb-6">
        <p className="text-sm text-zinc-500">RugVision AR Demo</p>
        <h1 className="text-3xl font-semibold">{rug.name}</h1>
        <p className="mt-1 text-zinc-600 dark:text-zinc-300">
          {rug.widthCm} x {rug.lengthCm} cm • {rug.price.toString()} TL
        </p>
        {isFallbackModel && (
          <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Bu urunde `model3dUrl` olmadigi icin demo modeli (astronot) gosteriliyor. Gercek
            haliyi gormek icin urune bir GLB/GLTF model URL&apos;i eklemelisin.
          </p>
        )}
      </div>

      {viewer}
    </main>
  );
}
