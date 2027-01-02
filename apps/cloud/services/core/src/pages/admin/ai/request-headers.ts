import { AI_REQUEST_HEADERS_MAX, type AiRequestHeaderIssue, aiRequestHeaderIssues } from "@k2b/cloud/shared";

/** One row of extra headers. A stored one shows no value; empty, it keeps the value it has. */
export type HeaderRow = { name: string; value: string; stored?: boolean };
/** What the server would refuse, at the row it is about. */
export type RefusedHeader = { row: number; problem: AiRequestHeaderIssue["problem"] };

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/**
 * What the rows of extra headers send, and what of it the server would refuse. The server compares names without their
 * case and a new value replaces the old one, so a row that names a stored header gives it a new value, also spelled
 * in another way. `stored` are the names the provider has; a new provider has none.
 */
export const headerChange = (rows: readonly HeaderRow[], stored: readonly string[] = []) => {
  const filled = rows.flatMap((row, at) => {
    const name = row.name.trim();
    return name || row.value ? [{ row: at, name, value: row.value, kept: Boolean(row.stored) && !row.value }] : [];
  });
  const has = (name: string, kept: boolean) => filled.some((row) => row.kept === kept && same(row.name, name));
  // a new row without a value beside the stored header of its name has nothing to set
  const sent = filled.filter((row) => !row.kept && (row.value || !has(row.name, true)));
  const sends = (name: string) => sent.some((row) => same(row.name, name));
  // the server counts what the provider has afterwards: the headers that stay as they are too
  const after = filled.filter((row) => (row.kept ? !sends(row.name) : sent.includes(row)));
  const refused: RefusedHeader[] = aiRequestHeaderIssues(after.map((row) => [row.name, row.kept ? null : row.value])).map(
    ({ at, problem }) => ({ row: after[at]!.row, problem }),
  );
  const removed = stored.filter((name) => !has(name, true) && !sends(name)).map((name) => [name, null] as const);
  const set = sent.map((row) => [row.name, row.value] as const);
  // one request changes as many headers as a provider may have, so a large exchange removes first
  const parts = removed.length + set.length > AI_REQUEST_HEADERS_MAX ? [removed, set] : [[...removed, ...set]];
  const patches: Record<string, string | null>[] = parts.filter((part) => part.length).map((part) => Object.fromEntries(part));
  return { patches, refused };
};
