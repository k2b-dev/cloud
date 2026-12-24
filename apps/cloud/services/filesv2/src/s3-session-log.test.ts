import { expect, mock, test } from "bun:test";
import * as cloudServer from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import type { MiddlewareHandler } from "hono";
import * as sessions from "./service/s3-sessions";

const pass: MiddlewareHandler = async (_c, next) => next();
const records: { message: string; metadata: unknown }[] = [];
const quiet = () => {};
mock.module("@k2b/cloud/services", () => ({
  ...cloudServices,
  logger: () => ({
    debug: quiet,
    info: quiet,
    warn: quiet,
    error: (message: string, metadata: unknown) => void records.push({ message, metadata }),
  }),
}));
mock.module("@k2b/cloud/server", () => ({
  ...cloudServer,
  auth: { ...cloudServer.auth, requireRole: () => pass },
  rateLimit: () => pass,
}));
mock.module("./service/s3-sessions", () => ({
  ...sessions,
  handleS3SessionRequest: async () => {
    throw new Error("connection lost");
  },
}));

const { default: api } = await import("./api");

test("a failed upload segment logs its route, never the link that carries the upload right", async () => {
  const lease = Buffer.from("a sealed upload lease that opens one session").toString("base64url");
  const response = await api.request(`/s3-sessions/${lease}?segment=0`, { method: "PUT", body: "x" });
  expect(response.status).toBe(500);
  expect(records).toMatchObject([
    {
      message: "Files request failed",
      metadata: { status: 500, method: "PUT", path: "/s3-sessions/:token", error: { message: "connection lost" } },
    },
  ]);
  expect(JSON.stringify(records)).not.toContain(lease);
});
