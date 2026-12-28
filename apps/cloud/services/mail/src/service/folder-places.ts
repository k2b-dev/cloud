import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// The places in which one Mail process works on a folder: it asks the mail server and imports what is
// new, in one turn. The check of a mailbox and the jobs of single folders share them, so together
// they keep as many database connections busy as folder jobs alone would.
//
// Places go to whoever asked first, and each is held for one folder at most. So everyone in the line
// gets one after a bounded number of turns: at most one waiter for each check and folder job that the
// process runs. Two rules keep a wait for a place from becoming a wait for something else:
//
// - Nobody waits for a place while holding a mailbox's provider lease. A folder job takes its place
//   before it asks for the lease; a check that finds none free gives the lease back and then waits.
// - Nobody keeps a place while waiting for a mailbox. Whoever finds the lease held leaves the place.

const HEARTBEAT_MS = 30_000;

export type FolderPlace = {
  /** Hands the place to the first in line; further calls do nothing. */
  leave: () => void;
};

let free = MAIL_PROVIDER_JOB_CONCURRENCY;
const line: Array<() => void> = [];

const placeTaken = (): FolderPlace => {
  let held = true;
  return {
    leave: () => {
      if (!held) return;
      held = false;
      const next = line.shift();
      if (next) next();
      else free += 1;
    },
  };
};

/** A place if one is free now; nobody waits in line then. */
export const tryFolderPlace = (): FolderPlace | null => {
  if (free === 0) return null;
  free -= 1;
  return placeTaken();
};

/** Waits in line for a place. `heartbeat` keeps the waiting job's delivery alive. */
export const waitForFolderPlace = async (heartbeat: () => Promise<void>): Promise<FolderPlace> => {
  const place = tryFolderPlace();
  if (place) return place;
  // A delivery that is lost goes to another process; the provider lease keeps the two apart.
  const beat = setInterval(() => void heartbeat().catch(() => undefined), HEARTBEAT_MS);
  try {
    await new Promise<void>((resolve) => line.push(resolve));
  } finally {
    clearInterval(beat);
  }
  return placeTaken();
};
