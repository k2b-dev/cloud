import { z } from "zod";
import type { UserProfile } from "./shared";

/** Literal, segment-based route grammar shared by checker, Core and SDK. Declaration order wins. */
export const CodeRouteSchema = z
  .object({
    method: z.enum(["GET", "POST", "PUT", "DELETE", "ALL"]).describe("HTTP method, or ALL for every method."),
    path: z
      .string()
      .min(1)
      .max(200)
      // Literal segments may hold dots, for files such as `/export.csv` or `/vendor/chart.js`, but never be `.` or `..`.
      .regex(
        /^\/(?:(?!\.\.?(?:\/|$))[A-Za-z0-9._-]+|:[A-Za-z][A-Za-z0-9_]*)(?:\/(?:(?!\.\.?(?:\/|$))[A-Za-z0-9._-]+|:[A-Za-z][A-Za-z0-9_]*))*\/?$|^\/$/,
      )
      .refine((path) => {
        const names = path.split("/").filter((s) => s.startsWith(":"));
        return new Set(names).size === names.length;
      })
      .describe("Code-relative path with optional named segments."),
    public: z.boolean().describe("Whether the route accepts anonymous visitors without a user."),
    page: z
      .boolean()
      .optional()
      .describe(
        "The checker found a reachable ctx.page call, or proved this handler returns data. Absent when unknown or on older versions.",
      ),
    // Kept short, as `audience`: Core's capability manifest repeats this schema.
    download: z.literal(true).optional().describe("Answers with c.file() or an error status; absent on older versions."),
    layout: z.literal("plain").optional().describe("Pages of this route render without the Cloud layout; omitted, they render inside it."),
    // Kept short: Core's capability manifest repeats this schema and sits near the registry limit.
    audience: z.literal("owner-data").optional().describe("Skips the visitor read check."),
    scripts: z.literal(true).optional().describe("Pages may run their own scripts (page_scripts)."),
  })
  .strict();
export type CodeRoute = z.infer<typeof CodeRouteSchema>;
/** Unambiguous first match; HEAD uses GET. Static segments match raw; parameters decode one segment at a time. */
export function matchCodeRoute(route: CodeRoute, method: string, path: string): Record<string, string> | null {
  if (!path.startsWith("/")) return null;
  if (route.method !== "ALL" && route.method !== (method === "HEAD" ? "GET" : method)) return null;
  const segments = path === "/" ? [] : path.replace(/\/$/, "").slice(1).split("/");
  const pattern = route.path === "/" ? [] : route.path.replace(/\/$/, "").slice(1).split("/");
  if (segments.length !== pattern.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    if (!pattern[i]!.startsWith(":")) {
      if (pattern[i] !== segments[i]) return null;
      continue;
    }
    let value: string;
    try {
      value = decodeURIComponent(segments[i]!);
    } catch {
      return null;
    }
    if (!value || /[\\/\u0000-\u001f\u007f]/.test(value) || value === "." || value === "..") return null;
    params[pattern[i]!.slice(1)] = value;
  }
  return params;
}
/** Relative SDK links resolve inside one Code. Encoded separators, dot segments and external URLs are forbidden. */
export function codeOwnPath(codeId: string, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(path)) throw new Error("code_foreign_path");
  const pathname = path.split(/[?#]/, 1)[0]!;
  const base = `/code/${encodeURIComponent(codeId)}`;
  const relative = pathname === base || pathname.startsWith(`${base}/`) ? pathname.slice(base.length) || "/" : pathname;
  for (const segment of relative.split("/")) {
    const decoded = decodeURIComponent(segment);
    if (decoded === "." || decoded === ".." || /[\\/\u0000-\u001f\u007f]/.test(decoded)) throw new Error("code_foreign_path");
  }
  if (pathname.startsWith("/code/") && pathname !== base && !pathname.startsWith(`${base}/`)) throw new Error("code_foreign_path");
  return pathname === base || pathname.startsWith(`${base}/`) ? path : base + path;
}

/**
 * A path relative to one Code (a checked route path, or the path hosting matched under `/code/<id>`) as the URL
 * hosting serves it at. It is appended, never resolved: `/code/import` is a route of this Code. Null when the path is
 * not a plain Code-relative path (query, fragment, dot segment, encoded separator). Browser addresses that a page
 * writes use `codeOwnPath` instead.
 */
export function codeRouteHref(codeId: string, path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || /[?#\\\u0000- \u007f]/.test(path)) return null;
  for (const segment of path.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === ".." || /[\\/\u0000-\u001f\u007f]/.test(decoded)) return null;
  }
  return `/code/${encodeURIComponent(codeId)}${path}`;
}

/** Server-projected links for one immutable version; links do not grant page admission. */
export const CodePageLinksSchema = z
  .object({
    versionId: z.string(),
    homeUrl: z.string().nullable(),
    pages: z.array(
      z.object({ entrypoint: z.string(), title: z.string().nullable(), path: z.string(), isRoot: z.boolean(), href: z.string() }).strict(),
    ),
  })
  .strict();
export type CodePageLinks = z.infer<typeof CodePageLinksSchema>;

/** A current Code read's person and permission, including batched reads without a synthetic session. */
export type CodePageViewer = {
  codeId: string;
  person: { id: string; profile: UserProfile } | null;
  permission: "editor" | "reader" | null;
};
/**
 * Who may be given a Code's route URLs: page links, download links and copyable URLs alike. The page-link selection:
 * a signed-in person with a user profile and the needed permission on this Code. Core's page projection and the
 * Code page share this rule; background recipient selection uses it with "editor".
 */
export const canDescribeCodePages = (
  viewer: CodePageViewer | null | undefined,
  minimumPermission: "editor" | "reader" = "reader",
): boolean =>
  viewer?.person?.profile === "user" &&
  (viewer.permission === "editor" || (minimumPermission === "reader" && viewer.permission === "reader"));
