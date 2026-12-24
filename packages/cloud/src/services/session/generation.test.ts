import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { packageDir, packageIds } from "../../../../../scripts/workspace";
import { nextGeneration, SESSION_GENERATION_COOKIE, sessionGeneration } from "./generation";

test("each new generation is a fresh random value in a readable, non-secret Lax cookie for the whole site", async () => {
  const app = new Hono().get("/", (c) => {
    nextGeneration(c);
    return c.text("");
  });
  const first = await app.request("/", { headers: { Cookie: `${SESSION_GENERATION_COOKIE}=old` } });
  const second = await app.request("/");
  const cookie = first.headers.get("set-cookie")!;
  expect(cookie).toMatch(/^cloud_sg=[a-f0-9]{32}; Max-Age=\d+; Path=\/; SameSite=Lax$/);
  expect(cookie).not.toContain("HttpOnly");
  const value = cookie.match(/cloud_sg=([^;]+)/)![1]!;
  expect(second.headers.get("set-cookie")).not.toContain(value);
});

test("a request belongs to the generation its cookie names", async () => {
  const app = new Hono().get("/", (c) => c.text(sessionGeneration(c) ?? "none"));
  expect(await (await app.request("/", { headers: { Cookie: "cloud_sg=g7" } })).text()).toBe("g7");
  expect(await (await app.request("/")).text()).toBe("none");
});

test("the session cookie changes only in the two helpers that start a new generation", () => {
  // Every sign-in, renewal, rotation, sign-out and account deletion goes through them, so none can skip the generation.
  const root = join(import.meta.dir, "../../../../..");
  const glob = new Bun.Glob("src/**/*.{ts,tsx}");
  const writers: string[] = [];
  const files = packageIds().flatMap((id) =>
    [...glob.scanSync({ cwd: join(root, packageDir(id)) })].map((file) => `${packageDir(id)}/${file}`),
  );
  for (const file of files) {
    if (/\.(test|integration\.test|test-fixture|browser-fixture)\.tsx?$/.test(file) || file.includes("node_modules")) continue;
    const source = readFileSync(join(root, file), "utf8");
    for (const match of source.matchAll(/(?:setCookie|deleteCookie)\([^)]*["']session_token["']/g)) writers.push(`${file}: ${match[0]}`);
  }
  expect(writers.map((writer) => writer.replace(/\s+/g, " "))).toEqual([
    'packages/cloud/src/services/session/index.ts: deleteCookie(c, "session_token"',
    'packages/cloud/src/services/session/index.ts: setCookie(c, "session_token"',
  ]);
  const session = readFileSync(join(import.meta.dir, "index.ts"), "utf8");
  for (const helper of ["const clearWebCookie = (c: Context): void => {", "const writeWebCookie = ("]) {
    const body = session.slice(session.indexOf(helper), session.indexOf("\n};", session.indexOf(helper)));
    expect(body).toContain("nextGeneration(c);");
  }
  // Reads every package source once; a cold file cache on a busy runner needs more than the default.
}, 30_000);
