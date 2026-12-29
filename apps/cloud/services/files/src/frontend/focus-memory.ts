/** Where the focus stood in each list of this tab, so Back, Forward and a reload come back to the same row. Only IDs are kept. */
const KEY = "files:focus";
const KEPT = 50;

const read = (): [list: string, id: string][] => {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored)
      ? stored.filter((entry) => Array.isArray(entry) && entry.length === 2 && entry.every((part) => typeof part === "string"))
      : [];
  } catch {
    return [];
  }
};

export const focusMemory = {
  get: (list: string): string | null => read().find(([key]) => key === list)?.[1] ?? null,
  set(list: string, id: string | null) {
    try {
      const others = read().filter(([key]) => key !== list);
      sessionStorage.setItem(KEY, JSON.stringify(id ? [[list, id], ...others].slice(0, KEPT) : others));
    } catch {
      // Without room or permission for it the focus starts at the first row again; nothing is lost.
    }
  },
};
