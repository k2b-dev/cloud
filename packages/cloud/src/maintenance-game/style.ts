/**
 * The game's own layer. The page gives the host its place and size.
 * What the game shows stands in the world without a plate: plain letters, near-black or white, whichever the sky and the
 * road ask for. Only keys and buttons are filled, in the colour of the letters. Progress looks like the marks between the
 * lanes.
 */
export const GAME_CSS = `
.lauf { --schrift: #04060c; --gegen: #fff; --schein: rgb(255 255 255 / 0.55); --rund: 8px; position: absolute; inset: 0; overflow: hidden; font-family: inherit; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.lauf:focus { outline: none; }
.lauf canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.lauf:not([data-mode="idle"]) canvas { touch-action: none; }
.lauf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.lauf button { font: inherit; line-height: 1; cursor: pointer; border: 0; border-radius: var(--rund); display: flex; align-items: center; justify-content: center; transition: background 0.15s, scale 0.1s; }
.lauf button[hidden] { display: none; }
.lauf button:active { scale: 0.97; }
.lauf button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.lauf svg { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.lauf em { font-style: normal; }
.lauf kbd { font: inherit; display: inline-flex; align-items: center; justify-content: center; }

[data-lauf-sky="dark"] .lauf, .lauf[data-weg="dark"] .lauf-hilfe { --schrift: #fff; --gegen: #04060c; --schein: rgb(10 17 48 / 0.6); }
.lauf[data-weg="light"] .lauf-hilfe { --schrift: #04060c; --gegen: #fff; --schein: rgb(255 255 255 / 0.55); }

/* A round: score and task on the left, three small buttons on the right. */
.lauf-stand, .lauf-auftrag, .lauf-hilfe { color: var(--schrift); text-shadow: 0 0 5px var(--schein), 0 0 2px var(--schein); pointer-events: none; }
.lauf-stand { position: absolute; left: 24px; top: 16px; display: grid; grid-template-columns: auto 1fr; column-gap: 8px; align-items: baseline; }
.lauf-stand b { font-variant-numeric: tabular-nums; font-size: 34px; line-height: 36px; font-weight: 600; letter-spacing: -0.03em; }
.lauf-stand i { font-style: normal; font-size: 18px; font-weight: 600; }
.lauf-stand span { grid-column: 1 / -1; font-size: 14px; line-height: 20px; font-weight: 500; }
.lauf-auftrag { position: absolute; left: 24px; top: 88px; display: grid; grid-template-columns: 20px auto auto; gap: 6px 8px; justify-content: start; align-items: center; font-size: 14px; line-height: 20px; font-weight: 500; white-space: nowrap; transition: color 0.2s, opacity 0.2s; }
.lauf-auftrag > span { display: flex; }
.lauf-auftrag svg { stroke-width: 2.2; }
.lauf-was { grid-column: 2 / -1; }
.lauf-strich { grid-column: 1 / 3; }
.lauf-strich, .lauf-strich i { height: 5px; background: repeating-linear-gradient(90deg, var(--farbe) 0 calc(100% / var(--lauf-teile, 4) - 6px), transparent 0 calc(100% / var(--lauf-teile, 4))); }
.lauf-strich { --farbe: color-mix(in srgb, var(--schrift) 30%, transparent); position: relative; width: 156px; }
.lauf-strich i { --farbe: var(--schrift); position: absolute; inset: 0; clip-path: inset(0 100% 0 0); transition: clip-path 0.25s; }
.lauf-auftrag b { font-weight: 600; font-variant-numeric: tabular-nums; }
.lauf-leer { opacity: 0; }
.lauf-geschafft .lauf-was { font-weight: 600; }
.lauf-geschafft svg { stroke-width: 3; }
.lauf-geschafft:not(.lauf-leer) { animation: lauf-huepfen 0.5s ease-out; transform-origin: 0 50%; }
@keyframes lauf-huepfen { 35% { scale: 1.14; } }
.lauf .lauf-knopf { position: absolute; top: 12px; width: 40px; height: 40px; padding: 0; background: transparent; color: var(--schrift); }
.lauf-knopf svg { width: 22px; height: 22px; stroke-width: 2.2; }
.lauf .lauf-knopf:hover { background: color-mix(in srgb, var(--schrift) 14%, transparent); }
.lauf .lauf-knopf:focus-visible { outline-color: currentColor; }
.lauf .lauf-exit { right: 16px; }
.lauf-exit::before, .lauf-exit::after { content: ""; position: absolute; left: calc(50% - 9px); top: calc(50% - 1px); width: 18px; height: 2.2px; border-radius: 1px; background: currentColor; transform: rotate(45deg); }
.lauf-exit::after { transform: rotate(-45deg); }
.lauf .lauf-ton { right: 60px; }
.lauf .lauf-frage { right: 104px; }
.lauf[data-mode="idle"] .lauf-knopf, .lauf:not([data-mode="run"]) :is(.lauf-stand, .lauf-auftrag), .lauf[data-mode="over"] .lauf-frage, .lauf[data-mode="pause"] .lauf-frage { visibility: hidden; }

/* All moves at a glance, each in its lane before the robot. Each one leaves when it was made. */
.lauf-hilfe { position: absolute; left: 50%; bottom: 20px; margin-left: calc(var(--lauf-spur) * -1.5); display: grid; grid-template-columns: repeat(3, var(--lauf-spur)); opacity: 0; transition: opacity 0.3s; }
.lauf-da.lauf-hilfe { opacity: 1; }
.lauf-hilfe > div { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 15px; line-height: 20px; font-weight: 600; white-space: nowrap; transition: opacity 0.3s; }
.lauf-hilfe .lauf-weg { opacity: 0; transition: opacity 0.35s 0.25s; }
.lauf-hilfe .lauf-weg kbd { background: #c94a0a; color: #fff; }
.lauf-hilfe span { display: flex; gap: 6px; }
.lauf kbd { border-radius: var(--rund); background: var(--schrift); color: var(--gegen); font-weight: 600; text-shadow: none; }
.lauf-hilfe kbd { height: 32px; min-width: 32px; padding: 0 12px; font-size: 14px; }
.lauf-hilfe kbd:has(svg) { padding: 0; }
.lauf-hilfe kbd svg { width: 18px; height: 18px; stroke-width: 2.6; }
.lauf-hilfe > div > span > svg { width: 30px; height: 30px; }

/* In a lesson: the keys that help now, at the places they lead to. The container stands at the robot's wheel. */
.lauf-tipp { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; opacity: 0; transition: opacity 0.18s; }
.lauf-zeigt .lauf-tipp { opacity: 1; }
.lauf-tipp kbd { position: absolute; height: 60px; width: 64px; background: #fff; color: #04060c; font-size: 21px; animation: lauf-winken 1s ease-in-out infinite; }
.lauf-tipp kbd svg { width: 30px; height: 30px; stroke-width: 2.6; }
.lauf-tipp [data-zug="jump"] { left: -115px; top: 24px; width: 230px; }
.lauf-tipp [data-zug="duck"] { left: -32px; top: 24px; }
.lauf-tipp [data-zug="left"] { left: calc(var(--lauf-spur) * -1.08 - 32px); top: -20px; }
.lauf-tipp [data-zug="right"] { left: calc(var(--lauf-spur) * 1.08 - 32px); top: -20px; }
.lauf-tipp .lauf-gedrueckt, .lauf-gut kbd { background: #c94a0a; color: #fff; animation: none; }
@keyframes lauf-winken { 50% { translate: 0 5px; } }
/* On a phone a finger shows the stroke: it taps, or it leaves a trail to the side or downwards. */
.lauf-tipp .lauf-finger { position: absolute; left: -60px; top: 0; width: 120px; height: 120px; }
.lauf-tipp .lauf-finger svg { position: absolute; left: 30px; top: 34px; width: 72px; height: 72px; fill: #fff; stroke: #10183a; stroke-width: 1.7; }
.lauf-finger i { position: absolute; left: 33px; top: 16px; width: 48px; height: 48px; border-radius: 50%; background: rgb(201 74 10 / 0.5); }
.lauf-finger[data-zug="jump"] svg { animation: lauf-tippen 0.9s ease-in-out infinite; }
.lauf-finger[data-zug="jump"] i { animation: lauf-ring 0.9s ease-out infinite; }
.lauf-finger:is([data-zug="left"], [data-zug="right"], [data-zug="duck"]) i { width: 124px; height: 20px; left: -2px; top: 29px; border-radius: 10px; background: rgb(201 74 10 / 0.75); }
.lauf-finger[data-zug="duck"] i { transform: translateY(28px) rotate(90deg); }
.lauf-finger[data-zug="right"] svg { animation: lauf-rechts 1.1s ease-in-out infinite; }
.lauf-finger[data-zug="left"] svg { animation: lauf-rechts 1.1s ease-in-out infinite; --weg: -1; }
.lauf-finger[data-zug="duck"] svg { animation: lauf-runter 1.1s ease-in-out infinite; }
.lauf-gut .lauf-finger { opacity: 0; transition: opacity 0.15s; }
@keyframes lauf-tippen { 45% { translate: 0 -7px; scale: 0.92; } }
@keyframes lauf-ring { from { scale: 0.5; opacity: 1; } to { scale: 1.5; opacity: 0; } }
@keyframes lauf-rechts { 0% { translate: calc(var(--weg, 1) * -52px) 0; opacity: 0; } 20% { opacity: 1; } 75%, 100% { translate: calc(var(--weg, 1) * 52px) 0; opacity: 1; } }
@keyframes lauf-runter { 0% { translate: 0 -34px; opacity: 0; } 20% { opacity: 1; } 75%, 100% { translate: 0 44px; opacity: 1; } }

/* Pause and end: only letters above the scene, which the canvas darkens, and one button below the robot. */
.lauf-ende { position: absolute; left: 0; right: 0; top: clamp(66px, 11.5%, 116px); display: flex; flex-direction: column; align-items: center; color: #fff; text-align: center; text-shadow: 0 0 14px rgb(10 17 48 / 0.6); pointer-events: none; visibility: hidden; opacity: 0; transform: translateY(14px); }
.lauf-ende .lauf-oben { font-size: clamp(17px, 2.6vh, 22px); line-height: 1.3; font-weight: 500; color: #dbe4ff; }
.lauf-ende b { display: flex; font-size: clamp(52px, 13vh, 124px); line-height: 1.04; font-weight: 600; letter-spacing: -0.02em; transition: color 0.3s; }
.lauf-ende b span { display: inline-flex; justify-content: center; white-space: pre; }
.lauf-unten { margin-top: 6px; font-size: clamp(16px, 2.2vh, 19px); line-height: 1.4; font-weight: 500; }
.lauf-ende dl { display: flex; gap: clamp(24px, 3vw, 48px); margin: clamp(12px, 2.6vh, 24px) 0 0; }
.lauf-ende dl div { display: flex; flex-direction: column-reverse; }
.lauf-ende dt { font-size: 14px; line-height: 19px; color: #e4ebff; }
.lauf-ende dd { margin: 0; font-size: clamp(18px, 2.9vh, 26px); line-height: 1.25; font-weight: 600; }
.lauf-neues dd { color: #ffd45e; }
.lauf-ende [hidden] { display: none; }
.lauf-rekord[data-mode="over"] .lauf-unten { font-size: clamp(24px, 4vh, 36px); line-height: 1.2; font-weight: 600; color: #ffd45e; opacity: 0; }
.lauf-rekord.lauf-fertig[data-mode="over"] .lauf-unten { opacity: 1; animation: lauf-auf 0.5s cubic-bezier(0.2, 1.4, 0.4, 1); }
.lauf-rekord.lauf-fertig[data-mode="over"] b { color: #ffd45e; }
@keyframes lauf-auf { from { scale: 0.6; opacity: 0; } }
.lauf .lauf-los { position: absolute; left: 50%; bottom: max(18px, calc(var(--lauf-fuss) - 94px)); width: 264px; height: 54px; margin-left: -132px; gap: 12px; font-size: 19px; font-weight: 600; background: #c94a0a; color: #fff; visibility: hidden; opacity: 0; }
.lauf .lauf-los:hover { background: #b03f06; }
.lauf .lauf-los:focus-visible { outline-color: #fff; }
.lauf-los em { font-size: 14px; font-weight: 400; }
.lauf:is([data-mode="over"], [data-mode="pause"]) :is(.lauf-ende, .lauf-los) { visibility: visible; opacity: 1; transform: none; }
.lauf:is([data-mode="over"], [data-mode="pause"]) .lauf-ende { transition: opacity 0.2s, transform 0.3s ease-out; }
.lauf[data-mode="over"] .lauf-ende { transition-delay: 0.3s; }
.lauf[data-mode="over"] .lauf-los { transition: opacity 0.2s 0.3s, background 0.15s, scale 0.1s; }

/* A finger gets a taller target at the same place. */
@media (pointer: coarse) {
  .lauf .lauf-knopf { width: 44px; height: 44px; top: 10px; }
  .lauf .lauf-frage { right: 104px; }
  .lauf-hilfe > div { gap: 4px; }
}
@media (max-width: 640px) {
  .lauf-stand { left: 16px; top: 12px; }
  .lauf-stand b { font-size: 28px; line-height: 30px; }
  .lauf-stand span { font-size: 13px; line-height: 18px; }
  .lauf-auftrag { left: 16px; top: 98px; }
  .lauf-kurz .lauf-was { display: none; }
  .lauf-kurz .lauf-strich { grid-column: 2; width: 120px; }
  .lauf .lauf-knopf { top: 8px; }
  .lauf .lauf-exit { right: 6px; }
  .lauf .lauf-ton { right: 50px; }
  .lauf .lauf-frage { right: 94px; }
  .lauf-hilfe { bottom: 16px; }
  .lauf-hilfe > div { font-size: 14px; }
  .lauf-ende { top: clamp(92px, 13.5%, 118px); }
  .lauf-ende b { font-size: clamp(56px, 10.5vh, 92px); }
  .lauf-ende dl { gap: clamp(14px, 4.6vw, 22px); }
}
/* Little height: the number says it all. */
@media (max-height: 680px) {
  .lauf[data-mode="over"] .lauf-oben { display: none; }
  .lauf .lauf-los { height: 48px; }
}
/* A phone on its side: result and numbers side by side. */
@media (max-height: 480px) {
  .lauf-tipp { scale: 0.68; }
  .lauf-hilfe { bottom: 4px; }
  .lauf-hilfe > div { gap: 0; font-size: 13px; line-height: 17px; }
  .lauf-hilfe > div > span > svg { width: 24px; height: 24px; }
  .lauf-ende b { font-size: 52px; }
  .lauf-unten, .lauf-rekord[data-mode="over"] .lauf-unten { margin-top: 0; font-size: 15px; line-height: 20px; }
  .lauf-ende dl { margin-top: 6px; }
  .lauf-ende dl div { flex-direction: row-reverse; gap: 6px; align-items: baseline; }
  .lauf .lauf-los { height: 40px; bottom: 12px; font-size: 17px; }
}
/* Beside the score there is room for the title in a wide window only, so there the task moves up. */
@media (max-height: 480px) and (min-width: 641px) {
  .lauf-auftrag { top: 76px; }
  .lauf-ende { top: 46px; }
}
/* No room for both: the page takes its title away for the round, and the task stands in its place. */
@media (max-width: 640px) and (max-height: 400px) {
  .lauf-auftrag { top: 68px; }
  .lauf-ende { top: 46px; }
}
@media (prefers-reduced-motion: reduce) {
  .lauf *, .lauf *::before, .lauf *::after { transition: none !important; animation: none !important; }
}
`;
