import { expect, test } from "bun:test";
import { savedName } from "./save-file";

test("a saved file has the name of the chosen one and the ending of its format", () => {
  expect(savedName("IMG_0001.HEIC", "image/jpeg")).toBe("IMG_0001.jpg");
  expect(savedName("drawing.v2.svg", "image/png")).toBe("drawing.v2.png");
  expect(savedName("scan", "image/webp")).toBe("scan.webp");
  expect(savedName(".hidden", "image/png")).toBe("photo.png");
});
