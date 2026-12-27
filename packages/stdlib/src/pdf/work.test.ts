import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { DOUBLING, fileFor, placesOf } from "../../test/pdf/table";
import { longForm, SHARED, SHARED_PAGES, sharedFile, WORK, workFile } from "../../test/pdf/work";
import { pdf } from ".";
import { ALL } from "./grammar";

setDefaultTimeout(120_000);

/**
 * A few kilobytes can repeat their parts so often that a call would run for hours. Every function must end soon with a result or with
 * `TOO_LARGE`, and must let other work run in between. The limits here are many times what a slow machine needs. Without the count of
 * the steps, the files need minutes or all memory.
 */
const LONGEST = 30_000;
const LONGEST_STEP = 10_000;

/** Writes a file with all pages, in another order. */
const reorder = async (file: Uint8Array, signal?: AbortSignal) => {
  const info = await pdf.inspect(file, { signal });
  const count = info.ok && info.data.protection !== "password" ? info.data.pages.length : 1;
  return pdf.reorderPages(
    file,
    Array.from({ length: count }, (_, index) => count - index),
    { signal },
  );
};
const FUNCTIONS = {
  inspect: (file: Uint8Array, signal?: AbortSignal) => pdf.inspect(file, { signal }),
  extractPages: (file: Uint8Array, signal?: AbortSignal) => pdf.extractPages(file, [1], { signal }),
  split: (file: Uint8Array, signal?: AbortSignal) => pdf.split(file, [[1], [2]], { signal }),
  reorderPages: reorder,
  rotatePages: (file: Uint8Array, signal?: AbortSignal) => pdf.rotatePages(file, { degrees: 90 }, { signal }),
};

type Call = (
  file: Uint8Array,
  signal?: AbortSignal,
) =>
  | ReturnType<typeof pdf.inspect>
  | ReturnType<typeof pdf.split>
  | ReturnType<typeof pdf.extractPages>
  | ReturnType<typeof pdf.rotatePages>;
/** How a call ends, how long it takes, and the longest time in which nothing else could run. */
const watch = async (call: Call, file: Uint8Array, signal?: AbortSignal) => {
  const start = performance.now();
  let [last, step] = [start, 0];
  const beat = () => {
    step = Math.max(step, performance.now() - last);
    last = performance.now();
  };
  const timer = setInterval(beat, 5);
  const result = await call(file, signal);
  clearInterval(timer);
  beat();
  const code = result.ok ? "ok" : result.error.code;
  return { code, soon: performance.now() - start < LONGEST, free: step < LONGEST_STEP };
};

describe("a small file never keeps a function busy", () => {
  for (const kind of Object.keys(WORK))
    test(kind, async () => {
      const bytes = workFile(kind);
      expect(bytes.length).toBeLessThan(3_000_000);
      for (const [name, call] of Object.entries(FUNCTIONS)) {
        expect({ name, ...(await watch(call, bytes)) }).toEqual({
          name,
          code: expect.stringMatching(/^(ok|TOO_LARGE|DAMAGED|UNSUPPORTED)$/),
          soon: true,
          free: true,
        });
        const control = new AbortController();
        setTimeout(() => control.abort(), 5);
        const stopped = await watch(call, bytes, control.signal);
        expect({ name, ...stopped }).toMatchObject({ name, soon: true, free: true });
      }
    });
  for (const [kind, { refused }] of Object.entries(SHARED))
    test(`split into ${SHARED_PAGES} files that share ${kind}`, async () => {
      const bytes = sharedFile(kind);
      expect(bytes.length).toBeLessThan(100_000);
      const each = Array.from({ length: SHARED_PAGES }, (_, index) => [index + 1]);
      const ended = await watch((file) => pdf.split(file, each), bytes);
      expect(ended).toEqual({ code: refused ? "TOO_LARGE" : "ok", soon: true, free: true });
    });
  for (const [pages, fields] of [
    [1000, 40],
    [2000, 10],
  ] as const)
    test(`split a form with ${fields} fields on each of ${pages} pages`, async () => {
      const each = Array.from({ length: pages }, (_, index) => [index + 1]);
      const result = await pdf.split(longForm(pages, fields), each);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.data).toHaveLength(pages);
      for (const [index, { notices }] of [...result.data.entries()].filter(([index]) => index % 333 === 0)) {
        // The notice names the first 1,000 fields that are gone, and says how many it leaves out.
        const first = index === 0 ? 2 : 1;
        expect(notices).toEqual([{ code: "form_fields_removed", fields: expect.any(Array), more: (pages - 1) * fields - 1000 }]);
        const [notice] = notices;
        if (notice?.code !== "form_fields_removed") return;
        expect(notice.fields).toHaveLength(1000);
        expect(notice.fields[0]).toBe(`page ${first} field 1`);
      }
    });
  test(`${DOUBLING}, in every entry that leads to an object`, async () => {
    const wrong: string[] = [];
    for (const place of placesOf(ALL)) {
      const bytes = fileFor(ALL, place, DOUBLING);
      expect(bytes.length).toBeLessThan(10_000);
      for (const name of ["inspect", "extractPages", "rotatePages"] as const) {
        const { code, soon, free } = await watch(FUNCTIONS[name], bytes);
        if (!["ok", "TOO_LARGE", "DAMAGED", "UNSUPPORTED"].includes(code) || !soon || !free)
          wrong.push(`${name} ${place.role}.${place.key}: ${code}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
