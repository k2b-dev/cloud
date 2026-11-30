export type DiffPart = {
  added?: boolean;
  removed?: boolean;
  value: string;
};

export type DiffRow = {
  kind: "added" | "removed" | "unchanged";
  value: string;
  oldLine: number | null;
  newLine: number | null;
};

type VersionRef = {
  id: string;
  createdAt: string;
};

const splitLines = (value: string): string[] => {
  const lines = value.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

export const buildDiffRows = (parts: DiffPart[]): DiffRow[] => {
  let oldLine = 1;
  let newLine = 1;
  const rows: DiffRow[] = [];

  for (const part of parts) {
    const kind = part.added ? "added" : part.removed ? "removed" : "unchanged";
    for (const value of splitLines(part.value)) {
      rows.push({
        kind,
        value,
        oldLine: kind === "added" ? null : oldLine,
        newLine: kind === "removed" ? null : newLine,
      });
      if (kind !== "added") oldLine += 1;
      if (kind !== "removed") newLine += 1;
    }
  }

  return rows;
};

export type DiffItem = { kind: "row"; row: DiffRow } | { kind: "gap"; count: number };

const heading = /^#{1,6}\s/;

/** Unchanged lines that a gap hides, as the reader sees them: the last heading before the next change stays. */
const hide = (rows: DiffRow[], from: number, to: number, beforeChange: boolean): DiffItem[] => {
  const gap = (count: number): DiffItem[] =>
    count <= 0 ? [] : count === 1 ? [{ kind: "row", row: rows[to - 1]! }] : [{ kind: "gap", count }];
  let at = beforeChange ? to - 1 : -1;
  while (at >= from && !heading.test(rows[at]!.value)) at -= 1;
  if (at < from) {
    const count = to - from;
    return count === 1 ? [{ kind: "row", row: rows[from]! }] : [{ kind: "gap", count }];
  }
  // the gap before the heading, the heading, and the gap between it and the change's own context
  const before = at - from;
  const after = to - at - 1;
  return [
    ...(before === 1 ? [{ kind: "row", row: rows[from]! } as const] : before > 1 ? [{ kind: "gap", count: before } as const] : []),
    { kind: "row", row: rows[at]! },
    ...gap(after),
  ];
};

/**
 * The diff as a reader scans it: every changed line with `context` unchanged lines around it, and each longer run of
 * unchanged lines as one gap that says how many it holds ("8 Zeilen ohne Änderung"). A gap of one line shows the line.
 * The heading a change stands under shows above it, also when it lies inside a gap (the mockup's "Ablauf an Rampe 2").
 */
export const foldUnchanged = (rows: DiffRow[], context = 1): DiffItem[] => {
  const items: DiffItem[] = [];
  let index = 0;
  while (index < rows.length) {
    if (rows[index]!.kind !== "unchanged") {
      items.push({ kind: "row", row: rows[index]! });
      index += 1;
      continue;
    }
    let end = index;
    while (end < rows.length && rows[end]!.kind === "unchanged") end += 1;
    const before = index === 0 ? 0 : context;
    const after = end === rows.length ? 0 : context;
    const hidden = end - index - before - after;
    if (hidden <= 1) for (let line = index; line < end; line++) items.push({ kind: "row", row: rows[line]! });
    else {
      for (let line = index; line < index + before; line++) items.push({ kind: "row", row: rows[line]! });
      items.push(...hide(rows, index + before, end - after, end < rows.length));
      for (let line = end - after; line < end; line++) items.push({ kind: "row", row: rows[line]! });
    }
    index = end;
  }
  return items;
};

export const summarizeDiff = (rows: DiffRow[]): { added: number; removed: number; hasChanges: boolean } => {
  const added = rows.filter((row) => row.kind === "added").length;
  const removed = rows.filter((row) => row.kind === "removed").length;
  return { added, removed, hasChanges: added > 0 || removed > 0 };
};

export const orderComparison = (
  selectedId: string,
  comparisonId: string,
  versions: VersionRef[],
  currentId: string,
): { fromId: string; toId: string } => {
  if (comparisonId === currentId) return { fromId: selectedId, toId: currentId };

  const selected = versions.find((version) => version.id === selectedId);
  const comparison = versions.find((version) => version.id === comparisonId);
  if (!selected || !comparison) return { fromId: selectedId, toId: comparisonId };

  return Date.parse(selected.createdAt) <= Date.parse(comparison.createdAt)
    ? { fromId: selectedId, toId: comparisonId }
    : { fromId: comparisonId, toId: selectedId };
};
