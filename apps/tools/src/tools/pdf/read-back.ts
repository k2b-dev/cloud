import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A second reader for the tests: the words, size and rotation of every page of a saved file. */
export async function readBack(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const document = await task.promise;
  const pages = [];
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join("")
      .trim();
    pages.push({ text, rotation: page.rotate, width: Math.round(page.view[2]!), height: Math.round(page.view[3]!) });
  }
  const found: unknown = await document.getAttachments();
  const files: unknown[] = found instanceof Map ? [...found.values()] : Object.values(Object(found));
  const attachments = files.map((file) => String(Reflect.get(Object(file), "filename")));
  await task.destroy();
  return { pages, attachments };
}
