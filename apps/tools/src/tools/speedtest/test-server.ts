import { createSpeedtestHandler } from "../../../../speedtest/src/server";

/** The measurement server of `@k2b/speedtest` on this computer, with its own limit of two tests a minute. */
export const startMeasurementServer = (port = 0) => {
  const handle = createSpeedtestHandler({
    // A browser on the same computer is faster than the budget for a real line allows.
    capacityMbps: 1_000_000,
    maxPeers: 16,
    maxActive: 128,
  });
  /** Every request as the server got it. */
  const requests: { path: string; headers: Headers }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 16 * 1024 * 1024,
    fetch: (request, current) => {
      requests.push({ path: new URL(request.url).pathname, headers: request.headers });
      return handle(request, current.requestIP(request)?.address ?? "");
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, port: server.port!, requests, stop: () => server.stop(true) };
};
