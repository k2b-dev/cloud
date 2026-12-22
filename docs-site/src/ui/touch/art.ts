const artData: Record<string, [string, string]> = {
  vase: [
    "#e8e7dc",
    `<path fill="#407777" d="M37 14h26l-3 19c0 9 18 13 18 30q0 12-14 21H36Q22 75 22 63c0-17 18-21 18-30Z"/><path fill="#78a399" d="M40 17h12v17c1 10-13 18-13 29q0 13 8 21H36C8 53 45 45 41 33Z"/><path d="M36 15h28M30 46q20 13 40 0M26 70q22 9 49 1" stroke="#e6c27f" stroke-width="4" fill="none"/>`,
  ],
  lamp: [
    "#ede7dd",
    `<rect x="47" y="35" width="6" height="44" fill="#806037"/><path fill="#a5844e" d="M25 86q3-10 25-11t25 11"/><path fill="#c3924e" d="M22 14h56l13 39H9Z"/><path fill="#e1b671" d="M30 14h34l6 39H17Z"/><path stroke="#967044" d="M75 50v17" stroke-width="2"/><circle fill="#855c38" cx="75" cy="68" r="3"/>`,
  ],
  chair: [
    "#efe2da",
    `<g stroke="#583924" stroke-width="6" stroke-linecap="round"><path d="m22 32 7 53m48-50-8 50M40 56l-1 27m25-23 13 22"/></g><rect x="16" y="12" width="60" height="42" rx="14" fill="#8f4536"/><path fill="#c77c59" d="M20 50h53l13 13H28Z"/><path fill="#a4583a" d="M16 45h56l-2 9H27L16 63ZM28 62h58v7H28z"/><path d="M44 21v19M55 21v19M33 21v19" stroke="#b2624e" stroke-width="2"/>`,
  ],
  picture: [
    "#e5e9e9",
    `<rect x="9" y="15" width="82" height="67" fill="#845929"/><rect x="13" y="19" width="74" height="59" fill="#c89d60"/><rect x="17" y="23" width="66" height="51" fill="#fdf5db"/><rect x="22" y="28" width="56" height="41" fill="#b5d3d5"/><circle cx="64" cy="41" r="8" fill="#ffda91"/><path fill="#4a7c74" d="m22 56 18-15 20 18 18-8v18H22Z"/><path fill="#6c988c" d="M22 59q20-9 56 6v4H22Z"/>`,
  ],
  clock: [
    "#e8e6e2",
    `<path fill="#976c42" d="M16 82h68v-8H16zm8-8V40a26 26 0 0 1 52 0v34"/><circle cx="50" cy="42" r="23" fill="#d0a458"/><circle cx="50" cy="42" r="19" fill="#fff5da"/><path d="M50 29v13l10 5" stroke="#5d4838" fill="none" stroke-width="3"/><circle cx="50" cy="42" r="3" fill="#624734"/>`,
  ],
  teapot: [
    "#e4e9ef",
    `<path stroke="#4e7090" stroke-width="7" d="M68 40C95 28 101 60 70 64" fill="none"/><path d="M34 30c-6 7-10 15-12 30L8 37H1q10 43 41 43h17c23-1 24-37 8-50" fill="#7092b3"/><path d="M30 28q19-22 40 0M22 54q27 18 54 0" fill="#4c7099" stroke="#486c8c" stroke-width="3"/><circle cx="50" cy="15" r="5" fill="#4c7099"/><path stroke="#e2e8de" stroke-width="4" d="M25 49q25 12 50 0M30 70q21 9 42-1" fill="none"/>`,
  ],
};
function cup(bg: string, fill: string, latte: boolean, small = false): [string, string] {
  return [
    bg,
    `<g transform="${small ? "translate(14 18) scale(.72)" : ""}"><ellipse cx="50" cy="75" rx="45" ry="12" fill="#bdad9e"/><ellipse cx="50" cy="72" rx="45" ry="11" fill="#fffaf4"/><path d="M69 40c28-9 24 24 0 21" fill="none" stroke="#fffaf4" stroke-width="7"/><path fill="#d3cbc3" d="M15 35h60c0 31-8 42-31 42S15 56 15 35"/><path fill="#fffdfa" d="M15 35h55q2 32-19 38-37 4-36-38"/><ellipse cx="45" cy="35" rx="30" ry="12" fill="#fffdfa"/><ellipse cx="45" cy="36" rx="26" ry="9" fill="${fill}"/>${latte ? '<path fill="#fff2db" d="M45 42c-32-14-4-14 0-9 7-5 29-3 0 9"/><path fill="none" stroke="#ca8952" d="M45 41q-9-5-7-8m7 8q9-4 8-8m-8 9v-9"/>' : '<ellipse cx="45" cy="36" rx="24" ry="7" fill="#55301f"/>'}</g>`,
  ];
}
Object.assign(artData, {
  espresso: cup("#f3e5db", "#b7743c", false, true),
  coffee: cup("#eee8dd", "#b97c41", false),
  latte: cup("#eedbd0", "#c78c56", true),
  tea: [
    "#e3ebe3",
    `<path d="M65 41q35-2 7 21" stroke="#688875" stroke-width="6" fill="none"/><path d="M19 30h53l-5 47H26Z" fill="#779c87"/><ellipse cx="45" cy="30" rx="27" ry="10" fill="#dce8da"/><ellipse cx="45" cy="31" rx="23" ry="7" fill="#bc8d41"/><path d="M39 29Q17 5 18 13q0 14 21 16m4-1Q56 5 64 10q5 14-21 18" fill="#588257"/><path d="M52 31q9-3 7 22" fill="none" stroke="#fcf1d7"/><rect x="52" y="53" width="13" height="15" fill="#f7eade"/>`,
  ],
  soda: [
    "#f5ecd4",
    `<path d="M24 17h50l-5 66H30Z" fill="#fcfcfc"/><path d="M29 36h41l-4 43H33Z" fill="#efb334"/><path d="m43 52 24-42 12-5" fill="none" stroke="#738966" stroke-width="3"/><g fill="#fff8d9" opacity=".8"><rect x="39" y="41" width="14" height="12" rx="3"/><rect x="49" y="58" width="16" height="13" rx="3"/></g><circle cx="30" cy="25" r="17" fill="#ffcf4c"/><circle cx="30" cy="25" r="13" fill="#fff2be"/><path d="M30 25l12 2M30 25l-9-8M30 25l-1 12M30 25l4-13" stroke="#e9b737" stroke-width="2"/>`,
  ],
  water: [
    "#dfecef",
    `<path d="M24 17h52l-5 67H29Z" fill="#fff"/><path d="M28 34q12-4 23 0t21 0l-4 46H32Z" fill="#97c4d6"/><path d="M33 20l5 57" fill="none" stroke="white" opacity=".6" stroke-width="5"/><g fill="#e3f6fa"><circle cx="46" cy="48" r="4"/><circle cx="58" cy="59" r="3"/><circle cx="47" cy="68" r="2"/></g>`,
  ],
  croissant: [
    "#f6eadb",
    `<path d="M11 68Q9 23 47 23t42 45l-4 6q-32-42-67 0Z" fill="#bd6e2c"/><path fill="#edb95e" d="M10 58q1-23 21-26l9 23-19 7Zm80 0Q89 35 69 32l-9 23 19 7Z"/><path d="M28 25q22-10 44 0L60 57H40Z" fill="#df9434"/><path d="M35 32q15-9 30-2m-26 8 20-2M16 52l9-10m58 9-9-10" fill="none" stroke="#ffe0a6" stroke-width="4" stroke-linecap="round"/>`,
  ],
  cake: [
    "#eee0d5",
    `<path d="M11 39h75v37H11Z" fill="#9d532c"/><path d="M11 44h75v10H11Zm0 17h75v7H11Z" fill="#f2bc76"/><path d="M10 36q22-20 38-15l39 15v12H10Z" fill="#fff7e2"/><path d="M11 38q42 5 75-1" fill="none" stroke="#e8d2b4" stroke-width="2"/><circle cx="42" cy="25" r="8" fill="#ab4540"/><path d="M42 22q3-9 10-12" stroke="#747e47" fill="none" stroke-width="3"/>`,
  ],
  cookie: [
    "#ede5dc",
    `<circle cx="50" cy="51" r="35" fill="#ae613c"/><circle cx="49" cy="47" r="34" fill="#d29456"/><path fill="#5a3023" d="m28 37 9-6 4 9-9 4zm25-19 7 7-6 4-6-4zm0 32 6-7 6 9-9 5zm18-17 6 4-5 6-7-5zM32 63l5-8 7 5-6 9zm14 7 9-4 1 8-7 2z"/>`,
  ],
});
function objectDrawing(kind: string) {
  const [, shape] = artData[kind];
  return `<ellipse fill="#251c12" opacity=".105" cx="50" cy="85" rx="33" ry="4"/>${shape}`;
}

export function thumbnail(kind: string) {
  const [color] = artData[kind];
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 100 100"><rect width="100" height="100" fill="${color}"/>${objectDrawing(kind)}</svg>`,
    )
  );
}

export function stillLife(kind: string) {
  const [color] = artData[kind];
  return `<rect width="600" height="460" fill="${color}"/><g transform="translate(70 0) scale(4.6)">${objectDrawing(kind)}</g>`;
}
