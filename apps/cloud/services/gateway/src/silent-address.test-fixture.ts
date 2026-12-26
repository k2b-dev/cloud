import { dlopen, ptr, read } from "bun:ffi";
import { connect } from "node:net";
import { getSystemErrorName } from "node:util";

/**
 * Binds a socket to a number on an IPv4 address, with libc. Linux only.
 * Port 0 takes a free number.
 */
const bind = (hostname: string, port: number, { reuse = false } = {}) => {
  const libc = dlopen("libc.so.6", {
    socket: { args: ["i32", "i32", "i32"], returns: "i32" },
    setsockopt: { args: ["i32", "i32", "i32", "ptr", "u32"], returns: "i32" },
    bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
    listen: { args: ["i32", "i32"], returns: "i32" },
    getsockname: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    close: { args: ["i32"], returns: "i32" },
    __errno_location: { args: [], returns: "ptr" },
  });
  const [AF_INET, SOCK_STREAM, SOCK_CLOEXEC, SOL_SOCKET, SO_REUSEADDR] = [2, 1, 0o2000000, 1, 2];
  const fd = libc.symbols.socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  const address = new Uint8Array(16);
  const view = new DataView(address.buffer);
  view.setUint16(0, AF_INET, true);
  view.setUint16(2, port);
  address.set(hostname.split(".").map(Number), 4);
  const check = (step: string, result: number) => {
    if (result >= 0) return;
    const at = libc.symbols.__errno_location();
    const code = at ? getSystemErrorName(-read.i32(at)) : "unknown error";
    libc.symbols.close(fd);
    throw new Error(`Cannot ${step} on ${hostname}:${port}: ${code}`);
  };
  check("open a socket", fd);
  if (reuse) check("reuse the number", libc.symbols.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, ptr(new Int32Array([1])), 4));
  check("bind", libc.symbols.bind(fd, ptr(address), address.length));
  // Reuse was only for getting the number. Left on, a later server with reuse could take it too.
  if (reuse) check("keep the number", libc.symbols.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, ptr(new Int32Array([0])), 4));
  check("read the number", libc.symbols.getsockname(fd, ptr(address), ptr(new Uint32Array([address.length]))));
  return {
    port: view.getUint16(2),
    listen: (backlog: number) => check("listen", libc.symbols.listen(fd, backlog)),
    close: () => void libc.symbols.close(fd),
  };
};

/**
 * A number that nobody else can take and that has no connection: a connection
 * request to it is refused. To keep the number of a server that just stopped
 * from others, give it with `reuse`: closed connections then do not stand in the way.
 * Read that number before the stop; a stopped Bun server says 0.
 */
export const holdAddress = (hostname: string, port = 0, options: { reuse?: boolean } = {}) => {
  // Port 0 would hold some other number than the one the caller means.
  if (options.reuse && !port) throw new Error(`Cannot keep the number of a stopped server on ${hostname}: got ${port}`);
  const socket = bind(hostname, port, options);
  return { port: socket.port, stop: socket.close };
};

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
