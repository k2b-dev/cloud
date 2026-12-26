import * as luma from "../src";

/**
 * How far two pictures of the same size are apart, in levels of 0 to 255. Every pixel and every channel counts, and
 * transparent pixels compare as they look. `mean` is the average over the whole picture. `worst` is the average of the
 * worst square of 16 pixels, which shows a difference that only one small place has.
 */
const difference = (a: ImageData, b: ImageData) => {
  const columns = Math.ceil(a.width / 16);
  const sums = new Float64Array(columns * Math.ceil(a.height / 16));
  const counts = new Uint32Array(sums.length);
  let total = 0;
  let largest = 0;
  for (let at = 0; at < a.data.length; at += 4) {
    const alphaA = a.data[at + 3]! / 255;
    const alphaB = b.data[at + 3]! / 255;
    let sum = Math.abs(alphaA - alphaB) * 255;
    for (const channel of [0, 1, 2]) sum += Math.abs(a.data[at + channel]! * alphaA - b.data[at + channel]! * alphaB);
    const pixel = at / 4;
    const square = Math.floor(pixel / a.width / 16) * columns + Math.floor((pixel % a.width) / 16);
    sums[square] = sums[square]! + sum / 4;
    counts[square] = counts[square]! + 1;
    total += sum / 4;
    largest = Math.max(largest, sum / 4);
  }
  const worst = Math.max(...sums.map((sum, square) => sum / counts[square]!));
  return { mean: total / (a.width * a.height), worst, largest };
};

const pixelsOf = (canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);

/** Decodes a saved file with the browser and makes it as small as asked, the way a viewer would. */
const readBack = async (blob: Blob, size?: { width: number; height: number }) => {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = size?.width ?? bitmap.width;
  canvas.height = size?.height ?? bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return pixelsOf(canvas);
};

const draw = (photo: luma.Photo, state: luma.EditState, options?: luma.PreviewOptions) => {
  const canvas = document.createElement("canvas");
  luma.drawPreview(photo, state, canvas, options);
  return pixelsOf(canvas);
};

/** Preview and saved file of the same state, both as pictures. */
const previewAgainstSaved = async (photo: luma.Photo, state: luma.EditState, options: luma.SaveOptions & { previewEdge?: number } = {}) => {
  await luma.loadFonts(state);
  const preview = draw(photo, state, { maxEdge: options.previewEdge, format: options.format });
  const saved = await luma.savePhoto(photo, state, options);
  return {
    ...difference(preview, await readBack(saved.blob, preview)),
    preview: [preview.width, preview.height],
    saved: [saved.width, saved.height],
  };
};

const load = async (name: string, type = "") => new Blob([await (await fetch(`/${name}`)).arrayBuffer()], { type });
const open = async (name: string) => luma.openPhoto(await load(name));
const errorOf = async (work: () => unknown) => {
  try {
    await work();
    return "no error";
  } catch (error) {
    return error instanceof luma.LumaError ? error.code : String(error);
  }
};
const bytesOf = async (blob: Blob) => [...new Uint8Array(await blob.arrayBuffer())];

/** A photo with this many pixels, painted from a small one with fine detail added, as a JPEG file. */
const enlarged = async (name: string, width: number, height: number) => {
  const bitmap = await createImageBitmap(await load(name));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const detail = document.createElement("canvas");
  detail.width = detail.height = 512;
  const noise = detail.getContext("2d")!.createImageData(512, 512);
  for (let pixel = 0, seed = 1; pixel < 512 * 512; pixel++) {
    seed = (seed * 48271) % 2147483647;
    noise.data.set([seed & 255, (seed >> 8) & 255, (seed >> 16) & 255, 20], pixel * 4);
  }
  detail.getContext("2d")!.putImageData(noise, 0, 0);
  context.fillStyle = context.createPattern(detail, "repeat")!;
  context.fillRect(0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  canvas.width = canvas.height = 0;
  return blob!;
};

const inPage = { ...luma, difference, pixelsOf, readBack, draw, previewAgainstSaved, load, open, errorOf, bytesOf, enlarged };
export type InPage = typeof inPage;
declare global {
  interface Window {
    luma: InPage;
  }
}
window.luma = inPage;
