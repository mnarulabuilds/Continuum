import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";

process.env.MAX_IMAGE_SIZE_MB = "1";

const { exceedsImageLimits, MAX_IMAGE_INPUT_PIXELS, optimizeImage } = await import("../src/imageProcessor.js");

describe("image processor limits", () => {
    it("optimizes images within the configured limits", async () => {
        const input = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#336699" } }).png().toBuffer();
        const result = await optimizeImage(input, { width: "16", format: "webp" });
        assert.equal(result.format, "webp");
        assert.equal(result.contentType, "image/webp");
        assert.ok(result.buffer.length > 0);
    });

    it("skips optimization when the input buffer is too large", async () => {
        const oversized = Buffer.alloc(1_048_577, 1);
        assert.equal(exceedsImageLimits(oversized), true);
        const result = await optimizeImage(oversized, { format: "webp" });
        assert.equal(result.format, null);
        assert.equal(result.buffer, oversized);
    });

    it("treats oversized pixel dimensions as beyond the Sharp cap", () => {
        const tiny = Buffer.from("not-an-image");
        assert.equal(exceedsImageLimits(tiny, 10_000, 10_000), 10_000 * 10_000 > MAX_IMAGE_INPUT_PIXELS);
    });
});

it("ignores malformed dimensions and bounds excessive quality", async () => {
    const input = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#336699" } }).png().toBuffer();
    const result = await optimizeImage(input, { width: "12px", quality: "200", format: "webp" });
    assert.equal(result.format, "webp");
    assert.equal((await sharp(result.buffer).metadata()).width, 32);
});
