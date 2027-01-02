import {
  CODE_REQUEST_LIMITS,
  CodeRouteRequestSchema,
  codeFrameDocument,
  codeOwnPath,
  codePageTitle,
  matchCodeRoute,
} from "@k2b/cloud/code";
import type { CodeCheckedVersionManifest } from "@k2b/cloud/contracts";
import {
  auth,
  contentDisposition,
  getEffectiveGroups,
  getLocale,
  getTimeZone,
  middleware,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  setRequestTimeout,
} from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import { publicCloudOrigin, readThemeFromCookieHeader } from "@k2b/cloud/shared";
import { i18n } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { ssr } from "../config";
import { codePageVisitor } from "./access";
import { awaitCodeFileSettlement, type CodeFileTransfer, codeFileBody } from "./file-channel";
import { codeDownloadBinding, offerCodeDownload, takeCodeDownload } from "./file-download";
import { codeFrameKit } from "./frame-kit";
import { admitCodePage, isCodePageNavigation } from "./page-admission";
import { codePageLabel } from "./page-provenance";
import type { CodePageProvenanceSeed } from "./page-provenance-contracts";
import { CodeRouteReadsUnavailable, checkCodeRouteReads } from "./page-reads";
import { type CodePageHostingContext, codePageHandlers, embeddedCodePage } from "./render-page";
import { waitCodeRequest } from "./request-deadline";
import {
  CodeRequestError,
  type CodeRouteAnswer,
  codeRequestVersion,
  finishCodeRequest,
  parseCodeRouteReads,
  readCodeRequestReads,
  requestCodeRoute,
} from "./requests";
import { checkCodeCsrf, codeCsrf, codePageVersionValue } from "./route-security";

/** The route a request opens: the first route entrypoint that matches its method and path. */
export const selectCodePageRoute = (manifest: CodeCheckedVersionManifest, method: string, path: string) =>
  manifest.entrypoints.find((entry) => entry.kind === "route" && entry.route && matchCodeRoute(entry.route, method, path));

/** Stream into the budget, including chunked bodies; Content-Length alone is never sufficient. */
export async function readCodeRequestBody(request: Request, maxBytes: number, signal: AbortSignal): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) {
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        } catch {
          throw new CodeRequestError("code_request_encoding", 400);
        }
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new CodeRequestError("code_request_size_limit", 413);
      chunks.push(chunk.value);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
/** A file's media type as Code named it, or a plain byte stream when it is no media type at all. */
const codeFileType = (type: string) =>
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;\s*charset=[a-z0-9_-]+)?$/i.test(type) ? type : "application/octet-stream";
const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const unavailableMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "This page is not available right now",
      gone: "It may be paused, the link may be out of date, or the page is not shared with you.",
      later: "Try again in a moment.",
      retry: "Try again",
      noAccessTitle: "No access",
      noAccess: "This page shows data you may not read. Ask the person who owns the page, or who manages the data, for access.",
    },
    de: {
      title: "Diese Seite ist gerade nicht erreichbar",
      gone: "Vielleicht ist sie pausiert, der Link stimmt nicht mehr, oder sie ist nicht für dich freigegeben.",
      later: "Versuche es in einem Moment noch einmal.",
      retry: "Erneut versuchen",
      noAccessTitle: "Kein Zugriff",
      noAccess:
        "Diese Seite zeigt Daten, die du nicht lesen darfst. Bitte die Person, der die Seite gehört oder die die Daten verwaltet, um Zugriff.",
    },
  },
});

/**
 * What a person who opened a Code page sees instead of the stable code a script gets: the Cloud's error page. Missing,
 * paused and inaccessible Code look the same; a busy or slow Code offers to try again.
 */
