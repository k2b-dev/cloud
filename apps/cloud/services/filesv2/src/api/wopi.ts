import { type AuthContext, auth, middleware, REQUEST_IDLE_TIMEOUT_SECONDS, rateLimit, setRequestTimeout } from "@k2b/cloud/server";
import { FilegateError } from "@k2b/filegate";
import type { Context } from "hono";
import { Hono } from "hono";
import { EDITOR_DOCUMENT_LIMIT, FilesError, filesService } from "../service";
import { verifyEditorToken } from "../service/collabora";
import { type Place, PlaceLostError, receiveInto, transferRoom } from "../service/transfer-room";

/**
 * WOPI host for Collabora Online. Collabora authenticates with the editor token from the `access_token`
 * query parameter, never with a Cloud session, and reads or writes whole documents through these routes.
 */
const token = (c: Context<AuthContext>) => c.req.query("access_token") ?? "";
const wopiRoute = (summary: string) =>
  middleware.openapi({ summary: `${summary} (Collabora WOPI, editor token in access_token)`, security: [] });
/** 20 requests in 60 seconds for each address, for requests without a valid editor token. */
const strangers = rateLimit({ keyBy: "ip", limitPerSecond: 20, windowSecs: 60 });

const MiB = 1024 ** 2;
/**
 * What a save holds: the document as it arrives and as the store reads it, and up to four parts of 8 MiB on their way to
 * the object store.
 */
const saveMemory = (size: number) => 2 * size + Math.min(size, 32 * MiB);
/**
 * Memory for saves in this process, apart from the memory for uploads, so neither stops the other. The largest document
 * fits and leaves 128 MiB for others.
 */
const SAVE_ROOM_BYTES = saveMemory(EDITOR_DOCUMENT_LIMIT) + 128 * MiB;
const saves = transferRoom(SAVE_ROOM_BYTES);
/**
 * A save waits here for room instead of being refused at once. When a document is closed, the editor tries again half a
 * second after a refusal and gives up for good after five, so only the wait gives the text enough time: five tries then
 * last almost two minutes. The editor itself waits 30 seconds for an answer. The body is not read during the wait, so a
 * document larger than the buffers on the way stands still in the gateway, which has to leave its client alone meanwhile.
 */
const SAVE_WAIT_MS = 20_000;
/** The editor's server is near, so a document that arrives slower than 1 MiB per second does not keep its place. */
const saveDeadline = (size: number) => 60_000 + (size / MiB) * 1000;

export const wopiApi = new Hono<AuthContext>()
  // All requests come from the address of the editor's server, so a valid token must not share a budget by address: a
  // refused save loses typed text. The signature is checked without the database; the service still decides about the file.
  .use("*", (c, next) => (verifyEditorToken(token(c)) ? next() : strangers(c, next)))
  .use("*", auth.requireRole("*"))
  .onError((error, c) => {
    if (error instanceof FilesError) return c.json({ code: error.code }, error.status);
    if (error instanceof PlaceLostError) return c.json({ code: "operation_busy" }, 503);
    if (error instanceof FilegateError && error.status === 403) return c.json({ code: "forbidden" }, 403);
    if (error instanceof FilegateError && error.status === 404) return c.json({ code: "not_found" }, 404);
    return c.json({ code: "unavailable" }, 503);
  })
  .get("/files/:id", wopiRoute("Describe the file and the user's rights"), async (c) =>
    c.json(await filesService.editorFileInfo(token(c), c.req.param("id") ?? "", c.req.header("x-request-id")?.slice(0, 64) ?? null)),
  )
  .get("/files/:id/contents", wopiRoute("Read the current document bytes"), async (c) => {
    const upstream = await filesService.editorContent(
      token(c),
      c.req.param("id") ?? "",
      c.req.header("x-request-id")?.slice(0, 64) ?? null,
    );
    const headers = new Headers({ "content-type": "application/octet-stream", "cache-control": "no-store" });
    const length = upstream.headers.get("content-length");
    if (length) headers.set("content-length", length);
    return new Response(upstream.body, { headers });
  })
  .post("/files/:id/contents", wopiRoute("Store the document bytes Collabora saved"), async (c) => {
    const declared = c.req.header("content-length");
    if (!declared || !/^\d+$/.test(declared)) return c.json({ code: "length_required" }, 411);
    if (Number(declared) > EDITOR_DOCUMENT_LIMIT) return c.json({ code: "too_large" }, 413);
    const size = Number(declared);
    const held: { place: Place | null } = { place: null };
    // Neither the wait for room nor the wait for the store sends anything.
    setRequestTimeout(c, 60);
    try {
      const result = await filesService.editorSave(
        token(c),
        c.req.param("id") ?? "",
        {
          read: async () => {
            const place = await saves.wait(saveMemory(size), SAVE_WAIT_MS, c.req.raw.signal);
            // The editor tries again after 503. It would make the document read-only after 413, and ask about a conflict after 409.
            if (!place) throw new FilesError("operation_busy", 503);
            held.place = place;
            const bytes = await receiveInto(place, c.req.raw.body, size, saveDeadline(size));
            if (!bytes) throw new FilesError("invalid_input", 400);
            return new Blob([bytes]);
          },
          timestamp: c.req.header("x-cool-wopi-timestamp") ?? null,
        },
        c.req.header("x-request-id")?.slice(0, 64) ?? null,
      );
      // Collabora shows its own "document changed" dialog for this status and code.
      if ("conflict" in result) return c.json({ COOLStatusCode: 1010 }, 409);
      return c.json({ LastModifiedTime: result.modified });
    } finally {
      held.place?.leave();
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  });
export type WopiApiType = typeof wopiApi;
