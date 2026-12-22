import { env } from "@k2b/cloud/config";
import { type AuthContext, auth, getLocale, rateLimit, ratelimit } from "@k2b/cloud/server";
import { oauthScopeByOperation } from "@k2b/cloud/server/middleware/auth";
import type { MinimalLayoutProps } from "@k2b/cloud/ssr";
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createComponent } from "solid-js";
import { ssr } from "../config";
import { attachmentLinks, messages } from "../service";
import { resolveByteRange } from "../service/byte-range";
import PublicAttachmentPage, { type PublicAttachmentState } from "./PublicAttachmentPage";
import { publicAttachmentMessages } from "./public-attachment-messages";

const GRANT_COOKIE = "mail_attachment_grant";
const MAX_UNLOCK_BODY_BYTES = 4 * 1024;
const unlockAttemptLimiter = ratelimit({
  id: "public-attachment-unlock",
  limit: 10,
  windowSecs: 5 * 60,
  prefix: "mail:rate-limit",
});

const safeFilename = (value: string | null): string => {
  const normalized = [...(value?.normalize("NFC") || "attachment")].slice(0, 255).join("");
  return normalized || "attachment";
};

const contentDisposition = (filename: string | null): string => {
  const normalized = safeFilename(filename);
  const fallback = normalized.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(normalized).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

const download = async (c: { req: Context<AuthContext>["req"] }, token: string, grantToken: string) => {
  const inspected = await attachmentLinks.inspectPublicAttachmentDownload({ publicToken: token, grantToken });
  if (!inspected.ok) return null;
  const range = resolveByteRange(c.req.header("range"), inspected.data.total);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${inspected.data.total}`, "Cache-Control": "private, no-store" },
    });
  }
  const claimed = await attachmentLinks.claimPublicAttachmentDownload({
    publicToken: token,
    grantToken,
    ip: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("cf-connecting-ip") || null,
    userAgent: c.req.header("user-agent") ?? null,
  });
  if (!claimed.ok || claimed.data.blobId !== inspected.data.blobId) return null;
  const selected = range ?? { start: 0, endExclusive: claimed.data.total };
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Length": String(selected.endExclusive - selected.start),
    "Content-Type": "application/octet-stream",
    "Content-Disposition": contentDisposition(claimed.data.filename),
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  if (range) headers.set("Content-Range", `bytes ${selected.start}-${selected.endExclusive - 1}/${claimed.data.total}`);
  return new Response(
    messages.createAttachmentStream({
      blobId: claimed.data.blobId,
      chunkSize: claimed.data.chunkSize,
      chunkCount: claimed.data.chunkCount,
      object: claimed.data.object,
      total: claimed.data.total,
      signal: c.req.raw.signal,
      start: selected.start,
      endExclusive: selected.endExclusive,
      assertCurrentAccess: (last) => attachmentLinks.assertPublicAttachmentDownloadAccess(claimed.data.linkId, grantToken, last),
    }),
    { status: range ? 206 : 200, headers },
  );
};

const readUnlockPassword = async (request: Request): Promise<string | null> => {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_UNLOCK_BODY_BYTES) {
        await reader.cancel("body-too-large");
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const password = new URLSearchParams(new TextDecoder().decode(bytes)).get("password") ?? "";
  return password && new TextEncoder().encode(password).byteLength <= 256 ? password : null;
};

/** A visitor state as a page: its title, private and uncached, never bare text. */
const visitorPage = (c: MinimalLayoutProps["c"] & Pick<Context<AuthContext>, "header">, locale: string, state: PublicAttachmentState) => {
  const t = publicAttachmentMessages.resolve([locale]).t;
  c.header("Cache-Control", "private, no-store");
  c.get("page").title = state.kind === "gone" ? t.goneTitle : state.kind === "limited" ? t.limitedTitle : t.title;
  return () => createComponent(PublicAttachmentPage, { c, locale, state });
};

const attachmentDownloadPage = ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const token = c.req.param("token") ?? "";
  const grant = getCookie(c, GRANT_COOKIE) ?? null;
  if (grant) {
    // Right after the password: the unlocked attachment as a page that starts its download by itself (the browser
    // follows `Refresh` to the download and stays on the page), with the download as its one action.
    if (c.req.query("ready") !== undefined) {
      const inspected = await attachmentLinks.inspectPublicAttachmentDownload({ publicToken: token, grantToken: grant });
      if (inspected.ok) {
        const path = attachmentLinks.publicAttachmentLinkPath(token);
        c.header("Refresh", `1; url=${path}`);
        return visitorPage(c, locale, {
          kind: "ready",
          filename: inspected.data.filename,
          byteLength: inspected.data.total,
          downloadHref: path,
        });
      }
    } else {
      const response = await download(c, token, grant);
      if (response) return response;
    }
  }
  const presentation = await attachmentLinks.getPublicAttachmentLinkPresentation(token);
  if (!presentation.ok) {
    c.status(404);
    return visitorPage(c, locale, { kind: "gone" });
  }
  if (!presentation.data.passwordProtected) {
    const range = resolveByteRange(c.req.header("range"), presentation.data.byteLength);
    if (range === "unsatisfiable") {
      return c.body(null, 416, {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${presentation.data.byteLength}`,
        "Cache-Control": "private, no-store",
      });
    }
    const unlocked = await attachmentLinks.unlockPublicAttachmentLink(token);
    if (!unlocked.ok) {
      c.status(404);
      return visitorPage(c, locale, { kind: "gone" });
    }
    const path = attachmentLinks.publicAttachmentLinkPath(token);
    setCookie(c, GRANT_COOKIE, unlocked.data.grantToken, {
      path,
      httpOnly: true,
      secure: !env.IS_DEVELOPMENT,
      sameSite: "Strict",
      maxAge: Math.max(1, Math.floor((Date.parse(unlocked.data.expiresAt) - Date.now()) / 1000)),
    });
    const response = await download(c, token, unlocked.data.grantToken);
    if (response) return c.newResponse(response.body, response);
    c.status(404);
    return visitorPage(c, locale, { kind: "gone" });
  }

  return visitorPage(c, locale, { kind: "unlock" });
});

