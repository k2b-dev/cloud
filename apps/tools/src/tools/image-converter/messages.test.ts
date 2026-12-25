import { expect, test } from "bun:test";
import { imageIntakeMessages } from "../../image-intake/messages";
import { imageConverterMessages } from "./messages";

test("the converter and the intake of pictures ship a complete German locale", () => {
  expect(imageConverterMessages.check()).toEqual([]);
  expect(imageIntakeMessages.check()).toEqual([]);
  const { t } = imageConverterMessages.resolve(["de-CH"]);
  expect(t.imageCount({ count: 3 })).toBe("3 Bilder");
  expect(t.selectImage({ name: "team-photo.png" })).toBe("team-photo.png auswählen");
});
