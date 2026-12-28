import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

// The places in which one Mail process works on a folder: it asks the mail server and imports what is
// new, in one turn. The check of a mailbox and the jobs of single folders share them, so together
// they keep as many database connections busy as folder jobs alone would.
//
// Places go to whoever asked first, and each is held for one folder at most. Two kinds of checks go in
// front of the line, in the order in which they came. A check that waited for its mailbox while other
// work had it, because its mailbox stays free for it until the place comes; before it does so again,
// other work has had the mailbox for a turn. And a check that is there for an Inbox, which comes once a
// round for each mailbox. So everyone in the line gets a place after a bounded number of turns. Three
// rules keep a wait for a place from becoming a wait for something else:
//
// - Nobody waits for a place while holding a mailbox's provider lease. A folder job takes its place
//   before it asks for the lease; a check that finds none free gives the lease back and then waits.
// - Nobody keeps a place while waiting for a mailbox. Whoever finds the lease held leaves the place.
// - Nobody keeps a job slot while waiting for a mailbox. Whoever finds the lease held parks and ends.
//
// The line for a place is in this process's memory. A check in it therefore has a job in the queue
// that stands in the line of another process as well, and that goes on when this process has ended
// (`waitInside` in sync-runtime.ts).

const HEARTBEAT_MS = 30_000;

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

/** Waits in line like `waitForFolderPlace`, but leaves the line after `withinMs`; null then. */
export const folderPlaceWithin = async (withinMs: number, first = false): Promise<FolderPlace | null> => {
  const place = tryFolderPlace();
  if (place) return place;
  const turns = first ? front : line;
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const turn = () => resolve(true);
  turns.push(turn);
  // runtime-timer: limits the wait of a job already in flight; quiesce drains that job, so it must keep running.
  const late = setTimeout(() => {
    const at = turns.indexOf(turn);
    if (at < 0) return;
    turns.splice(at, 1);
    resolve(false);
  }, withinMs);
  const came = await promise;
  clearTimeout(late);
  return came ? placeTaken() : null;
};

// The checks of this process that are there for an Inbox alone and have not asked its mail server yet.
// With more mailboxes than a process checks at once, these checks come first, and the checks for the
// other folders follow in the queue.
const inboxChecks = new Set<Promise<void>>();

/** Announces a check that is there for an Inbox; call the result once it asks the mail server, or ends. */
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
 * milliseconds. They need no answer of a mail server for that and wait for nothing but a place, and
 * then no place is free for the others either.
 */
export const waitForInboxChecks = async (): Promise<void> => {
  await Promise.all(inboxChecks);
};
