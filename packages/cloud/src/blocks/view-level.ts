import { CAPABILITY_MAX_RESULT_BYTES } from "../contracts/capability-limits";
import { bindView } from "./bind";
import { type Block, type BlockInput, type BlockView, BlockViewSchema, type BoundBlockView, type ViewFormField } from "./schema";
import { blocksText } from "./text";

/** The first view level that knows a kind; every kind not named here is level 1. */
const KIND_LEVELS: Partial<Record<Block["kind"], number>> = { Timeline: 2, List: 2, Figure: 2, Ticks: 2, Status: 2, Links: 2 };
/** The first view level that knows a form's field. The whole form needs it: with a field missing, nobody could fill it in. */
const FIELD_LEVELS: Partial<Record<ViewFormField["kind"], number>> = { date: 3, datetime: 3 };
const levelOf = (block: BlockInput): number =>
  block.kind === "Form" && "then" in block
    ? Math.max(1, ...block.fields.map((field) => FIELD_LEVELS[field.kind] ?? 1))
    : (KIND_LEVELS[block.kind] ?? 1);

const needs = (blocks: readonly BlockInput[], level: number): boolean =>
  blocks.some((block) => levelOf(block) > level || (block.kind === "Section" && needs(block.children, level)));

/** The same tree for a reader of `level`: a newer block becomes a `Text` with the words a terminal reads. */
const fit = (blocks: readonly BlockInput[], bound: readonly Block[], level: number, locale: string | undefined): BlockInput[] =>
  blocks.map((block, index) => {
    const drawn = bound[index]!;
    if (levelOf(block) > level) return { kind: "Text", text: blocksText([drawn], { locale }) };
    if (block.kind === "Section" && drawn.kind === "Section")
      return { ...block, children: fit(block.children, drawn.children, level, locale) };
    return block;
  });

const fitBound = (blocks: readonly Block[], level: number, locale: string): Block[] =>
  blocks.map((block) => {
    if (levelOf(block) > level) return { kind: "Text", text: blocksText([block], { locale }) };
    return block.kind === "Section" ? { ...block, children: fitBound(block.children, level, locale) } : block;
  });

/** A view Core already filled with its data, for a page that draws up to `level`. */
export const boundViewForLevel = (view: BoundBlockView, level: number, locale: string): BoundBlockView =>
  needs(view.blocks, level) ? { ...view, blocks: fitBound(view.blocks, level, locale) } : view;

/**
 * A checked capability result for a caller that knows blocks up to `level`. The data stays as it is. When the words
 * would not fit into the result budget, the view goes and the data remains.
 */
export function resultForViewLevel<T extends { data: unknown; view?: BlockView }>(result: T, level: number, locale?: string): T {
  const view = result.view;
  if (!view || !needs(view.blocks, level)) return result;
  const fitted = { ...result, view: { ...view, blocks: fit(view.blocks, bindView(view, result.data).blocks, level, locale) } };
  if (new TextEncoder().encode(JSON.stringify(fitted)).byteLength <= CAPABILITY_MAX_RESULT_BYTES) return fitted;
  const { view: _view, ...rest } = result;
  return rest as T;
}

/**
 * A retained result for whoever asks now: the level of the caller that stored it does not matter. A view that cannot be
 * read any more goes; the data always remains, so a retry learns that its call succeeded.
 */
export function retainedResultForViewLevel(body: unknown, level: number, locale?: string): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("view" in body) || body.view === undefined) return body;
  const view = BlockViewSchema.safeParse(body.view);
  if (view.success)
    try {
      return resultForViewLevel(body as { data: unknown; view: BlockView }, level, locale);
    } catch {
      // Its bindings do not fit its data any more.
    }
  const { view: _view, ...rest } = body;
  return rest;
}
