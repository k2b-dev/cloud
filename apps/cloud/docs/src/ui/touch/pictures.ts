import { stillLife } from "./art";

// Three views of the same sample object. Use local images so each SVG has its own IDs.
const studio = `<defs>
 <linearGradient id="wall" x1="0" x2="1" y1="0" y2="0.5"><stop stop-color="#f2f0e8"/><stop offset="1" stop-color="#dfdfd1"/></linearGradient>
 <radialGradient id="floor" cx=".2" cy=".1" r=".95"><stop stop-color="#ede9df"/><stop offset="1" stop-color="#d7d4c8"/></radialGradient>
 <linearGradient id="glaze" x1="0" x2="1" y1=".4" y2=".6"><stop stop-color="#357068"/><stop offset=".13" stop-color="#86a9a0"/><stop offset=".26" stop-color="#88b3a5"/><stop offset=".52" stop-color="#518982"/><stop offset=".83" stop-color="#2c6967"/><stop offset=".94" stop-color="#285655"/><stop offset="1" stop-color="#41706c"/></linearGradient>
 <linearGradient id="gold"><stop stop-color="#ad854d"/><stop offset=".26" stop-color="#f8dfa5"/><stop offset=".55" stop-color="#e3c18b"/><stop offset=".9" stop-color="#b58c52"/><stop offset="1" stop-color="#d1ad71"/></linearGradient>
 <radialGradient id="shade"><stop stop-opacity=".24" stop-color="#484332"/><stop offset="1" stop-opacity="0" stop-color="#584f35"/></radialGradient>
 <path id="pot" d="M248 87Q253 119 257 141C263 185 178 201 178 277Q178 341 239 370Q300 384 361 370Q422 341 422 277C422 201 337 185 343 141L352 87Q302 98 248 87Z"/>
 <clipPath id="bodyCrop"><use href="#pot"/></clipPath>
 <radialGradient id="neck" cx=".35" cy=".2" r=".8">
   <stop stop-color="#aac8bf"/><stop offset=".6" stop-color="#457d75"/><stop offset="1" stop-color="#204947"/>
 </radialGradient>
 <radialGradient id="clay">
   <stop stop-color="#eee0c7"/><stop offset=".75" stop-color="#ddc8a9"/><stop offset="1" stop-color="#ae926f"/>
 </radialGradient>
 </defs>`;
const front = ` <rect width="600" height="460" fill="url(#wall)"/>
 <path fill="#fff" opacity=".24" d="M0 0H253L0 284Zm306 0h44L64 322H20Z"/>
 <path d="M0 324H600V460H0Z" fill="url(#floor)"/>
 <ellipse cx="360" cy="372" rx="194" ry="33" fill="url(#shade)"/>
 <ellipse cx="303" cy="372" rx="94" ry="13" fill="#534933" opacity=".18"/>
 <use href="#pot" fill="url(#glaze)"/>
 <g clip-path="url(#bodyCrop)">
 <path d="M251 84C269 170 277 165 241 204S180 307 258 374L267 378C213 317 217 239 268 197S282 154 276 80" fill="#fff8d5" opacity=".14"/>
 <path d="M352 87Q321 158 365 189T411 326L343 386H410L453 274L357 165Z" fill="#163935" opacity=".16"/>
 <g stroke="url(#gold)" fill="none">
 <path d="M189 197Q300 244 411 197M164 308Q295 363 436 308" stroke-width="10"/>
 <path d="M176 207Q300 261 424 207M164 294Q295 348 436 294" stroke-width="2"/>
 </g>
 <path d="M201 267q3-18 17-34" stroke="white" opacity=".25" stroke-linecap="round" stroke-width="6" fill="none"/>
 <path d="M239 370Q300 381 361 370L361 367Q300 376 239 367Z" fill="#233f35" opacity=".5"/>
 </g>
 <ellipse cx="300" cy="87" rx="54" ry="10" fill="url(#gold)"/><ellipse cx="300" cy="86" rx="48" ry="6.5" fill="#335955"/><path d="M252 86Q272 92 347 86" stroke="#1b4141" stroke-width="3" fill="none"/>
`;
const rim = `<rect width="600" height="460" fill="url(#floor)"/>
 <ellipse cx="350" cy="275" rx="245" ry="180" fill="url(#shade)"/>
 <g transform="translate(300 230)">
 <circle r="187" fill="url(#neck)"/>
 <circle r="155" stroke="url(#gold)" stroke-width="9" fill="none"/>
 <circle r="166" stroke="url(#gold)" stroke-width="2" fill="none"/>
 <circle r="127" fill="url(#glaze)"/>
 <circle r="102" fill="url(#neck)"/>
 <path d="M-167 15A168 168 0 0 1-47-161L-10-88Q-66-72-86 7Z" fill="#ffffec" opacity=".14"/>
 <circle r="84" fill="url(#gold)"/><circle r="76" fill="#315c57"/>
 <circle r="67" cy="7" fill="#173c39"/>
 <path d="M-71-52A88 88 0 0 1-21-85" fill="none" stroke="#fffde2" opacity=".55" stroke-linecap="round" stroke-width="5"/>
 </g>`;
const base = `<rect width="600" height="460" fill="url(#wall)"/>
 <g transform="translate(300 230) rotate(-12)">
 <circle r="285" fill="url(#neck)"/>
 <circle r="237" fill="none" stroke="url(#gold)" stroke-width="15"/>
 <circle r="219" fill="none" stroke="url(#gold)" stroke-width="3"/>
 <circle r="182" fill="#203936" opacity=".32" cy="5"/>
 <circle r="181" fill="url(#clay)"/><circle r="172" fill="#efe1cb"/>
 <circle r="149" fill="#937252"/><circle r="143" fill="url(#clay)" cy="3"/>
 <g fill="none" stroke="#895e3e" stroke-width="4" opacity=".79">
 <circle r="53"/><circle r="46" stroke-width="1.5"/>
 <path d="M-26 20H26M-20 11Q-14-12 0-27Q14-12 20 11M-19-4Q-4-10 14 2M0-23V12"/>
 </g></g>`;

function image(name: string, body: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1840" viewBox="0 0 600 460">${body}</svg>`;
  const src = "data:image/svg+xml," + encodeURIComponent(svg);
  return { name, src, thumbnail: src, file: { path: name + ".svg" } };
}
const vase = [image("Stoneware vase", studio + front), image("Glazed rim", studio + rim), image("Maker’s mark", studio + base)];
export const pictures = (item: { id: number; kind: string; name: string }) =>
  item.id === 0 ? vase : [image(item.name, stillLife(item.kind))];
