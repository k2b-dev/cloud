/**
 * Modules of `src` that only the server runs, with what the browser's build of @k2b/ui sends in their place. The build
 * (scripts/build.ts) writes these stubs into `dist/browser`, and the island budget (src/v2/v2-only.bundle.test.ts)
 * measures with them, so a page in the browser pays nothing for them.
 */
export const browserStubs: Readonly<Record<string, string>> = {
  // the page's script before its first paint: the server sends it; a page in the browser never makes it again
  "v2/fold-prepaint.ts": 'export const prepaintScript = () => "";\n',
};
