import { NextRequest } from "next/server";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { apiOk, HttpError, toErrorResponse } from "@/lib/api";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 60;

const requestSchema = z.object({
  roomImageDataUrl: z.string().min(64).max(12_000_000),
  rugImageUrl: z.string().min(1).max(2048),
  rugName: z.string().min(1).max(160),
  widthCm: z.number().min(40).max(600),
  lengthCm: z.number().min(40).max(800),
  kvkkAccepted: z.literal(true),
});

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i.exec(dataUrl);
  if (!match) {
    throw new HttpError(
      "UNPROCESSABLE",
      "Gecersiz oda fotografi formati. PNG, JPG veya WebP yukleyin."
    );
  }
  const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  return { mimeType, base64: match[2] };
}

async function loadRugImageBase64(
  rugImageUrl: string,
  origin: string
): Promise<{ mimeType: string; base64: string }> {
  // 1) Yerel /rug-textures/ veya /rug-covers/ dosyası ise diskten hızlı oku
  if (rugImageUrl.startsWith("/")) {
    const cleanRel = path.normalize(rugImageUrl).replace(/^(\.\.(\/|\\|$))+/, "");
    const localPath = path.join(process.cwd(), "public", cleanRel);
    try {
      const buf = await fs.readFile(localPath);
      const ext = path.extname(localPath).toLowerCase();
      const mimeType =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".webp"
            ? "image/webp"
            : "image/png";
      return { mimeType, base64: buf.toString("base64") };
    } catch {
      // fetch fallback
    }
  }

  const absolute = /^https?:\/\//i.test(rugImageUrl)
    ? rugImageUrl
    : new URL(rugImageUrl, origin).toString();
  const res = await fetch(absolute, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new HttpError("INTERNAL", "Hali dokusu yuklenemedi.");
  }
  const contentType = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
  const buf = Buffer.from(await res.arrayBuffer());
  return { mimeType: contentType, base64: buf.toString("base64") };
}

export function buildRugPlacementPrompt(
  rugName: string,
  widthCm: number,
  lengthCm: number
): string {
  return [
    "You are an expert architectural interior photo editor.",
    "Task: Replace ONLY the existing rug on the floor of the FIRST image (the user's room photo) with the exact rug shown in the SECOND image (the clean rug product texture).",
    `Product: ${rugName}. Real-world dimensions: ${widthCm} cm x ${lengthCm} cm.`,
    "Strict rules:",
    "1. Preserve the ENTIRE room EXACTLY as it is — DO NOT change the color, shape, fabric, or position of any sofa, bed, armchair, coffee table, side table, curtain, window, wall, cabinet, floor wood planks, or lighting.",
    "2. Lay the new rug completely flat on the floor plane matching the exact room perspective and vanishing point.",
    "3. Realistic occlusion: place the new rug UNDER the legs and bottom edges of any sofa, bed, armchair, coffee table, or furniture resting on or near the rug area.",
    "4. Match the room's natural sunlight, shadows, warm/cool color temperature, and soft contact shadows beneath furniture edges.",
    "5. Reproduce the SECOND image's exact pattern, border, colors, and woven texture faithfully with zero invented logos, text, watermarks, or circular badges.",
    "6. Output ONLY the edited photorealistic room photograph with identical framing and aspect ratio.",
  ].join("\n");
}

export async function POST(request: NextRequest) {
  try {
    enforceRateLimit(`ai-vis:${clientIp(request)}`, 6, 10 * 60 * 1000);

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    const raw = await request.json().catch(() => {
      throw new HttpError("UNPROCESSABLE", "Gecersiz JSON istegi.");
    });
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(
        "UNPROCESSABLE",
        "Lutfen oda fotografi yukleyin ve KVKK onay kutusunu isaretleyin."
      );
    }

    if (!apiKey) {
      return apiOk({
        ok: false,
        needsApiKey: true,
        provider: "gemini",
        message:
          "AI oda yerlestirme servisi henuz yapilandirilmadi. Vercel ortam degiskenlerine GEMINI_API_KEY ekleyip yeniden yayinladiginizda tam otomatik Oncesi/Sonrasi AI yerlestirme aktif olur.",
      });
    }

    const { roomImageDataUrl, rugImageUrl, rugName, widthCm, lengthCm } = parsed.data;
    const roomImg = parseDataUrl(roomImageDataUrl);
    const rugImg = await loadRugImageBase64(rugImageUrl, request.nextUrl.origin);
    const prompt = buildRugPlacementPrompt(rugName, widthCm, lengthCm);

    const preferredModel = (process.env.GEMINI_IMAGE_MODEL || "gemini-nano-banana-3").trim();
    const modelCandidates = Array.from(
      new Set([preferredModel, "gemini-3.1-flash-image", "gemini-2.5-flash-image"])
    );

    const requestBody = JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: roomImg.mimeType,
                data: roomImg.base64,
              },
            },
            {
              inlineData: {
                mimeType: rugImg.mimeType,
                data: rugImg.base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE", "TEXT"],
      },
    });

    let lastStatus = 0;
    let lastErrorText = "";
    let usedModel = preferredModel;
    let imagePart: { inlineData?: { mimeType?: string; data?: string } } | undefined;

    for (const candidate of modelCandidates) {
      usedModel = candidate;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const geminiRes = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45_000),
        body: requestBody,
      });

      if (!geminiRes.ok) {
        lastStatus = geminiRes.status;
        lastErrorText = await geminiRes.text().catch(() => "");
        console.warn(`[ai/visualize-rug] ${candidate} failed (${geminiRes.status}):`, lastErrorText.slice(0, 200));
        // 503/429/404 gibi durumlarda sonraki modele otomatik düş
        if (geminiRes.status === 503 || geminiRes.status === 429 || geminiRes.status === 404) {
          continue;
        }
        break;
      }

      const payload = (await geminiRes.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        }>;
      };
      const parts = payload.candidates?.[0]?.content?.parts || [];
      imagePart = parts.find((p) => p.inlineData?.data);
      if (imagePart?.inlineData?.data) {
        break;
      }
    }

    if (!imagePart?.inlineData?.data) {
      console.error("[ai/visualize-rug] All models failed:", lastStatus, lastErrorText.slice(0, 300));
      throw new HttpError(
        "INTERNAL",
        "AI gorsel olusturma servisi su an yanit vermiyor. Lutfen biraz sonra tekrar deneyin."
      );
    }

    const outMime = imagePart.inlineData.mimeType || "image/png";
    return apiOk({
      ok: true,
      provider: "gemini",
      model: usedModel,
      resultDataUrl: `data:${outMime};base64,${imagePart.inlineData.data}`,
      widthCm,
      lengthCm,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
