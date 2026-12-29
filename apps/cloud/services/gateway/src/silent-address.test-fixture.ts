import { connect } from "node:net";
import { bind } from "../../../../../scripts/fixtures/held-address";

/**
 * Opens two things under one port number, one on each of two addresses. The
 * first takes any free number, and nothing promises that it is free on the
 * other address too, so this tries other numbers. A rejected first stays open
 * until the end, so the same number does not come back.
 */
export const onOnePort = async <First extends { port?: number; stop: () => unknown }, Second>(
  first: () => First | Promise<First>,
  second: (port: number) => Second | Promise<Second>,
): Promise<[First, Second]> => {
  const rejected: First[] = [];
  try {
    for (;;) {
      const one = await first();
      try {
        return [one, await second(one.port!)];
      } catch (error) {
        rejected.push(one);
        if (rejected.length === 10) throw error;
      }
    }
  } finally {
    await Promise.all(rejected.map((one) => one.stop()));
  }
};

/**
 * An address that accepts no connection and refuses none, like the address of a
 * container whose network just went away. Linux only, needs no privileges.
 *
 * Linux drops every connection request to a listener whose accept queue is full.
 * A backlog of 0 makes room for one connection, and nobody here ever accepts it.
 * Bun and Node accept on their own, so the listener comes straight from libc.
 *
 * With `room`, the next connection still succeeds and only later ones stay silent:
 * an app that has one request and is too busy to take another.
 */
export const openSilentAddress = async (hostname: string, port: number, { room = false } = {}) => {
  const silent = bind(hostname, port);
  silent.listen(0);
  if (room) return silent;
  // Fill the queue, then close this end: the connection keeps its place in the queue.
  await new Promise<void>((resolve, reject) => {
    const filler = connect(port, hostname, () => {
      filler.destroy();
      resolve();
    }).on("error", reject);
  });
  return silent;
};
