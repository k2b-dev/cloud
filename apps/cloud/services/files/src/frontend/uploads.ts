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
  /** Ends what is on its way, or only what goes to one folder, and names it. What arrived completely stays. */
  stop: (folder?: string) => string[];
};

/** Uploads one file after the other, each in one request. */
export const createUploads = (calm: Calm, onEnd: (end: UploadEnd) => void): Uploads => {
  const [current, setCurrent] = createSignal<{ name: string; at: number; count: number } | null>(null);
  let waiting: Job[] = [];
  let sending: { job: Job; ends: AbortController } | null = null;
  let running = false;
  let [at, count] = [0, 0];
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
      const own = new AbortController();
      sending = { job, ends: own };
      const result = await uploadFile(job.target.id, job.name, job.file, own.signal);
      sending = null;
      if (result.ok) end.stored.push(result.data);
      else if (!own.signal.aborted) end.failed.push({ job, problem: result.problem });
    }
    running = false;
    [at, count] = [0, 0];
    setCurrent(null);
    for (const end of ends.values()) if (end.stored.length || end.failed.length) onEnd(end);
  };
  const stop = (folder?: string) => {
    const meant = ({ target }: Job) => folder === undefined || target.id === folder;
    const stopped = waiting.filter(meant).map(({ name }) => name);
    waiting = waiting.filter((job) => !meant(job));
    if (sending && !sending.ends.signal.aborted && meant(sending.job)) {
      stopped.unshift(sending.job.name);
      sending.ends.abort();
      at--;
      if (!waiting.length) setCurrent(null);
    }
    count -= stopped.length;
    setCurrent((now) => now && { ...now, count });
    return stopped;
  };
  onCleanup(() => stop());
  return {
    current,
    add(target, files) {
      const untouched = calm.since({ aim: true });
      waiting.push(...files.map(({ file, name }) => ({ target, file, name: name ?? file.name, untouched })));
      count += files.length;
      if (!running) void run();
    },
    stop,
  };
};
