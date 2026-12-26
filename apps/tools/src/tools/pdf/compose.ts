import { type PdfError, type PdfNotice, type PdfResult, pdf } from "@k2b/stdlib/pdf";
import type { Plan, Turn } from "./document";

/**
 * Makes the new PDF with `@k2b/stdlib/pdf`: append, then the order of the pages, then their turns. The page writes no
 * PDF bytes of its own. It runs in a worker.
 */

/** `file` is the position in the plan of the file a notice or an error is about, or missing when it is about the result. */
export type ComposeNotice = PdfNotice & { file?: number };
export type ComposeError = { code: PdfError["code"]; file?: number };
export type Composed = { ok: true; bytes: Uint8Array<ArrayBuffer>; notices: ComposeNotice[] } | { ok: false; error: ComposeError };

export const composeSteps = (plan: Plan) => {
  const degrees = ([90, 180, 270] as const).filter((turn) => plan.pages.some((page) => page.turn === turn));
  return Number(plan.files.length > 1) + Number(!inOrder(plan)) + degrees.length;
};

/** Whether the pages stand as the files put one after the other have them. */
const inOrder = (plan: Plan) =>
  plan.pages.every((page, index) => {
    const before = plan.pages[index - 1];
    return !before || page.file > before.file || (page.file === before.file && page.page > before.page);
  });

export const compose = async (
  files: readonly Uint8Array<ArrayBuffer>[],
  plan: Plan,
  onStep: (done: number, total: number) => void = () => {},
): Promise<Composed> => {
  const total = composeSteps(plan);
  let done = 0;
  onStep(done, total);
  const notices: ComposeNotice[] = [];
  const seen = new Set<string>();
  // A step on the joined file cannot tell which file a finding is about; with one file it is that one.
  const single = files.length === 1 ? 0 : undefined;
  const take = (found: readonly PdfNotice[], fileOf: (document: number) => number | undefined) => {
    for (const notice of found) {
      const file = fileOf(notice.document);
      const { document, ...what } = notice;
      // signatures are reported again by every step that follows
      const same = JSON.stringify(what);
      if (file === undefined ? seen.has(same) : seen.has(`${file} ${same}`)) continue;
      seen.add(same).add(`${file} ${same}`);
      notices.push({ ...notice, file });
    }
  };
  let bytes = files[0]!;
  const run = async (result: Promise<PdfResult<{ bytes: Uint8Array<ArrayBuffer>; notices: PdfNotice[] }>>, joining = false) => {
    const made = await result;
    if (!made.ok) return { code: made.error.code, file: joining ? made.error.document : single };
    bytes = made.data.bytes;
    take(made.data.notices, (document) => (joining ? document : single));
    onStep(++done, total);
    return undefined;
  };

  if (files.length > 1) {
    const error = await run(pdf.append([...files]), true);
    if (error) return { ok: false, error };
  }
  if (!inOrder(plan)) {
    // the position of each page in the joined file, 1-based, in the order of the new PDF
    const sorted = [...plan.pages].sort((a, b) => a.file - b.file || a.page - b.page);
    const at = new Map(sorted.map((page, index) => [`${page.file}:${page.page}`, index + 1]));
    const error = await run(
      pdf.reorderPages(
        bytes,
        plan.pages.map((page) => at.get(`${page.file}:${page.page}`)!),
      ),
    );
    if (error) return { ok: false, error };
  }
  for (const degrees of [90, 180, 270] as const satisfies readonly Turn[]) {
    const pages = plan.pages.flatMap((page, index) => (page.turn === degrees ? [index + 1] : []));
    if (pages.length === 0) continue;
    const error = await run(pdf.rotatePages(bytes, { degrees, pages }));
    if (error) return { ok: false, error };
  }
  return { ok: true, bytes, notices };
};
