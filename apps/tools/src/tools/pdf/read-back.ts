import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A page that a link names, as pdf.js gives it. */
const isPlace = (value: unknown): value is { num: number; gen: number } =>
  typeof value === "object" && value !== null && "num" in value && "gen" in value;

/** A second reader for the tests: the words, size and rotation of every page of a saved file, and where its links lead. */
export async function readBack(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const document = await task.promise;
  const pages = [];
  const links: { from: number; to: number }[] = [];
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join("")
      .trim();
    for (const annotation of await page.getAnnotations()) {
      const target: unknown = Array.isArray(annotation.dest) ? annotation.dest[0] : undefined;
      if (isPlace(target)) links.push({ from: number, to: (await document.getPageIndex(target)) + 1 });
    }
    pages.push({ text, rotation: page.rotate, width: Math.round(page.view[2]!), height: Math.round(page.view[3]!) });
  }
  const found: unknown = await document.getAttachments();
  const files: unknown[] = found instanceof Map ? [...found.values()] : Object.values(Object(found));
  const attachments = files.map((file) => String(Reflect.get(Object(file), "filename")));
  await task.destroy();
  return { pages, links, attachments };
}
