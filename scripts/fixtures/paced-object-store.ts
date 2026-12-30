import { createServer, type ServerResponse } from "node:http";

/** Bytes of which no four in a row, counted from the start, come twice. So a part in the wrong place always shows. */
export const distinctBytes = (size: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Uint32Array.from({ length: Math.ceil(size / 4) }, (_, index) => Math.imul(index + 1, 2654435761)).buffer, 0, size);

type Interval = { start: number; endExclusive: number };
/** What goes wrong with one request. Without `after`, nothing is sent but the head of the answer. */
export type Fault = {
  /** Another status than 206, without a content. */
  status?: number;
  /** Other headers, or none for `null`. */
  headers?: Record<string, string | null>;
  /** So many bytes of the interval arrive, and then the storage is silent, breaks off, or ends as if this were all. */
  after?: { bytes: number; then: "silence" | "break" | "end" };
  /** So many bytes more than were asked for. */
  extra?: number;
  /** Not even the head of the answer arrives. */
  silent?: boolean;
  /** So many milliseconds later the answer begins. */
  late?: number;
};
export type StoreRequest = Interval & { ifMatch: string | undefined; at: number };

/**
 * An object storage with one content, for tests about its line. All its answers together get `bytesPerSecond`, in equal
 * shares and steadily, however many there are; with `inTurn` the oldest one gets everything, or the one furthest ahead in
 * the content. `fault` says for each request what goes wrong with it.
 */
export const pacedObjectStore = async (content: Uint8Array, initial: { bytesPerSecond?: number; port?: number } = {}) => {
  type Sending = { response: ServerResponse; from: number; until: number; credit: number; then: "silence" | "break" | "end" };
  const sending = new Set<Sending>();
  const open = new Set<ServerResponse>();
  const asked: StoreRequest[] = [];
  const state = {
    bytesPerSecond: initial.bytesPerSecond ?? Number.POSITIVE_INFINITY,
    inTurn: undefined as "oldest" | "furthest" | undefined,
    etag: '"stored"',
    fault: (_request: StoreRequest, _count: number): Fault | undefined => undefined,
  };
  const send = (item: Sending, most: number) => {
    const until = Math.min(item.until, item.from + most);
    if (until > item.from) item.response.write(content.subarray(item.from, until));
    item.from = until;
    if (item.from < item.until) return;
    sending.delete(item);
    if (item.then === "end") item.response.end();
    // A moment later, so that the bytes before it get out.
    if (item.then === "break") setTimeout(() => item.response.destroy(), 20);
  };
  let last = performance.now();
  const pump = setInterval(() => {
    const now = performance.now();
    const all = [...sending];
    const served =
      state.inTurn === "oldest" ? all.slice(0, 1) : state.inTurn === "furthest" ? all.sort((a, b) => b.from - a.from).slice(0, 1) : all;
    const share = (state.bytesPerSecond * (now - last)) / 1000 / served.length;
    last = now;
    for (const item of served) {
      if (item.response.writableNeedDrain) continue;
      item.credit += share;
      const whole = Number.isFinite(item.credit) ? Math.floor(item.credit) : item.until - item.from;
      if (Number.isFinite(item.credit)) item.credit -= whole;
      if (whole > 0 || item.from === item.until) send(item, whole);
    }
  }, 20);
  const server = createServer(async (request, response) => {
    request.resume();
    open.add(response);
    response.on("close", () => {
      open.delete(response);
      for (const item of sending) if (item.response === response) sending.delete(item);
    });
    response.on("error", () => {});
    const [, first, final] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "") ?? [];
    const interval = { start: Number(first ?? 0), endExclusive: final === undefined ? content.length : Number(final) + 1 };
    const ifMatch = request.headers["if-match"];
    const heard = { ...interval, ifMatch, at: performance.now() };
    asked.push(heard);
    const fault = state.fault(heard, asked.length);
    if (fault?.silent) return;
    if (fault?.late) await new Promise((resolve) => setTimeout(resolve, fault.late));
    if (response.destroyed) return;
    if (ifMatch !== undefined && ifMatch !== state.etag) return void response.writeHead(412).end();
    if (fault?.status !== undefined) return void response.writeHead(fault.status).end();
    const { start, endExclusive } = interval;
    const headers: Record<string, string | null> = {
      etag: state.etag,
      "content-range": `bytes ${start}-${endExclusive - 1}/${content.length}`,
      // An answer that ends early without breaking the connection cannot name its length.
      "content-length": fault?.after?.then === "end" || fault?.extra ? null : String(endExclusive - start),
      ...fault?.headers,
    };
    response.writeHead(
      206,
      Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => (value === null ? [] : [[name, value]]))),
    );
    response.flushHeaders();
    const until = fault?.after ? start + fault.after.bytes : endExclusive + (fault?.extra ?? 0);
    const item: Sending = { response, from: start, until, credit: 0, then: fault?.after?.then ?? "end" };
    sending.add(item);
    if (state.bytesPerSecond === Number.POSITIVE_INFINITY) send(item, until - start);
  });
  const port = await new Promise<number>((resolve, reject) =>
    server.listen(initial.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Missing port"));
    }),
  );
  return {
    url: `http://127.0.0.1:${port}`,
    /** Every request so far, in the order they came. */
    asked,
    /** Can be changed at any time. */
    state,
    /** How many requests have no complete answer yet. */
    open: () => open.size,
    async stop() {
      clearInterval(pump);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
