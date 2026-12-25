import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Poppler, the second reader. It needs `pdfinfo`, `pdftotext`, `pdftoppm`, `pdfdetach` and `pdfsig`. */

// Where Poppler runs in a container, for example POPPLER="docker exec -i ci-poppler".
const prefix = (process.env.POPPLER ?? "").split(" ").filter(Boolean);

const run = async (command: string[], input: Uint8Array, codes = [0]): Promise<Uint8Array> => {
  const child = Bun.spawn([...prefix, ...command], { stdin: input, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  const [out, errors, code] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited]);
  if (!codes.includes(code)) throw new Error(`${command[0]} failed: ${errors.trim().split("\n")[0]}`);
  return out;
};
const text = async (command: string[], input: Uint8Array) => new TextDecoder().decode(await run(command, input));

export type Picture = { width: number; height: number; pixels: Uint8Array };
export type PopplerPage = { size: string; rotation: number; words: string; picture: Picture };
export type PopplerPdf = { pages: PopplerPage[]; attachments: string[] };

/** Some programs read no pipe, so they get a file. A container must see the folder for temporary files. */
const withFile = async (bytes: Uint8Array, command: string[], codes?: number[]) => {
  const file = join(tmpdir(), `stdlib-pdf-${crypto.randomUUID()}.pdf`);
  await Bun.write(file, bytes);
  try {
    return new TextDecoder().decode(await run([...command, file], new Uint8Array(), codes));
  } finally {
    await rm(file, { force: true });
  }
};
/** What `pdfsig` says about each digital signature, for example "Signature is Valid." It does not ask who signed. */
export const checkSignatures = async (bytes: Uint8Array): Promise<string[]> => {
  // It writes a list of certificates into this folder. Two calls at the same time would damage a shared one.
  const folder = await mkdtemp(join(tmpdir(), "stdlib-pdf-certificates-"));
  try {
    // It ends with 2 when the file has no signature, and with 1 when it cannot open the file.
    const said = await withFile(bytes, ["pdfsig", "-nocert", "-nssdir", folder], [0, 2]);
    return [...said.matchAll(/- Signature Validation: (.*)/g)].map((match) => match[1]!);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

/** Splits the pictures that `pdftoppm` writes one after the other. */
const pictures = (data: Uint8Array): Picture[] => {
  const list: Picture[] = [];
  for (let at = 0; at < data.length; ) {
    const head = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(new TextDecoder("latin1").decode(data.subarray(at, at + 40)));
    if (!head) throw new Error("pdftoppm wrote no picture");
    const [width, height] = [Number(head[1]), Number(head[2])];
    const start = at + head[0].length;
    at = start + width * height * 3;
    list.push({ width, height, pixels: data.subarray(start, at) });
  }
  return list;
};

/** `annotations: false` draws the pages without comments, stamps and form fields. */
export const readPoppler = async (bytes: Uint8Array, { annotations = true } = {}): Promise<PopplerPdf> => {
  const [info, words, images, files] = await Promise.all([
    text(["pdfinfo", "-f", "1", "-l", "100000", "-"], bytes),
    text(["pdftotext", "-", "-"], bytes),
    run(["pdftoppm", "-r", "96", "-cropbox", ...(annotations ? [] : ["-hide-annotations"]), "-"], bytes),
    withFile(bytes, ["pdfdetach", "-list"]),
  ]);
  const sizes = [...info.matchAll(/^Page\s+\d*\s*size:\s+([\d.]+) x ([\d.]+) pts/gm)].map(
    (match) => `${Number(match[1]).toFixed(1)} x ${Number(match[2]).toFixed(1)}`,
  );
  const turns = [...info.matchAll(/^Page\s+\d*\s*rot:\s+(-?\d+)/gm)].map((match) => Number(match[1]));
  const texts = words.split("\f");
  const drawn = pictures(images);
  if (drawn.length !== sizes.length) throw new Error(`Poppler drew ${drawn.length} of ${sizes.length} pages`);
  return {
    pages: sizes.map((size, index) => ({
      size,
      rotation: turns[index]!,
      words: (texts[index] ?? "").split(/\s+/).filter(Boolean).sort().join(" "),
      picture: drawn[index]!,
    })),
    attachments: [...files.matchAll(/^\d+: (.*)$/gm)].map((match) => match[1]!).sort(),
  };
};

/** Turns a picture clockwise. */
export const turned = ({ width, height, pixels }: Picture, degrees: number): Picture => {
  if (degrees === 0) return { width, height, pixels };
  const sideways = degrees % 180 !== 0;
  const [w, h] = sideways ? [height, width] : [width, height];
  const out = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [tx, ty] = degrees === 90 ? [height - 1 - y, x] : degrees === 180 ? [width - 1 - x, height - 1 - y] : [y, width - 1 - x];
      for (let c = 0; c < 3; c++) out[(ty * w + tx) * 3 + c] = pixels[(y * width + x) * 3 + c]!;
    }
  return { width: w, height: h, pixels: out };
};

/**
 * How far two pictures are apart, from 0 to 1: the largest difference between the mean colors of the same 16 x 16 pixels, a square of 4 mm.
 * A turned page is drawn anew, so the edges of its letters differ a little. A missing word or picture differs a lot.
 */
export const distance = (a: Picture, b: Picture): number => {
  if (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1) return 1;
  const [width, height] = [Math.min(a.width, b.width), Math.min(a.height, b.height)];
  let worst = 0;
  for (let top = 0; top < height; top += 16)
    for (let left = 0; left < width; left += 16)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let y = top; y < Math.min(top + 16, height); y++)
          for (let x = left; x < Math.min(left + 16, width); x++) {
            sum += a.pixels[(y * a.width + x) * 3 + c]! - b.pixels[(y * b.width + x) * 3 + c]!;
          }
        // A cut block at the edge weighs as much as it has pixels.
        worst = Math.max(worst, Math.abs(sum) / 256 / 255);
      }
  return worst;
};
