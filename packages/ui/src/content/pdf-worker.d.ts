/** Imported with `type: "file"`: Bun emits the pdf.js worker as a same-origin asset and yields its address. */
declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs" {
  const workerUrl: string;
  export default workerUrl;
}
declare module "pdfjs-dist/wasm/*.wasm" {
  const codecUrl: string;
  export default codecUrl;
}
