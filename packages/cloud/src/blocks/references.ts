import { blockDataAtPath } from "./path";
import type { Block } from "./schema";
import { BlockBindingSchema } from "./schema";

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

/** The app a reference's type belongs to: the namespace before its first dot. */
const owner = (ref: Reference) => ref.type.slice(0, ref.type.indexOf("."));

/**
 * A copy of a checked tree in which only the answering app's own objects keep their titles. An app names the objects
 * it owns for the person it answers; an object of another app would show its title before Cloud checks the reader's
 * access, so it waits for the reader's own name (`nameBlockReferences`) and reads as "Not available" until then.
 */
export function withoutForeignReferenceTitles(blocks: readonly Block[], appId: string): Block[] {
  const cells = referenceCells(blocks);
  if (!cells.some(({ ref }) => ref.title !== undefined && owner(ref) !== appId)) return [...blocks];
  const copy = structuredClone([...blocks]);
  for (const { holder, key, ref } of referenceCells(copy))
    if (ref.title !== undefined && owner(ref) !== appId) {
      const { title: _title, ...untitledRef } = ref;
      holder[key] = untitledRef;
    }
  return copy;
}

/**
 * The same for a capability result or an Action's review as an app sends it, before Cloud stores or shows it: rows
 * stand in the view or at a binding, so both are walked. A result binds into its `data`, a review into itself
 * (`bindTo: "envelope"`). Returns the envelope unchanged when nothing names another app's object.
 */
export function withoutForeignResultReferenceTitles<T>(result: T, appId: string, bindTo: "data" | "envelope" = "data"): T {
  if (!isRecord(result) || !isRecord(result.view)) return result;
  const copy = structuredClone(result);
  if (!isRecord(copy) || !isRecord(copy.view)) return result;
  const data = bindTo === "envelope" ? copy : copy.data;
  let changed = false;
  const strip = (row: unknown, path: readonly string[]) => {
    if (!path.length) return;
    const holder = path.length === 1 ? row : blockDataAtPath(row, path.slice(0, -1));
    const key = path.at(-1)!;
    if (!isRecord(holder) || !Object.hasOwn(holder, key)) return;
    const ref = holder[key];
    if (isReference(ref) && ref.title !== undefined && owner(ref) !== appId) {
      const { title: _title, ...untitledRef } = ref;
      holder[key] = untitledRef;
      changed = true;
    }
  };
  const rowsOf = (value: unknown): unknown[] => {
    const binding = BlockBindingSchema.safeParse(value);
    const rows = binding.success ? blockDataAtPath(data, binding.data.from) : value;
    return Array.isArray(rows) ? rows : [];
  };
  const visit = (block: unknown): void => {
    if (!isRecord(block)) return;
    if (block.kind === "Section" && Array.isArray(block.children)) block.children.forEach(visit);
    if (!Array.isArray(block.columns)) return;
    for (const column of block.columns) {
      if (!isRecord(column) || column.type !== "ref") continue;
      if (block.kind === "Table") {
        const path = Array.isArray(column.path) ? column.path.map(String) : typeof column.key === "string" ? [column.key] : [];
        for (const row of [...rowsOf(block.rows), ...(isRecord(block.footer) ? [block.footer] : [])]) strip(row, path);
      }
      if (block.kind === "Explorer" && typeof column.id === "string") for (const row of rowsOf(block.rows)) strip(row, [column.id]);
    }
  };
  if (Array.isArray(copy.view.blocks)) copy.view.blocks.forEach(visit);
  return changed ? copy : result;
}
