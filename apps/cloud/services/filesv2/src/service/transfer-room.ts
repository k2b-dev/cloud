/**
 * Memory for request bodies that Files holds whole: parts of uploads and documents of the office editor. Every body takes
 * a place of a known size before its first byte is read, and a room never gives out more than its limit. The limits
 * belong to this process; other processes of Files have rooms of their own.
 */

/** A body that brings no byte for this long loses its place. Bun closes a silent connection after the same time. */
const SILENT_MS = 10_000;
/** Below this speed, in bytes per second, the client gives up its body as well (`transferUpload`). */
const CRAWLING = 64 * 1024;

export type Place = {
  /** Aborts when the room takes the place back for somebody else. */
  readonly taken: AbortSignal;
  /** Bytes arrived: the place of the slowest sender is the first to go. */
  progress(bytes: number): void;
  /** Everything arrived. From here on only the server's own work is left, so the place is no longer taken back. */
  complete(): void;
  leave(): void;
};
type Entry = { group: string; bytes: number; since: number; arrived: number; receiving: boolean; taken: AbortController };
type Waiting = { bytes: number; admit: (place: Place) => void };

/** The place went to somebody else, or its sender was too slow to keep it. */
export class PlaceLostError extends Error {
  constructor(reason: "taken" | "silent" | "slow") {
    super(`The place for this body was given back (${reason}).`);
    this.name = "PlaceLostError";
  }
}

export function transferRoom(limit: number) {
  const entries = new Set<Entry>();
  let waiting: Waiting[] = [];
  const held = () => {
    let sum = 0;
    for (const entry of entries) sum += entry.bytes;
    return sum;
  };
  /**
   * A body that crawls gives way to anybody. After that, whoever holds the most gives way to somebody who holds less:
   * the slowest body that is still arriving goes. So one sender with many connections cannot keep others out, however
   * fast it sends. Nobody loses a place unless that makes enough room.
   */
  const makeRoom = (bytes: number, group: string) => {
    let missing = held() + bytes - limit;
    if (missing <= 0) return true;
    const holds = new Map<string, number>();
    for (const entry of entries) holds.set(entry.group, (holds.get(entry.group) ?? 0) + entry.bytes);
    const wanted = (holds.get(group) ?? 0) + bytes;
    const now = performance.now();
    const speed = (entry: Entry) => entry.arrived / Math.max(1, now - entry.since);
    const arriving = [...entries].filter((entry) => entry.receiving && entry.group !== group).sort((a, b) => speed(a) - speed(b));
    const victims: Entry[] = [];
    for (const entry of entries) {
      if (missing <= 0) break;
      if (!entry.receiving || now - entry.since < SILENT_MS || speed(entry) * 1000 >= CRAWLING) continue;
      victims.push(entry);
      holds.set(entry.group, (holds.get(entry.group) ?? 0) - entry.bytes);
      missing -= entry.bytes;
    }
    while (missing > 0) {
      let victim: Entry | undefined;
      let most = wanted;
      for (const entry of arriving) {
        const holding = holds.get(entry.group) ?? 0;
        if (holding <= most || victims.includes(entry)) continue;
        victim = entry;
        most = holding;
      }
      if (!victim) return false;
      victims.push(victim);
      holds.set(victim.group, most - victim.bytes);
      missing -= victim.bytes;
    }
    for (const victim of victims) {
      entries.delete(victim);
      victim.taken.abort(new PlaceLostError("taken"));
    }
    return true;
  };
  const take = (bytes: number, group: string): Place => {
    const entry: Entry = { group, bytes, since: performance.now(), arrived: 0, receiving: true, taken: new AbortController() };
    entries.add(entry);
    return {
      taken: entry.taken.signal,
      progress: (count) => {
        entry.arrived += count;
      },
      complete: () => {
        entry.receiving = false;
      },
      leave: () => {
        if (entries.delete(entry)) admitWaiting();
      },
    };
  };
  const fits = (bytes: number) => held() + bytes <= limit;
  /** In the order they came; one that still does not fit lets smaller ones pass. */
  const admitWaiting = () => {
    for (const entry of [...waiting]) {
      if (fits(entry.bytes)) entry.admit(take(entry.bytes, ""));
    }
  };
  return {
    /** A place now, if need be one that a larger `group` gives up, or null. */
    enter: (bytes: number, group: string): Place | null => (makeRoom(bytes, group) ? take(bytes, group) : null),
    /** A place as soon as there is room, without taking one from anybody; null after `within`, or when `signal` aborts. */
    async wait(bytes: number, within: number, signal: AbortSignal): Promise<Place | null> {
      if (signal.aborted) return null;
      if (fits(bytes)) return take(bytes, "");
      return new Promise((resolve) => {
        const settle = (place: Place | null) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", end);
          waiting = waiting.filter((other) => other !== entry);
          resolve(place);
        };
        const end = () => settle(null);
        const entry: Waiting = { bytes, admit: settle };
        const timer = setTimeout(end, within);
        waiting.push(entry);
        signal.addEventListener("abort", end, { once: true });
      });
    },
    /** Bytes given out now. */
    held,
  };
}

/**
 * Read a body of exactly `size` bytes into its place. Returns null when the body is shorter or longer. The place is given
 * back when it is taken, when no byte arrives for a while, and when the whole body takes longer than `within`.
 */
export async function receiveInto(
  place: Place,
  body: ReadableStream<Uint8Array> | null,
  size: number,
  within: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = new Uint8Array(size);
  const reader = body?.getReader();
  if (!reader) return size === 0 ? bytes : null;
  let lost: unknown;
  const lose = (reason: unknown) => {
    lost ??= reason;
    // Ends a pending read at once.
    void reader.cancel(reason).catch(() => {});
  };
  const taken = () => lose(place.taken.reason);
  place.taken.addEventListener("abort", taken, { once: true });
  const slow = setTimeout(() => lose(new PlaceLostError("slow")), within);
  let silent = setTimeout(() => lose(new PlaceLostError("silent")), SILENT_MS);
  let offset = 0;
  try {
    if (place.taken.aborted) taken();
    for (;;) {
      const next = await reader.read();
      if (lost) throw lost;
      if (next.done) break;
      if (offset + next.value.byteLength > size) return null;
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
      if (next.value.byteLength) {
        place.progress(next.value.byteLength);
        clearTimeout(silent);
        silent = setTimeout(() => lose(new PlaceLostError("silent")), SILENT_MS);
      }
    }
    if (offset !== size) return null;
    place.complete();
    return bytes;
  } catch (error) {
    throw lost ?? error;
  } finally {
    clearTimeout(slow);
    clearTimeout(silent);
    place.taken.removeEventListener("abort", taken);
    await reader.cancel().catch(() => {});
  }
}
