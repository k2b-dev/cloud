import { expect, test } from "bun:test";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { createUdpHandler } from "../../../../speedtest/src/udp";
import { runCloudSpeedtest } from "./speedtest-cli";

function context(overrides: Partial<CloudCliContext> = {}) {
  const lines: string[] = [];
  const output: unknown[] = [];
  const ctx: CloudCliContext = {
    args: [],
    flags: {},
    options: { server: "https://cloud.example", token: "cloud-only-token", profile: "test", output: "json", locale: "de" },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("Unexpected authenticated API client");
    },
    fetch: async () => {
      throw new Error("Unexpected Cloud request");
    },
    readJson: async (response) => response.json(),
    print: (value) => output.push(value),
    write: async () => {},
    error: (value) => lines.push(value),
    json: (value) => output.push(value),
    jsonLine: (value) => output.push(value),
    table: () => {},
    ...overrides,
  };
  return { ctx, lines, output };
}

test("operator disable is enforced before measurement and localized", async () => {
  const { ctx, output } = context({
    fetch: async (path) => {
      expect(path).toBe("/tools/api/speedtest/config");
      return Response.json({ server: "https://speedtest.example", enabled: false });
    },
  });
  await expect(runCloudSpeedtest(ctx)).rejects.toThrow("deaktiviert");
  expect(output).toEqual([]);
});

test("invalid mode fails before configuration or external traffic", async () => {
  await expect(runCloudSpeedtest(context({ flags: { mode: "forever" } }).ctx)).rejects.toThrow("--mode");
});

test("explicit target never receives Cloud credentials and 429 retains recovery time", async () => {
  const requests: Request[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(request);
      return new URL(request.url).pathname === "/ping"
        ? new Response(null, { status: 204 })
        : new Response(null, { status: 429, headers: { "Retry-After": "30" } });
    },
  });
  const { ctx, lines, output } = context({ flags: { server: server.url.origin } });
  const listeners = process.listenerCount("SIGINT");
  try {
    await expect(runCloudSpeedtest(ctx)).rejects.toThrow("30 s");
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/session"]);
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBeNull();
      expect(request.headers.get("cookie")).toBeNull();
      expect(request.url).not.toContain("tools/api");
    }
    expect(output).toEqual([]);
    expect(lines.some((line) => line.includes("Messserver"))).toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(listeners);
  } finally {
    await server.stop(true);
  }
});

test("configured target is read only from Cloud and malformed configuration fails visibly", async () => {
  await expect(runCloudSpeedtest(context({ fetch: async () => Response.json({ server: "https://example.org" }) }).ctx)).rejects.toThrow(
    "settings response",
  );
});

test("the UDP diagnostic prints the shared lines, and its fields as JSON", async () => {
  const handler = createUdpHandler({ maxPeers: 4, now: () => Date.parse("2026-10-15T09:30:00Z"), secret: new Uint8Array(32).fill(7) });
  const socket = await Bun.udpSocket({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(server, packet, port, address) {
        const reply = handler(packet, address, port);
        if (reply) server.send(reply, port, address);
      },
    },
  });
  try {
    const flags = { server: "http://127.0.0.1", udp: true, "udp-port": String(socket.port) };
    for (const [locale, lines] of [
      ["de", /^Ping: {9}\S+ ms \(Jitter \S+ ms\)\nPaketverlust: 0 % \(20 von 20 beantwortet\)$/],
      ["en", /^Ping: {8}\S+ ms \(Jitter \S+ ms\)\nPacket loss: 0% \(20 of 20 answered\)$/],
    ] as const) {
      const text = context({ flags, options: { locale, output: "text" } as CloudCliContext["options"] });
      await runCloudSpeedtest(text.ctx);
      expect(text.output).toEqual([expect.stringMatching(lines)]);
    }
    const json = context({ flags });
    await runCloudSpeedtest(json.ctx);
    expect(json.output).toEqual([expect.objectContaining({ sent: 20, received: 20, packet_loss_percent: 0 })]);
  } finally {
    socket.close();
  }
});
