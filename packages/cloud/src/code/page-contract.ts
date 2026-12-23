import { createHash } from "node:crypto";
import { CODE_FRAME_CLIENT } from "./frame-client";
import { CODE_REQUEST_LIMITS } from "./request-limits";

export { type CodeChartDescription, CodeChartDescriptionSchema } from "../blocks/schema";

/** The bytes a page's HTML may have: the run's response envelope, as for every other route answer. */
export const CODE_PAGE_HTML_BYTES = CODE_REQUEST_LIMITS.responseBytes;
const TITLE_MAX = 200;

/**
 * The frame's sandbox. Scripts run, but in an opaque origin: no Cloud cookie, storage or DOM, and no popup or
 * navigation of the Cloud window. `allow-forms` only lets a form fire its submit event, so Cloud can send it to the
 * page's own route; the frame's policy (`form-action 'none'`) stops the browser from sending it itself. The browser's
 * own dialogs stay closed: Cloud draws `confirm` and `alert` outside the frame, where they name the page.
 */
export const CODE_FRAME_SANDBOX = "allow-scripts allow-forms";

/** The kit Cloud loads into a page's frame, styles and an optional component bundle, as an absolute URL below `<origin>/public/code-kit/`. */
export type CodeFrameKit = { origin: string; css: string; html?: string; elements?: string; script?: string };
const KIT_PATH = "/public/code-kit/";
const kitAsset = (origin: string | null, url: string | undefined, pattern: RegExp) => {
  if (!origin || !url) return;
  const prefix = origin + KIT_PATH;
  return url.startsWith(prefix) && pattern.test(url.slice(prefix.length)) ? url : undefined;
};
const bundleName = /^elements-[a-f0-9]{12}\.js$/;

/** Cloud's script in the frame's head, named by its hash: without a script grant it is the only script that runs. */
export const CODE_FRAME_CLIENT_HASH = `'sha256-${createHash("sha256").update(CODE_FRAME_CLIENT).digest("base64")}'`;

/**
 * The policy inside the frame. Nothing reaches the network: no fetch, image, font, style or script from anywhere but
 * the page itself and, with the kit, Cloud's UI assets and typeface, so data enters and leaves only through the
 * Cloud page around it. The page's own scripts and event handlers run only on a route with an approved script grant
 * (`page_scripts`); otherwise Cloud's script alone runs, and the page is HTML and CSS.
 */
export function codeFramePolicy(origin: string | null, scripts = false, bundle?: string): string {
  const script = kitAsset(origin, bundle, bundleName);
  const kit = origin ? ` ${origin}${KIT_PATH}` : "";
  return [
    "default-src 'none'",
    `script-src ${scripts ? (script ? `'unsafe-inline' ${script}` : "'unsafe-inline'") : CODE_FRAME_CLIENT_HASH}`,
    `style-src 'unsafe-inline'${kit}${origin ? ` ${origin}/public/fonts.css` : ""}`,
    "img-src data: blob:",
    `font-src data:${origin ? ` ${origin}/public/fonts/` : ""}`,
    "media-src data: blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "fenced-frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    // Peer connections bypass fetch. No browser enforces this yet (Chromium 158 and Firefox 159 ignore it); it takes
    // effect as soon as one does.
    "webrtc 'block'",
  ].join("; ");
}
/** The frame's policy without the kit and without a script grant. */
export const CODE_FRAME_POLICY = codeFramePolicy(null);

/**
 * The policy of the wrapper the frame sits in. A frame's own navigations are governed by the `frame-src` of the
 * document that embeds it, and a blocked navigation never sends its request; no policy inside the frame could stop
 * them. So the frame sits in a wrapper of its own, a `srcdoc` document of the Cloud origin without any script, whose
 * policy lets no frame load anything: the frame can neither reach another site nor carry data to another page of the
 * Cloud, and the Cloud page's own frames, such as the side panel, stay outside this boundary. A `srcdoc` frame loads
 * under any `frame-src`. Only `frame-src` is set, because the frame inherits the wrapper's policy.
 */
