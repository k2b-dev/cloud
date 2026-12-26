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
  /** The one other origin the page may contact. Without it the page talks to nobody. */
  connect?: string;
  /** A script that runs before the first paint. */
  script?: string;
  /** See `wasmWorker` of a tool. */
  wasmWorker?: boolean;
};

export const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * A page talks to nobody: no request but for its own files, and no form that could send something. Only a tool that
 * needs a server names that one origin in `connect`. A tool with `wasmWorker`, such as the picture converter or the PDF tool, also gets `'wasm-unsafe-eval'`, which
 * lets WebAssembly compile and nothing else, and workers from `blob:` addresses. Such a worker keeps this policy, so it
 * cannot send anything either.
 */
const policy = ({ connect = "'none'", wasmWorker }: Pick<PageOptions, "connect" | "wasmWorker">) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${wasmWorker ? " 'wasm-unsafe-eval'" : ""}`,
    ...(wasmWorker ? ["worker-src blob:"] : []),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    `connect-src ${connect}`,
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
    connect,
    script,
    wasmWorker,
  }) => `<!doctype html><html lang="${locale}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${policy({ connect, wasmWorker })}">
<script>${darkScript}</script>${script ? `<script>${script}</script>` : ""}<script>${popupPropertiesScript}</script><script>${foldScript}</script>
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>${description ? `<meta name="description" content="${escapeHtml(description)}">` : ""}
${Object.entries(alternates ?? {})
  .map(([language, href]) => `<link rel="alternate" hreflang="${language}" href="${href}">`)
  .join("")}
<link rel="stylesheet" href="${stylesheet}"><link rel="icon" href="data:,">
</head><body class="k2-ui">${body}${scripts}</body></html>`,
});
