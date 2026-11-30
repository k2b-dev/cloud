import { CODE_FRAME_CLIENT } from "./frame-client";
import { CODE_REQUEST_LIMITS } from "./request-limits";

export { type CodeChartDescription, CodeChartDescriptionSchema } from "../blocks/schema";

/** The bytes a page's HTML may have: the run's response envelope, as for every other route answer. */
export const CODE_PAGE_HTML_BYTES = CODE_REQUEST_LIMITS.responseBytes;
const TITLE_MAX = 200;

/**
 * The frame's sandbox. Scripts run, but in an opaque origin: no Cloud cookie, storage or DOM, and no popup or
 * navigation of the Cloud window. `allow-forms` only lets a form fire its submit event, so the kit can send it
 * through the bridge; the frame's policy (`form-action 'none'`) stops the browser from sending it itself.
 */
export const CODE_FRAME_SANDBOX = "allow-scripts allow-forms";

/**
 * The kit Cloud loads into a page's frame: its stylesheet, the `@k2b/stdlib` modules the page may import, and the
 * chart drawing `cloud.chart` loads on first use, all as absolute URLs below `<origin>/public/code-kit/`.
 */
export type CodeFrameKit = { origin: string; css: string; stdlib: string; finance: string; chart: string };
const KIT_PATH = "/public/code-kit/";

/**
 * The policy inside the frame. Nothing reaches the network: no fetch, image, font, style or script from anywhere but
 * the page itself and, with the kit, Cloud's kit files and typeface, so data enters and leaves only through the
 * bridge of the Cloud page around it.
 */
export function codeFramePolicy(origin: string | null): string {
  const kit = origin ? ` ${origin}${KIT_PATH}` : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${kit}`,
    `style-src 'unsafe-inline'${kit}${origin ? ` ${origin}/public/fonts.css` : ""}`,
    "img-src data: blob:",
    `font-src data:${origin ? ` ${origin}/public/fonts/` : ""}`,
    "media-src data: blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
  ].join("; ");
}
/** The frame's policy without the kit. */
export const CODE_FRAME_POLICY = codeFramePolicy(null);

/**
 * The policy of the Cloud page that hosts the frame. `frame-src` also governs where the frame may navigate itself,
 * which no policy inside the frame can stop, and a blocked navigation never sends its request. So it names only the
 * route prefixes of Cloud's own frames on that page, the side panel's apps, below the public origin, and never a Code
 * route: the frame can neither reach another site nor carry data to another Code. Without such frames it is `'none'`;
 * the `srcdoc` frame itself loads under any `frame-src`.
 */
export function codePageHostPolicy(origin: string, framePrefixes: readonly string[]): string {
  const sources = [
    ...new Set(
      framePrefixes
        .filter((prefix) => /^(?:\/[A-Za-z0-9_.~-]+)+\/?$/.test(prefix) && prefix !== "/code" && !prefix.startsWith("/code/"))
        .map((prefix) => `${origin}${prefix.replace(/\/+$/, "")}/`),
    ),
  ];
  return `frame-src ${sources.length ? sources.join(" ") : "'none'"}`;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match;
    const point = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });

/** The page's own `<title>`, as the Cloud draws it outside the frame; null when the page names none. */
export function codePageTitle(body: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(body);
  const title = match ? decode(match[1]!).replace(/\s+/g, " ").trim() : "";
  return title ? [...title].slice(0, TITLE_MAX).join("") : null;
}

const attribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
/** A kit only with URLs below its origin's kit path: a wrong setting loads nothing rather than something else. */
const checkedKit = (kit: CodeFrameKit | null | undefined): CodeFrameKit | null => {
  if (!kit || !URL.canParse(kit.origin) || new URL(kit.origin).origin !== kit.origin || !/^https?:$/.test(new URL(kit.origin).protocol))
    return null;
  const files = [kit.css, kit.stdlib, kit.finance, kit.chart];
  return files.every((file) => file.startsWith(`${kit.origin}${KIT_PATH}`) && URL.canParse(file)) ? kit : null;
};

/**
 * The document inside the frame: Cloud's head first, so its policy holds before any byte of the page, then the kit
 * and the `cloud` bridge, then the page's HTML as its body. A second policy in the page can only narrow the first.
 */
export function codeFrameDocument(input: { body: string; locale: string; theme: "light" | "dark"; kit?: CodeFrameKit | null }): string {
  const lang = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(input.locale) ? input.locale : "en";
  const kit = checkedKit(input.kit);
  const imports = kit
    ? JSON.stringify({ imports: { "@k2b/stdlib": kit.stdlib, "@k2b/stdlib/finance": kit.finance } }).replaceAll("<", "\\u003c")
    : "";
  return (
    `<!doctype html><html lang="${lang}" data-theme="${input.theme}" style="color-scheme:${input.theme}"` +
    `${kit ? ` data-kit-chart="${attribute(kit.chart)}"` : ""}><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${codeFramePolicy(kit?.origin ?? null)}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">` +
    (kit
      ? `<link rel="stylesheet" href="${attribute(`${kit.origin}/public/fonts.css`)}"><link rel="stylesheet" href="${attribute(kit.css)}">` +
        `<script type="importmap">${imports}</script>`
      : "") +
    `<script>${CODE_FRAME_CLIENT}</script></head><body>${input.body}</body></html>`
  );
}
