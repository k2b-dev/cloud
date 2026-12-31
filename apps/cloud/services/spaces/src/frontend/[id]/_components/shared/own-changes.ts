/**
 * What this person changes in one part of the page, for the other parts: the calendar and the details show the same
 * series, and each reads it again only after a change. Until then a part would name an event by what its series was before.
 */
const running = new Set<Promise<unknown>>();
const waiting = new Set<(rootId: string) => void>();

/** Notes a change, or the read that follows it, until it is over. */
export const ownChange = <T>(change: Promise<T>): Promise<T> => {
  running.add(change);
  const over = () => void running.delete(change);
  void change.then(over, over);
  return change;
};

/** `send` sends what still waits for "Undo" to go in this item or series. */
export const onOwnChangesNeeded = (send: (rootId: string) => void): (() => void) => {
  waiting.add(send);
  return () => void waiting.delete(send);
};

/** Resolves once everything this person did before is saved and read again. */
export const ownChangesRead = async (rootId: string): Promise<void> => {
  while (true) {
    // What the person deletes during the wait also waits for "Undo" to go.
    for (const send of waiting) send(rootId);
    if (running.size === 0) return;
    await Promise.allSettled(running);
  }
};
