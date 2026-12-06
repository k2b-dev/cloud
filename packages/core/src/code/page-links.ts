import {
  type CodeCheckedVersionManifest,
  CodeCheckedVersionManifestSchema,
  type CodePageLinks,
  CodePageLinksSchema,
  type CodePageViewer,
  canDescribeCodePages,
  codeRouteHref,
  matchCodeRoute,
} from "@k2b/cloud/contracts";

import type { CodePermission } from "./contracts";

// The rule lives in the public contract, so the Code page's route links follow the same check as these page links.
export { type CodePageViewer, canDescribeCodePages };

/** Validate immutable evidence once at insertion or backfill, including strict fields and policy refinements. */
export function deriveStoredCodePages(codeId: string, value: unknown): CodePageLinks["pages"] | null {
  const manifest = CodeCheckedVersionManifestSchema.safeParse(value);
  return manifest.success ? selectCodePages(codeId, manifest.data.entrypoints) : null;
}

/** Discovery reads only the stored derivation; SQL NULL (pending) and JSON null (invalid) both hide pages. */
export function describeStoredCodePages(
  codeId: string,
  version: { id: string; pages: unknown },
  viewer: CodePageViewer,
): CodePageLinks | null {
  const parsed = CodePageLinksSchema.shape.pages.safeParse(version.pages);
  if (!parsed.success) return null;
  const pages = canDescribeCodePages(viewer, "reader") && viewer.codeId === codeId ? parsed.data : [];
  return { versionId: version.id, homeUrl: pages[0]?.href ?? null, pages };
}

/**
 * The authorized page selection for every version read, SSR page and chat handoff. Missing viewers and guests
 * receive no links, even when an earlier Code grant still exists. Permission belongs to this exact Code read.
 * A link is not admission: callers offering Open still require the active version and active Code.
 */
export function describeCodePages(
  codeId: string,
  version: { id: string; manifest: Pick<CodeCheckedVersionManifest, "entrypoints"> },
  viewer: CodePageViewer | null,
  minimumPermission: CodePermission = "reader",
): CodePageLinks {
  if (!canDescribeCodePages(viewer, minimumPermission) || viewer?.codeId !== codeId)
    return { versionId: version.id, homeUrl: null, pages: [] };
  const pages = selectCodePages(codeId, version.manifest.entrypoints);
  return { versionId: version.id, homeUrl: pages[0]?.href ?? null, pages };
}

function selectCodePages(codeId: string, entries: CodeCheckedVersionManifest["entrypoints"]): CodePageLinks["pages"] {
  const eligible = entries.filter((candidate) => {
    const { kind, route } = candidate;
    return (
      kind === "route" &&
      route &&
      !route.public &&
      route.page !== false &&
      (route.method === "GET" || route.method === "ALL") &&
      !route.path.includes(":") &&
      entries.find((entry) => entry.kind === "route" && entry.route && matchCodeRoute(entry.route, "GET", route.path)) === candidate
    );
  });
  // The checked path is relative to the Code (`/code/import` is a page of that name). A page whose URL cannot be built
  // is left out; it never takes the read down.
  const linked = eligible.flatMap(({ entrypoint, title, route }) => {
    const href = codeRouteHref(codeId, route!.path);
    return href ? [{ entrypoint, title: title ?? null, path: route!.path, isRoot: route!.path === "/", href }] : [];
  });
  const home = linked.find((page) => page.isRoot) ?? linked[0];
  const pages = home ? [home, ...linked.filter((page) => page !== home)] : [];
  return pages;
}
