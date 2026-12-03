/**
 * Runs the sample photos through the bot's real decode path
 * (sharp → decodeImage), so a change to either is caught.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { before, describe, it } from "node:test";
import sharp from "sharp";
import { decodeImage } from "../src/decode";
import { prepareZXingNode, readBarcodesNode } from "../src/zxing-node";
import { MAX_IMAGE_SIDE, UnsupportedImageError, toImg } from "./image";

const IMGS = resolve(import.meta.dirname, "..", "imgs");

/** Expected codes per sample, from the README. */
const SAMPLES: Record<string, string[]> = {
  "photo_2026-11-23_12-43-06.jpg": ["803AF4A935B0", "NY3VKG400169"],
  "photo_2026-11-23_12-43-07.jpg": ["YL0440166241117822"],
  "photo_2026-11-23_12-43-07 (2).jpg": ["24111805549"],
};

describe("toImg", () => {
  it("decodes a JPEG into RGBA of the right size", async () => {
    const img = await toImg(readFileSync(join(IMGS, "photo_2026-11-23_12-43-07.jpg")));
    assert.equal(img.width, 960);
    assert.equal(img.height, 1280);
    assert.equal(img.data.length, img.width * img.height * 4);
  });

  it("applies the EXIF orientation", async () => {
    const rotated = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#fff" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const img = await toImg(rotated);
    assert.deepEqual([img.width, img.height], [20, 40]);
  });

  it("scales very large images down", async () => {
    const big = await sharp({ create: { width: 6000, height: 3000, channels: 3, background: "#fff" } }).png().toBuffer();
    const img = await toImg(big);
    assert.deepEqual([img.width, img.height], [MAX_IMAGE_SIDE, MAX_IMAGE_SIDE / 2]);
  });

  it("throws UnsupportedImageError for non-images", async () => {
    await assert.rejects(toImg(new TextEncoder().encode("not an image")), UnsupportedImageError);
  });
});

describe("sample photos through the bot pipeline", () => {
  before(() => prepareZXingNode());

  for (const [file, expected] of Object.entries(SAMPLES)) {
    it(`reads ${file}`, async () => {
      const img = await toImg(readFileSync(join(IMGS, file)));
      const { results } = await decodeImage(img, readBarcodesNode, { deep: true });
      assert.deepEqual(results.map((r) => r.text).sort(), [...expected].sort());
    });
  }
});
