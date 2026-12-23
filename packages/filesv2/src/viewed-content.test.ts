import { expect, spyOn, test } from "bun:test";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { testActor, testCall } from "../test/files-call";
import { contentApi } from "./api/content";
import { filesService } from "./service";
import { viewedContent, viewedType } from "./viewed-content";

const chunks = (...sizes: number[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of sizes) controller.enqueue(new Uint8Array(size));
      controller.close();
    },
  });

test("a name decides the type and the bound; markup and unknown files never get a type a browser runs", () => {
  expect(viewedType("Team/Notes.MD")).toEqual({ type: "text/markdown; charset=utf-8", limit: 2 * 1024 * 1024 });
  expect(viewedType("Costs.xlsx").limit).toBe(64 * 1024 * 1024);
  expect(viewedType("Report.pdf")).toEqual({ type: "application/pdf", limit: 50 * 1024 * 1024 });
  for (const name of ["page.html", "page.htm", "feed.xml", "app.js"]) expect(viewedType(name).type).toBe("text/plain; charset=utf-8");
  for (const name of ["drawing.svg", "page.xhtml", "archive.zip", "README", "constructor", "x.__proto__"])
    expect(viewedType(name).type).toBe("application/octet-stream");
});

test("the bound holds when the storage announces too much, too little or nothing", async () => {
  await expect(viewedContent(new Response(chunks(4), { headers: { "content-length": "9" } }), "text/plain", 8)).rejects.toMatchObject({
    code: "preview_too_large",
  });
  for (const headers of [{ "content-length": "8" }, undefined]) {
    const long = await viewedContent(new Response(chunks(6, 6), { headers }), "text/plain", 8);
    await expect(new Response(long.body).arrayBuffer()).rejects.toMatchObject({ code: "preview_too_large" });
  }
  await expect(viewedContent(new Response(null, { status: 404 }), "text/plain", 8)).rejects.toMatchObject({ code: "unavailable" });
});

test("closing the viewer stops the read of the storage", async () => {
  let stopped = false;
  const endless = new ReadableStream<Uint8Array>({
    pull: (controller) => controller.enqueue(new Uint8Array(1)),
    cancel: () => {
      stopped = true;
    },
  });
  const viewed = await viewedContent(new Response(endless), "text/plain", 1024 * 1024);
  await viewed.body.cancel();
  expect(stopped).toBe(true);
});

test("the answer is private, locked down and carries the version an editor saves against", async () => {
  const app = new Hono<AuthContext>()
    .use("*", async (c, next) => {
      c.set("actor", testActor);
      c.set("accessSubject", testCall(testActor).accessSubject);
      c.set("credentialKind", "session");
      await next();
    })
    .route("/", contentApi);
  const read = spyOn(filesService, "content").mockImplementation(async () => ({
    type: "text/markdown; charset=utf-8",
    length: "5",
    revision: '"r-1"',
    body: new Response("hello").body!,
  }));
  try {
    const response = await app.request("/bases/base/content", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "Team/Notes.md" }),
    });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/markdown; charset=utf-8",
      "content-length": "5",
      etag: '"r-1"',
      "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "cross-origin-resource-policy": "same-origin",
    });
    expect(read.mock.calls[0]?.[1]).toEqual({ baseId: "base", path: "Team/Notes.md", intent: "open" });
    expect(await response.text()).toBe("hello");
    // A preview says so, and the content is read as one.
    const preview = await app.request("/bases/base/content", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "Team/Notes.md", intent: "preview" }),
    });
    expect(preview.status).toBe(200);
    expect(read.mock.calls[1]?.[1]).toEqual({ baseId: "base", path: "Team/Notes.md", intent: "preview" });
  } finally {
    read.mockRestore();
  }
});
