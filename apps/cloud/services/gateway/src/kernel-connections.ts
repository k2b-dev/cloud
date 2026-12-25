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

const pendingReads = new Map<string, Promise<string>>();

/** The kernel walks its whole connection table for every read, so requests that ask at the same time share one. */
const readTable = (path: string): Promise<string> => {
  const pending = pendingReads.get(path);
  if (pending) return pending;
  const work = readFile(path, "latin1").finally(() => pendingReads.delete(path));
  pendingReads.set(path, work);
  return work;
};

/** Null where the system has no such table, for example on macOS. */
export const kernelConnections = async (address: string, port: number): Promise<KernelConnections | null> => {
  const table = await readTable(isIP(address) === 6 ? "/proc/net/tcp6" : "/proc/net/tcp").catch(() => null);
  if (table === null) return null;
  const remote = ` ${kernelAddress(address, port)} `;
  const result: KernelConnections = { established: false, connecting: false, unanswered: false };
  for (const line of table.split("\n")) {
    if (!line.includes(remote)) continue;
    // sl, local, remote, state, queues, timer, retransmissions, uid, timeout, inode
    const [, , to, state, , , retransmissions, , , inode] = line.trim().split(/\s+/);
    if (` ${to} ` !== remote) continue;
    if (state === SYN_SENT) {
      result.connecting = true;
      result.unanswered ||= Number.parseInt(retransmissions ?? "0", 16) > 0;
    }
    // Without an inode this process has closed the socket. After CLOSE_WAIT the
    // application has closed its side, so it cannot answer a waiting request.
    else if (state !== CLOSE_WAIT && inode !== "0") result.established = true;
  }
  return result;
};
