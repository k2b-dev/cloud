import { type PdfFile, type PdfNotice, type PdfResult, pdf } from "@k2b/stdlib/pdf";
import type { PageRef } from "./document";

/**
 * Makes the new PDF with `@k2b/stdlib/pdf`: the order of the pages, then their turns. The page writes no PDF bytes of its
 * own. It runs in a worker.
 */

/** The pages of the new PDF in their order: every page of the file once. */
export type Plan = readonly Pick<PageRef, "page" | "turn">[];

const inOrder = (plan: Plan) => plan.every(({ page }, index) => page === index + 1);
const TURNS = [90, 180, 270] as const;

export const composeSteps = (plan: Plan) => Number(!inOrder(plan)) + TURNS.filter((turn) => plan.some((page) => page.turn === turn)).length;

export const compose = async (
  file: Uint8Array<ArrayBuffer>,
  plan: Plan,
  onStep: (done: number, total: number) => void = () => {},
): Promise<PdfResult<PdfFile>> => {
  const total = composeSteps(plan);
  let done = 0;
  onStep(done, total);
  let bytes = file;
  // every step reports a signature again
  const notices = new Map<string, PdfNotice>();
  const steps = [
    ...(inOrder(plan)
      ? []
      : [
          () =>
            pdf.reorderPages(
              bytes,
              plan.map(({ page }) => page),
            ),
        ]),
    ...TURNS.flatMap((degrees) => {
      const pages = plan.flatMap((page, index) => (page.turn === degrees ? [index + 1] : []));
      return pages.length === 0 ? [] : [() => pdf.rotatePages(bytes, { degrees, pages })];
    }),
  ];
  for (const step of steps) {
    const made = await step();
    if (!made.ok) return made;
    bytes = made.data.bytes;
    for (const notice of made.data.notices) notices.set(JSON.stringify(notice), notice);
    onStep(++done, total);
  }
  return { ok: true, data: { bytes, notices: [...notices.values()] } };
};
