import { type PdfResult, pdf } from "../../src/pdf";

/** Runs in Bun and in a browser page, so everything in and out is plain text. */
const encode = (bytes: Uint8Array) => {
  let text = "";
  for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
  return btoa(text);
};
const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** All results of every function for one file and for the pair of both files, with bytes, notices and errors. */
export const everyFunction = async (file: string, other: string): Promise<string[]> => {
  const [bytes, second] = [decode(file), decode(other)];
  const info = await pdf.inspect(bytes);
  const pages = info.ok && info.data.protection !== "password" ? info.data.pages.map((page) => page.number) : [1];
  const results: PdfResult<unknown>[] = [
    info,
    await pdf.append([bytes, second]),
    await pdf.append([second, bytes]),
    await pdf.extractPages(bytes, pages.slice(-1)),
    await pdf.reorderPages(bytes, pages.toReversed()),
    await pdf.rotatePages(bytes, { degrees: 90 }),
    await pdf.split(
      bytes,
      pages.map((page) => [page]),
    ),
    await pdf.append([bytes, second], { signal: AbortSignal.abort() }),
  ];
  if (encode(bytes) !== file || encode(second) !== other) throw new Error("an input was changed");
  return results.map((result) => JSON.stringify(result, (_, value) => (value instanceof Uint8Array ? encode(value) : value)));
};
