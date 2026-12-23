import type { V2Base } from "./bases";

/** A name can be reused. Only the table incarnation from the admitted base may identify the detail. */
export const tableIdentity = (base: Pick<V2Base, "tables">, name: string) => base.tables.find((table) => table.name === name)?.id;

export function gridsPageContext(baseId: string, tableId: string | undefined, record?: unknown) {
  const scope = { type: "grids.base", id: baseId };
  const open = [];
  if (tableId) {
    const id = `${baseId}:${tableId}`;
    if (typeof record === "number" && Number.isSafeInteger(record) && record > 0)
      open.push({ type: "grids.base-record", id: `${id}:${record}` });
    open.push({ type: "grids.base-table", id });
  }
  return { scope, open };
}
