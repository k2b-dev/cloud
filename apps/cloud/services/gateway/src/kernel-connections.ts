import { readFile } from "node:fs/promises";
import { isIP } from "node:net";

/** What the kernel says about the connections of this network namespace to one address. */
export type KernelConnections = {
  /** At least one connection exists, so an application may be working on a request. */
  established: boolean;
  /** At least one connection request is on its way. */
  connecting: boolean;
  /** At least one connection request got no answer for so long that the kernel repeated it, which it does after a second. */
  unanswered: boolean;
};

// Socket states of include/net/tcp_states.h, as /proc/net/tcp prints them.
const SYN_SENT = "02";
const TIME_WAIT = "06";
const CLOSE_WAIT = "08";

/** An address as /proc/net/tcp prints it: 32-bit words in the byte order of the processor, all of ours little-endian. */
const kernelAddress = (address: string, port: number): string => {
  let bytes: number[];
  if (isIP(address) === 4) bytes = address.split(".").map(Number);
  else {
    const [head = [], tail = []] = address.split("::").map((half) => half.split(":").filter(Boolean));
    const groups = [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail].map((group) => Number.parseInt(group, 16));
    bytes = groups.flatMap((group) => [group >> 8, group & 0xff]);
  }
  const hex = (byte: number) => byte.toString(16).padStart(2, "0");
  const words = Array.from({ length: bytes.length / 4 }, (_, word) =>
    bytes
      .slice(word * 4, word * 4 + 4)
      .reverse()
      .map(hex)
      .join(""),
  );
  return `${words.join("")}:${port.toString(16).padStart(4, "0")}`.toUpperCase();
};

/** One read of a table, with every address that requests ask about while it runs. */
type TableRead = { asked: Map<string, KernelConnections>; done: Promise<void> };
const pendingReads = new Map<string, TableRead>();

/**
 * Goes through the table once for all addresses together. A gateway can have
 * thousands of connections, so a line that cannot change a result costs no more
 * than cutting out its address and state.
 */
const countConnections = (table: string, asked: Map<string, KernelConnections>, addressLength: number) => {
  // sl: local remote state queues timer retransmissions uid timeout inode. Up to the state, every column has a fixed width.
  for (const line of table.split("\n")) {
    const remoteAt = line.indexOf(":") + 2 + addressLength + 1;
    const result = asked.get(line.slice(remoteAt, remoteAt + addressLength));
    if (!result) continue;
    const rest = line.slice(remoteAt + addressLength + 1);
    const state = rest.slice(0, 2);
    // In TIME_WAIT this process has closed the socket. After CLOSE_WAIT the
    // application has closed its side, so it cannot answer a waiting request.
    if (state === TIME_WAIT || state === CLOSE_WAIT || (state !== SYN_SENT && result.established)) continue;
    const [, , , retransmissions, , , inode] = rest.split(/ +/);
    if (state === SYN_SENT) {
      result.connecting = true;
      result.unanswered ||= Number.parseInt(retransmissions ?? "0", 16) > 0;
    }
    // Without an inode this process has closed the socket.
    else if (inode !== "0") result.established = true;
  }
};

/**
 * Null where the system has no such table, for example on macOS.
 *
 * The kernel walks its whole connection table for every read, so requests that
 * ask while a read is under way share it, and the one pass that follows. Nothing
 * outlives the read: whoever asks after it starts a new one. A request that joins
 * late sees a table that began before its question. Whoever has to exclude that
 * asks again after the answer, as the gateway does before it gives up an address.
 */
export const kernelConnections = async (address: string, port: number): Promise<KernelConnections | null> => {
  const path = isIP(address) === 6 ? "/proc/net/tcp6" : "/proc/net/tcp";
  const remote = kernelAddress(address, port);
  let read = pendingReads.get(path);
  if (!read) {
    const asked: TableRead["asked"] = new Map();
    // First nobody can join any more, then the pass answers everyone who did.
    const done = readFile(path, "latin1")
      .finally(() => pendingReads.delete(path))
      .then((table) => countConnections(table, asked, remote.length));
    read = { asked, done };
    pendingReads.set(path, read);
  }
  const result = read.asked.get(remote) ?? { established: false, connecting: false, unanswered: false };
  read.asked.set(remote, result);
  return read.done.then(
    () => result,
    () => null,
  );
};
