import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { Context } from "hono";

const publicRoot = resolve(process.cwd(), "public");
const versions = new Map<string, { size: number; mtimeMs: number; version: string }>();

/** Core's shared stylesheets below `/public/`, versioned by Core's release: served, precached and linked alike. */
const SHARED_STYLESHEETS = ["fonts.css", "tabler-icons.css", "global.css", "v2.css"] as const;
export const isSharedStylesheet = (file: string): boolean => (SHARED_STYLESHEETS as readonly string[]).includes(file);

/** The complete icon font keeps its address in every version, for pages and styles from before an update. */
const COMPLETE_ICON_FONTS = ["/public/fonts/tabler-icons-complete.woff2", "/public/tabler-icons.woff2"] as const;

/**
 * Version of Core's shared stylesheets: the release, which names one build. `local` and `development` are the
 * defaults of unnamed builds and name many, so those sheets get no version and are revalidated instead.
 */
export function sharedStylesheetVersion(release: string | undefined): string | undefined {
  return !release || release === "local" || release === "development" ? undefined : release;
}

/**
 * Content version of a file below `public/`: hashed on first use and re-hashed only when the file's size or
 * modification time changes; a missing or unreadable file has no version.
 */
export function publicFileVersion(pathname: string): string | undefined {
  const path = resolvePublicAsset(pathname);
  if (!path) return undefined;
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return undefined;
    const cached = versions.get(path);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.version;
    const version = createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);
    versions.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, version });
    return version;
  } catch {
    return undefined;
  }
}

/** Append a URL-encoded version only when the asset has one. */
export function versionedPublicHref(pathname: string, version: string | undefined): string {
  return version === undefined ? pathname : `${pathname}?v=${encodeURIComponent(version)}`;
}

function decodePathname(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function resolvePublicAsset(pathname: string): string | null {
  const decoded = decodePathname(pathname);
  if (!decoded?.startsWith("/public/")) return null;

  const path = resolve(process.cwd(), decoded.slice(1));
  if (path !== publicRoot && !path.startsWith(`${publicRoot}${sep}`)) return null;
  return path;
}

function acceptsEncoding(header: string | null, encoding: "br" | "gzip"): boolean {
  if (!header) return false;

  return header.split(",").some((part) => {
    const [name, ...params] = part.trim().split(";");
    if (name?.trim().toLowerCase() !== encoding) return false;
    return !params.some((param) => {
      const [key, value] = param.trim().split("=");
      return key?.toLowerCase() === "q" && Number(value) === 0;
    });
  });
}

/** `If-None-Match` names the current file: a list of tags, possibly weak, or `*`. */
function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const tag = part.trim();
    return tag === "*" || tag === etag || tag === `W/${etag}`;
  });
}

async function encodedFile(path: string, encoding: "br" | "gzip"): Promise<Bun.BunFile | null> {
  const suffix = encoding === "br" ? ".br" : ".gz";
  const file = Bun.file(`${path}${suffix}`);
  return (await file.exists()) ? file : null;
}

const compress = promisify(gzip);
export function servePublicAsset(isDevelopment: boolean, sharedVersion?: string, appId?: string) {
  // The dev compiler writes plain CSS. Share one compression per file revision across
  // concurrent requests. Cache at most the four shared sheets and this app's own sheet.
  const sheets = new Map<string, { etag: string; body: Promise<Blob> }>();
  return async (c: Context) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("Allow", "GET, HEAD");
      return c.text("Method Not Allowed", 405);
    }

    const url = new URL(c.req.url);
    const path = resolvePublicAsset(url.pathname);
    if (!path) return c.notFound();

    const sourceFile = Bun.file(path);
    if (!(await sourceFile.exists())) return c.notFound();

    const relative = path.slice(publicRoot.length + 1);
    const devSheet = isDevelopment && (isSharedStylesheet(relative) || (appId !== undefined && relative === `${appId}/app.css`));
    const acceptEncoding = c.req.header("Accept-Encoding") ?? null;
    let selected = sourceFile;
    let selectedEncoding: "br" | "gzip" | null = null;

    if (!devSheet && acceptsEncoding(acceptEncoding, "br")) {
      const br = await encodedFile(path, "br");
      if (br) {
        selected = br;
        selectedEncoding = "br";
      }
    }

    if (!selectedEncoding && acceptsEncoding(acceptEncoding, "gzip")) {
      if (devSheet) selectedEncoding = "gzip";
      else {
        const gz = await encodedFile(path, "gzip");
        if (gz) {
          selected = gz;
          selectedEncoding = "gzip";
        }
      }
    }

    // Development rebuilds files in place under the same address, so the browser asks again on every use; an
    // unchanged file then costs one round trip instead of its whole size on every page.
    const etag = `"${selectedEncoding ?? "identity"}-${selected.size.toString(36)}-${selected.lastModified.toString(36)}"`;
    // The page head links these files with the version this process names for them. Any other version may name
    // other content (a rolling deploy, an app started before a Core redeploy), so it is revalidated, never kept.
    let cacheControl = isDevelopment ? "no-cache" : "public, max-age=31536000, immutable";
    if (!isDevelopment) {
      const pathname = decodePathname(url.pathname)!;
      const shared = pathname.startsWith("/public/") && isSharedStylesheet(pathname.slice("/public/".length));
      const own = /^\/public\/[^/]+\/(app\.css|favicon\.svg)$/.test(pathname);
      if ((COMPLETE_ICON_FONTS as readonly string[]).includes(pathname)) cacheControl = "no-cache";
      else if (shared || own) {
        const expected = shared ? sharedVersion : publicFileVersion(url.pathname);
        if (expected === undefined || url.searchParams.get("v") !== expected) cacheControl = "no-cache";
      }
    }
    const headers = new Headers({
      "Cache-Control": cacheControl,
      ETag: etag,
      Vary: "Accept-Encoding",
    });
    // The shared typeface's faces and the kit of Code pages are public: a sandboxed document of a page (Mail's message
    // frame, a Code page's frame, origin "null") loads them too, and fonts and module scripts always load with CORS.
    const publicPath = decodePathname(url.pathname);
    if (publicPath?.startsWith("/public/fonts/") || publicPath?.startsWith("/public/code-kit/"))
      headers.set("Access-Control-Allow-Origin", "*");

    if (matchesEtag(c.req.header("If-None-Match") ?? null, etag)) return new Response(null, { status: 304, headers });

    let body: Blob = selected;
    if (devSheet && selectedEncoding === "gzip") {
      let entry = sheets.get(path);
      if (entry?.etag !== etag) {
        const compressed = sourceFile
          .bytes()
          .then((bytes) => compress(bytes))
          .then((bytes) => new Blob([bytes]));
        entry = { etag, body: compressed };
        sheets.set(path, entry);
      }
      try {
        body = await entry.body;
      } catch (error) {
        if (sheets.get(path) === entry) sheets.delete(path);
        throw error;
      }
    }
    headers.set("Content-Length", String(body.size));
    headers.set("Content-Type", sourceFile.type || "application/octet-stream");
    if (selectedEncoding) headers.set("Content-Encoding", selectedEncoding);

    return new Response(c.req.method === "HEAD" ? null : body, { headers });
  };
}
