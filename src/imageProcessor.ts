import sharp, { FormatEnum } from "sharp";
import { config } from "./config.js";
import { logger } from "./logger.js";

export const MAX_IMAGE_INPUT_PIXELS = 25_000_000;

export type ImageOptimizationParams = {
    width?: string | null;
    height?: string | null;
    quality?: string | null;
    format?: string | null;
    accept?: string | string[] | undefined;
};

export type OptimizedImage = {
    buffer: Buffer;
    format: string | null;
    contentType: string | null;
};

function parseDimension(value: string | null | undefined): number | undefined {
    if (!value || !/^\d+$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function maxImageInputBytes(): number {
    return config.optimization.maxImageSize * 1024 * 1024;
}

export function exceedsImageLimits(buffer: Buffer, width?: number, height?: number): boolean {
    if (buffer.length > maxImageInputBytes()) return true;
    if (width && height && width * height > MAX_IMAGE_INPUT_PIXELS) return true;
    return false;
}

export async function optimizeImage(buffer: Buffer, params: ImageOptimizationParams): Promise<OptimizedImage> {
    try {
        if (exceedsImageLimits(buffer)) {
            logger.warn("Image optimization skipped because the input exceeds size limits", { bytes: buffer.length });
            return { buffer, format: null, contentType: null };
        }
        let pipeline = sharp(buffer, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS, sequentialRead: true, failOn: "truncated" });
        const metadata = await pipeline.metadata();
        if (exceedsImageLimits(buffer, metadata.width, metadata.height)) {
            logger.warn("Image optimization skipped because the input exceeds pixel limits", { width: metadata.width, height: metadata.height });
            return { buffer, format: null, contentType: null };
        }
        const width = parseDimension(params.width);
        const height = parseDimension(params.height);
        const quality = Math.min(100, parseDimension(params.quality) ?? 80);
        const accept = Array.isArray(params.accept) ? params.accept.join(",") : params.accept ?? "";

        if (width || height) {
            pipeline = pipeline.resize({ width, height, fit: "inside", withoutEnlargement: true });
        }

        let targetFormat = params.format ?? undefined;
        if (!targetFormat) {
            if (accept.includes("image/avif")) targetFormat = "avif";
            else if (accept.includes("image/webp")) targetFormat = "webp";
            else targetFormat = metadata.format;
        }
        if (!targetFormat) return { buffer, format: null, contentType: null };

        pipeline = pipeline.toFormat(targetFormat as keyof FormatEnum, { quality, effort: 4 });
        const optimizedBuffer = await pipeline.toBuffer();
        return { buffer: optimizedBuffer, format: targetFormat, contentType: `image/${targetFormat}` };
    } catch (error) {
        logger.error("Image optimization failed", { error: error instanceof Error ? error.message : "unknown" });
        return { buffer, format: null, contentType: null };
    }
}
