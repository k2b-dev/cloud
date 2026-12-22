import type { JSX } from "solid-js";
import { errorDrawing, filterDrawing } from "./state-drawings";

// All the motifs share the same 160 × 120 artboard and theme roles. The drawing sits inside a roughly
// square area. The surrounding space belongs to the composition, so the picture never stretches to fill a panel.
const drawings = {
  welcome: () => (
    <g>
      <rect class="k2-ill-back" x="38" y="18" width="38" height="38" rx="8"></rect>
      <rect class="k2-ill-paper" x="84" y="18" width="38" height="38" rx="8"></rect>
      <path class="k2-ill-text" d="M94 32h18M94 41h10"></path>
      <rect class="k2-ill-front" x="38" y="64" width="38" height="38" rx="8"></rect>
      <circle class="k2-ill-back" cx="57" cy="83" r="7"></circle>
      <path class="k2-ill-spark" d="M103 62Q105 81 124 83Q105 85 103 104Q101 85 82 83Q101 81 103 62Z"></path>
    </g>
  ),
  folder: () => (
    <g>
      <path class="k2-ill-back" d="M34 41a8 8 0 0 1 8-8h18l8 8h50a8 8 0 0 1 8 8v44H34Z" />
      <rect class="k2-ill-paper" x="58" y="15" width="44" height="58" rx="5" />
      <path class="k2-ill-text" d="M67 28h26M67 37h26M67 46h16" />
      <path class="k2-ill-front" d="M34 58h92v38a8 8 0 0 1-8 8H42a8 8 0 0 1-8-8Z" />
      <path class="k2-ill-accent" d="M80 93V69M69 80l11-11 11 11" />
    </g>
  ),
  done: () => (
    <g>
      <circle class="k2-ill-front" cx="78" cy="63" r="39" />
      <path
        class="k2-ill-spark"
        d="M54 63C50 59 54 54 59 57Q66 62 71 69Q87 44 114 31C117 29 120 32 116 35Q93 52 75 81C73 84 70 84 68 81L54 63Z"
      />
      <path transform="translate(43 27) scale(1.2)" class="k2-ill-spark" d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z" />
      <path transform="translate(119 87) scale(0.9)" class="k2-ill-dot" d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z" />
      <circle class="k2-ill-dot" cx="58" cy="16" r="2.5" />
    </g>
  ),
  inbox: () => (
    <g>
      <rect class="k2-ill-back" x="32" y="38" width="84" height="55" rx="8" />
      <rect class="k2-ill-paper" x="47" y="15" width="54" height="40" rx="5" />
      <path class="k2-ill-edge" d="M51 21l23 17 23-17" />
      <path class="k2-ill-front" d="M32 65h19l6 9h34l6-9h19v21a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8Z" />
      <circle class="k2-ill-surface" cx="108" cy="86" r="24" />
      <circle class="k2-ill-paper" cx="108" cy="86" r="20" />
      <path class="k2-ill-accent" d="M98 86l7 7 13-14" />
    </g>
  ),
  calendar: () => (
    <g>
      <rect class="k2-ill-paper" x="34" y="20" width="92" height="85" rx="8" />
      <path class="k2-ill-back" d="M34 28a8 8 0 0 1 8-8h76a8 8 0 0 1 8 8v11H34Z" />
      <path class="k2-ill-edge" d="M34 39h92" />
      <rect class="k2-ill-edge" x="34" y="20" width="92" height="85" rx="8" />
      <path class="k2-ill-text" d="M58 14v13M102 14v13" />
      <rect class="k2-ill-tint" x="40" y="47" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="40" y="66" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="40" y="85" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="57" y="47" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="57" y="66" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="57" y="85" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="74" y="47" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="74" y="85" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="91" y="47" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="91" y="66" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="91" y="85" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="108" y="47" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="108" y="66" width="12" height="12" rx="4" />
      <rect class="k2-ill-tint" x="108" y="85" width="12" height="12" rx="4" />
      <path class="k2-ill-accent" d="M80 65v14M73 72h14" />
    </g>
  ),
  search: () => (
    <g>
      <rect class="k2-ill-front" x="34" y="15" width="75" height="82" rx="8" />
      <rect class="k2-ill-back" x="44" y="28" width="11" height="11" rx="3.5" />
      <rect class="k2-ill-back" x="44" y="48" width="11" height="11" rx="3.5" />
      <rect class="k2-ill-back" x="44" y="68" width="11" height="11" rx="3.5" />
      <path class="k2-ill-text" d="M64 34h32M64 54h21M64 74h10" />
      <circle class="k2-ill-paper" cx="99" cy="73" r="18" />
      <path class="k2-ill-text" d="M93 73h12" />
      <circle class="k2-ill-accent" cx="99" cy="73" r="18" />
      <path class="k2-ill-accent" d="M112 86l14 14" />
    </g>
  ),
  filter: () => <g innerHTML={filterDrawing} />,
  preview: () => (
    <g>
      <rect class="k2-ill-paper" x="33" y="17" width="94" height="86" rx="8" />
      <path class="k2-ill-edge" d="M74 17v86" />
      <rect class="k2-ill-tint" x="39" y="48" width="29" height="20" rx="4" />
      <path class="k2-ill-text" d="M45 37h16M45 80h16M45 58h12" />
      <rect class="k2-ill-front" x="85" y="40" width="31" height="40" rx="5" stroke-dasharray="3 5" />
      <path class="k2-ill-spark" d="M55 59q-1-3 2-2l22 10q3 1 0 3l-9 2-3 9q-1 3-3 0Z" />
    </g>
  ),
  upload: () => (
    <g>
      <rect class="k2-ill-front" x="33" y="32" width="94" height="73" rx="8" stroke-dasharray="6 6" />
      <rect class="k2-ill-paper" x="61" y="14" width="38" height="44" rx="4" />
      <path class="k2-ill-text" d="M70 26h20M70 34h20M70 42h12" />
      <path class="k2-ill-accent" d="M80 67v26M69 82l11 11 11-11" />
    </g>
  ),
  missing: () => (
    <g>
      <rect class="k2-ill-back" x="42" y="16" width="62" height="78" rx="8" transform="rotate(-10 73 55)" />
      <rect class="k2-ill-paper" x="52" y="19" width="63" height="82" rx="8" stroke-dasharray="4 6" />
      <path class="k2-ill-text" d="M66 38h35M66 48h23" />
      <circle class="k2-ill-front" cx="108" cy="82" r="21" />
      <path class="k2-ill-accent" d="M101 76a7 7 0 1 1 11 5q-4 2-4 5" />
      <circle class="k2-ill-spark" cx="108" cy="92" r="2.3" />
    </g>
  ),
  error: () => <g innerHTML={errorDrawing} />,
  lock: () => (
    <g>
      <rect class="k2-ill-paper" x="34" y="14" width="60" height="78" rx="4"></rect>
      <path class="k2-ill-text" d="M44 28h40M44 38h40M44 48h26"></path>
      <path class="k2-ill-accent" d="M92 60v-8a12 12 0 0 1 24 0v8"></path>
      <rect class="k2-ill-front" x="78" y="60" width="52" height="44" rx="8"></rect>
      <circle class="k2-ill-dot" cx="104" cy="78" r="4"></circle>
      <path class="k2-ill-text" d="M104 82v8"></path>
    </g>
  ),
  offline: () => (
    <g>
      <path class="k2-ill-front" d="M55 81a21 21 0 0 1-2-42 28 28 0 0 1 55 3 19.5 19.5 0 0 1-1 39Z" />
      <path class="k2-ill-back" d="M35 64a20 20 0 0 1 18-24 28 28 0 0 1 41-20Q69 16 62 41q-1 6-7 6a20 20 0 0 0-20 17Z" />
      <circle class="k2-ill-paper" cx="80" cy="82" r="22" />
      <path class="k2-ill-accent" d="M67 77q13-11 26 0M73 84q7-6 14 0" />
      <circle class="k2-ill-spark" cx="80" cy="91" r="2.5" />
      <path d="M67 94l26-26" class="k2-ill-gap" />
      <path class="k2-ill-accent" d="M68 94l25-25" />
    </g>
  ),
} satisfies Record<string, () => JSX.Element>;

/** The motifs of the set. Use done for completed work and inbox only for messages. */
export type IllustrationName = keyof typeof drawings;

export type IllustrationProps = {
  /** The situation in the free space, independent of the application. */
  name: IllustrationName;
};

/**
 * A spot illustration: 160 × 120 px, in the colours of the app and the theme, hidden from assistive technology (the
 * sentence beside it says what it means). It stands above the sentence of `Empty` or `Failed` through their
 * `illustration`, in the free space of a page, pane or section. A suggestion list uses one quiet line.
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