const attachmentUnlockPage = ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const t = publicAttachmentMessages.resolve([locale]).t;
  const token = c.req.param("token") ?? "";
  const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const attempt = await unlockAttemptLimiter.check(
    `link:${attachmentLinks.hashAttachmentLinkToken(token)}:client:${attachmentLinks.hashAttachmentLinkToken(clientIp)}`,
  );
  if (attempt.limited) {
    c.header("Retry-After", String(Math.max(1, Math.ceil(attempt.resetIn / 1000))));
    c.status(429);
    return visitorPage(c, locale, { kind: "limited" });
  }
  const presentation = await attachmentLinks.getPublicAttachmentLinkPresentation(token);
  if (!presentation.ok || !presentation.data.passwordProtected) {
    c.status(404);
    return visitorPage(c, locale, { kind: "gone" });
  }
  const password = await readUnlockPassword(c.req.raw);
  const unlocked = password ? await attachmentLinks.unlockPublicAttachmentLink(token, password) : null;
  if (!unlocked?.ok) {
    c.status(404);
    return visitorPage(c, locale, { kind: "unlock", error: t.invalidPassword });
  }
  const path = attachmentLinks.publicAttachmentLinkPath(token);
  setCookie(c, GRANT_COOKIE, unlocked.data.grantToken, {
    path,
    httpOnly: true,
    secure: !env.IS_DEVELOPMENT,
    sameSite: "Strict",
    maxAge: Math.max(1, Math.floor((Date.parse(unlocked.data.expiresAt) - Date.now()) / 1000)),
  });
  // the unlocked attachment as a page first; a reload of it never sends the password again
  return c.redirect(`${path}?ready`, 303);
});

export const publicAttachmentRoutes = new Hono<AuthContext>()
  .use("*", rateLimit({ keyBy: "ip", limitPerSecond: 20 }))
  .get("/attachments/:token", auth.requireRole("*"), ...attachmentDownloadPage)
  .post(
    "/attachments/:token",
    oauthScopeByOperation,
    rateLimit({ keyBy: "ip", limitPerSecond: 1, windowSecs: 5 }),
    auth.requireRole("*"),
    ...attachmentUnlockPage,
  );
