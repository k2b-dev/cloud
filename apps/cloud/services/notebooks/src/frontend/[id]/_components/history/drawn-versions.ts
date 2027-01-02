import { createSignal, onCleanup } from "solid-js";
import type { DrawnVersion, HistoryRow } from "../../../../service/note-history";
import { type Drawing, prepareDrawing, readDrawing } from "./drawing";
import { drawnId } from "./history-rows";

/** Versions that stay drawn; the ones looked at longest ago go first. */
const KEPT = 40;
/** Neighbors that come with the version itself, and with a request of their own. */
const BESIDE = 2;
const AHEAD = 6;
/** While a person leafs, the version they rest on loads, and not each one they pass. */
const REST_MS = 80;
const LIMIT_MS = 20_000;

type Wanted = { selected: HistoryRow; near: HistoryRow[] };

/**
 * The drawn versions of one note: the selected one first, and its neighbors ahead. One request runs at a time. An answer
 * never draws anything by itself, so a late one cannot replace a newer choice.
 */
export const createDrawnVersions = (options: {
  load: (keys: string[], signal: AbortSignal) => Promise<DrawnVersion[]>;
  wanted: () => Wanted | null;
  /** The selected version is here. */
  onDrawn: () => void;
  /** The selected version does not exist any more. */
  onGone: (row: HistoryRow) => void;
}) => {
  const [failed, setFailed] = createSignal<{ id: string; error: Error } | null>(null);
  const known = new Map<string, { html: string; drawing?: Drawing }>();
  let request: { ids: Set<string>; abort: AbortController } | undefined;
  /** The selected version whose neighbors failed to load; only another choice asks for them again. */
  let givenUp: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let over = false;

  const keep = (id: string, html: string) => {
    known.delete(id);
    known.set(id, { html });
    const selected = options.wanted()?.selected;
    for (const old of known.keys()) {
      if (known.size <= KEPT) break;
      if (!selected || old !== drawnId(selected)) known.delete(old);
    }
  };
  const read = (id: string): Drawing | undefined => {
    const entry = known.get(id);
    if (!entry) return undefined;
    entry.drawing ??= readDrawing(entry.html);
    // Looked at now, so it goes last.
    known.delete(id);
    known.set(id, entry);
    return entry.drawing;
  };
  /** The neighbors are read while nothing else happens, so a press only compares and replaces. */
  const prepare = () => {
    clearTimeout(idle);
    const wanted = options.wanted();
    const row = wanted && [wanted.selected, ...wanted.near].find((one) => known.get(drawnId(one)) && !known.get(drawnId(one))!.drawing);
    if (!row) return;
    const work = () => {
      if (over) return;
      const drawing = read(drawnId(row));
      if (drawing) prepareDrawing(drawing);
      prepare();
    };
    if (window.requestIdleCallback) window.requestIdleCallback(work, { timeout: 400 });
    else idle = setTimeout(work, 30);
  };

  const send = async (rows: HistoryRow[], selected: HistoryRow) => {
    const abort = new AbortController();
    const mine = { ids: new Set(rows.map(drawnId)), abort };
    request = mine;
    const wantsSelected = mine.ids.has(drawnId(selected));
    try {
      const versions = await options.load(
        rows.map(({ key }) => key),
        AbortSignal.any([abort.signal, AbortSignal.timeout(LIMIT_MS)]),
      );
      if (request !== mine) return;
      request = undefined;
      for (const row of rows) {
        const version = versions.find(({ key }) => key === row.key);
        if (version) keep(drawnId(row), version.html);
      }
      const now = options.wanted()?.selected;
      if (now && mine.ids.has(drawnId(now)) && !known.has(drawnId(now))) return options.onGone(now);
      if (now && known.has(drawnId(now))) options.onDrawn();
    } catch (error) {
      if (request !== mine) return;
      request = undefined;
      const now = options.wanted()?.selected;
      if (wantsSelected && now && mine.ids.has(drawnId(now)))
        setFailed({ id: drawnId(now), error: error instanceof Error ? error : new Error(String(error)) });
      else givenUp = now && drawnId(now);
    }
    follow();
  };

  /** Asks for what is still missing around the selected version. */
  const follow = () => {
    clearTimeout(timer);
    const wanted = options.wanted();
    if (over || !wanted) return;
    const { selected, near } = wanted;
    const id = drawnId(selected);
    if (failed() && failed()!.id !== id) setFailed(null);
    if (givenUp !== id) givenUp = undefined;
    const here = known.has(id);
    if (here) prepare();
    const missing = near.filter((row) => !known.has(drawnId(row)));
    const rows = here ? missing.slice(0, AHEAD) : [selected, ...missing.slice(0, BESIDE)];
    if (rows.length === 0 || failed() || (here && givenUp)) return;
    if (!request) return void send(rows, selected);
    if (here || request.ids.has(id)) return;
    timer = setTimeout(() => {
      request?.abort.abort();
      request = undefined;
      follow();
    }, REST_MS);
  };

  onCleanup(() => {
    over = true;
    clearTimeout(timer);
    clearTimeout(idle);
    request?.abort.abort();
    request = undefined;
  });
  return {
    failed: () => failed()?.error ?? null,
    keep,
    /** The same words have another key now. */
    rename: (from: string, to: string) => {
      const entry = known.get(from);
      if (entry) keep(to, entry.html);
    },
    read,
    follow,
    retry: () => {
      setFailed(null);
      follow();
    },
  };
};
