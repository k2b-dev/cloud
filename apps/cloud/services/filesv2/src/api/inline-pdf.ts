import { type AuthContext, contentDisposition, middleware, requiresAuth, v } from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";
import { DownloadInputSchema } from "../contracts";
import { requestCall } from "../files-call";
import { filesService } from "../service";

/** The browser's viewer shows the PDF; nothing from the response may load, submit, or be framed. */
const POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The browser's own PDF viewer shows the stream inline under the file name; nothing else may use it. */
export function inlinePdfResponse(pdf: { name: string; length: string | null; body: ReadableStream<Uint8Array> }) {
  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": contentDisposition(pdf.name, "inline"),
    "Content-Security-Policy": POLICY,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (pdf.length) headers.set("Content-Length", pdf.length);
  return new Response(pdf.body, { headers });
}

/**
 * A stored PDF for API clients, with JSON errors. Browsers open the same file at the Files page address
 * (`/app/filesv2/pdf/...`), which signs an expired session in again and shows localized error pages.
 */
export const inlinePdfApi = new Hono<AuthContext>().get(
  "/bases/:baseId/pdf/:path{.+}",
  middleware.openapi({ summary: "Open a stored PDF in the browser's PDF viewer", ...requiresAuth }),
  v("param", z.object({ baseId: z.string().min(1), path: DownloadInputSchema.shape.path })),
  async (c) => inlinePdfResponse(await filesService.inlinePdf(requestCall(c), c.req.valid("param"), c.req.raw.signal)),
);
