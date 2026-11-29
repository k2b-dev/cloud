import { blockDataAtPath } from "./path";
import type { Block } from "./schema";

/**
 * References in a view: the cells of a table's `ref` columns (rows and footer) and the reference cells of an explorer.
 * A view names a reference for its reader when it is read, never when it is written: the reader of the view asks the
 * owning apps for the titles this person may see (Gustav's chat uses its resource readers) and passes them back here.
 * A reference without a title then stays the neutral "Not available", without a link.
 */

type Reference = { type: string; id: string; title?: string };
type Cell = { holder: Record<string, unknown>; key: string; ref: Reference };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One key per object, for a map of titles. */
export const blockReferenceKey = (ref: { type: string; id: string }): string => `${ref.type}\u0000${ref.id}`;

const isReference = (value: unknown): value is Reference =>
  isRecord(value) &&
  typeof value.type === "string" &&
  typeof value.id === "string" &&
  (value.title === undefined || typeof value.title === "string");

const untitled = (ref: Reference) => !(typeof ref.title === "string" && ref.title.trim());

/** The places in a (copied) tree that hold a reference: the holder object and its own key. */
function referenceCells(blocks: readonly Block[]): Cell[] {
  const cells: Cell[] = [];
  const at = (row: unknown, path: readonly string[]) => {
    if (!path.length) return;
    const holder = path.length === 1 ? row : blockDataAtPath(row, path.slice(0, -1));
    const key = path.at(-1)!;
    if (!isRecord(holder) || !Object.hasOwn(holder, key)) return;
    const ref = holder[key];
    if (isReference(ref)) cells.push({ holder, key, ref });
  };
  const visit = (block: Block) => {
    if (block.kind === "Section") block.children.forEach(visit);
    if (block.kind === "Table")
      for (const column of block.columns) {
        if (column.type !== "ref") continue;
        const path = column.path ?? (column.key === undefined ? [] : [column.key]);
        for (const row of [...block.rows, ...(block.footer ? [block.footer] : [])]) at(row, path);
      }
    if (block.kind === "Explorer")
      for (const column of block.columns) if (column.type === "ref") for (const row of block.rows) at(row, [column.id]);
  };
  blocks.forEach(visit);
  return cells;
}

/** The objects a view names without a title, once each, to ask their apps for the reader's titles. */
export function untitledBlockReferences(blocks: readonly Block[]): { type: string; id: string }[] {
  const refs = new Map<string, { type: string; id: string }>();
  for (const { ref } of referenceCells(blocks)) {
    if (untitled(ref)) refs.set(blockReferenceKey(ref), { type: ref.type, id: ref.id });
  }
  return [...refs.values()];
}

/** A copy of the view whose untitled references carry the titles the reader may see; others stay untitled. */
export function nameBlockReferences(blocks: readonly Block[], titles: ReadonlyMap<string, string>): Block[] {
  const copy = structuredClone([...blocks]);
  for (const { holder, key, ref } of referenceCells(copy)) {
    const title = untitled(ref) ? titles.get(blockReferenceKey(ref)) : undefined;
    if (title) holder[key] = { ...ref, title };
  }
  return copy;
}
