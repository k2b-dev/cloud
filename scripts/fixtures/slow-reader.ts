import { connect } from "node:net";

/** The body of an HTTP answer as it came over the connection, also when it is cut off. */
const bodyOf = (answer: Buffer): Uint8Array => {
  const end = answer.indexOf("\r\n\r\n");
  const head = answer.subarray(0, Math.max(end, 0)).toString("latin1").toLowerCase();
  let rest = answer.subarray(end + 4);
  if (!head.includes("transfer-encoding: chunked")) return rest;
  const chunks: Buffer[] = [];
  for (;;) {
    const line = rest.indexOf("\r\n");
    const size = line < 0 ? 0 : Number.parseInt(rest.subarray(0, line).toString("latin1"), 16);
    if (!size) return Buffer.concat(chunks);
    chunks.push(rest.subarray(line + 2, line + 2 + size));
    rest = rest.subarray(line + 2 + size + 2);
  }
};

/** Asks like a browser does, and takes the answer at the pace that `next` allows. It returns the bytes of the body. */
export const readAtPace = (url: URL, headers: Record<string, string>, next: (received: number, latest: number) => number) =>
  new Promise<Uint8Array>((resolve) => {
    const parts: Buffer[] = [];
    let received = 0;
    const socket = connect(Number(url.port), url.hostname, () => {
      const lines = Object.entries({ host: url.host, ...headers }).map(([name, value]) => `${name}: ${value}`);
      socket.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
    });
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
    socket.on("close", () => resolve(bodyOf(Buffer.concat(parts))));
  });

/** The pace of a line with so many bytes a second. */
export const at = (bytesPerSecond: number) => (_received: number, latest: number) => (latest / bytesPerSecond) * 1000;
/** Full speed, with one pause in the middle. */
export const pausing = (after: number, forMs: number) => {
  let paused = false;
  return (received: number) => {
    if (paused || received < after) return 0;
    paused = true;
    return forMs;
  };
};
