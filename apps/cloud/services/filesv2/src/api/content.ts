import { type AuthContext, auth, middleware, requiresAuth, v } from "@k2b/cloud/server";
import { Hono } from "hono";
import { DownloadLeaseInputSchema } from "../contracts";
import { requestCall } from "../files-call";
import { filesService } from "../service";
import type { ViewedContent } from "../viewed-content";

/** Bytes for the viewer of a Files page; the answer itself is never a page, whatever the file holds. */
export function contentResponse(content: ViewedContent) {
  const headers = new Headers({
    "Content-Type": content.type,
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (content.length) headers.set("Content-Length", content.length);
  if (content.revision) headers.set("ETag", content.revision);
  return new Response(content.body, { headers });
}

export const contentApi = new Hono<AuthContext>().post(
  "/bases/:baseId/content",
  auth.readOnly,
  middleware.openapi({
    summary: "Read a file for its preview or editor",
    description:
      "The bytes of one text, table, PDF or workbook, checked like a download and bounded by what the viewer shows: 2 MiB of text, 50 MiB of a PDF, 64 MiB of an .xlsx workbook. Cloud serves them itself, so the page needs no access to the storage's own address. The ETag names the version an editor saves against. With the intent `preview` the person's recent entries stay as they are. Larger files and every other use take a download lease.",
    ...requiresAuth,
    responses: { 200: { description: "File bytes" }, 400: { description: "A folder, or larger than the viewer shows" } },
  }),
  v("json", DownloadLeaseInputSchema),
  async (c) =>
    contentResponse(
      await filesService.content(requestCall(c), { baseId: c.req.param("baseId") ?? "", ...c.req.valid("json") }, c.req.raw.signal),
    ),
);
