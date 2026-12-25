import type { PdfFile, PdfNotice } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import { type ReadPage, type ReadPdf, withoutIds } from "./readers";

/** One change with the pages that the result must have, as `[file, page, clockwise turn]`, all counted from 0. */
export type Change = {
  name: string;
  files: Uint8Array[];
  sources: ReadPdf[];
  picks: [file: number, page: number, turn: number][];
  run: () => Promise<PdfFile>;
};

const unwrap = async <T>(
  result: ReturnType<typeof pdf.append> | Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }>,
) => {
  const settled = await result;
  if (!settled.ok) throw new Error(`${settled.error.code}: ${settled.error.message}`);
  return settled.data as T;
};

/** Every function, applied to one file. `other` is appended behind it, and it is appended behind `other`. */
export const changes = (file: { bytes: Uint8Array; read: ReadPdf }, other: { bytes: Uint8Array; read: ReadPdf }): Change[] => {
  const { bytes, read } = file;
  const all = read.pages.map((_, index) => index);
  const alone = { files: [bytes], sources: [read] };
  const both = (a: typeof file, b: typeof file): Pick<Change, "files" | "sources" | "picks"> => ({
    files: [a.bytes, b.bytes],
    sources: [a.read, b.read],
    picks: [a, b].flatMap((entry, document) => entry.read.pages.map((_, index): [number, number, number] => [document, index, 0])),
  });
  const one = (list: number[], turn: (index: number) => number = () => 0) =>
    list.map((index): [number, number, number] => [0, index, turn(index)]);
  const outer = all.filter((index) => index % 2 === 0);
  const back = all.toReversed();
  const list: Change[] = [
    { name: "append behind it", ...both(file, other), run: () => unwrap(pdf.append([bytes, other.bytes])) },
    { name: "append it", ...both(other, file), run: () => unwrap(pdf.append([other.bytes, bytes])) },
    { name: "append it to itself", ...both(file, file), run: () => unwrap(pdf.append([bytes, bytes])) },
    // Each page alone. Of a long file only the last one.
    ...(all.length > 12 ? all.slice(-1) : all).map((index) => ({
      name: `extract page ${index + 1}`,
      ...alone,
      picks: one([index]),
      run: () => unwrap(pdf.extractPages(bytes, [index + 1])),
    })),
    {
      name: "extract every second page",
      ...alone,
      picks: one(outer),
      run: () =>
        unwrap(
          pdf.extractPages(
            bytes,
            outer.map((i) => i + 1),
          ),
        ),
    },
    {
      name: "reverse the order",
      ...alone,
      picks: one(back),
      run: () =>
        unwrap(
          pdf.reorderPages(
            bytes,
            back.map((i) => i + 1),
          ),
        ),
    },
    { name: "rotate all by 90", ...alone, picks: one(all, () => 90), run: () => unwrap(pdf.rotatePages(bytes, { degrees: 90 })) },
    {
      name: "rotate the first by 270",
      ...alone,
      picks: one(all, (i) => (i === 0 ? 270 : 0)),
      run: () => unwrap(pdf.rotatePages(bytes, { degrees: 270, pages: [1] })),
    },
  ];
  if (all.length > 1) {
    const middle = Math.ceil(all.length / 2);
    const halves = [all.slice(0, middle), all.slice(middle)];
    for (const [part, half] of halves.entries())
      list.push({
        name: `split, part ${part + 1}`,
        ...alone,
        picks: one(half),
        run: async () =>
          (
            await unwrap<PdfFile[]>(
              pdf.split(
                bytes,
                halves.map((pages) => pages.map((i) => i + 1)),
              ),
            )
          )[part]!,
      });
  }
  return list;
};

const renamer = (notices: readonly PdfNotice[], document: number) => {
  const names = new Map(
    notices.flatMap((n) => (n.code === "form_field_renamed" && n.document === document ? [[n.field, n.renamedTo] as const] : [])),
  );
  return (field: string) => {
    for (const [from, to] of names) if (field === from || field.startsWith(`${from}.`)) return to + field.slice(from.length);
    return field;
  };
};