export const CODE_FRAME_WRAPPER_POLICY = "frame-src 'none'";

/** The wrapper document around the frame: no script, no styles but its own, and the frame filling it. */
export function codeFrameWrapper(document: string, title: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CODE_FRAME_WRAPPER_POLICY}">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style>` +
    `</head><body><iframe sandbox="${CODE_FRAME_SANDBOX}" referrerpolicy="no-referrer" title="${attribute(title)}" srcdoc="${attribute(document)}"></iframe></body></html>`
  );
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match;
    const point = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });

const attribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/** The page's own `<title>`, as the Cloud draws it outside the frame; null when the page names none. */
export function codePageTitle(body: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(body);
  const title = match ? decode(match[1]!).replace(/\s+/g, " ").trim() : "";
  return title ? [...title].slice(0, TITLE_MAX).join("") : null;
}

/**
 * A declarative shadow root (`<template shadowrootmode>`) attaches while the page is parsed, before any script, and a
 * closed one hides what it holds, such as a nested frame, from the bridge. The page keeps its markup; the template
 * stays a plain template.
 */
const withoutDeclarativeShadowRoots = (body: string) => body.replace(/shadowrootmode/gi, "data-shadowrootmode");

/** A kit only with URLs below its origin's kit path: a wrong setting loads nothing rather than something else. */
const checkedKit = (kit: CodeFrameKit | null | undefined): CodeFrameKit | null => {
  if (!kit || !URL.canParse(kit.origin) || new URL(kit.origin).origin !== kit.origin || !/^https?:$/.test(new URL(kit.origin).protocol))
    return null;
  return kit.css.startsWith(`${kit.origin}${KIT_PATH}`) && URL.canParse(kit.css) ? kit : null;
};

/**
 * The document inside the frame: Cloud's head first, so its policy holds before any byte of the page, then the kit
 * and Cloud's script, then the page's HTML as its body. A second policy in the page can only narrow the first.
 */
export function codeFrameDocument(input: {
  body: string;
  locale: string;
  theme: "light" | "dark";
  kit?: CodeFrameKit | null;
  /** The route's approved script grant: the page's own scripts run. */
  scripts?: boolean;
}): string {
  const lang = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(input.locale) ? input.locale : "en";
  const kit = checkedKit(input.kit);
  // A loading hint only. The approved grant, never a marker in page HTML, controls script execution.
  const interactive =
    input.scripts === true && /<k2-[a-z]|\bui\.(?:confirm|prompt|toast|dismiss)\s*\(|<meta\s+name=["']?k2-ui\b/i.test(input.body);
  const origin = kit?.origin ?? null;
  const script = interactive ? kitAsset(origin, kit?.script, bundleName) : undefined;
  const css = script
    ? kitAsset(origin, kit?.elements, /^elements-[a-f0-9]{12}\.css$/)
    : /\bclass\s*=\s*(?:["'][^"'<>]*?)?\bk2-/i.test(input.body)
      ? kitAsset(origin, kit?.html, /^html-[a-f0-9]{12}\.css$/)
      : undefined;
  const classes = css ? ` class="k2-ui${input.theme === "dark" ? " dark" : ""}"` : "";
  return (
    `<!doctype html><html lang="${lang}"${classes} data-theme="${input.theme}" style="color-scheme:${input.theme}"><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${codeFramePolicy(origin, input.scripts === true, script)}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">` +
    (kit
      ? `<link rel="stylesheet" href="${attribute(`${kit.origin}/public/fonts.css`)}"><link rel="stylesheet" href="${attribute(kit.css)}">`
      : "") +
    (css ? `<link rel="stylesheet" href="${attribute(css)}">` : "") +
    `<script>${CODE_FRAME_CLIENT}</script>` +
    (script ? `<script crossorigin="anonymous" src="${attribute(script)}"></script>` : "") +
    `</head><body>${withoutDeclarativeShadowRoots(input.body)}</body></html>`
  );
}
