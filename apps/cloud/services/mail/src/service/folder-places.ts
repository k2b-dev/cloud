import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// The places in which one Mail process works on a folder: it asks the mail server and imports what is
// new, in one turn. The check of a mailbox and the jobs of single folders share them, so together
// they keep as many database connections busy as folder jobs alone would.
//
// Places go to whoever asked first, and each is held for one folder at most. Only a check that waited
// for its mailbox while other work had it goes in front of the line, behind the others that did,
// because its mailbox stays free for it until the place comes. Before it does so again, other work has
// had the mailbox for a turn, so everyone in the line gets a place after a bounded number of turns.
// Two rules keep a wait for a place from becoming a wait for something else:
//
// - Nobody waits for a place while holding a mailbox's provider lease. A folder job takes its place
//   before it asks for the lease; a check that finds none free gives the lease back and then waits.
// - Nobody keeps a place while waiting for a mailbox. Whoever finds the lease held leaves the place.

const HEARTBEAT_MS = 30_000;
const INBOX_WAIT_MS = 2_000;

export type FolderPlace = {
  /** Hands the place to the first in line; further calls do nothing. */
  leave: () => void;
};

let free = MAIL_PROVIDER_JOB_CONCURRENCY;
const front: Array<() => void> = [];
const line: Array<() => void> = [];

const placeTaken = (): FolderPlace => {
  let held = true;
  return {
    leave: () => {
      if (!held) return;
      held = false;
      const next = front.shift() ?? line.shift();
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

/**
 * Waits in line for a place, with `first` before all who wait without it. `heartbeat` keeps the waiting
 * job's delivery alive.
 */
export const waitForFolderPlace = async (heartbeat: () => Promise<void>, first = false): Promise<FolderPlace> => {
  const place = tryFolderPlace();
  if (place) return place;
  // A delivery that is lost goes to another process; the provider lease keeps the two apart.
  // runtime-timer: heartbeat of a job already in flight; quiesce drains that job, so it must keep running.
  const beat = setInterval(() => void heartbeat().catch(() => undefined), HEARTBEAT_MS);
  try {
    await new Promise<void>((resolve) => (first ? front : line).push(resolve));
  } finally {
    clearInterval(beat);
  }
  return placeTaken();
};

// The checks of this process that are there for an Inbox alone. With more mailboxes than a process
// checks at once, these checks come first, and the checks for the other folders follow in the queue.
const inboxChecks = new Set<Promise<void>>();

/** Announces a check that is there for an Inbox; call the result when others need not wait for it. */
export const startInboxCheck = (): (() => void) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  inboxChecks.add(promise);
  return () => {
    inboxChecks.delete(promise);
    resolve();
  };
};

/**
 * Waits for the Inbox checks that started before, so that no other folder overtakes them by a few
 * milliseconds. A mail server that does not answer holds up the others for only two seconds.
 */
export const waitForInboxChecks = async (): Promise<void> => {
  if (inboxChecks.size > 0) await Promise.race([Promise.all(inboxChecks), Bun.sleep(INBOX_WAIT_MS)]);
};
