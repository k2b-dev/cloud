import { expect, test } from "bun:test";
import { tinyPng } from "../../../../../../scripts/fixtures/image-metadata";
import { decodePhoto, MAX_PHOTO_LENGTH } from "./photos";

test("the avatar decoder verifies the declared format, rejects invalid inputs and bounds the stored WebP", async () => {
  const png = tinyPng();
  for (const format of ["jpeg", "png", "webp"] as const) {
    const image = await new Bun.Image(png).resize(512, 512)[format]().dataurl();
    const bytes = await decodePhoto(image);
    expect(bytes).toBeTruthy();
    expect(await new Bun.Image(bytes!).metadata()).toMatchObject({ width: 192, height: 192, format: "webp" });
  }
  const original = Buffer.from(png).toString("base64");
  for (const value of [
    "data:image/jpeg;base64," + original,
    "data:image/svg+xml;base64," + original,
    "data:image/png;base64,ZW1wdHk=",
    "x".repeat(MAX_PHOTO_LENGTH + 1),
    await new Bun.Image(png).resize(513, 512).png().dataurl(),
  ]) {
    expect(await decodePhoto(value)).toBeNull();
  }
});