/**
 * The attached files that must be in the result. The document may list a file that a comment shows, and such a file goes
 * with its page. A notice then names it, but another file with the same name may still be there.
 */
export const remainingFiles = (files: readonly string[], notices: readonly PdfNotice[], found: readonly string[]) => {
  const named = notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : []));
  const left = [...found];
  return files.filter((file) => {
    const at = left.indexOf(file);
    if (at >= 0) left.splice(at, 1);
    return at >= 0 || !named.some((name) => file === name || file.startsWith(`${name}: `));
  });
};

/** What a reader must find in the result, worked out from what it finds in the files that went in. */
export const expected = ({ sources, picks }: Change, notices: readonly PdfNotice[], found: ReadPdf): ReadPdf => {
  const positions = new Map<string, number>();
  for (const [position, [file, page]] of picks.entries())
    if (!positions.has(`${file}:${page}`)) positions.set(`${file}:${page}`, position + 1);
  const move = (file: number, target: number | string | undefined) =>
    typeof target === "number" ? positions.get(`${file}:${target - 1}`) : target;
  const pages = picks.map(([file, index, turn]): ReadPage => {
    const page = sources[file]!.pages[index]!;
    const rename = renamer(notices, file);
    const sideways = turn % 180 !== 0;
    return {
      ...page,
      rotation: (page.rotation + turn) % 360,
      width: sideways ? page.height : page.width,
      height: sideways ? page.width : page.height,
      annotations: page.annotations.map(({ target, field, ...rest }) => {
        const moved = move(file, target);
        return { ...rest, ...(field === undefined ? {} : { field: rename(field) }), ...(moved === undefined ? {} : { target: moved }) };
      }),
    };
  });
  const removedLayers = new Set(notices.flatMap((notice) => (notice.code === "layers_removed" ? notice.layers : [])));
  const fields: ReadPdf["fields"] = {};
  const bookmarks: string[] = [];
  for (const [file, source] of sources.entries()) {
    const rename = renamer(notices, file);
    const on = (list: readonly ReadPage[]) => new Set(list.flatMap((page) => page.annotations.map((annotation) => annotation.id)));
    const shown = on(picks.filter((pick) => pick[0] === file).map(([, index]) => source.pages[index]!));
    const known = on(source.pages);
    for (const [name, list] of Object.entries(source.fields)) {
      // A field that is on no page at all belongs to the document and stays.
      const values = list.filter(({ id }) => shown.has(id) || !known.has(id));
      if (values.length > 0) fields[rename(name)] = [...(fields[rename(name)] ?? []), ...values];
    }
    const kept: string[] = [];
    let needed = -1;
    for (const line of source.bookmarks.toReversed()) {
      const [, depthText, title, target] = /^(\d+) (.*) -> (.*)$/s.exec(line)!;
      const depth = Number(depthText);
      const moved = move(file, /^\d+$/.test(target!) ? Number(target) : target);
      if (moved === undefined && needed !== depth + 1) continue;
      kept.unshift(`${depth} ${title} -> ${moved}`);
      needed = depth;
    }
    bookmarks.push(...kept);
  }
  return withoutIds({
    pages,
    attachments: remainingFiles(sources.flatMap((source) => source.attachments).sort(), notices, found.attachments),
    bookmarks,
    labels: sources.some((source) => source.labels)
      ? picks.map(([file, index]) => sources[file]!.labels?.[index] ?? String(index + 1))
      : null,
    layers: Object.fromEntries(
      Object.entries(Object.assign({}, ...sources.map((source) => source.layers)) as ReadPdf["layers"]).filter(
        ([layer]) => !removedLayers.has(layer),
      ),
    ),
    fields,
  });
};
