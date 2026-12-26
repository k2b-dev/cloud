/**
 * The game's own layer. The page gives the host its place and size.
 * What the game shows stands in the world without a plate: plain letters, near-black or white, whichever the sky and the
 * road ask for. Only keys and buttons are filled, in the colour of the letters. Progress looks like the marks between the
 * lanes.
 */
export const GAME_CSS = `
.mini-game { --ink: #04060c; --paper: #fff; --glow: rgb(255 255 255 / 0.55); --radius: 8px; position: absolute; inset: 0; overflow: hidden; font-family: inherit; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.mini-game:focus { outline: none; }
.mini-game canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.mini-game:not([data-mode="idle"]) canvas { touch-action: none; }
.mini-game-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.mini-game button { font: inherit; line-height: 1; cursor: pointer; border: 0; border-radius: var(--radius); display: flex; align-items: center; justify-content: center; transition: background 0.15s, scale 0.1s; }
.mini-game button[hidden] { display: none; }
.mini-game button:active { scale: 0.97; }
.mini-game button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.mini-game svg { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.mini-game em { font-style: normal; }
.mini-game kbd { font: inherit; display: inline-flex; align-items: center; justify-content: center; }

[data-mini-game-sky="dark"] .mini-game, .mini-game[data-road="dark"] .mini-game-help { --ink: #fff; --paper: #04060c; --glow: rgb(10 17 48 / 0.6); }
.mini-game[data-road="light"] .mini-game-help { --ink: #04060c; --paper: #fff; --glow: rgb(255 255 255 / 0.55); }

/* A round: score and task on the left, three small buttons on the right. */
.mini-game-score, .mini-game-task, .mini-game-help { color: var(--ink); text-shadow: 0 0 5px var(--glow), 0 0 2px var(--glow); pointer-events: none; }
.mini-game-score { position: absolute; left: 24px; top: 16px; display: grid; grid-template-columns: auto 1fr; column-gap: 8px; align-items: baseline; }
.mini-game-score b { font-variant-numeric: tabular-nums; font-size: 34px; line-height: 36px; font-weight: 600; letter-spacing: -0.03em; }
.mini-game-score i { font-style: normal; font-size: 18px; font-weight: 600; }
.mini-game-score span { grid-column: 1 / -1; font-size: 14px; line-height: 20px; font-weight: 500; }
.mini-game-task { position: absolute; left: 24px; top: 88px; display: grid; grid-template-columns: 20px auto auto; gap: 6px 8px; justify-content: start; align-items: center; font-size: 14px; line-height: 20px; font-weight: 500; white-space: nowrap; transition: color 0.2s, opacity 0.2s; }
.mini-game-task > span { display: flex; }
.mini-game-task svg { stroke-width: 2.2; }
.mini-game-what { grid-column: 2 / -1; }
.mini-game-marks { grid-column: 1 / 3; }
.mini-game-marks, .mini-game-marks i { height: 5px; background: repeating-linear-gradient(90deg, var(--mark) 0 calc(100% / var(--mini-game-parts, 4) - 6px), transparent 0 calc(100% / var(--mini-game-parts, 4))); }
.mini-game-marks { --mark: color-mix(in srgb, var(--ink) 30%, transparent); position: relative; width: 156px; }
.mini-game-marks i { --mark: var(--ink); position: absolute; inset: 0; clip-path: inset(0 100% 0 0); transition: clip-path 0.25s; }
.mini-game-task b { font-weight: 600; font-variant-numeric: tabular-nums; }
.mini-game-empty { opacity: 0; }
.mini-game-done .mini-game-what { font-weight: 600; }
.mini-game-done svg { stroke-width: 3; }
.mini-game-done:not(.mini-game-empty) { animation: mini-game-hop 0.5s ease-out; transform-origin: 0 50%; }
@keyframes mini-game-hop { 35% { scale: 1.14; } }
.mini-game .mini-game-button { position: absolute; top: 12px; width: 40px; height: 40px; padding: 0; background: transparent; color: var(--ink); }
.mini-game-button svg { width: 22px; height: 22px; stroke-width: 2.2; }
.mini-game .mini-game-button:hover { background: color-mix(in srgb, var(--ink) 14%, transparent); }
.mini-game .mini-game-button:focus-visible { outline-color: currentColor; }
.mini-game .mini-game-exit { right: 16px; }
.mini-game-exit::before, .mini-game-exit::after { content: ""; position: absolute; left: calc(50% - 9px); top: calc(50% - 1px); width: 18px; height: 2.2px; border-radius: 1px; background: currentColor; transform: rotate(45deg); }
.mini-game-exit::after { transform: rotate(-45deg); }
.mini-game .mini-game-sound { right: 60px; }
.mini-game .mini-game-ask { right: 104px; }
.mini-game[data-mode="idle"] .mini-game-button, .mini-game:not([data-mode="run"]) :is(.mini-game-score, .mini-game-task), .mini-game[data-mode="over"] .mini-game-ask, .mini-game[data-mode="pause"] .mini-game-ask { visibility: hidden; }

/* All moves at a glance, each in its lane before the robot. Each one leaves when it was made. */
.mini-game-help { position: absolute; left: 50%; bottom: 20px; margin-left: calc(var(--mini-game-lane) * -1.5); display: grid; grid-template-columns: repeat(3, var(--mini-game-lane)); opacity: 0; transition: opacity 0.3s; }
.mini-game-shown.mini-game-help { opacity: 1; }
.mini-game-help > div { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 15px; line-height: 20px; font-weight: 600; white-space: nowrap; transition: opacity 0.3s; }
.mini-game-help .mini-game-made { opacity: 0; transition: opacity 0.35s 0.25s; }
.mini-game-help .mini-game-made kbd { background: #c94a0a; color: #fff; }
.mini-game-help span { display: flex; gap: 6px; }
.mini-game kbd { border-radius: var(--radius); background: var(--ink); color: var(--paper); font-weight: 600; text-shadow: none; }
.mini-game-help kbd { height: 32px; min-width: 32px; padding: 0 12px; font-size: 14px; }
.mini-game-help kbd:has(svg) { padding: 0; }
.mini-game-help kbd svg { width: 18px; height: 18px; stroke-width: 2.6; }
.mini-game-help > div > span > svg { width: 30px; height: 30px; }

/* In a lesson: the keys that help now, at the places they lead to. The container stands at the robot's wheel. */
.mini-game-sign { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; opacity: 0; transition: opacity 0.18s; }
.mini-game-teaches .mini-game-sign { opacity: 1; }
.mini-game-sign kbd { position: absolute; height: 60px; width: 64px; background: #fff; color: #04060c; font-size: 21px; animation: mini-game-nod 1s ease-in-out infinite; }
.mini-game-sign kbd svg { width: 30px; height: 30px; stroke-width: 2.6; }
.mini-game-sign [data-move="jump"] { left: -115px; top: 24px; width: 230px; }
.mini-game-sign [data-move="duck"] { left: -32px; top: 24px; }
.mini-game-sign [data-move="left"] { left: calc(var(--mini-game-lane) * -1.08 - 32px); top: -20px; }
.mini-game-sign [data-move="right"] { left: calc(var(--mini-game-lane) * 1.08 - 32px); top: -20px; }
.mini-game-sign .mini-game-pressed, .mini-game-good kbd { background: #c94a0a; color: #fff; animation: none; }
@keyframes mini-game-nod { 50% { translate: 0 5px; } }
/* On a phone a finger shows the stroke: it taps, or it leaves a trail to the side or downwards. */
.mini-game-sign .mini-game-finger { position: absolute; left: -60px; top: 0; width: 120px; height: 120px; }
.mini-game-sign .mini-game-finger svg { position: absolute; left: 30px; top: 34px; width: 72px; height: 72px; fill: #fff; stroke: #10183a; stroke-width: 1.7; }
.mini-game-finger i { position: absolute; left: 33px; top: 16px; width: 48px; height: 48px; border-radius: 50%; background: rgb(201 74 10 / 0.5); }
.mini-game-finger[data-move="jump"] svg { animation: mini-game-tap 0.9s ease-in-out infinite; }
.mini-game-finger[data-move="jump"] i { animation: mini-game-ring 0.9s ease-out infinite; }
.mini-game-finger:is([data-move="left"], [data-move="right"], [data-move="duck"]) i { width: 124px; height: 20px; left: -2px; top: 29px; border-radius: 10px; background: rgb(201 74 10 / 0.75); }
.mini-game-finger[data-move="duck"] i { transform: translateY(28px) rotate(90deg); }
.mini-game-finger[data-move="right"] svg { animation: mini-game-sideways 1.1s ease-in-out infinite; }
.mini-game-finger[data-move="left"] svg { animation: mini-game-sideways 1.1s ease-in-out infinite; --way: -1; }
.mini-game-finger[data-move="duck"] svg { animation: mini-game-down 1.1s ease-in-out infinite; }
.mini-game-good .mini-game-finger { opacity: 0; transition: opacity 0.15s; }
@keyframes mini-game-tap { 45% { translate: 0 -7px; scale: 0.92; } }
@keyframes mini-game-ring { from { scale: 0.5; opacity: 1; } to { scale: 1.5; opacity: 0; } }
@keyframes mini-game-sideways { 0% { translate: calc(var(--way, 1) * -52px) 0; opacity: 0; } 20% { opacity: 1; } 75%, 100% { translate: calc(var(--way, 1) * 52px) 0; opacity: 1; } }
@keyframes mini-game-down { 0% { translate: 0 -34px; opacity: 0; } 20% { opacity: 1; } 75%, 100% { translate: 0 44px; opacity: 1; } }

/* Pause and end: only letters above the scene, which the canvas darkens, and one button below the robot. */
.mini-game-result { position: absolute; left: 0; right: 0; top: clamp(66px, 11.5%, 116px); display: flex; flex-direction: column; align-items: center; color: #fff; text-align: center; text-shadow: 0 0 14px rgb(10 17 48 / 0.6); pointer-events: none; visibility: hidden; opacity: 0; transform: translateY(14px); }
.mini-game-result .mini-game-above { font-size: clamp(17px, 2.6vh, 22px); line-height: 1.3; font-weight: 500; color: #dbe4ff; }
.mini-game-result b { display: flex; font-size: clamp(52px, 13vh, 124px); line-height: 1.04; font-weight: 600; letter-spacing: -0.02em; transition: color 0.3s; }
.mini-game-result b span { display: inline-flex; justify-content: center; white-space: pre; }
.mini-game-below { margin-top: 6px; font-size: clamp(16px, 2.2vh, 19px); line-height: 1.4; font-weight: 500; }
.mini-game-result dl { display: flex; gap: clamp(24px, 3vw, 48px); margin: clamp(12px, 2.6vh, 24px) 0 0; }
.mini-game-result dl div { display: flex; flex-direction: column-reverse; }
.mini-game-result dt { font-size: 14px; line-height: 19px; color: #e4ebff; }
.mini-game-result dd { margin: 0; font-size: clamp(18px, 2.9vh, 26px); line-height: 1.25; font-weight: 600; }
.mini-game-new dd { color: #ffd45e; }
.mini-game-result [hidden] { display: none; }
.mini-game-record[data-mode="over"] .mini-game-below { font-size: clamp(24px, 4vh, 36px); line-height: 1.2; font-weight: 600; color: #ffd45e; opacity: 0; }
.mini-game-record.mini-game-counted[data-mode="over"] .mini-game-below { opacity: 1; animation: mini-game-pop 0.5s cubic-bezier(0.2, 1.4, 0.4, 1); }
.mini-game-record.mini-game-counted[data-mode="over"] b { color: #ffd45e; }
@keyframes mini-game-pop { from { scale: 0.6; opacity: 0; } }
.mini-game .mini-game-again { position: absolute; left: 50%; bottom: max(18px, calc(var(--mini-game-foot) - 94px)); width: 264px; height: 54px; margin-left: -132px; gap: 12px; font-size: 19px; font-weight: 600; background: #c94a0a; color: #fff; visibility: hidden; opacity: 0; }
.mini-game .mini-game-again:hover { background: #b03f06; }
.mini-game .mini-game-again:focus-visible { outline-color: #fff; }
.mini-game-again em { font-size: 14px; font-weight: 400; }
.mini-game:is([data-mode="over"], [data-mode="pause"]) :is(.mini-game-result, .mini-game-again) { visibility: visible; opacity: 1; transform: none; }
.mini-game:is([data-mode="over"], [data-mode="pause"]) .mini-game-result { transition: opacity 0.2s, transform 0.3s ease-out; }
.mini-game[data-mode="over"] .mini-game-result { transition-delay: 0.3s; }
.mini-game[data-mode="over"] .mini-game-again { transition: opacity 0.2s 0.3s, background 0.15s, scale 0.1s; }

/* A finger gets a taller target at the same place. */
@media (pointer: coarse) {
  .mini-game .mini-game-button { width: 44px; height: 44px; top: 10px; }
  .mini-game .mini-game-ask { right: 104px; }
  .mini-game-help > div { gap: 4px; }
}
@media (max-width: 640px) {
  .mini-game-score { left: 16px; top: 12px; }
  .mini-game-score b { font-size: 28px; line-height: 30px; }
  .mini-game-score span { font-size: 13px; line-height: 18px; }
  .mini-game-task { left: 16px; top: 98px; }
  .mini-game-short .mini-game-what { display: none; }
  .mini-game-short .mini-game-marks { grid-column: 2; width: 120px; }
  .mini-game .mini-game-button { top: 8px; }
  .mini-game .mini-game-exit { right: 6px; }
  .mini-game .mini-game-sound { right: 50px; }
  .mini-game .mini-game-ask { right: 94px; }
  .mini-game-help { bottom: 16px; }
  .mini-game-help > div { font-size: 14px; }
  .mini-game-result { top: clamp(92px, 13.5%, 118px); }
  .mini-game-result b { font-size: clamp(56px, 10.5vh, 92px); }
  .mini-game-result dl { gap: clamp(14px, 4.6vw, 22px); }
}
/* Little height: the number says it all. */
@media (max-height: 680px) {
  .mini-game[data-mode="over"] .mini-game-above { display: none; }
  .mini-game .mini-game-again { height: 48px; }
}
/* A phone on its side: result and numbers side by side. */
@media (max-height: 480px) {
  .mini-game-sign { scale: 0.68; }
  .mini-game-help { bottom: 4px; }
  .mini-game-help > div { gap: 0; font-size: 13px; line-height: 17px; }
  .mini-game-help > div > span > svg { width: 24px; height: 24px; }
  .mini-game-result b { font-size: 52px; }
  .mini-game-below, .mini-game-record[data-mode="over"] .mini-game-below { margin-top: 0; font-size: 15px; line-height: 20px; }
  .mini-game-result dl { margin-top: 6px; }
  .mini-game-result dl div { flex-direction: row-reverse; gap: 6px; align-items: baseline; }
  .mini-game .mini-game-again { height: 40px; bottom: 12px; font-size: 17px; }
}
/* Beside the score there is room for the title in a wide window only, so there the task moves up. */
@media (max-height: 480px) and (min-width: 641px) {
  .mini-game-task { top: 76px; }
  .mini-game-result { top: 46px; }
}
/* No room for both: the page takes its title away for the round, and the task stands in its place. */
@media (max-width: 640px) and (max-height: 400px) {
  .mini-game-task { top: 68px; }
  .mini-game-result { top: 46px; }
}
@media (prefers-reduced-motion: reduce) {
  .mini-game *, .mini-game *::before, .mini-game *::after { transition: none !important; animation: none !important; }
}
`;
