import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// Many folder checks ask mail servers at once, because they mostly wait for answers. Storing what
// they got keeps database connections busy that people's requests need too, so a Mail process
// stores as many folder batches at once as it runs folder jobs, whether the folder's own job or the
// check of its mailbox does it. A batch takes its place after its last request to the mail server,
// so a slow server keeps none from the mail of others.
let taken = 0;
const line: Array<() => void> = [];
const urgentLine: Array<() => void> = [];

// How often a waiting batch looks whether other work waits for its mailbox.
const URGENT_LOOK_MS = 250;

/** Gives the place back, once; further calls do nothing. */
export type LeaveImportPlace = () => void;

const place = (): LeaveImportPlace => {
  let left = false;
  return () => {
    if (left) return;
    left = true;
    // The place passes to the next in line, so nobody takes it in between.
    const next = urgentLine.shift() ?? line.shift();
    if (next) next();
    else taken -= 1;
  };
};

const leaveLine = (from: Array<() => void>, turn: () => void): boolean => {
  const index = from.indexOf(turn);
  if (index >= 0) from.splice(index, 1);
  return index >= 0;
};

/**
 * Takes a place, or waits for one in the order of asking. `urgent` tells whether work such as a
 * person's action waits for the batch to end; the batch then goes before all that are not.
 */
export const takeImportPlace = async (options: { signal: AbortSignal; urgent: () => Promise<boolean> }): Promise<LeaveImportPlace> => {
  options.signal.throwIfAborted();
  if (taken < MAIL_PROVIDER_JOB_CONCURRENCY) {
    taken += 1;
    return place();
  }
  const got = Promise.withResolvers<LeaveImportPlace>();
  const turn = () => got.resolve(place());
  const stop = () => {
    if (leaveLine(line, turn) || leaveLine(urgentLine, turn)) got.reject(options.signal.reason);
  };
  line.push(turn);
  options.signal.addEventListener("abort", stop, { once: true });
  // runtime-timer: only orders batches already in flight; quiesce drains them.
  const timer = setInterval(() => {
    void options.urgent().then(
      (urgent) => {
        if (urgent && leaveLine(line, turn)) urgentLine.push(turn);
      },
      () => undefined,
    );
  }, URGENT_LOOK_MS);
  try {
    return await got.promise;
  } finally {
    clearInterval(timer);
    options.signal.removeEventListener("abort", stop);
  }
};
