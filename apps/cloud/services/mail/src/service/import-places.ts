import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// Many folder checks ask mail servers for the state of folders at once, because they mostly wait.
// Importing what they find keeps database connections busy that people's requests need too, so a
// Mail process works on at most as many changed folders at once as it runs folder jobs, whether the
// folder's own job or the check of its mailbox does it. Who finds no place waits in one line.
let taken = 0;
const line: Array<() => void> = [];

export type ImportPlace = { leave: () => void };

const place = (): ImportPlace => {
  let left = false;
  return {
    leave: () => {
      if (left) return;
      left = true;
      // The place passes to whoever waited longest, so nobody takes it in between.
      const next = line.shift();
      if (next) next();
      else taken -= 1;
    },
  };
};

/**
 * Takes a place, or waits for one. While it waits, it calls `waits` every `everyMs`, which keeps
 * the caller's job or lease alive and answers whether to wait on. Returns `null` when it said no.
 */
export const importPlace = async (options: { everyMs: number; waits: () => Promise<boolean> }): Promise<ImportPlace | null> => {
  if (taken < MAIL_PROVIDER_JOB_CONCURRENCY) {
    taken += 1;
    return place();
  }
  const got: { place: ImportPlace | null } = { place: null };
  const reached = Promise.withResolvers<void>();
  const turn = () => {
    got.place = place();
    reached.resolve();
  };
  line.push(turn);
  try {
    while (!got.place) {
      const look = Promise.withResolvers<void>();
      const timer = setTimeout(look.resolve, options.everyMs);
      await Promise.race([reached.promise, look.promise]);
      clearTimeout(timer);
      if (!got.place && !(await options.waits())) break;
    }
  } catch (error) {
    got.place?.leave();
    throw error;
  } finally {
    const index = line.indexOf(turn);
    if (index >= 0) line.splice(index, 1);
  }
  return got.place;
};