const unavailablePage = (c: Context, status: number) => {
  const { t } = unavailableMessages.resolve([getLocale(c)]);
  const url = new URL(c.req.url);
  if (status === 409 || status === 429 || status >= 500)
    return ssr.error(c, status === 429 ? 429 : status === 504 ? 504 : 503, {
      layout: embeddedCodePage(c) ? "minimal" : undefined,
      title: t.title,
      description: t.later,
      action: { label: t.retry, href: url.pathname + url.search, icon: "refresh" },
    });
  return ssr.error(c, 404, { title: t.title, description: t.gone, layout: embeddedCodePage(c) ? "minimal" : undefined });
};

/** G1: the route read data this visitor may not read. The shared no-access page, without naming the data. */
const noAccessPage = (c: Context) => {
  const { t } = unavailableMessages.resolve([getLocale(c)]);
  return ssr.error(c, 403, { title: t.noAccessTitle, description: t.noAccess, layout: embeddedCodePage(c) ? "minimal" : undefined });
};

/** The public Cloud origin (`app.url`), which names the kit's files. */
const cloudOrigin = async () => publicCloudOrigin(await coreSettings.get<string>("app.url"));

export function createCodeHostingRoutes(
  deps: {
    version: typeof codeRequestVersion;
    request: typeof requestCodeRoute;
    /** Tests replace the read check (G1); production always uses `checkCodeRouteReads`. */
    checkReads?: typeof checkCodeRouteReads;
    /** The kit files for the frame; production reads this build's (`codeFrameKit`). */
    kit?: typeof codeFrameKit;
    /** The public Cloud origin (`app.url`); tests name one. */
    origin?: () => Promise<string>;
  } = { version: codeRequestVersion, request: requestCodeRoute },
) {
  const router = new Hono<CodePageHostingContext>();
  const downloadBinding = (c: Context<CodePageHostingContext>) =>
    codeDownloadBinding(c.get("sessionToken"), c.get("actor") ? auth.getCaller(c).person?.id : undefined);
  const fileResponse = (c: Context, answer: CodeRouteAnswer, route: { public: boolean; audience?: "owner-data" }) => {
    if (answer.kind !== "file") throw new CodeRequestError("code_invalid_file", 503);
    const file = answer.file;
    let calls = file?.calls ?? 0;
    const signal = file
      ? AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(Math.max(1, file.deadlineAt - Date.now()))])
      : c.req.raw.signal;
    if (file) setRequestTimeout(c, 0);
    const body = file
      ? codeFileBody({
          file,
          signal,
          authorize: async (next) => {
            if (next === calls) return;
            const checked = await (deps.checkReads ?? checkCodeRouteReads)({
              reads: await readCodeRequestReads(file.runId),
              route,
              visitor: route.public ? null : auth.getAuthority(c),
              locale: getLocale(c),
              signal,
            });
            if (checked !== "deliver") throw new CodeRequestError("code_page_access_denied", 503);
            calls = next;
          },
          settled: () => awaitCodeFileSettlement(file.runId, AbortSignal.any([signal, AbortSignal.timeout(file.idleMs)])),
          finish: async (status, code) => {
            try {
              await finishCodeRequest(file.runId, status, code);
            } finally {
              setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
            }
          },
        })
      : Buffer.from(answer.body, "base64");
    if (c.req.method === "HEAD" && body instanceof ReadableStream) void body.cancel();
    return c.newResponse(c.req.method === "HEAD" ? null : body, 200, {
      ...(file ? { "X-Code-File-Deadline": String(file.deadlineAt) } : {}),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": codeFileType(answer.type),
      "Content-Disposition": contentDisposition(answer.name, "attachment"),
      "Content-Security-Policy": "sandbox; default-src 'none'",
    });
  };
  // A page's relative addresses resolve against its URL, as on any website: `./orders` below `/code/<id>/` stays in
  // this Code, below `/code/<id>` it would not.
  router.on(["GET", "HEAD"], "/code/:codeId", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`${url.pathname}/${url.search}`, 308);
  });
  router.use("/code/:codeId/*", middleware.noTransform(), auth.requireRole("*"));
  router.get("/code/:codeId/~download/:ticket", async (c) => {
    const ticket = await takeCodeDownload(c.req.param("ticket"), c.req.param("codeId"), downloadBinding(c));
    if (!ticket || ticket.head.kind !== "file") return c.json({ code: "code_download_expired" }, 404);
    try {
      const reads = parseCodeRouteReads(ticket.reads);
      const checked = await (deps.checkReads ?? checkCodeRouteReads)({
        reads,
        route: ticket.route,
        visitor: ticket.route.public ? null : auth.getAuthority(c),
        locale: getLocale(c),
        signal: c.req.raw.signal,
      });
      if (checked !== "deliver") throw new CodeRequestError("code_page_access_denied", 503);
      return fileResponse(c, { ...ticket.head, reads, file: ticket.file }, ticket.route);
    } catch {
      if (ticket.file) await finishCodeRequest(ticket.file.runId, "failed");
      return c.json({ code: "code_file_transfer_failed" }, 503);
    }
  });
  router.all(
    "/code/:codeId/*",
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Vary", "X-Code-Page, Sec-Fetch-Dest");
      const codeId = c.req.param("codeId");
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(CODE_REQUEST_LIMITS.timeoutMs)]);
      let pendingFile: CodeFileTransfer | undefined;
      try {
        if (!["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"].includes(c.req.method))
          return c.json({ code: "code_request_method" }, 405);
        if (Buffer.byteLength(c.req.url) > CODE_REQUEST_LIMITS.urlBytes)
          return isCodePageNavigation(c) ? await unavailablePage(c, 413) : c.json({ code: "code_request_size_limit" }, 413);
        // Hono decodes codeId; remove its raw URL segment without relying on the decoded length.
        const path = new URL(c.req.url).pathname.replace(/^\/code\/[^/]+/, "") || "/";
        const admission = await admitCodePage(c, {
          codeId,
          path,
          signal,
          version: deps.version,
          select: (manifest) => selectCodePageRoute(manifest, c.req.method, path),
          limits: { member: "code-visitor-requests", public: "code-public-requests" },
        });
        // A visitor's way to sign-in stays a redirect; refusals become the page.
        if (admission instanceof Response)
          return isCodePageNavigation(c) && admission.status >= 400 ? await unavailablePage(c, admission.status) : admission;
        const { version, selected, isPublic } = admission;
        // Normalize parameter spellings before dispatch, including to immutable versions with older SDKs.
        // Re-encode per segment so parameter data cannot become URL separators, a query or a fragment.
        const requestPath = path
          .split("/")
          .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
          .join("/");
        // Where this route's pages stand. A public route stands in the visitor frame for every viewer: the page knows
        // no viewer there either. Every frame answer names it, so the host opens a page of another frame as a whole page.
        const frame = selected.route.layout === "plain" ? "plain" : selected.route.public ? "reception" : "workspace";
        const actor = c.get("actor");
        const subject = c.get("accessSubject");
        const contentType = c.req.header("Content-Type")?.split(";", 1)[0]?.trim() ?? "text/plain";
        const binary = contentType === "application/octet-stream";
        if (binary && (isPublic || !admission.member || !selected.route.scripts || c.req.method !== "POST" || !c.req.raw.body))
          return c.json({ code: "code_request_content_type" }, 415);
        if (!binary && !["text/plain", "application/json", "application/x-www-form-urlencoded"].includes(contentType))
          return c.json({ code: "code_request_content_type" }, 415);
        let body = binary
          ? ""
          : await readCodeRequestBody(c.req.raw, isPublic ? CODE_REQUEST_LIMITS.publicBodyBytes : CODE_REQUEST_LIMITS.bodyBytes, signal);
        // Public Code has no visitor authority: never bind it to a browser session or an anonymous cookie.
        const binding = !isPublic && c.get("credentialKind") === "session" ? c.get("sessionToken") : undefined;
        const mutating = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
        let received = c.req.header("X-Code-CSRF");
        if (contentType === "application/x-www-form-urlencoded") {
          const form = new URLSearchParams(body);
          received ??= form.get("_csrf") ?? undefined;
          form.delete("_csrf");
          body = form.toString();
        }
        if (Buffer.byteLength(body) > (isPublic ? CODE_REQUEST_LIMITS.publicBodyBytes : CODE_REQUEST_LIMITS.bodyBytes))
          return c.json({ code: "code_request_size_limit" }, 413);
        if (!isPublic && mutating && !checkCodeCsrf(binding, codeId, received)) return c.json({ code: "code_csrf_required" }, 403);
        const size = Number(c.req.header("X-Code-Upload-Bytes") ?? c.req.header("Content-Length"));
        if (
          binary &&
          (!Number.isSafeInteger(size) ||
            size <= 0 ||
            size > CODE_REQUEST_LIMITS.uploadBytes ||
            (c.req.header("Content-Length") !== undefined && Number(c.req.header("Content-Length")) !== size))
        )
          return c.json({ code: "code_request_size_limit" }, 413);
        const csrf = binding ? codeCsrf(binding, codeId) : null;
        if (csrf !== null) c.header("X-Code-CSRF", csrf);
        const effectiveGroups =
          !isPublic && subject?.type === "user" ? await waitCodeRequest(getEffectiveGroups({ userId: subject.userId }), signal) : [];
        const visitor = isPublic ? null : codePageVisitor({ actor, accessSubject: subject, credentialKind: c.get("credentialKind") });
        const user = visitor
          ? {
              id: visitor.id,
              username: visitor.uid,
              groupIds: effectiveGroups.map((group) => group.id),
              groupNames: effectiveGroups.map((group) => group.name),
              kind: visitor.profile,
              name: visitor.displayName,
            }
          : null;
        const response = await waitCodeRequest(
          deps.request({
            codeId,
            versionId: version.versionId,
            entrypoint: selected.entrypoint,
            signal: c.req.raw.signal,
            headerSignal: signal,
            uploadBody: binary ? c.req.raw.body : null,
            request: CodeRouteRequestSchema.parse({
              codeId,
              method: c.req.method,
              path: requestPath,
              query: new URL(c.req.url).search,
              contentType,
              ...(binary ? { upload: { uploadId: crypto.randomUUID(), size } } : {}),
              body,
              params: matchCodeRoute(selected.route, c.req.method, path)!,
              user,
              locale: getLocale(c),
              timeZone: getTimeZone(c),
            }),
          }),
          signal,
        );
        pendingFile = response.file;
        // G1: nothing the route answered leaves before the visitor's own right to read each resource it read is checked.
        const reads = await waitCodeRequest(
          (deps.checkReads ?? checkCodeRouteReads)({
            reads: response.reads,
            route: selected.route,
            visitor: isPublic ? null : auth.getAuthority(c),
            locale: getLocale(c),
            signal,
          }),
          signal,
        ).catch((error: unknown) => {
          if (error instanceof CodeRouteReadsUnavailable) throw new CodeRequestError("code_page_access_unavailable", 503);
          throw error;
        });
        if (reads === "forbidden") {
          if (response.file) await finishCodeRequest(response.file.runId, "failed");
          return isCodePageNavigation(c) ? await noAccessPage(c) : c.json({ code: "code_page_access_denied" }, 403);
        }
        const marker = c.req.header("X-Code-Page");
        // A file is always a download, never a document of the Cloud origin, whoever asks for it.
        if (response.kind === "file") {
          if (marker === "frame") {
            const url = await offerCodeDownload(
              {
                codeId,
                binding: downloadBinding(c),
                head: { kind: "file", status: 200, name: response.name, type: response.type, body: response.body },
                file: response.file,
                reads: response.reads,
                route: { public: selected.route.public, audience: selected.route.audience },
              },
              CODE_REQUEST_LIMITS.timeoutMs,
            );
            return c.body(null, 204, { "X-Code-Download": url });
          }
          return fileResponse(c, response, selected.route);
        }
        // A page's own fetch reads a page's HTML as text, never as a document of the Cloud origin.
        if (response.kind === "html" && marker === "raw")
          return c.newResponse(
            c.req.method === "HEAD" ? null : response.body,
            new Response(null, {
              status: response.status,
              headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "X-Code-Answer": "html",
              },
            }),
          );
        // A link or a form answered with data: the frame shows it as text, as a browser would.
        if ((response.kind === "json" || response.kind === "text") && marker === "frame")
          return c.newResponse(
            c.req.method === "HEAD" || [204, 205, 304].includes(response.status)
              ? null
              : JSON.stringify({
                  document: codeFrameDocument({
                    body: `<pre style="white-space:pre-wrap;margin:16px">${escapeText(response.body)}</pre>`,
                    locale: getLocale(c),
                    theme: readThemeFromCookieHeader(c.req.header("Cookie")),
                  }),
                  title: c.get("settings")?.app?.name || "Cloud",
                  scripts: false,
                  csrf,
                  frame,
                }),
            new Response(null, {
              status: response.status,
              headers: { "Content-Type": "application/json", "X-Code-Page": "frame" },
            }),
          );
        if (response.kind === "html") {
          const cloudName = c.get("settings")?.app?.name || "Cloud";
          const theme = readThemeFromCookieHeader(c.req.header("Cookie"));
          // The public origin names the kit's files and the only places this page may load frames.
          const origin = await waitCodeRequest((deps.origin ?? cloudOrigin)(), signal);
          const kit = await waitCodeRequest((deps.kit ?? codeFrameKit)(origin), signal);
          // Only a route whose version holds the approved script grant runs the page's own scripts.
          const scripts = selected.route.scripts === true;
          const document = codeFrameDocument({ body: response.body, locale: getLocale(c), theme, kit, scripts });
          const title = codePageTitle(response.body) ?? cloudName;
          // The host page asks for the next page of its frame alone (a form answer, a reload, an own link). Code
          // responses cannot set headers, so this marker tells the host that Cloud built the frame's document.
          if (c.req.header("X-Code-Page") === "frame")
            return c.newResponse(
              JSON.stringify({ document, title, scripts, csrf, frame }),
              new Response(null, {
                status: response.status,
                headers: { "Content-Type": "application/json", "X-Code-Page": "frame" },
              }),
            );
          // The label beside the frame, reduced to this viewer; the card asks for the rest when it opens.
          const provenance: CodePageProvenanceSeed = {
            label: await waitCodeRequest(
              codePageLabel(version.owner, { actor, accessSubject: subject, credentialKind: c.get("credentialKind") }, getLocale(c)),
              signal,
            ),
            version: codePageVersionValue(codeId, version.versionId),
            path,
            cloudName,
          };
          c.set("hostedCodePage", { document, title, scripts, codeId, csrf, provenance, frame });
          await waitCodeRequest(next(), signal);
          if (c.res.status === 200)
            c.res = c.newResponse(c.res.body, new Response(null, { status: response.status, headers: c.res.headers }));
          if (c.req.method === "HEAD") c.res = c.newResponse(null, c.res);
          return c.res;
        }
        if (response.kind === "redirect") return c.redirect(codeOwnPath(codeId, response.location), response.status);
        return c.newResponse(
          ["HEAD"].includes(c.req.method) || [204, 205, 304].includes(response.status) ? null : response.body,
          new Response(null, {
            status: response.status,
            headers: new Headers({
              "Content-Type": response.kind === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
            }),
          }),
        );
      } catch (error) {
        if (pendingFile) await finishCodeRequest(pendingFile.runId, c.req.raw.signal.aborted ? "cancelled" : "failed");
        const failure = signal.aborted
          ? { code: "code_request_timeout", status: 504 as const }
          : error instanceof CodeRequestError
            ? { code: error.code, status: error.status }
            : { code: "code_request_failed", status: 503 as const };
        // A person who opened the page reads a Cloud page with a way out, never the code.
        if (isCodePageNavigation(c)) return await unavailablePage(c, failure.status);
        return c.json({ code: failure.code }, failure.status);
      }
    },
    ...codePageHandlers,
  );
  return router;
}
