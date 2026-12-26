import { INVITATION_CSS } from "../maintenance-game/invitation";

/**
 * What the mini game needs from an error page. It travels with the page instead of Core's stylesheet, because an app may
 * run beside an older Core. In the Cloud shell the game plays in the error screen, on a page outside the shell in the
 * whole main area.
 *
 * The robot stands on its button at the foot of the page, and the words keep clear of it. During a round (`data-mini-game`)
 * only the title stays: small, at the upper edge, in the letters the sky asks for. `--mini-game-title` is how far the title
 * stands below the upper edge, see the island. The page is then as high as its place, so nothing scrolls.
 */
export const ERROR_PAGE_GAME_CSS = `${INVITATION_CSS}
.k2-ui .k2-errorscreen { --mini-game-up: 24px; --mini-game-small: 0.56; padding-bottom: 168px; }
.k2-ui [data-slot="screen-foot"] { position: static; margin: 0; }
.k2-ui .k2-errorscreen[data-compact] { --mini-game-small: 0.85; position: static; padding-bottom: 0; }
main.minimal-layout-main { position: relative; }
main.minimal-layout-main[data-reception] { padding-bottom: 168px; }
[data-slot="screen-title"] { transform-origin: 50% 0; }
[data-slot="screen-title"], [data-slot="screen-code"], [data-slot="screen-text"], [data-slot="screen-actions"], .minimal-reception-plate { transition: opacity 0.3s, visibility 0s, color 0.6s, transform 0.55s cubic-bezier(0.3, 0.8, 0.3, 1); }
[data-mini-game="run"] .k2-ui .k2-errorscreen:not([data-compact]) { height: 100%; min-height: 0; overflow: hidden; }
[data-mini-game="run"] .minimal-layout { height: 100vh; height: 100dvh; }
[data-mini-game="run"] main.minimal-layout-main { overflow: hidden; }
[data-mini-game="run"] [data-slot="screen-words"] { pointer-events: none; }
[data-mini-game="run"] :is([data-slot="screen-code"], [data-slot="screen-text"], [data-slot="screen-actions"], .minimal-reception-plate) { opacity: 0; visibility: hidden; transition: opacity 0.22s, visibility 0s 0.22s; }
[data-mini-game="run"] .k2-ui [data-slot="screen-title"] { transform: translateY(calc(var(--mini-game-up) - var(--mini-game-title, 0px))) scale(var(--mini-game-small)); color: #04060c; }
[data-mini-game="run"][data-mini-game-sky="dark"] .k2-ui [data-slot="screen-title"] { color: #fff; }
/* A title that changes its line breaks or its alignment appears at its place instead of moving there. */
[data-mini-game="run"] .k2-errorscreen[data-compact] [data-slot="screen-title"] { margin-inline: -100px; text-align: center; white-space: nowrap; transition: color 0.6s; animation: mini-game-appear 0.5s ease-out; }
@media (max-width: 640px) {
  .k2-ui .k2-errorscreen { --mini-game-up: 66px; --mini-game-small: 0.64; }
  [data-mini-game="run"] [data-slot="screen-title"] { margin-inline: -100px; white-space: nowrap; transition: color 0.6s; animation: mini-game-appear 0.5s ease-out; }
}
/* The longest title still stands on one line at 320 px. */
@media (max-width: 360px) {
  .k2-ui .k2-errorscreen { --mini-game-small: 0.54; }
}
@media (max-height: 480px) {
  .k2-ui .k2-errorscreen:not([data-compact]) { padding-top: 12px; }
  .k2-ui .k2-errorscreen:not([data-compact]) [data-slot="screen-code"] { font-size: 60px; }
  .k2-ui .k2-errorscreen:not([data-compact]) [data-slot="screen-actions"] { flex-direction: row; width: auto; margin-top: 14px; }
}
/* No room for the title beside or above the task. */
@media (max-width: 640px) and (max-height: 400px) {
  [data-mini-game="run"] .k2-ui [data-slot="screen-title"] { visibility: hidden; }
}
@keyframes mini-game-appear { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  [data-slot="screen-title"], [data-slot="screen-code"], [data-slot="screen-text"], [data-slot="screen-actions"], .minimal-reception-plate { transition: none !important; animation: none !important; }
}
`;
