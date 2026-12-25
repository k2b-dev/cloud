import { type PdfResult, pdf } from "../../src/pdf";

/** Pictures as text, made by `pictures.ts`. */
export type Pictures = { png: string; jpeg: string };

/** Runs in Bun and in a browser page, so everything in and out is plain text. */
const encode = (bytes: Uint8Array) => {
  let text = "";
  for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
  return btoa(text);
};
const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** All results of every function for one file and for the pair of both files, with bytes, notices and errors. */
export const everyFunction = async (file: string, other: string, pictures: Pictures): Promise<string[]> => {
  const [bytes, second] = [decode(file), decode(other)];
  const info = await pdf.inspect(bytes);
  const pages = info.ok && info.data.protection !== "password" ? info.data.pages.map((page) => page.number) : [1];
  const results: PdfResult<unknown>[] = [
    info,
    await pdf.append([bytes, second]),
    await pdf.append([second, bytes]),
    await pdf.reorderPages(bytes, pages.toReversed()),
    await pdf.rotatePages(bytes, { degrees: 90 }),
    await pdf.append([bytes, second], { signal: AbortSignal.abort() }),
    await pdf.placePicture(
      bytes,
      decode(pictures.png),
      pages.map((page) => ({ page, x: 20, y: 10, width: 50 })),
    ),
    await pdf.placePicture(bytes, decode(pictures.jpeg), [{ page: 1, x: 20, y: 10, width: 50, height: 40 }]),
  ];
  if (encode(bytes) !== file || encode(second) !== other) throw new Error("an input was changed");
  return results.map((result) => JSON.stringify(result, (_, value) => (value instanceof Uint8Array ? encode(value) : value)));
};
