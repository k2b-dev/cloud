import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// Many folder checks ask mail servers at once, because they mostly wait for answers. A folder with
// something to import is different: storing it keeps a database connection busy that people's
// requests need too, and an action in its mailbox waits until it is stored. So a Mail process
// imports as many folders at once as it runs folder jobs, whether the folder's own job or the check
// of its mailbox does it. Nobody waits for a place while holding a mailbox's provider lease: the
// mailboxes that wait stay free for other work.
let taken = 0;
const line: Array<() => void> = [];

/** Gives the place back, once; further calls do nothing. */
export type LeaveImportPlace = () => void;

const place = (): LeaveImportPlace => {
  let left = false;
  return () => {
    if (left) return;
    left = true;
    // The place passes to the next in line, so nobody takes it in between.
    const next = line.shift();
    if (next) next();
    else taken -= 1;
  };
};

/** Takes a place, or returns `null` when none is free. */
export const tryTakeImportPlace = (): LeaveImportPlace | null => {
  if (taken >= MAIL_PROVIDER_JOB_CONCURRENCY) return null;
  taken += 1;
  return place();
};

/** Takes a place, or waits for one in the order of asking. */
export const takeImportPlace = async (options: { signal: AbortSignal }): Promise<LeaveImportPlace> => {
  options.signal.throwIfAborted();
  const free = tryTakeImportPlace();
  if (free) return free;
  const got = Promise.withResolvers<LeaveImportPlace>();
  const turn = () => got.resolve(place());
  const stop = () => {
    const index = line.indexOf(turn);
    if (index < 0) return;
    line.splice(index, 1);
    got.reject(options.signal.reason);
  };
  line.push(turn);
  options.signal.addEventListener("abort", stop, { once: true });
  try {
    return await got.promise;
  } finally {
    options.signal.removeEventListener("abort", stop);
  }
};
