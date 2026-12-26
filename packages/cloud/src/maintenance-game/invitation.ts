import type { MaintenanceGameTexts } from "./messages";

/**
 * The invitation: the robot stands on its button at the foot of the page. It is plain markup, so it is there with the page
 * and costs nothing. The robot is a drawing of the one in the game, at the same place and size (72 px above the lower edge
 * of the host, 50 px per robot height), so the game takes over from it without a jump.
 */
const ROBOT = `<svg class="mini-game-robot" viewBox="-50 -146 100 146" aria-hidden="true"><defs><radialGradient id="mini-game-ball" gradientUnits="userSpaceOnUse" cx="0" cy="-62" r="34" fx="-11" fy="-76"><stop offset=".06" stop-color="var(--r1)"/><stop offset=".5" stop-color="var(--r2)"/><stop offset="1" stop-color="var(--r3)"/></radialGradient><radialGradient id="mini-game-light"><stop offset="0" stop-color="#ff8228" stop-opacity=".35"/><stop offset=".3" stop-color="#ff8228" stop-opacity=".16"/><stop offset=".6" stop-color="#ff8228" stop-opacity=".04"/><stop offset="1" stop-color="#ff8228" stop-opacity="0"/></radialGradient><clipPath id="mini-game-wheel"><rect x="-9.2" y="-34" width="18.4" height="34" rx="8.5"/></clipPath></defs><g clip-path="url(#mini-game-wheel)"><path fill="var(--r7)" d="M-10-34h20V0h-20z"/><path fill="var(--r8)" d="M-10 -1.1L0 -3.8L10 -1.1V-4L0 -8L-10 -4ZM-10 -9.1L0 -14L10 -9.1V-14.4L0 -19.5L-10 -14.4ZM-10 -20.8L0 -25.6L10 -20.8V-25.9L0 -29.8L-10 -25.9ZM-10 -30.7L0 -33.2L10 -30.7V-33.3L0 -34.2L-10 -33.3Z"/><path fill="#ff7a22" d="M-10 0.2L0 0.2L10 0.2V0.2L0 -0.7L-10 0.2Z"/></g><g stroke-linecap="round" fill="none"><path stroke="var(--r6)" stroke-width="3.6" d="M-11.5-17L-13.5-38M11.5-17L13.5-38"/><path stroke="var(--r4)" stroke-width="4.2" d="M0-89V-113"/><path stroke="var(--r5)" stroke-width="1.8" d="M0-89V-113"/></g><g fill="var(--r6)"><circle cx="-11.5" cy="-17" r="4"/><circle cx="11.5" cy="-17" r="4"/></g><circle cx="0" cy="-113" r="6.6" fill="#ea580c"/><circle cx="0" cy="-113" r="30" fill="url(#mini-game-light)"/><circle cx="-2" cy="-115.2" r="1.8" fill="#ffd9b8"/><circle cx="0" cy="-62" r="30" fill="url(#mini-game-ball)"/><path fill="#000" fill-opacity=".22" d="M-27.7-50.5A30 6 0 0 0 27.7-50.5A30 30 0 0 1-27.7-50.5Z"/><path fill="none" stroke="#ea580c" stroke-width="2.8" d="M-28-51A30 6 0 0 0 28-51"/><rect x="-20" y="-78" width="40" height="21" rx="10" fill="#08080c" stroke="var(--r9)" stroke-width="1.3"/><circle cx="0" cy="-67.5" r="17" fill="url(#mini-game-light)"/><g><path fill="#ff7a22" d="M-11.5-67.5a3.2 4.5 0 0 1 6.4 0a3.2 4.5 0 0 1-6.4 0M5.1-67.5a3.2 4.5 0 0 1 6.4 0a3.2 4.5 0 0 1-6.4 0"/><path fill="#ffe3c7" d="M-10.3-69.1a1 1 0 0 1 2.1 0a1 1 0 0 1-2.1 0M6.3-69.1a1 1 0 0 1 2.1 0a1 1 0 0 1-2.1 0"/></g><path fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2" stroke-linecap="round" d="M-24.9-71.9A26.8 26.8 0 0 1-5-88.3"/><g stroke-linecap="round" fill="none"><path stroke="var(--r4)" stroke-width="7.2" d="M-26.5-56L-34.7-36.7M26.5-56L34.7-36.7"/><path stroke="var(--r5)" stroke-width="4.2" d="M-26.5-56L-34.7-36.7M26.5-56L34.7-36.7"/></g><g fill="var(--r4)"><circle cx="-34.7" cy="-36.7" r="5.2"/><circle cx="34.7" cy="-36.7" r="5.2"/></g><g fill="var(--r6)"><circle cx="-34.7" cy="-36.7" r="3.7"/><circle cx="34.7" cy="-36.7" r="3.7"/></g></svg>`;

/** Needs `color-scheme` on the page, like every Cloud page has. */
export const INVITATION_CSS = `
.mini-game-invitation { --r1:light-dark(#5c5c68,#707895);--r2:light-dark(#2c2c32,#3a4056);--r3:light-dark(#141418,#1c202f);--r4:light-dark(#27272c,#646a80);--r5:light-dark(#27272c,#3a4057);--r6:light-dark(#62626e,#7f849d);--r7:light-dark(#2c2c32,#1f2230);--r8:light-dark(#8c8c9a,#8a91af);--r9:light-dark(#5c5c67,#71768c); position: absolute; left: 0; right: 0; bottom: 24px; z-index: 1; display: flex; flex-direction: column; align-items: center; width: fit-content; margin: 0 auto; cursor: pointer; }
.mini-game-invitation[hidden] { display: none; }
.mini-game-robot { display: block; width: 50px; height: 73px; overflow: visible; }
.mini-game-start { display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 20px; border: 0; border-radius: 8px; background: light-dark(#fff, #171c24); box-shadow: inset 0 0 0 1px light-dark(rgb(27 30 36 / 0.16), rgb(244 244 246 / 0.16)); color: light-dark(#1b1e24, #f4f4f6); font: inherit; font-size: 16px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; }
.mini-game-start:hover { background: light-dark(#f0f4fc, #1e2531); }
.mini-game-start:active { scale: 0.97; }
.mini-game-start:focus-visible { outline: 2px solid light-dark(#3b82f6, #60a5fa); outline-offset: 2px; }
.mini-game-start[aria-busy="true"] { opacity: 0.6; }
.mini-game-start span { font-weight: 400; color: light-dark(#4c5059, #bdbdc6); }
.mini-game-start [data-gesture="finger"] { display: none; }
.mini-game-message { order: -1; max-width: min(300px, 100vw - 40px); margin: 0 0 12px; color: light-dark(#4c5059, #bdbdc6); font-size: 14px; line-height: 20px; text-align: center; }
.mini-game-message:empty { display: none; }
@media (pointer: coarse) {
  .mini-game-start [data-gesture="key"] { display: none; }
  .mini-game-start [data-gesture="finger"] { display: inline; font-weight: 600; color: inherit; }
}
`;

const esc = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

/** Goes into the host. `offerMaintenanceGame` brings it to life. */
export const invitationHtml = (t: Pick<MaintenanceGameTexts, "start" | "space" | "play" | "touch">): string =>
  `<div class="mini-game-invitation">${ROBOT}<button type="button" class="mini-game-start" aria-label="${esc(t.start)}"><b data-gesture="key">${esc(t.space)}</b><span data-gesture="key">${esc(t.play)}</span><span data-gesture="finger">${esc(t.touch)}</span></button><p class="mini-game-message" role="status"></p></div>`;
