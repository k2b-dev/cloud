import type { JSX } from "solid-js";

// Spot illustrations: the small picture above the sentence of a main page that is empty, failed or opened for the first
// time (approved set "Spot-Illustrationen v3"). One drawing per motif on a fixed 160 × 120 grid, drawn at 1:1 and never
// stretched: contour 2, text lines 3, accent 4; radii 8 outside and 4 inside. Every colour is a role from v2.css
// (`.k2-ill`), mixed from the app's colour, so a drawing follows the app and the theme without a colour of its own.
// The shapes carry only their role: back (strong tint, no contour), tint, front (tint with contour), paper, edge,
// text, dot, and the one strong element of each motif, accent (a stroke) or spark (a fill).

/** The motifs of the set. New ones are drawn in `@k2b/ui`, never in an app. */
export type IllustrationName = "folder" | "inbox" | "search" | "error" | "upload" | "calendar" | "lock" | "welcome";

export type IllustrationProps = {
  /**
   * The motif: `folder` an empty folder or collection, `inbox` nothing new (all read, all done), `search` nothing
   * found, `error` could not be loaded, `upload` a place to drop files, `calendar` no dates, `lock` no access,
   * `welcome` the first start of an app or workspace.
   */
  name: IllustrationName;
};

const calendarDays = [38, 56, 74, 92, 110]
  .flatMap((x) => [48, 66, 84].map((y) => [x, y] as const))
  .filter(([x, y]) => x !== 74 || y !== 66);

const drawings: Record<IllustrationName, () => JSX.Element> = {
  folder: () => (
    <g>
      <path class="k2-ill-back" d="M24 42a8 8 0 0 1 8-8h22l8 8h66a8 8 0 0 1 8 8v46a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z" />
      <rect class="k2-ill-paper" x="58" y="14" width="44" height="54" rx="4" />
      <path class="k2-ill-text" d="M67 26h26M67 34h26M67 42h16" />
      <path class="k2-ill-front" d="M24 60h112v36a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z" />
      <path class="k2-ill-accent" d="M80 94V70M69 81l11-11 11 11" />
    </g>
  ),
  inbox: () => (
    <g>
      <rect class="k2-ill-back" x="28" y="44" width="104" height="60" rx="8" />
      <rect class="k2-ill-paper" x="50" y="20" width="60" height="44" rx="4" />
      <path class="k2-ill-edge" d="M54 26l26 18 26-18" />
      <path class="k2-ill-front" d="M28 72h24l6 10h44l6-10h24v24a8 8 0 0 1-8 8H36a8 8 0 0 1-8-8z" />
      <path class="k2-ill-accent" d="M70 92l7 6 13-13" />
    </g>
  ),
  search: () => (
    <g>
      <rect class="k2-ill-front" x="22" y="16" width="92" height="80" rx="8" />
      <path
        class="k2-ill-back"
        d="M36 28h4a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4zm0 20h4a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4zm0 20h4a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4z"
      />
      <path class="k2-ill-text" d="M54 34h44M54 54h36M54 74h22" />
      <circle class="k2-ill-paper" cx="106" cy="70" r="20" />
      <path class="k2-ill-text" d="M99 70h14" />
      <path class="k2-ill-accent" d="M106 50a20 20 0 1 1 0 40a20 20 0 1 1 0-40zM121 85l12 12" />
    </g>
  ),
  error: () => (
    <g>
      <rect class="k2-ill-tint" x="24" y="18" width="112" height="86" rx="8" />
      <path class="k2-ill-back" d="M24 26a8 8 0 0 1 8-8h96a8 8 0 0 1 8 8v8H24z" />
      <path class="k2-ill-dot" d="M34 24a2 2 0 1 1 0 4a2 2 0 1 1 0-4zm8 0a2 2 0 1 1 0 4a2 2 0 1 1 0-4zm8 0a2 2 0 1 1 0 4a2 2 0 1 1 0-4z" />
      <path class="k2-ill-edge" d="M24 34h112" />
      <rect class="k2-ill-edge" x="24" y="18" width="112" height="86" rx="8" />
      <path class="k2-ill-accent" d="M96 70A16 16 0 1 1 88 56.14M81.2 58.2 88 56.14 86.2 48.4" />
    </g>
  ),
  upload: () => (
    <g>
      <rect class="k2-ill-front" x="20" y="30" width="120" height="76" rx="8" stroke-dasharray="6 6" />
      <rect class="k2-ill-paper" x="62" y="12" width="36" height="44" rx="4" />
      <path class="k2-ill-text" d="M70 24h20M70 32h20M70 40h12" />
      <path class="k2-ill-accent" d="M80 64v28M69 81l11 11 11-11" />
    </g>
  ),
  calendar: () => (
    <g>
      <rect class="k2-ill-paper" x="26" y="20" width="108" height="86" rx="8" />
      <path class="k2-ill-back" d="M26 28a8 8 0 0 1 8-8h92a8 8 0 0 1 8 8v10H26z" />
      <path class="k2-ill-edge" d="M26 38h108" />
      <rect class="k2-ill-edge" x="26" y="20" width="108" height="86" rx="8" />
      <path class="k2-ill-text" d="M54 14v12M106 14v12" />
      {calendarDays.map(([x, y]) => (
        <rect class="k2-ill-tint" x={x} y={y} width="12" height="12" rx="4" />
      ))}
      <path class="k2-ill-accent" d="M80 64v16M72 72h16" />
    </g>
  ),
  lock: () => (
    <g>
      <rect class="k2-ill-paper" x="34" y="14" width="60" height="78" rx="4" />
      <path class="k2-ill-text" d="M44 28h40M44 38h40M44 48h26" />
      <path class="k2-ill-accent" d="M92 60v-8a12 12 0 0 1 24 0v8" />
      <rect class="k2-ill-front" x="78" y="60" width="52" height="44" rx="8" />
      <circle class="k2-ill-dot" cx="104" cy="78" r="4" />
      <path class="k2-ill-text" d="M104 82v8" />
    </g>
  ),
  welcome: () => (
    <g>
      <rect class="k2-ill-back" x="38" y="18" width="38" height="38" rx="8" />
      <rect class="k2-ill-paper" x="84" y="18" width="38" height="38" rx="8" />
      <path class="k2-ill-text" d="M94 32h18M94 41h10" />
      <rect class="k2-ill-front" x="38" y="64" width="38" height="38" rx="8" />
      <circle class="k2-ill-back" cx="57" cy="83" r="7" />
      <path class="k2-ill-spark" d="M103 62Q105 81 124 83Q105 85 103 104Q101 85 82 83Q101 81 103 62Z" />
    </g>
  ),
};

/**
 * A spot illustration: 160 × 120 px, in the colours of the app and the theme, hidden from assistive technology (the
 * sentence beside it says what it means). It stands above the sentence of `Empty` or `Failed` through their
 * `illustration`, on a main page that is empty, failed or opened for the first time; never in a dense list, a toolbar
 * or a dialog.
 */
export const Illustration = (props: IllustrationProps) => (
  <svg
    class="k2-ill"
    data-k2-part="Illustration"
    data-name={props.name}
    viewBox="0 0 160 120"
    width="160"
    height="120"
    aria-hidden="true"
    // `focusable="false"` only kept Internet Explorer from focusing an svg; Solid's types do not know it, and no
    // browser this package supports focuses a drawing without a tabindex
  >
    {drawings[props.name]()}
  </svg>
);
