/**
 * The small part of WebCodecs that pdf.js uses for JPEG. WebKit has createImageBitmap in workers but may lack
 * ImageDecoder. Its slow path in pdf.js expands the scan into several full-size RGB and BMP buffers before resizing.
 * The build prepends this self-contained class to the worker module, without changing browser globals.
 */
export class BitmapJpegDecoder {
  static async isTypeSupported(type: string) {
    return type === "image/jpeg" && typeof createImageBitmap === "function";
  }

  readonly blob: Blob;
  readonly options: ImageBitmapOptions;
  constructor({ data, desiredWidth, desiredHeight }: { data: BlobPart; desiredWidth?: number; desiredHeight?: number }) {
    this.blob = new Blob([data], { type: "image/jpeg" });
    this.options = desiredWidth && desiredHeight ? { resizeWidth: desiredWidth, resizeHeight: desiredHeight } : {};
  }

  async decode() {
    const image = await createImageBitmap(this.blob, this.options);
    // pdf.js reads the VideoFrame dimensions before transferring the bitmap to the page.
    return { image: Object.assign(image, { displayWidth: image.width, displayHeight: image.height }) };
  }

  close() {
    // No persistent decoder. pdf.js owns the returned bitmap.
  }
}
