import { connect } from "node:net";

/** The body of an HTTP answer as it came over the connection, also when it is cut off, and whether the answer says that this is all. */
const bodyOf = (answer: Buffer): { body: Uint8Array; complete: boolean } => {
  const end = answer.indexOf("\r\n\r\n");
  const head = answer.subarray(0, Math.max(end, 0)).toString("latin1").toLowerCase();
  let rest = answer.subarray(end + 4);
  if (!head.includes("transfer-encoding: chunked"))
    return { body: rest, complete: rest.length === Number(/\r\ncontent-length: (\d+)/.exec(head)?.[1]) };
  const chunks: Buffer[] = [];
  for (;;) {
    const line = rest.indexOf("\r\n");
    const size = line < 0 ? Number.NaN : Number.parseInt(rest.subarray(0, line).toString("latin1"), 16);
    if (!size) return { body: Buffer.concat(chunks), complete: size === 0 };
    chunks.push(rest.subarray(line + 2, line + 2 + size));
    rest = rest.subarray(line + 2 + size + 2);
  }
};

type Pace = (received: number, latest: number) => number;
/** Asks like a browser does, and takes the answer at the pace that `next` allows. The person leaves when `signal` says so. */
export const answerAtPace = (url: URL, headers: Record<string, string>, next: Pace, signal?: AbortSignal) =>
  new Promise<{ status: number; body: Uint8Array; complete: boolean }>((resolve) => {
    const parts: Buffer[] = [];
    let received = 0;
    const socket = connect(Number(url.port), url.hostname, () => {
      const lines = Object.entries({ host: url.host, ...headers }).map(([name, value]) => `${name}: ${value}`);
      socket.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
    });
    signal?.addEventListener("abort", () => socket.destroy(), { once: true });
    socket.on("data", (part: Buffer) => {
      parts.push(part);
      received += part.length;
      const wait = next(received, part.length);
      if (wait <= 0) return;
      socket.pause();
      setTimeout(() => socket.resume(), wait);
    });
    // Whatever ends the connection, what has arrived is compared.
    socket.on("error", () => {});
    socket.on("close", () => {
      const answer = Buffer.concat(parts);
      resolve({ status: Number(answer.subarray(9, 12).toString("latin1")), ...bodyOf(answer) });
    });
  });
/** The bytes of the body alone. */
export const readAtPace = async (url: URL, headers: Record<string, string>, next: Pace) => (await answerAtPace(url, headers, next)).body;

/** The pace of a line with so many bytes a second. */
export const at =
  (bytesPerSecond: number): Pace =>
  (_received, latest) =>
    (latest / bytesPerSecond) * 1000;
/** Full speed, with one pause in the middle, or with several, each after so many bytes more. */
export const pausing = (after: number, forMs: number, times = 1): Pace => {
  let paused = 0;
  return (received) => {
    if (paused === times || received < after * (paused + 1)) return 0;
    paused++;
    return forMs;
  };
};
