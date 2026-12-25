import { createConfig } from "@k2b/ssr";
import { foldScript, popupPropertiesScript } from "@k2b/ui/v2";
import type { Locale } from "./site";

/** What every page needs besides its content. */
export type PageOptions = {
  locale: Locale;
  title: string;
  description?: string;
  stylesheet: string;
  /** The address of the page in the other languages and its own. */
  alternates?: Record<Locale, string>;
  /** A script that runs before the first paint. */
  script?: string;
  /** See `wasmWorker` of a tool. */
  wasmWorker?: boolean;
};

export const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * The page talks to nobody: no request but for its own files, and no form that could send something. A tool with
 * `wasmWorker` also gets `'wasm-unsafe-eval'`, which lets WebAssembly compile and nothing else, and workers from
 * `blob:` addresses. Such a worker keeps this policy, so it cannot send anything either.
 */
const policy = (wasmWorker = false) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${wasmWorker ? " 'wasm-unsafe-eval'" : ""}`,
    ...(wasmWorker ? ["worker-src blob:"] : []),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");

const darkScript = `(()=>{const m=matchMedia("(prefers-color-scheme: dark)"),set=()=>document.documentElement.classList.toggle("dark",m.matches);set();m.addEventListener("change",set)})()`;

export const { plugin, html } = createConfig<PageOptions>({
  rootDir: import.meta.dir,
  componentRoots: ["frame", "tools"],
  errorFallback: "frame/IslandError.tsx",
  template: ({
    body,
    scripts,
    locale,
    title,
    description,
    stylesheet,
    alternates,
    script,
    wasmWorker,
  }) => `<!doctype html><html lang="${locale}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${policy(wasmWorker)}">
<script>${darkScript}</script>${script ? `<script>${script}</script>` : ""}<script>${popupPropertiesScript}</script><script>${foldScript}</script>
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>${description ? `<meta name="description" content="${escapeHtml(description)}">` : ""}
${Object.entries(alternates ?? {})
  .map(([language, href]) => `<link rel="alternate" hreflang="${language}" href="${href}">`)
  .join("")}
<link rel="stylesheet" href="${stylesheet}"><link rel="icon" href="data:,">
</head><body class="k2-ui">${body}${scripts}</body></html>`,
});
