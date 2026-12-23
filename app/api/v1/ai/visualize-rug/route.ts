import { NextRequest } from "next/server";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { apiOk, HttpError, toErrorResponse } from "@/lib/api";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/http";
import {
  DEFAULT_FLOOR_QUAD,
  DEFAULT_LIGHTING,
  validateAndNormalizeFloorQuad,
  type NormQuad,
  type RoomLightingHints,
} from "@/lib/photo-rug-composer";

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

export function buildFloorAnalysisPrompt(widthCm: number, lengthCm: number): string {
  return [
    "Analyze this room photograph to place a rectangular area rug flat on the visible floor.",
    `Target rug size: ${widthCm} cm x ${lengthCm} cm.`,
    "Rules for the 4 normalized (0.0 to 1.0) floor corners where the rug should sit:",
    "- tl (top-left) and tr (top-right): aligned right along the front floor base of the main sofa/bed/furniture (or the back edge of any existing floor rug). Never overlap upward onto the sofa seat or walls.",
    "- bl (bottom-left) and br (bottom-right): wider than tl/tr following the room's true floor perspective toward the bottom of the frame.",
    "- If an existing rug is visible on the floor, match its exact floor plane perspective and cover it cleanly.",
    "- Keep all coordinates inside [0.02, 0.98].",
    "Return ONLY raw JSON (no markdown, no explanation) with this exact schema:",
    '{"tl":{"x":0.18,"y":0.46},"tr":{"x":0.82,"y":0.46},"br":{"x":0.95,"y":0.92},"bl":{"x":0.05,"y":0.92},"brightness":0.95,"warmth":"warm"|"neutral"|"cool","lightDirection":"left"|"right"|"top"|"even","backEdgeShadow":0.6}',
  ].join("\n");
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function analyzeFloorWithFreeGeminiVision(
  apiKey: string,
  roomImg: { mimeType: string; base64: string },
  widthCm: number,
  lengthCm: number
): Promise<{
  quad: NormQuad;
  lighting: RoomLightingHints;
  model: string;
} | null> {
  const visionModels = [
    "gemini-2.5-flash",
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-flash-lite-latest",
  ];
  const body = JSON.stringify({
    contents: [
      {
        role: "user",
        parts: [
          { text: buildFloorAnalysisPrompt(widthCm, lengthCm) },
          { inlineData: { mimeType: roomImg.mimeType, data: roomImg.base64 } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
    },
  });

  for (const model of visionModels) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20_000),
        body,
      });
      if (!res.ok) continue;

      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const parsed = extractJsonObject(text);
      if (!parsed) continue;

      const quad = validateAndNormalizeFloorQuad(parsed as Partial<NormQuad>);
      const rawBrightness = Number(parsed.brightness);
      const rawShadow = Number(parsed.backEdgeShadow);
      const warmth =
        parsed.warmth === "warm" || parsed.warmth === "cool" || parsed.warmth === "neutral"
          ? parsed.warmth
          : DEFAULT_LIGHTING.warmth;
      const lightDirection =
        parsed.lightDirection === "left" ||
        parsed.lightDirection === "right" ||
        parsed.lightDirection === "top" ||
        parsed.lightDirection === "even"
          ? parsed.lightDirection
          : DEFAULT_LIGHTING.lightDirection;

      return {
        quad,
        lighting: {
          brightness: Number.isFinite(rawBrightness)
            ? Math.max(0.65, Math.min(1.18, rawBrightness))
            : DEFAULT_LIGHTING.brightness,
          warmth,
          lightDirection,
          backEdgeShadow: Number.isFinite(rawShadow)
            ? Math.max(0, Math.min(1, rawShadow))
            : DEFAULT_LIGHTING.backEdgeShadow,
        },
        model,
      };
    } catch {
      continue;
    }
  }

  return null;
}

export async function POST(request: NextRequest) {
  try {
    enforceRateLimit(`ai-vis:${clientIp(request)}`, 12, 10 * 60 * 1000);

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

    const { roomImageDataUrl, rugImageUrl, rugName, widthCm, lengthCm } = parsed.data;
    const roomImg = parseDataUrl(roomImageDataUrl);

    // 1) Eğer Vercel'de billing aktifse (ENABLE_GEMINI_IMAGE_GEN=true), önce tam görsel üretimi dene
    const allowImageGen = process.env.ENABLE_GEMINI_IMAGE_GEN === "true";
    if (apiKey && allowImageGen) {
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
              { inlineData: { mimeType: roomImg.mimeType, data: roomImg.base64 } },
              { inlineData: { mimeType: rugImg.mimeType, data: rugImg.base64 } },
            ],
          },
        ],
        generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
      });

      for (const candidate of modelCandidates) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const geminiRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(45_000),
          body: requestBody,
        });
        if (!geminiRes.ok) {
          if (geminiRes.status === 503 || geminiRes.status === 429 || geminiRes.status === 404) {
            continue;
          }
          break;
        }
        const payload = (await geminiRes.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> };
          }>;
        };
        const imagePart = (payload.candidates?.[0]?.content?.parts || []).find(
          (p) => p.inlineData?.data
        );
        if (imagePart?.inlineData?.data) {
          const outMime = imagePart.inlineData.mimeType || "image/png";
          return apiOk({
            ok: true,
            mode: "generative-ai",
            provider: "gemini",
            model: candidate,
            resultDataUrl: `data:${outMime};base64,${imagePart.inlineData.data}`,
            widthCm,
            lengthCm,
          });
        }
      }
    }

    // 2) Sıfır Fatura / Ücretsiz Vision Modu (Seçenek B):
    // Gemini Vision oda fotoğrafındaki zemin 4 köşesini + koltuk alt sınırını + oda ışığını tespit eder.
    if (apiKey) {
      const vision = await analyzeFloorWithFreeGeminiVision(apiKey, roomImg, widthCm, lengthCm);
      if (vision) {
        return apiOk({
          ok: true,
          mode: "vision-perspective",
          provider: "gemini-vision",
          model: vision.model,
          quad: vision.quad,
          lighting: vision.lighting,
          widthCm,
          lengthCm,
        });
      }
    }

    // 3) Ağ/anahtar olmasa bile asla 500 dönme: güvenli varsayılan zemin trapeziyle çalıştır
    return apiOk({
      ok: true,
      mode: "vision-perspective",
      provider: "fallback-geometry",
      model: "local-perspective",
      quad: DEFAULT_FLOOR_QUAD,
      lighting: DEFAULT_LIGHTING,
      widthCm,
      lengthCm,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
