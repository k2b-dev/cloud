import { type Accessor, createSignal, onCleanup } from "solid-js";
import { type Entry, MAX_REQUEST_BYTES } from "../contracts";
import type { Calm } from "./calm";
import { isGone, type Problem, uploadFile } from "./requests";

type Target = { id: string; name: string };
type Job = { target: Target; file: File; name: string; untouched: () => boolean };
/** `untouched` says whether the person has done nothing since they chose the last of these files. */
export type UploadEnd = {
  target: Target;
  untouched: () => boolean;
  stored: Entry[];
  failed: { job: Job; problem: Problem | "too large" }[];
};

export type Uploads = {
  /** The file on its way, and which of how many it is. */
  current: Accessor<{ name: string; at: number; count: number } | null>;
  /** Takes files for the folder they were chosen for, wherever the person goes meanwhile. */
  add: (target: Target, files: readonly { file: File; name?: string }[]) => void;
  /** Ends what is on its way. What arrived completely stays. */
  stop: () => void;
  /**
   * The person may not upload to this folder any more: ends what waits for it, and names it. Of the file on its way there
   * only the answer tells whether Cloud has stored it, so that one goes on. `last` gives its name if it did not arrive.
   */
  leave: (folder: string) => { names: string[]; last: Promise<string | null> | null };
};

/** Uploads one file after the other, each in one request. */
export const createUploads = (calm: Calm, onEnd: (end: UploadEnd) => void): Uploads => {
  const [current, setCurrent] = createSignal<{ name: string; at: number; count: number } | null>(null);
  let waiting: Job[] = [];
  /** `tell`: whoever ended the rest of these files also says whether this one arrived. */
  let sending: { job: Job; ends: AbortController; tell?: (missing: string | null) => void } | null = null;
  let running = false;
  let [at, count] = [0, 0];
  /** Takes the files that wait for this folder out of the queue. */
  const drop = (folder: string) => {
    const dropped = waiting.filter(({ target }) => target.id === folder);
    waiting = waiting.filter(({ target }) => target.id !== folder);
    count -= dropped.length;
    setCurrent((now) => now && { ...now, count });
    return dropped;
  };
  const run = async () => {
    running = true;
    const ends = new Map<string, UploadEnd>();
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      setCurrent({ name: job.name, at: ++at, count });
      const end = ends.get(job.target.id) ?? { target: job.target, untouched: job.untouched, stored: [], failed: [] };
      end.untouched = job.untouched;
      ends.set(job.target.id, end);
      if (job.file.size > MAX_REQUEST_BYTES) {
        end.failed.push({ job, problem: "too large" });
        continue;
      }
      const own: NonNullable<typeof sending> = { job, ends: new AbortController() };
      sending = own;
      const result = await uploadFile(job.target.id, job.name, job.file, own.ends.signal);
      sending = null;
      if (result.ok) end.stored.push(result.data);
      const problem = result.ok || own.ends.signal.aborted ? null : result.problem;
      if (own.tell) own.tell(problem && job.name);
      else if (problem) end.failed.push({ job, problem });
      if (own.tell || !problem || !isGone(problem.status)) continue;
      // Who may not store this one may store none of the others there. All of them are told together, and now.
      end.failed.push(...drop(job.target.id).map((other) => ({ job: other, problem })));
      ends.delete(job.target.id);
      onEnd(end);
    }
    running = false;
    [at, count] = [0, 0];
    setCurrent(null);
    for (const end of ends.values()) if (end.stored.length || end.failed.length) onEnd(end);
  };
  const stop = () => {
    waiting = [];
    [at, count] = [0, 0];
    sending?.ends.abort();
    setCurrent(null);
  };
  onCleanup(stop);
  return {
    current,
    add(target, files) {
      const untouched = calm.since({ aim: true });
      waiting.push(...files.map(({ file, name }) => ({ target, file, name: name ?? file.name, untouched })));
      count += files.length;
      if (!running) void run();
    },
    stop,
    leave(folder) {
      const names = drop(folder).map(({ name }) => name);
      const own = sending;
      if (!own || own.ends.signal.aborted || own.job.target.id !== folder) return { names, last: null };
      return { names, last: new Promise((resolve) => (own.tell = resolve)) };
    },
  };
};
