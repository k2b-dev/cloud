import { type Accessor, createSignal, onCleanup } from "solid-js";
import { type Entry, MAX_REQUEST_BYTES } from "../contracts";
import type { Calm } from "./calm";
import { type Problem, uploadFile } from "./requests";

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
  /** Ends everything that is on its way. What arrived completely stays. */
  stop: () => void;
};

/** Uploads one file after the other, each in one request. */
export const createUploads = (calm: Calm, onEnd: (end: UploadEnd) => void): Uploads => {
  const [current, setCurrent] = createSignal<{ name: string; at: number; count: number } | null>(null);
  let waiting: Job[] = [];
  let count = 0;
  let controller: AbortController | undefined;
  const run = async () => {
    const own = new AbortController();
    controller = own;
    const ends = new Map<string, UploadEnd>();
    for (let at = 1; ; at++) {
      const job = own.signal.aborted ? undefined : waiting.shift();
      if (!job) break;
      setCurrent({ name: job.name, at, count });
      const end = ends.get(job.target.id) ?? { target: job.target, untouched: job.untouched, stored: [], failed: [] };
      end.untouched = job.untouched;
      ends.set(job.target.id, end);
      if (job.file.size > MAX_REQUEST_BYTES) {
        end.failed.push({ job, problem: "too large" });
        continue;
      }
      const result = await uploadFile(job.target.id, job.name, job.file, own.signal);
      if (own.signal.aborted && !result.ok) break;
      if (result.ok) end.stored.push(result.data);
      else end.failed.push({ job, problem: result.problem });
    }
    if (controller === own) {
      controller = undefined;
      count = 0;
      setCurrent(null);
    }
    for (const end of ends.values()) if (end.stored.length || end.failed.length) onEnd(end);
  };
  const stop = () => {
    waiting = [];
    controller?.abort();
    controller = undefined;
    count = 0;
    setCurrent(null);
  };
  onCleanup(stop);
  return {
    current,
    add(target, files) {
      const untouched = calm.since({ aim: true });
      waiting.push(...files.map(({ file, name }) => ({ target, file, name: name ?? file.name, untouched })));
      count += files.length;
      if (!controller) void run();
    },
    stop,
  };
};
