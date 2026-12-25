import { dlopen, ptr } from "bun:ffi";
import { connect } from "node:net";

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
  const libc = dlopen("libc.so.6", {
    socket: { args: ["i32", "i32", "i32"], returns: "i32" },
    bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
    listen: { args: ["i32", "i32"], returns: "i32" },
    close: { args: ["i32"], returns: "i32" },
  });
  const [AF_INET, SOCK_STREAM, SOCK_CLOEXEC] = [2, 1, 0o2000000];
  const fd = libc.symbols.socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  const address = new Uint8Array(16);
  new DataView(address.buffer).setUint16(0, AF_INET, true);
  new DataView(address.buffer).setUint16(2, port);
  address.set(hostname.split(".").map(Number), 4);
  if (fd < 0 || libc.symbols.bind(fd, ptr(address), address.length) !== 0 || libc.symbols.listen(fd, 0) !== 0)
    throw new Error(`Cannot listen on ${hostname}:${port}`);
  const silent = { close: () => void libc.symbols.close(fd) };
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
