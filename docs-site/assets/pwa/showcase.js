import { art } from "./art.js";
import registry from "./catalog.json" with { type: "json" };
import { initialTheme, observeTheme, reflect } from "./host.js";
import { installInk } from "./ink.js";

const { chapters, flows, kinds, catalog, glyphs } = registry;
const keyOf = (item) => item.slug;

const icon = (n) => (n ? `<i class="ti ti-${n}" aria-hidden="true"></i>` : "");
const button = (id, label, pic, style = "", attrs = "") =>
  `<button type="button" class="${style}" data-cmd="${id}" ${attrs}>${icon(pic)}${label}</button>`;
const only = (id, label, pic, cls = "quiet", attrs = "") =>
  button(id, "", pic, cls + " icon", `aria-label="${esc(label)}" title="${esc(label)}" ${attrs}`);

const stock = [
  ["vase", "Vase aus Steinzeug", "Regal A2", "Lina Vogt"],
  ["lamp", "Messinglampe", "Regal A2", "Lina Vogt"],
  ["chair", "Polsterstuhl, Terrakotta", "Halle 1", "Lea Jordan"],
  ["picture", "Landschaft im Holzrahmen", "Wand 3", "Lina Vogt"],
  ["teapot", "Teekanne aus Porzellan", "Regal B4", "Tom Brandt"],
  ["clock", "Kleine Kaminuhr", "Regal B4", "Lea Jordan"],
  ["chair", "Stuhl mit Holzlehne", "Halle 1", "Tom Brandt"],
  ["vase", "Bodenvase, grün glasiert", "Halle 2", "Jona May"],
  ["lamp", "Tischlampe mit Stoffschirm", "Regal C2", "Tom Brandt"],
  ["picture", "Druck auf Büttenpapier", "Wand 3", "Lea Jordan"],
  ["teapot", "Blaue Henkelkanne", "Regal B4", "Lina Vogt"],
  ["clock", "Tischuhr aus Nussbaum", "Regal A2", "Jona May"],
].map(([kind, name, place, owner], i) => ({
  id: i,
  code: "R " + (4382 - i),
  kind,
  name,
  place,
  owner,
  hold: i === 3 || i === 7,
  done: false,
}));
const series = (name, n) => Array.from({ length: n }, (_, i) => name + (i + 1));
const storage = ["A", "B", "C", "D", "E", "F"]
  .flatMap((letter) => series("Regal " + letter, 6))
  .concat(series("Halle ", 4), series("Vitrine ", 4), series("Wand ", 6));
const samples = [
  ["vase", "Henkelvase", "Amphore", "Bodenvase", "Deckelvase", "Blumenvase", "Keramikvase", "Kleine Vase", "Kugelvase", "Studiovase"],
  [
    "clock",
    "Reisewecker",
    "Kaminuhr",
    "Tischuhr",
    "Kleine Pendeluhr",
    "Uhr im Holzgehäuse",
    "Standuhr",
    "Wecker",
    "Buffetuhr",
    "Rahmenuhr",
  ],
  [
    "picture",
    "Radierung",
    "Farbholzschnitt",
    "Kleine Landschaft",
    "Skizze",
    "Stadtansicht",
    "Lithografie",
    "Kupferstich",
    "Stillleben",
    "Pastellzeichnung",
  ],
  [
    "teapot",
    "Teekanne",
    "Kaffeekanne",
    "Sahnekännchen",
    "Porzellankanne",
    "Milchkännchen",
    "Kleine Kanne",
    "Mokkakanne",
    "Kanne mit Deckel",
    "Kanne",
  ],
  [
    "chair",
    "Armlehnstuhl",
    "Polsterstuhl",
    "Esszimmerstuhl",
    "Stuhl mit Lehne",
    "Sessel",
    "Küchenstuhl",
    "Salonstuhl",
    "Stuhl mit Polster",
    "Biedermeierstuhl",
  ],
  [
    "lamp",
    "Tischlampe",
    "Leselampe",
    "Kleine Leuchte",
    "Schreibtischleuchte",
    "Stehleuchte",
    "Messingleuchte",
    "Nachttischlampe",
    "Schirmlampe",
    "Tischleuchte",
  ],
];
const extraOwners = ["Hanna Sommer", "Juri Bach", "Toni Grün", "Ada Kern", "Nora Pfeil", "Karl Bauer", "Mara Bern"];
const extras = storage.filter((place) => !stock.some((r) => r.place === place) && !["Vitrine 4", "Wand 5", "Halle 4"].includes(place));
for (const [i, place] of [...extras, ...extras.slice(0, 13)].entries()) {
  const id = stock.length,
    [kind, ...names] = samples[i % 6];
  stock.push({
    id,
    kind,
    name: names[Math.floor(i / 6)],
    place,
    code: "R " + (4382 - id),
    owner: extraOwners[i % extraOwners.length],
    hold: i % 11 === 5,
    done: false,
  });
}
const placeWord = (value) =>
  value
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]/g, "")
    .replace(/0+([1-9])/g, "$1");
const notes = {
  vase: ["Steinzeug, grün glasiert", "28 cm hoch · Ø 19 cm", "In Seidenpapier wickeln und stehend übergeben."],
  lamp: ["Messing und Stoff", "46 cm hoch", "Leuchtmittel und Schirm zusammen mitgeben."],
  chair: ["Holz und Polster", "Sitzhöhe 45 cm", "Bitte zu zweit aus dem Regal nehmen."],
  picture: ["Holzrahmen mit Glas", "42 × 56 cm", "Glas mit Pappe schützen."],
  teapot: ["Porzellan, glasiert", "1,2 l", "Den Deckel separat einwickeln."],
  clock: ["Holz und Glas", "24 × 30 cm", "Der Schlüssel liegt im Fach auf der Rückseite."],
};
function pictureOf(item) {
  if (item.id !== 0) return art(item.kind);
  return `<svg viewBox="0 0 600 460" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Grün glasierte Vase mit zwei goldfarbenen Bändern">
 <defs>
 <linearGradient id="wall" x1="0" x2="1" y1="0" y2="0.5"><stop stop-color="#f2f0e8"/><stop offset="1" stop-color="#dfdfd1"/></linearGradient>
 <radialGradient id="floor" cx=".2" cy=".1" r=".95"><stop stop-color="#ede9df"/><stop offset="1" stop-color="#d7d4c8"/></radialGradient>
 <linearGradient id="glaze" x1="0" x2="1" y1=".4" y2=".6"><stop stop-color="#357068"/><stop offset=".13" stop-color="#86a9a0"/><stop offset=".26" stop-color="#88b3a5"/><stop offset=".52" stop-color="#518982"/><stop offset=".83" stop-color="#2c6967"/><stop offset=".94" stop-color="#285655"/><stop offset="1" stop-color="#41706c"/></linearGradient>
 <linearGradient id="gold"><stop stop-color="#ad854d"/><stop offset=".26" stop-color="#f8dfa5"/><stop offset=".55" stop-color="#e3c18b"/><stop offset=".9" stop-color="#b58c52"/><stop offset="1" stop-color="#d1ad71"/></linearGradient>
 <radialGradient id="shade"><stop stop-opacity=".24" stop-color="#484332"/><stop offset="1" stop-opacity="0" stop-color="#584f35"/></radialGradient>
 <path id="pot" d="M248 87Q253 119 257 141C263 185 178 201 178 277Q178 341 239 370Q300 384 361 370Q422 341 422 277C422 201 337 185 343 141L352 87Q302 98 248 87Z"/>
 <clipPath id="bodyCrop"><use href="#pot"/></clipPath>
 </defs>
 <rect width="600" height="460" fill="url(#wall)"/>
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
 </svg>`;
}

// The native click still decides whether a contact activated a row.
function detailFeedback(rows) {
  let pressed, until, timer;
  function clear() {
    clearTimeout(timer);
    pressed?.removeAttribute("data-press");
    pressed = null;
  }
  for (const button of rows.querySelectorAll("button")) {
    button.onpointerenter = (e) => button.toggleAttribute("data-over", e.pointerType === "mouse");
    button.onpointerleave = () => button.removeAttribute("data-over");
    button.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      clear();
      if (e.pointerType === "mouse") return;
      pressed = button;
      until = performance.now() + 90;
      button.setAttribute("data-press", "");
    };
    button.onpointercancel = clear;
    button.onpointerup = () => {
      if (pressed === button) timer = setTimeout(clear, Math.max(0, until - performance.now()));
    };
    button.onclick = (e) => {
      if (pressed !== button) return;
      const left = until - performance.now();
      clearTimeout(timer);
      if (left <= 0 || !e.detail) {
        clear();
        return;
      }
      // Only the remainder of a very short tap, never an extra wait on release.
      e.stopPropagation();
      timer = setTimeout(() => {
        clear();
        if (button.isConnected && !document.querySelector("dialog[open]")) action(button.dataset.cmd, button);
      }, left);
    };
  }
}

const touchOverlay = (() => {
  if (!matchMedia("(pointer:coarse)").matches) return false;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;width:64px;height:64px;overflow:scroll";
  document.body.append(probe);
  const overlay = probe.offsetWidth === probe.clientWidth;
  probe.remove();
  return overlay;
})();
function scrollHint(list) {
  if (touchOverlay) return;
  const root = list.parentElement;
  root.toggleAttribute("data-hint", true);
  let hide;
  list.addEventListener(
    "scroll",
    () => {
      clearTimeout(hide);
      const height = list.clientHeight,
        range = list.scrollHeight - height;
      if (range < 1) {
        root.removeAttribute("data-scrolling");
        return;
      }
      const track = height - 8,
        thumb = Math.min(track, Math.max(28, (track * height) / list.scrollHeight));
      const progress = Math.max(0, Math.min(1, list.scrollTop / range));
      const y = list.offsetTop + 4 + (track - thumb) * progress;
      root.style.setProperty("--thumb-h", thumb + "px");
      root.style.setProperty("--thumb-y", y + "px");
      root.toggleAttribute("data-scrolling", true);
      hide = setTimeout(() => root.removeAttribute("data-scrolling"), 500);
    },
    { passive: true },
  );
}

const byId = (id) => catalog.find((c) => c.id === id);
const chapter = (id) => chapters.find((g) => g[0] === id);

const findItem = (name) => catalog.find((it) => keyOf(it) === name || it.id === name);

const $ = (q) => document.querySelector(q),
  $$ = (q) => Array.from(document.querySelectorAll(q)),
  esc = (s) => String(s ?? "").replace(/[<>"'&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "&": "&amp;" })[c]);
const handlers = {};

const modal = $("#modal"),
  drawer = $("#drawer"),
  live = $("#live"),
  main = $("#main");
const inline = (id, label, pic, style = "", attrs = "") => button(id, esc(label), pic, style, attrs);
const plainLink = (name, caption, ico = "arrow-up-right") => `<a href="#${name}" class="inlineLink">${esc(caption)}${icon(ico)}</a>`;
const tag = (kind, full = true) => `<span class="flag" data-kind="${kind}">${full ? kinds[kind][0] : ""}</span>`;
const wrap = (...items) => `<div class="flex">${items.join("")}</div>`;
const stack = (...items) => `<div class="stack">${items.join("")}</div>`;
const hint = (text, pic = "info-circle", cls = "") => `<div class="notice ${cls}">${icon(pic)}<span>${esc(text)}</span></div>`;
const status = (text, cls = "") => `<span class="status ${cls}">${esc(text)}</span>`;
const titleLine = (name, extras = "") => `<div class="line"><strong>${esc(name)}</strong><div class="push">${extras}</div></div>`;
const simpleRow = (a, b) => `<div class="infoLine"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;
const onlyBtn = (cmd, label, pic) => only(cmd, label, pic, "quiet circle");
const openFlowBtn = (flow, label = "Im Ablauf öffnen") => inline("flow:" + flow, label, "arrow-up-right", "primary");
const searchBox = (id, label, placeholder, clear) =>
  `<div class="find">${icon("search")}<input id="${id}" aria-label="${label}" type="search" autocomplete="off" autocapitalize="off" placeholder="${placeholder}">${only("clear:" + id, "Suche leeren", "x", "quiet", clear ? "" : "hidden")}</div>`;
const switcher = (id, options, value = options[0][0], label = "Ansicht") =>
  `<div role="group" aria-label="${esc(label)}" class="segment">${options.map(([key, text]) => inline(id + ":" + key, text, "", "", `aria-pressed="${key === value}"`)).join("")}</div>`;
function markOption(el) {
  for (const child of el.parentNode.querySelectorAll("[aria-pressed]")) child.setAttribute("aria-pressed", String(child === el));
}
let toastTimer;
function hideSnack() {
  clearTimeout(toastTimer);
  $("#snack").hidden = true;
  $("#snack").replaceChildren();
}
function snack(label, pic = "check", after = "") {
  hideSnack();
  const root = $("#snack");
  root.innerHTML = icon(pic) + "<span>" + esc(label) + "</span>" + after + onlyBtn("dismiss", "Meldung schließen", "x");
  root.hidden = false;
  if (!after) toastTimer = setTimeout(hideSnack, 3500);
}
function pushFocus(el) {
  if (el?.isConnected) el.focus({ preventScroll: true });
}
function openModal(title, content, foot = "", cls = "", autofocus) {
  hideSnack();
  modal.className = cls;
  modal.innerHTML = `<div class="modalTop"><h2 id="modalHeading">${esc(title)}</h2>${onlyBtn("close", "Schließen", "x")}</div><div class="modalBody">${content}</div>${foot ? '<div class="modalFoot">' + foot + "</div>" : ""}`;
  if (!modal.open) modal.showModal();
  if (autofocus) pushFocus($(autofocus));
}
function closeModal() {
  if (modal.open) modal.close();
  modal.replaceChildren();
  modal.className = "";
}
function action(cmd, el) {
  const [id, ...args] = cmd.split(":");
  if (!handlers[id]) {
    throw new Error("Unbekannte Aktion " + id);
  }
  handlers[id](args.join(":"), el);
}
Object.assign(handlers, {
  drawer() {
    toggleNav(true);
  },
  drawerClose() {
    toggleNav(false);
  },
  dismiss: hideSnack,
  close: closeModal,
  clear(id) {
    const q = $("#" + id);
    q.value = "";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    q.focus();
  },
  theme() {
    setTheme(document.body.dataset.theme === "dark" ? "light" : "dark");
  },
  reset() {
    openModal(
      "Beispiele zurücksetzen?",
      `<p>Auswahl, Eingaben und Zeichnungen in dieser Werkstatt werden verworfen. Die Ansicht bleibt erhalten.</p>`,
      inline("close", "Abbrechen") + inline("doReset", "Zurücksetzen", "refresh", "primary"),
    );
  },
  doReset() {
    location.reload();
  },
  info(id) {
    const item = byId(id);
    openModal(
      item.title,
      stack(
        wrap(tag(item.kind), "<strong>" + esc(item.api) + "</strong>"),
        "<p>" + esc(item.reason) + "</p>",
        hint(kinds[item.kind][1], "bulb"),
        plainLink("bauplan", "Zum Bauplan", "arrow-right"),
      ),
      openFlowBtn(item.flow),
    );
  },
  flows() {
    openModal(
      "Abläufe ausprobieren",
      `<p class="muted">Jeder Start öffnet einen eigenen Durchlauf mit Beispieldaten.</p><div class="pickFlow">${flows.map(([key, title, pic, sub]) => button("flow:" + key, `<span><strong>${title}</strong><small>${sub}</small></span>${icon("chevron-right")}`, pic, "quiet")).join("")}</div>`,
    );
  },
});
function setTheme(theme) {
  document.body.dataset.theme = theme;
  const el = $("[data-cmd=theme]"),
    dark = theme === "dark";
  el.innerHTML = icon(dark ? "sun" : "moon");
  el.title = dark ? "Hell anzeigen" : "Dunkel anzeigen";
  el.setAttribute("aria-label", el.title);
}
function matchText(item, term) {
  const terms = term.trim().split(/\s+/).map(placeWord);
  const all = placeWord([item.title, item.id, item.api, item.reason, item.keywords, chapter(item.group)[1], kinds[item.kind][0]].join(" "));
  return terms.every((t) => all.includes(t));
}
const grouping = (list, id) => list.filter((item) => item.group === id);
const filterLabel = (count) => count + " " + (count === 1 ? "Baustein" : "Bausteine");

let picked = new Set([0, 2]),
  slots = new Set(),
  movedPlaces = stock.map((item) => item.place),
  completed = new Set(),
  tableTerm = "",
  sortDir = 0;
const articles = () => stock.filter((item) => !completed.has(item.id));
const shownArticles = () =>
  articles()
    .filter(
      (it) =>
        (!slots.size || slots.has(movedPlaces[it.id])) &&
        placeWord([it.code, it.name, it.owner, movedPlaces[it.id]].join(" ")).includes(placeWord(tableTerm)),
    )
    .sort((a, b) => sortDir * a.name.localeCompare(b.name, "de"));
const chosenIds = () => [...picked].filter((i) => !completed.has(i));
const ticketGuests = [
  ["Lina Vogt", "KA-1284", "LV"],
  ["Tom Brandt", "KA-1380", "TB"],
  ["Lea Jordan", "KA-1650", "LJ"],
];
let admitted = new Set([1]);
const drinks = [
  ["espresso", "Espresso", 240],
  ["latte", "Cappuccino", 370],
  ["tea", "Minztee", 350],
];
const quantities = [1, 2, 0];
const euros = (value) => (value / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const kindsOfIssue = [
  ["ok", "In Ordnung"],
  ["note", "Mangel"],
];
const stations = ["Eingang", "Fluchtweg", "Sanitärbereich", "Abschluss"];
let station = 0;
const keyboardExample = (scene = "mehrere", text = "Mehrfachauswahl mit Tastatur testen") =>
  button("flow:" + scene, text, "keyboard", "quiet");
const controls = (name, value, id, pic, end) =>
  button(
    id,
    `<span><small>${name}</small><strong>${esc(value)}</strong></span><span class="end">${end}${icon("chevron-right")}</span>`,
    pic,
    "datum",
  );
const tableTemplate =
  () => `<div class="tableTop">${searchBox("tFind", "Einträge suchen", "Suchen")}<span id="tCount" class="muted" role="status"></span>${button("filter", "<span>Ort</span>", "filter", "filterChip", 'aria-haspopup="dialog"')}</div>
<div class="tableBox"><div id="grid" role="region" aria-label="Einträge" tabindex="0"><table class="articleList">
 <thead><tr><th class="selCol" scope="col">${only("allRows", "Alle sichtbaren Einträge auswählen", "square", "quiet", 'role="checkbox" aria-checked="false"')}</th>
 <th scope="col" id="sortHead" aria-sort="none">${button("sort", "Name <span>" + icon("selector") + "</span>", "", "quiet")}</th><th scope="col" class="ownerCell">Kontakt</th><th class="placeCell" scope="col">Ort</th><th class="navCell" scope="col"><span class="sr">Details</span></th></tr></thead>
 <tbody></tbody></table><div id="tableEmpty" hidden></div></div><div class="floatCluster" id="tableActions"></div></div>`;
function checkboxState(el, on) {
  el.setAttribute("aria-checked", String(on));
  el.innerHTML = icon(on === "mixed" ? "square-minus" : on ? "square-check" : "square");
}
function updateTable(redraw = false) {
  const rows = shownArticles(),
    body = $("#grid tbody"),
    oldScroll = $("#grid").scrollTop;
  if (redraw) {
    body.innerHTML = rows
      .map(
        ({ id, name, kind, owner, code }) => `<tr data-row="${id}">
   <td class="selCol">${only("pick:" + id, "Auswahl für " + name, "square", "quiet", 'role="checkbox" aria-checked="false"')}</td>
   <td><div class="item">${art(kind)}<span><strong>${esc(name)}</strong><small>${code}<span class="smallPlace"> · ${esc(movedPlaces[id])}</span></small></span></div></td>
   <td class="ownerCell">${owner}</td><td class="placeCell">${movedPlaces[id]}</td>
   <td class="navCell">${only("showEntry:" + id, "Details zu " + name, "chevron-right", "rowGo")}</td></tr>`,
      )
      .join("");
    $("#grid").scrollTop = oldScroll;
  }
  for (const row of body.rows) {
    const on = picked.has(+row.dataset.row);
    row.toggleAttribute("data-selected", on);
    checkboxState(row.querySelector("[role=checkbox]"), on);
  }
  const n = rows.filter((it) => picked.has(it.id)).length,
    total = chosenIds().length;
  const check = $("[data-cmd=allRows]");
  checkboxState(check, n === 0 ? false : n === rows.length ? true : "mixed");
  check.disabled = !rows.length;
  $("#tCount").textContent = rows.length + " Einträge";
  const filter = $(".tableTop [data-cmd=filter]");
  filter.querySelector("span").textContent = slots.size ? slots.size + " Orte" : "Ort";
  filter.classList.toggle("applied", !!slots.size);
  filter.setAttribute("aria-label", slots.size ? "Ort filtern, " + slots.size + " gewählt" : "Ort filtern");
  $("#tableEmpty").hidden = rows.length > 0;
  $("#tableEmpty").innerHTML = stack(
    "<strong>" + (articles().length ? "Keine passenden Einträge" : "Alle Einträge bearbeitet") + "</strong>",
    inline("clearTable", articles().length ? "Filter und Suche leeren" : "Beispiel neu starten", "refresh"),
  );
  $("#tableActions").hidden = !total;
  $("#grid").classList.toggle("space", !!total);
  const bar = () =>
    `<div class="selection">${onlyBtn("unpick", "Auswahl aufheben", "x")}<strong>${total} gewählt</strong>${only("moveBatch", "Ort ändern", "map-pin", "circle")}${inline("handout", "Auswählen", "check", "primary")}</div>`;
  $("#tableActions").innerHTML = total ? bar() : "";
  $("#selectionDemo").innerHTML = total ? bar() : inline("pickSample", "Einträge auswählen", "square-check", "primary");
  $("#selectionText").textContent = total
    ? chosenIds()
        .map((i) => stock[i].name)
        .join(" · ")
    : "Ohne Auswahl bleibt die Arbeitsfläche frei.";
  $("#speak").textContent = total + " Einträge gewählt";
}
function renderGuests() {
  $("#guestList").innerHTML = ticketGuests
    .map(([name, ticket, initial], i) =>
      button(
        "guest:" + i,
        `<span class="initial">${initial}</span><span class="grow"><strong>${name}</strong><small>${ticket}</small></span>${status(admitted.has(i) ? "Im Haus" : "Erwartet", admitted.has(i) ? "ok" : "")}${icon("chevron-right")}`,
        "",
        "guestRow quiet",
      ),
    )
    .join("");
}
function changeDrink(index, delta = 0) {
  quantities[index] = Math.max(0, quantities[index] + delta);
  let sum = 0,
    all = 0;
  for (const [i, [, name, price]] of drinks.entries()) {
    const n = quantities[i],
      add = $('[data-cmd="plus:' + i + '"]');
    sum += price * n;
    all += n;
    add.querySelector("b").textContent = n;
    add.querySelector("b").hidden = n === 0;
    add.setAttribute("aria-label", name + " für " + euros(price) + " hinzufügen, " + n + " auf dem Bon");
    $("#qty" + i).textContent = n;
    $('[data-cmd="less:' + i + '"]').disabled = !n;
  }
  $("#total").textContent = euros(sum);
  $("#drinkTotal").textContent = all + " Getränke · " + euros(sum);
}
function renderSteps() {
  $("#stations").innerHTML = stations
    .map(
      (s, i) =>
        `<li ${station === i ? 'aria-current="step"' : ""} data-step="${i < station ? "done" : i === station ? "current" : "next"}"><span>${i < station ? icon("check") : i + 1}</span>${s}</li>`,
    )
    .join("");
  $("[data-cmd=prev]").disabled = !station;
  $("[data-cmd=next]").innerHTML = station === stations.length - 1 ? icon("refresh") + "Neu starten" : "Weiter" + icon("chevron-right");
  $("#stage").textContent = station + 1 + " von " + stations.length + " · " + stations[station];
}
function renderResults() {
  const q = $("#searchDemo").value,
    items = stock.filter((it) => placeWord(it.name + " " + it.code).includes(placeWord(q)));
  $("#findTotal").textContent = items.length + " Treffer";
  $("#findList").innerHTML =
    items
      .map((it) => button("showEntry:" + it.id, art(it.kind) + "<span>" + esc(it.name) + "</span>" + icon("chevron-right"), "", "quiet"))
      .join("") || hint("Keine Treffer. Versuche es mit „Vase“.", "search-off");
}
const blankState = (title, desc, pic, cta = "") =>
  `<div class="emptyState">${icon(pic)}<strong>${esc(title)}</strong><p>${esc(desc)}</p>${cta}</div>`;
const states = [
  ["loading", "Laden"],
  ["empty", "Leer"],
  ["none", "Kein Treffer"],
  ["error", "Fehler"],
  ["success", "Erledigt"],
];
function displayState(key) {
  const output = $("#stateDemo");
  for (const el of $$('[data-cmd^="state:"]')) el.setAttribute("aria-pressed", String("state:" + key === el.dataset.cmd));
  output.innerHTML = {
    loading: blankState(
      "Einträge werden geladen",
      "Die Liste erscheint, sobald die Antwort vorliegt.",
      "loader-2",
      inline("simulate", "Laden abschließen", "check"),
    ),
    empty: blankState(
      "Noch keine Einträge",
      "Beginne mit einem neuen Eintrag.",
      "package",
      inline("go:liste", "Liste öffnen", "arrow-right"),
    ),
    none: blankState(
      "Kein Treffer für „Glaskrug“",
      "Prüfe den Suchbegriff oder leere die Suche.",
      "search-off",
      inline("restored", "Suche leeren", "x"),
    ),
    error: blankState(
      "Liste nicht erreichbar",
      "Die Auswahl bleibt erhalten.",
      "alert-circle",
      inline("simulate", "Erneut versuchen", "refresh", "primary"),
    ),
    success: blankState("Erledigt", "Die Änderungen wurden übernommen.", "circle-check", inline("go:liste", "Liste öffnen", "arrow-right")),
  }[key];
}
function restored() {
  $("#stateDemo").innerHTML = stack(
    titleLine("Einträge geladen", status(stock.length + " Einträge", "ok")),
    `<div class="item">${art("vase")}<strong>Vase aus Steinzeug</strong></div>`,
    plainLink("tabelle", "Zur vollständigen Liste", "arrow-right"),
  );
}
function signatureUI() {
  return `<div class="line flex"><p>Zum Testen hier zeichnen oder einen Beispielnamen eingeben.</p>${switcher(
    "signMode",
    [
      ["draw", "Zeichnen"],
      ["name", "Tippen"],
    ],
    "draw",
    "Unterschrift eingeben",
  )}</div><div id="formError"></div>
 <div id="drawMode" class="stack"><div class="pad"><div class="prompt">Mit Finger oder Stift unterschreiben</div><svg id="ink" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Unterschriftsfeld"></svg></div>
 <div class="flex"><small id="sigStatus" role="status"></small><span class="push"></span>${only("undo", "Letzten Strich zurücknehmen", "arrow-back-up")}${only("erase", "Zeichnung löschen", "trash")}${inline("submit", "Übernehmen", "check", "primary")}</div></div>
 <div id="typeMode" class="stack" hidden><label for="sigName">Beispielname</label><input id="sigName" class="text" autocomplete="off" placeholder="Lina Vogt">${inline("typed", "Name übernehmen", "check", "primary", "disabled")}</div>
 <small id="sigResult">Nur Beispieldaten verwenden. Die Eingabe wird nicht übertragen.</small>`;
}
const labelField = (id, title, required) =>
  `<label class="fieldLine" for="${id}"><strong>${title}</strong><small>${required ? "Pflichtfeld" : "Optional"}</small></label>`;
const ui = {
  tabelle: tableTemplate,
  auswahlleiste: () =>
    stack('<p id="selectionText"></p>', '<div id="selectionDemo"></div>', plainLink("tabelle", "Table öffnen", "arrow-up")),
  gaeste: () => '<div id="guestList"></div>',
  kacheln: () =>
    stack(
      `<div class="drinks">${drinks.map(([kind, name, price], i) => button("plus:" + i, art(kind) + `<strong>${name}</strong><small>${euros(price)}</small><b></b>`, "", "drink")).join("")}</div>`,
      '<strong id="drinkTotal" role="status"></strong>',
    ),
  menge: () =>
    `<div class="amounts">${drinks.map(([, name], i) => `<div class="line"><span>${name}</span>${only("less:" + i, name + " entfernen", "minus", "circle push")}<b id="qty${i}"></b>${only("more:" + i, name + " hinzufügen", "plus", "circle")}</div>`).join("")}${titleLine("Summe", '<strong id="total" role="status"></strong>')}</div>`,
  suche: () =>
    stack(
      '<div class="line">' + searchBox("searchDemo", "Suchen", "Name oder Nummer") + '<small id="findTotal" role="status"></small></div>',
      '<div id="findList" role="region" aria-label="Treffer"></div>',
    ),
  mehrfach: () =>
    stack(
      titleLine("Ort", "<small>50 Orte</small>"),
      '<div id="filterSample"></div>',
      '<p id="filterDescription"></p>',
      wrap(inline("many", "Mit 6 Orten testen", "list-check", "primary"), plainLink("tabelle", "Zur Tabelle", "arrow-up")),
    ),
  ort: () =>
    stack(
      `<div class="item">${art("vase")}<span><strong>Vase aus Steinzeug</strong><small>R 4382</small></span></div>`,
      titleLine("Ort", '<span id="currentPlace"></span>'),
      inline("move", "Ort ändern", "map-pin", "primary"),
    ),
  tastatur: () =>
    stack(
      '<div class="keyboardArt" aria-hidden="true"><div><i></i><i></i><i></i><i></i><i></i><i></i></div><div>' +
        Array.from({ length: 28 }, () => "<i></i>").join("") +
        "</div></div>",
      "<p>Öffne einen Ablauf und tippe in die Suche. Prüfe, wie viel bei eingeblendeter Tastatur sichtbar bleibt.</p>",
      keyboardExample(),
      keyboardExample("umlagern", "Ort ändern mit Tastatur"),
    ),
  artikelbild: () =>
    `<button type="button" class="picture" data-cmd="zoom" aria-label="Bild der Vase vergrößern">${pictureOf(stock[0])}<span>${icon("arrows-maximize")}</span></button>`,
  steckbrief: () =>
    stack(
      wrap(status("Freigegeben", "ok"), "<small>R 4382</small>"),
      '<p class="bigTitle">Vase aus Steinzeug</p>',
      "<div>" + simpleRow("Material", notes.vase[0]) + simpleRow("Maße", notes.vase[1]) + "</div>",
      inline("showEntry:0", "Detail öffnen", "chevron-right", "primary"),
    ),
  detailzeilen: () =>
    `<div class="basics">${controls("Ort", movedPlaces[0], "move", "map-pin", "Ändern")}${controls("Kontakt", "Lina Vogt", "owner", "user", "Einträge")}</div>`,
  verlauf: () =>
    stack(
      hint(notes.vase[2], "package"),
      `<details class="past"><summary>Verlauf ${icon("chevron-down")}</summary><div id="history">${simpleRow("18. Dezember", "Freigegeben")}${simpleRow("16. Dezember", "Im Regal A2 eingelagert")}</div></details>`,
    ),
  kopf: () =>
    stack(
      `<div class="mockHead">${icon("package-export")}<strong>Einträge</strong>${only("headerSearch", "In Einträge suchen", "search", "quiet push", 'aria-expanded="false"')}${onlyBtn("filter", "Einträge filtern", "filter")}</div>`,
      '<div id="headerResult" hidden>' +
        searchBox("headerInput", "Einträge durchsuchen", "Suchen") +
        '<p id="headerCount" role="status"></p></div>',
      "<small>Suche und Filter öffnen sich bei Bedarf.</small>",
    ),
  navigation: () => `<div id="navExample"></div>`,
  schritte: () =>
    stack(
      '<ol id="stations" aria-label="Prüfpunkte"></ol>',
      wrap(
        only("prev", "Vorheriger Prüfpunkt", "chevron-left", "circle"),
        '<span id="stage" role="status"></span>',
        inline("next", "Weiter", "chevron-right", "primary push"),
      ),
    ),
  felder: () =>
    stack(
      labelField("person", "Vor- und Nachname", true),
      '<input class="text" type="text" autocomplete="off" id="person" placeholder="Zum Beispiel Lina Vogt" required aria-describedby="nameHint"><small id="nameHint" role="status">Bitte nur Beispieldaten eingeben.</small>',
      inline("validate", "Angaben prüfen", "check", "primary"),
    ),
  notiz: () =>
    stack(
      labelField("noteInput", "Anmerkung", false),
      '<textarea class="text" id="noteInput" rows="2" placeholder="Was ist aufgefallen?"></textarea>',
      wrap(inline("noteCancel", "Abbrechen"), inline("noteSave", "Übernehmen", "check", "primary")),
      '<small id="noteStatus" role="status">Kein Eintrag</small>',
    ),
  wahl: () =>
    `<fieldset><legend>Fluchtweg frei?</legend>${kindsOfIssue.map(([val, name], i) => `<label class="check"><input type="radio" name="check" value="${val}" ${!i ? "checked" : ""}>${name}</label>`).join("")}</fieldset><label class="check separator"><input type="checkbox" id="doubleCheck">Vom Team geprüft</label><small id="choiceResult" role="status">In Ordnung · Prüfung offen</small>`,
  umschalter: () =>
    stack(
      switcher(
        "viewGuests",
        [
          ["all", "Alle"],
          ["here", "Im Haus"],
          ["out", "Erwartet"],
        ],
        "all",
        "Gäste filtern",
      ),
      '<div id="guestFilter"></div>',
    ),
  unterschrift: signatureUI,
  scanner: () =>
    `<div class="scanner"><div class="scanArea">${icon("qrcode")}<small>Simulierte Kamera</small></div>${stack(wrap(inline("scan:0", "Ticket testen", "scan", "primary"), inline("scan:1", "Schon benutzt")), `<div class="line"><input class="text" id="code" aria-label="Ticketnummer" placeholder="KA-1650" autocomplete="off">${inline("scan:manual", "Prüfen")}</div>`, '<div id="codeResult" role="status">Ticket auswählen oder die Nummer eingeben.</div>')}</div>`,
  tasten: () =>
    stack(
      wrap(
        inline("busy", "Speichern", "check", "primary"),
        inline("skip", "Abbrechen"),
        only("favorite", "Als Favorit markieren", "star", "circle", 'aria-pressed="false"'),
      ),
      wrap(inline("delete", "Entfernen", "trash", "primary danger"), inline("locked", "Gesperrt", "lock", "", "disabled")),
      '<small id="actionResult" role="status">Die Hauptaktion zeigt beim Speichern den Wartezustand.</small>',
    ),
  bestaetigen: () =>
    stack(
      titleLine("Bon 24", status("Offen", "ok")),
      simpleRow("2 × Cappuccino", euros(740)),
      inline("confirm", "Bon abschließen", "receipt", "primary"),
      '<small id="payState" role="status">Die Zahlung ist simuliert.</small>',
    ),
  meldung: () =>
    stack(
      titleLine("Teekanne aus Porzellan"),
      '<div id="toastState"></div>',
      inline("toggleDone", "Als mitgegeben markieren", "check", "primary"),
    ),
  hinweis: () =>
    stack(
      switcher(
        "notice",
        [
          ["info", "Hinweis"],
          ["ask", "Rückfrage"],
          ["lock", "Rechte"],
        ],
        "info",
        "Hinweisart",
      ),
      '<div id="noticeSample"></div>',
    ),
  zustaende: () => stack(switcher("state", states, "error", "Listenzustand"), '<div id="stateDemo" role="status"></div>'),
  ausgang: () => stack('<div id="uncertain" role="status"></div>', inline("probe", "Stand prüfen", "refresh", "primary")),
  beleg: () =>
    stack(
      titleLine("Zusammenfassung", "<small>2 Artikel</small>"),
      stock
        .slice(0, 2)
        .map((it) => `<div class="item">${art(it.kind)}<span><strong>${it.name}</strong><small>${it.code}</small></span></div>`)
        .join(""),
      inline("go:unterschrift", "Weiter", "arrow-right", "primary"),
    ),
  gast: () => '<div id="handover"></div>',
  zugang: () =>
    stack(
      switcher(
        "access",
        [
          ["ready", "Team aktiv"],
          ["lost", "Ohne Netz"],
          ["locked", "Gesperrt"],
        ],
        "ready",
        "Gerätezustand",
      ),
      '<div id="device"></div>',
      "<small>Simulation ohne Anmeldung. Ein ausgeblendetes Menü allein schützt keine Daten.</small>",
    ),
};

let placeDraft = new Set(),
  moveIds = [],
  onlySet = false,
  priorQuery = "",
  selectedTarget = "",
  placeMode = "",
  filterSource = "";
const rowCount = (place) => articles().filter((it) => movedPlaces[it.id] === place).length;
function syncPlaces() {
  $("#currentPlace").textContent = movedPlaces[0];
  $(".basics .datum strong").textContent = movedPlaces[0];
  const n = slots.size,
    chosen = articles().filter((r) => !slots.size || slots.has(movedPlaces[r.id])).length;
  $("#filterSample").innerHTML = wrap(
    button("filter", n ? n + " gewählt" : "Alle Orte", "map-pin", "filterChip applied"),
    n ? inline("removeFilter", "Zurücksetzen", "x", "quiet") : "",
  );
  $("#filterDescription").textContent =
    chosen + " Einträge" + (n === 1 ? " · " + [...slots][0] : n > 1 ? " an " + n + " Orten" : " ohne Einschränkung") + ".";
  $("#headerCount").textContent = filteredHeader() + " passende Einträge";
}
function filteredHeader() {
  const term = placeWord($("#headerInput").value);
  return articles().filter((it) => (!slots.size || slots.has(movedPlaces[it.id])) && placeWord(it.name + " " + it.code).includes(term))
    .length;
}
function placeDialog(mode, ids = [], source = "") {
  placeMode = mode;
  moveIds = ids;
  onlySet = false;
  selectedTarget = "";
  priorQuery = "";
  filterSource = source;
  const multi = placeMode === "multi";
  placeDraft = source === "many" ? new Set(["Regal A2", "Regal B4", "Halle 1", "Regal A3", "Regal A4", "Regal A1"]) : new Set(slots);
  modal.className = "places " + mode;
  modal.innerHTML = `<h2 class="sr" id="modalHeading">${multi ? "Nach Orten filtern" : "Ort ändern"}</h2><div class="placeTop">${searchBox("placeInput", "Ort suchen", "Ort suchen")}${onlyBtn("close", "Schließen", "x")}</div>
 <div class="listArea"><div id="placesList" tabindex="0" role="region" aria-label="Orte"></div><div class="floatCluster" id="placeCommit"></div></div>
 ${multi ? `<div class="placeBottom">${button("onlySet", "Gewählt", "list-check", "quiet", 'aria-pressed="false"')}${onlyBtn("clearSet", "Alle Orte abwählen", "filter-off")}${inline("applySet", "Anzeigen", "", "primary push")}</div>` : ""}`;
  if (!modal.open) modal.showModal();
  $("#placeInput").oninput = () => {
    if (onlySet) onlySet = false;
    if (!multi) selectedTarget = "";
    listSlots(true);
  };
  modal.onkeydown = placeKeys;
  listSlots(true);
  scrollHint($("#placesList"));
  pushFocus($("#placeInput"));
  fitDialogs();
}
function placeKeys(e) {
  if (!modal.classList.contains("places") || e.isComposing) return;
  const input = $("#placeInput"),
    items = [...modal.querySelectorAll(".slot:enabled")];
  if (e.key === "Escape" && input.value) {
    e.preventDefault();
    e.stopPropagation();
    handlers.clear("placeInput");
    return;
  }
  if (e.target === input) {
    if (e.key === "Enter" && items.length === 1) {
      e.preventDefault();
      items[0].click();
      return;
    }
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    (e.key === "ArrowDown" ? items[0] : items.at(-1))?.focus();
    return;
  }
  const i = items.indexOf(e.target);
  if (i === -1) return;
  const cols = matchMedia("(min-width:566px)").matches ? 2 : 1,
    step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
  if (!step && e.key !== "Home" && e.key !== "End") return;
  e.preventDefault();
  const index = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : i + step;
  if (index < 0) input.focus();
  else items[Math.min(items.length - 1, index)].focus();
}
function listSlots(reset = false, focus = "") {
  const query = $("#placeInput"),
    term = placeWord(query.value),
    list = $("#placesList"),
    multi = placeMode === "multi",
    count = placeDraft.size,
    was = list.scrollTop;
  const matches = storage.filter((key) => (!onlySet || placeDraft.has(key)) && placeWord(key).includes(term));
  const active = multi ? "" : moveIds.every((i) => movedPlaces[i] === movedPlaces[moveIds[0]]) ? movedPlaces[moveIds[0]] : "";
  list.innerHTML =
    matches
      .map((key) => {
        const selected = multi ? placeDraft.has(key) : key === selectedTarget,
          old = key === active;
        const control = multi ? 'role="checkbox" aria-checked="' + selected + '"' : 'aria-pressed="' + selected + '"';
        const amount = rowCount(key);
        return button(
          "slot:" + storage.indexOf(key),
          `<span>${esc(key)}</span>${multi ? "<small>" + amount + "</small>" : old ? "<small>Aktuell</small>" : ""}`,
          selected ? (multi ? "square-check" : "circle-check") : multi ? "square" : "map-pin",
          "slot quiet",
          control + (old ? " disabled" : ""),
        );
      })
      .join("") ||
    `<div class="placeEmpty">${blankState("Kein Ort gefunden", onlySet ? "Keine Auswahl mehr." : "Mit „A2“ oder „Halle“ weitersuchen.", "search-off", inline(onlySet ? "onlySet" : "clear:placeInput", onlySet ? "Alle Orte" : "Suche leeren", "x"))}</div>`;
  if (multi) {
    const show = $("[data-cmd=onlySet]");
    show.innerHTML = icon(onlySet ? "list" : "list-check") + (onlySet ? "Alle 50" : count + " gewählt");
    show.setAttribute("aria-pressed", String(onlySet));
    show.disabled = !count && !onlySet;
    $("[data-cmd=clearSet]").disabled = !count;
    const total = articles().filter(
      (r) =>
        (!count || placeDraft.has(movedPlaces[r.id])) &&
        placeWord([r.code, r.name, r.owner, movedPlaces[r.id]].join(" ")).includes(placeWord(tableTerm)),
    ).length;
    $("[data-cmd=applySet]").textContent = total + " anzeigen";
  } else {
    const floating = $("#placeCommit");
    floating.hidden = !selectedTarget;
    list.classList.toggle("space", !!selectedTarget);
    floating.innerHTML = selectedTarget
      ? `<div class="selection"><strong>${esc(selectedTarget)}</strong>${inline("applyMove", "Ort ändern", "check", "primary", 'aria-label="Ort ändern zu ' + esc(selectedTarget) + '"')}</div>`
      : "";
  }
  if (focus) {
    const next = modal.querySelector('[data-cmd="' + focus + '"]');
    pushFocus(next || $("#placeInput"));
  }
  list.scrollTop = reset ? 0 : was;
}
function finishFilter() {
  const old = [...slots];
  slots = new Set(placeDraft);
  if (old.length !== slots.size || old.some((place) => !slots.has(place))) picked.clear();
  closeModal();
  syncPlaces();
  updateTable(true);
  $("#grid").scrollTop = 0;
  if (filterSource) snack($("#filterDescription").textContent, "filter");
  if (old.join("|") !== [...slots].join("|")) $("#speak").textContent = $("#filterDescription").textContent;
}
let placeUndo = null;
function saveMove(undo = false) {
  const ids = undo ? placeUndo.map((change) => change[0]) : moveIds;
  if (!undo) placeUndo = ids.map((i) => [i, movedPlaces[i]]);
  for (const [idx, id] of ids.entries()) movedPlaces[id] = undo ? placeUndo[idx][1] : selectedTarget;
  if (ids.includes(0)) $("#history").insertAdjacentHTML("afterbegin", simpleRow("Gerade eben", "Nach " + movedPlaces[0] + " umgelagert"));
  closeModal();
  syncPlaces();
  updateTable(true);
  if (undo) {
    placeUndo = null;
    snack("Ort wiederhergestellt.");
    return;
  }
  snack(ids.length + " Einträge in " + selectedTarget, "map-pin", inline("undoMove", "Rückgängig", "", "quiet"));
}
let noteSaved = "",
  isDone = false,
  busyTimer,
  probeStep = 0,
  guestView = "all";
function renderGuestsFilter() {
  const guests = ticketGuests.filter((_, i) => guestView === "all" || (guestView === "here") === admitted.has(i));
  $("#guestFilter").innerHTML = guests.map(([name, ticket]) => simpleRow(name, ticket)).join("") || hint("Keine passenden Gäste.", "users");
}
function onGuest(i) {
  if (!ticketGuests[i]) return;
  const [name, ticket] = ticketGuests[i],
    already = admitted.has(i);
  openModal(
    name,
    stack(
      titleLine(ticket, status(already ? "Im Haus" : "Erwartet", already ? "ok" : "")),
      hint(already ? "Dieses Ticket wurde bereits verwendet." : "Das Ticket ist gültig.", already ? "alert-circle" : "circle-check"),
    ),
    already ? inline("close", "Schließen") : inline("admit:" + i, "Einlass bestätigen", "check", "primary"),
  );
}
function scanTicket(code) {
  const value = code === "manual" ? $("#code").value.trim().toUpperCase() : ticketGuests[+code][1];
  const at = ticketGuests.findIndex(([, number]) => number === value),
    guest = ticketGuests[at];
  $("#codeResult").innerHTML =
    at < 0
      ? hint("Ticket nicht gefunden. Prüfe die Nummer.", "alert-circle", "warn")
      : admitted.has(at)
        ? hint(guest[0] + " · Ticket bereits verwendet.", "alert-circle", "warn")
        : wrap(status("Gültig", "ok"), "<strong>" + guest[0] + "</strong>", inline("admit:" + at, "Einlassen", "check", "primary"));
}
function updateDone() {
  $("#toastState").innerHTML = status(isDone ? "Abgeschlossen" : "Bereit", isDone ? "ok" : "");
  $("[data-cmd=toggleDone]").textContent = isDone ? "Wieder öffnen" : "Als erledigt markieren";
}
function displayNotice(key) {
  $("#noticeSample").innerHTML = {
    info: hint("Deine Änderungen sind als Entwurf gespeichert.", "info-circle"),
    ask: hint("Bitte prüfe die offenen Angaben vor dem Speichern.", "alert-triangle", "warn"),
    lock: hint("Zum Bearbeiten fehlt dir die Berechtigung.", "lock"),
  }[key];
}
function updateProbe() {
  $("#uncertain").innerHTML = [
    hint("Verbindung beim Speichern verloren. Die Bestätigung fehlt.", "wifi-off", "warn"),
    hint("Geprüft. Der Beleg wurde noch nicht gespeichert.", "file-check"),
    hint("Der Beleg wurde einmal gespeichert.", "circle-check"),
  ][probeStep];
  const el = $("[data-cmd=probe]");
  el.innerHTML = icon(probeStep === 2 ? "rotate" : "refresh") + ["Stand prüfen", "Erneut übertragen", "Störung wiederholen"][probeStep];
}
let handStep = 0;
function renderHand() {
  const [pic, role, title, mainText, call] = [
    ["users", "Team", "Gerät vorbereiten", "Nur der ausgewählte Beleg wird gezeigt.", "An Gast übergeben"],
    ["signature", "Gast", "Empfang bestätigen", "Beleg mit 2 Einträgen. Das Team-Menü bleibt verborgen.", "Beispiel abschließen"],
    ["device-tablet", "Rückgabe", "Vielen Dank", "Bitte gib das iPad an das Team zurück.", "Zurück zum Team"],
  ][handStep];
  $("#handover").innerHTML = stack(
    wrap(icon(pic), status(role)),
    `<strong>${title}</strong><p>${mainText}</p>`,
    inline("handStep", call, "arrow-right", "primary"),
  );
}
function deviceMode(mode) {
  $("#device").innerHTML = {
    ready: hint("Dieses iPad ist für das Team freigegeben.", "circle-check"),
    lost: stack(
      hint("Ohne Verbindung ist die Bestätigung gesperrt.", "wifi-off", "warn"),
      inline("recover", "Verbindung wiederherstellen", "refresh"),
    ),
    locked: stack(
      hint("Für die nächste Aufgabe ist die Team-Freigabe erforderlich.", "lock"),
      inline("recover", "Freigabe simulieren", "key"),
    ),
  }[mode];
}
Object.assign(handlers, {
  pick(id) {
    const i = +id;
    if (picked.has(i)) picked.delete(i);
    else picked.add(i);
    updateTable();
  },
  pickSample() {
    if (!articles().length) {
      completed.clear();
      syncPlaces();
    }
    picked = new Set(
      articles()
        .slice(0, 2)
        .map((i) => i.id),
    );
    updateTable(true);
    pushFocus($("#selectionDemo button"));
  },
  allRows() {
    const list = shownArticles(),
      all = list.every((r) => picked.has(r.id));
    for (const row of list) all ? picked.delete(row.id) : picked.add(row.id);
    updateTable();
  },
  sort() {
    sortDir = sortDir === 1 ? -1 : 1;
    $("#sortHead").setAttribute("aria-sort", sortDir === 1 ? "ascending" : "descending");
    $("#sortHead span").innerHTML = icon(sortDir === 1 ? "arrow-up" : "arrow-down");
    updateTable(true);
    $("#grid").scrollTop = 0;
  },
  unpick(_, el) {
    const target = el.closest("#selectionDemo") ? "#selectionDemo button" : "[data-cmd=allRows]";
    picked.clear();
    updateTable();
    pushFocus($(target));
  },
  handout() {
    const n = chosenIds().length;
    openModal(
      "Auswahl übernehmen?",
      stack(
        "<p>" + n + " Einträge gewählt.</p>",
        "<div>" +
          chosenIds()
            .map((i) => simpleRow(stock[i].name, movedPlaces[i]))
            .join("") +
          "</div>",
      ),
      inline("close", "Abbrechen") + inline("acceptReturn", "Übernehmen", "check", "primary"),
    );
  },
  acceptReturn() {
    const n = picked.size;
    picked.clear();
    closeModal();
    updateTable();
    snack(n + " Einträge übernommen.");
  },
  clearTable() {
    if (!articles().length) completed.clear();
    slots.clear();
    tableTerm = "";
    $("#tFind").value = "";
    $('[data-cmd="clear:tFind"]').hidden = true;
    syncPlaces();
    updateTable(true);
    pushFocus($("#tFind"));
  },
  many() {
    placeDialog("multi", [], "many");
  },
  filter(_, el) {
    placeDialog("multi", [], el.closest("#demo-mehrfach") ? "sample" : "");
  },
  move() {
    placeDialog("single", [0]);
  },
  moveBatch() {
    placeDialog("single", chosenIds());
  },
  slot(i, el) {
    const place = storage[+i];
    if (placeMode === "multi") placeDraft.has(place) ? placeDraft.delete(place) : placeDraft.add(place);
    else selectedTarget = selectedTarget === place ? "" : place;
    const viaKey = el.matches(":focus-visible");
    listSlots(false, viaKey ? el.dataset.cmd : "");
  },
  onlySet() {
    const q = $("#placeInput");
    if (onlySet) q.value = priorQuery;
    else {
      priorQuery = q.value;
      q.value = "";
    }
    onlySet = !onlySet;
    $('[data-cmd="clear:placeInput"]').hidden = !q.value;
    listSlots(true);
  },
  clearSet() {
    placeDraft.clear();
    onlySet = false;
    listSlots(true);
    pushFocus($("#placeInput"));
  },
  applySet: finishFilter,
  removeFilter() {
    placeDraft.clear();
    filterSource = "sample";
    finishFilter();
  },
  applyMove() {
    saveMove();
  },
  undoMove() {
    if (placeUndo) saveMove(true);
  },
  owner() {
    openModal(
      "Lina Vogt",
      stock
        .filter((it) => it.owner === "Lina Vogt" && !completed.has(it.id))
        .map((it) => simpleRow(it.name, movedPlaces[it.id]))
        .join("") || hint("Keine Einträge."),
      inline("go:tabelle", "Table öffnen", "arrow-right", "primary"),
    );
  },
  zoom() {
    const svg = pictureOf(stock[0]).replaceAll('id="', 'id="zoom-').replaceAll("url(#", "url(#zoom-").replaceAll('href="#', 'href="#zoom-');
    openModal("Vase aus Steinzeug", svg, "", "zoom");
  },
  guest(i) {
    onGuest(+i);
  },
  admit(i) {
    admitted.add(+i);
    closeModal();
    renderGuests();
    renderGuestsFilter();
    $("#codeResult").innerHTML = hint(ticketGuests[+i][0] + " ist jetzt im Haus.", "check");
    snack("Einlass bestätigt.");
  },
  plus(i) {
    changeDrink(+i, 1);
  },
  more(i) {
    changeDrink(+i, 1);
  },
  less(i) {
    changeDrink(+i, -1);
  },
  headerSearch(_, el) {
    const box = $("#headerResult");
    box.hidden = !box.hidden;
    el.setAttribute("aria-expanded", String(!box.hidden));
    if (!box.hidden) $("#headerInput").focus();
  },
  prev() {
    station = Math.max(0, station - 1);
    renderSteps();
  },
  next() {
    station = (station + 1) % stations.length;
    renderSteps();
  },
  validate() {
    const input = $("#person"),
      ok = !!input.value.trim();
    input.setAttribute("aria-invalid", String(!ok));
    $("#nameHint").textContent = ok ? "Angaben vollständig." : "Bitte gib einen Namen ein.";
    if (!ok) input.focus();
  },
  noteSave() {
    noteSaved = $("#noteInput").value.trim();
    $("#noteStatus").textContent = noteSaved ? "Übernommen · " + noteSaved : "Kein Eintrag";
  },
  noteCancel() {
    $("#noteInput").value = noteSaved;
    $("#noteStatus").textContent = noteSaved ? "Beibehalten · " + noteSaved : "Kein Eintrag";
  },
  viewGuests(key, el) {
    markOption(el);
    guestView = key;
    renderGuestsFilter();
  },
  signMode(key, el) {
    markOption(el);
    handlers.endStroke();
    $("#drawMode").hidden = key !== "draw";
    $("#typeMode").hidden = key === "draw";
    if (key === "name") $("#sigName").focus();
  },
  submit() {
    $("#sigResult").textContent = "Zeichnung im Beispiel übernommen. Es wurde nichts übertragen.";
  },
  typed() {
    $("#sigResult").textContent = "Name im Beispiel übernommen. Es wurde nichts übertragen.";
  },
  scan: scanTicket,
  busy(_, el) {
    el.disabled = true;
    el.innerHTML = icon("loader-2") + "Speichert …";
    el.setAttribute("aria-busy", "true");
    $("#actionResult").textContent = "Wird gespeichert.";
    busyTimer = setTimeout(() => {
      endBusy("Im Beispiel gespeichert.");
    }, 1350);
  },
  skip() {
    endBusy("Abgebrochen. Der vorherige Stand bleibt erhalten.");
  },
  favorite(_, el) {
    const active = el.getAttribute("aria-pressed") !== "true";
    el.setAttribute("aria-pressed", String(active));
    el.innerHTML = icon(active ? "star-filled" : "star");
    $("#actionResult").textContent = active ? "Als Favorit markiert." : "Markierung aufgehoben.";
  },
  delete() {
    openModal(
      "Eintrag entfernen?",
      "<p>Der Beispiel-Eintrag wird aus der Auswahl entfernt.</p>",
      inline("close", "Abbrechen") + inline("remove", "Entfernen", "trash", "primary danger"),
    );
  },
  remove() {
    closeModal();
    endBusy("Eintrag im Beispiel entfernt.");
  },
  confirm() {
    openModal(
      "Änderungen übernehmen?",
      "<p>Der neue Stand ersetzt die bisherigen Angaben.</p>",
      inline("close", "Abbrechen") + inline("paid", "Gespeichert", "check", "primary"),
    );
  },
  paid() {
    closeModal();
    $("#payState").textContent = "Änderungen im Beispiel gespeichert.";
    $("#demo-bestaetigen .status").textContent = "Gespeichert";
    const el = $("[data-cmd=confirm]");
    el.dataset.cmd = "newBon";
    el.innerHTML = icon("refresh") + "Beispiel wiederholen";
  },
  newBon(_, el) {
    el.dataset.cmd = "confirm";
    el.innerHTML = icon("receipt") + "Speichern";
    $("#demo-bestaetigen .status").textContent = "Offen";
    $("#payState").textContent = "Es werden keine Daten übertragen.";
  },
  toggleDone() {
    isDone = !isDone;
    updateDone();
    snack(isDone ? "Als erledigt markiert." : "Wieder geöffnet.", "check", inline("undoDone", "Rückgängig", "", "quiet"));
  },
  undoDone() {
    isDone = !isDone;
    hideSnack();
    updateDone();
    pushFocus($("[data-cmd=toggleDone]"));
  },
  notice(key, el) {
    markOption(el);
    displayNotice(key);
  },
  state: displayState,
  simulate(_, el) {
    el.disabled = true;
    el.textContent = "Wird geladen …";
    setTimeout(() => {
      if (el.isConnected) restored();
    }, 650);
  },
  restored,
  probe() {
    probeStep = (probeStep + 1) % 3;
    updateProbe();
  },
  handStep() {
    handStep = (handStep + 1) % 3;
    renderHand();
    pushFocus($("[data-cmd=handStep]"));
  },
  access(mode, el) {
    markOption(el);
    deviceMode(mode);
  },
  recover() {
    markOption($('[data-cmd="access:ready"]'));
    deviceMode("ready");
  },
});
function endBusy(text) {
  clearTimeout(busyTimer);
  const el = $("[data-cmd=busy]");
  el.disabled = false;
  el.removeAttribute("aria-busy");
  el.innerHTML = icon("check") + "Speichern";
  $("#actionResult").textContent = text;
}

let focusReturn = null;
function flowName(key) {
  if (["stifttest", "beleg", "stoerung", "angaben"].includes(key)) return "Empfang";
  return flows.find((it) => it[0] === key)?.[1] || (key === "cafe" ? "Café" : "Retouren");
}
function showFlow(key, btn) {
  focusReturn = modal.open || drawer.open ? null : btn;
  if (modal.open) closeModal();
  if (drawer.open) toggleNav(false);
  hideSnack();
  if (!focusReturn) focusReturn = document.activeElement;
  const title = flowName(key);
  live.innerHTML = `<div class="liveTop"><h2 id="liveHeading">${title}</h2><small>Beispielablauf</small><a class="push" href="flows.html#${esc(key)}" aria-label="Separat öffnen" target="_blank" rel="noopener">${icon("external-link")}</a>${onlyBtn("liveClose", "Zurück zum Showcase", "x")}</div>`;
  const frame = document.createElement("iframe");
  frame.style.colorScheme = document.body.dataset.theme;
  frame.title = "Ablauf ausprobieren · " + title;
  frame.src = "flows.html#" + key;
  frame.addEventListener("load", () => {
    try {
      const w = frame.contentWindow;
      if (w.document.body.dataset.theme !== document.body.dataset.theme) w.document.body.dataset.theme = document.body.dataset.theme;
      w.document.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "Escape" && !w.document.querySelector("dialog[open]") && !e.target.closest("input,textarea")) {
            e.preventDefault();
            e.stopImmediatePropagation();
            live.close();
          }
        },
        true,
      );
    } catch {}
  });
  live.append(frame);
  live.showModal();
  pushFocus($("[data-cmd=liveClose]"));
}
handlers.flow = showFlow;
handlers.liveClose = () => live.close();
live.addEventListener("close", () => {
  live.replaceChildren();
  pushFocus(focusReturn);
});
function fitDialogs() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  root.style.setProperty("--visH", Math.round(vv.height) + "px");
  root.style.setProperty("--visY", Math.round(vv.offsetTop) + "px");
}
function renderPlan(list, all) {
  const keys = ["new", "adapt", "port", "use", "app"];
  $("#filters").innerHTML =
    `<div class="byKind" role="group" aria-label="Vorschlag filtern">${["", ...keys].map((id) => button("byKind:" + id, (id ? tag(id) : "Alle") + "<span>" + all.filter((i) => !id || id === i.kind).length + "</span>", "", "quiet", 'aria-pressed="' + (currentChip === id) + '"')).join("")}</div>`;
  const intro = `<div class="proposal"><div>${icon("device-tablet")}<strong>Ein gemeinsamer Touch-Rahmen</strong></div><p>Ich würde mit List, Table und Menu beginnen. Ein Rahmen hält Menü, Zurück und Aktionen in Reichweite. Tabellen, Suche und Eingaben bauen auf der bestehenden UI auf.</p><p>Die Touch-Regeln gehören als Referenz in den UI-Skill. Cloud kümmert sich um Installation und Gerätezugang, jede App um ihre Daten und Freigaben.</p></div>`;
  $("#plan").innerHTML =
    (currentChip || $("#query").value ? "" : intro) +
    keys
      .map((key) => {
        const items = list.filter((i) => i.kind === key);
        if (!items.length) return "";
        return `<section class="planGroup"><h2>${tag(key)} <span>${filterLabel(items.length)}</span></h2><p>${kinds[key][1]}</p><div class="planRows">${items.map((item) => `<a href="#${keyOf(item)}"><span><strong>${item.title}</strong><small>${esc(item.api)}</small></span><span>${esc(item.reason)}</span>${icon("arrow-up-right")}</a>`).join("")}</div></section>`;
      })
      .join("") +
    '<p class="planHint">Gezählt werden die Beispiele. Mehrere Beispiele können dieselbe Komponente nutzen. Die Zuordnung ist ein Vorschlag für die Umsetzung, keine veröffentlichte API.</p>';
}

let currentChip = "",
  current = null,
  contactIndex = 0,
  detailMode = "person",
  selectedEntry = 0;
let listPicked = new Set(),
  draftPick = new Set(),
  activeTeams = new Set();
const persons = [
  "Lina Vogt",
  "Tom Brandt",
  "Lea Jordan",
  "Emil Lorenz",
  "Marla Klein",
  "Theo Keller",
  "Ari Kim",
  "Leonie Arendt",
  "Jona May",
  "Tara Richter",
  "Felix Stein",
  "Farah Amiri",
  "Mara Berg",
  "Nora Pfeil",
  "Karl Bauer",
  "Ada Kern",
  "Toni Grün",
  "Paul Weber",
  "Anton Ritter",
  "Juri Bach",
  "Iris Walter",
  "Lou Weiss",
  "Hedi Lang",
  "Sam Gruber",
].map((name, i) => ({
  name,
  id: i,
  initial: name
    .split(" ")
    .map((s) => s[0])
    .join(""),
  team: ["Gestaltung", "Entwicklung", "Redaktion", "Organisation", "Beratung"][i % 5],
  place: ["Berlin", "München", "Wien", "Basel", "Hamburg", "Köln", "Leipzig"][i % 7],
  last: ["Heute", "Gestern", "17. Dez.", "15. Dez.", "12. Dez.", "9. Dez.", "4. Dez.", "1. Dez."][Math.floor(i / 3)],
}));
const personMark = (p) => `<span class="portrait" data-shade="${p.id % 6}" aria-hidden="true">${p.initial}</span>`;
const listEntries = () =>
  persons.filter(
    (p) =>
      (!activeTeams.size || activeTeams.has(p.team)) && placeWord(p.name + p.team + p.place).includes(placeWord($("#listSearch").value)),
  );
ui.liste =
  () => `<div class="listHead">${searchBox("listSearch", "Liste durchsuchen", "Suchen")}<span id="listCount" role="status"></span>${button("teamFilter", "<span>Filter</span>", "filter", "filterChip", 'aria-haspopup="dialog" aria-label="Filter"')}</div>
<div class="lineArea"><ul id="people" aria-label="Einträge"></ul><div id="listEmpty" hidden></div></div><div id="listActions" class="floatCluster" hidden></div>`;
ui.detail = () => '<div id="record"></div>';
ui.navigation = () =>
  stack(
    `<div class="menuDemoIcon">${icon("menu-2")}</div>`,
    inline("drawer", "Menü öffnen", "menu-2", "primary"),
    '<p class="muted">Das schwebende Menü unten links ist auf jeder Seite erreichbar. Zurück führt zur letzten Ansicht.</p>',
  );
ui.bestaetigen = () =>
  stack(
    titleLine("Änderungen", status("Offen", "ok")),
    simpleRow("Status", "Entwurf"),
    inline("confirm", "Speichern", "check", "primary"),
    '<small id="payState" role="status">Es werden keine Daten übertragen.</small>',
  );
ui.meldung = () =>
  stack(titleLine("Eintrag 24"), '<div id="toastState"></div>', inline("toggleDone", "Als erledigt markieren", "check", "primary"));
ui.auswahlleiste = () =>
  `<p id="selectionText"></p><div class="actionSlot">${plainLink("table", "Auswahl in Table ändern", "arrow-right")}</div><div id="selectionDemo"></div>`;
function renderList(redraw = false) {
  const people = $("#people"),
    list = listEntries();
  if (redraw) {
    people.innerHTML = list
      .map(
        (p) =>
          `<li data-person="${p.id}"><button type="button" class="personRow" role="checkbox" aria-checked="false" aria-label="${p.name} auswählen" data-cmd="pickPerson:${p.id}"><span class="tick">${icon("square")}</span>${personMark(p)}<span class="personName"><strong>${p.name}</strong><small>${p.team}<span> · ${p.place}</span></small></span><span class="city">${p.place}</span><small class="date">${p.last}</small></button>${only("person:" + p.id, "Details zu " + p.name, "chevron-right", "rowGo")}</li>`,
      )
      .join("");
    $("#listEmpty").innerHTML = blankState(
      "Keine Treffer",
      "Suche oder Filter ändern.",
      "search-off",
      inline("resetList", "Zurücksetzen", "refresh"),
    );
    $("#listEmpty").hidden = !!list.length;
  }
  for (const row of people.children) {
    const on = listPicked.has(+row.dataset.person),
      btn = row.firstElementChild;
    row.toggleAttribute("data-selected", on);
    btn.setAttribute("aria-checked", String(on));
    btn.querySelector(".tick").innerHTML = icon(on ? "square-check" : "square");
  }
  const n = listPicked.size;
  $("#listCount").textContent = list.length + (list.length === 1 ? " Eintrag" : " Einträge");
  const fb = $("[data-cmd=teamFilter]");
  fb.classList.toggle("applied", !!activeTeams.size);
  fb.querySelector("span").textContent = activeTeams.size ? "Filter · " + activeTeams.size : "Filter";
  fb.setAttribute("aria-label", fb.querySelector("span").textContent);
  const area = $("#listActions");
  area.hidden = !n;
  area.innerHTML = n
    ? `<div class="selection">${onlyBtn("unselect", "Auswahl aufheben", "x")}<strong>${n} gewählt</strong>${inline("listApply", "Übernehmen", "check", "primary")}</div>`
    : "";
  $("#speak").textContent = n + " gewählt";
}
function renderRecord() {
  const user = persons[contactIndex],
    it = stock[selectedEntry];
  const record = $("#record");
  if (detailMode === "item") {
    record.innerHTML = `<div class="recordImage">${selectedEntry === 0 ? pictureOf(stock[0]).replaceAll('id="', 'id="detail-').replaceAll("url(#", "url(#detail-").replaceAll('href="#', 'href="#detail-') : art(it.kind)}</div>${stack(wrap(status("Aktiv", "ok"), "<small>" + esc(it.code) + "</small>"), "<h2>" + esc(it.name) + "</h2>", "<div>" + simpleRow("Kontakt", it.owner) + simpleRow("Ort", movedPlaces[it.id]) + simpleRow("Material", notes[it.kind][0]) + simpleRow("Maße", notes[it.kind][1]) + "</div>", inline("editPlace", "Ort ändern", "map-pin", "primary"))}`;
  } else {
    record.innerHTML = `<div class="personDetail">${personMark(user)}<h2>${user.name}</h2>${status("Aktiv", "ok")}</div>${stack("<div>" + simpleRow("Bereich", user.team) + simpleRow("Ort", user.place) + simpleRow("Letzte Änderung", user.last) + "</div>", inline("detailSelect", listPicked.has(user.id) ? "Abwählen" : "Auswählen", listPicked.has(user.id) ? "square-check" : "square", "primary"))}`;
  }
}
function drawTeams() {
  const teams = [...new Set(persons.map((p) => p.team))];
  $("#teams").innerHTML = teams
    .map((team, i) =>
      button(
        "team:" + i,
        team,
        draftPick.has(team) ? "square-check" : "square",
        "quiet teamRow",
        `role="checkbox" aria-checked="${draftPick.has(team)}"`,
      ),
    )
    .join("");
  $("[data-cmd=filterTeams]").textContent =
    persons.filter(
      (p) => (!draftPick.size || draftPick.has(p.team)) && placeWord(p.name + p.team + p.place).includes(placeWord($("#listSearch").value)),
    ).length + " anzeigen";
}
const allMenu = () =>
  [...chapters]
    .map(
      ([key, title]) =>
        `<section><h2>${title}</h2><div>${grouping(catalog, key)
          .map((it) => `<a href="#${keyOf(it)}" data-id="${it.id}">${icon(glyphs[it.id])}<span>${esc(it.title)}</span></a>`)
          .join("")}</div></section>`,
    )
    .join("") + '<p class="muted" id="noMatches" hidden>Keine Bausteine gefunden.</p>';
function filterMenu() {
  const term = $("#query").value;
  let count = 0;
  for (const el of $$("#chapters a")) {
    const item = byId(el.dataset.id);
    el.hidden = !matchText(item, term);
    if (!el.hidden) count++;
    el.setAttribute("aria-current", item.id === current?.id ? "page" : "false");
  }
  for (const section of $$("#chapters section")) section.hidden = !section.querySelector("a:not([hidden])");
  $("#noMatches").hidden = count > 0;
  $("[data-cmd=clearSearch]").hidden = !term;
}
function toggleNav(on) {
  if (on) {
    if (modal.open) closeModal();
    hideSnack();
    $("#query").value = "";
    filterMenu();
    if (!drawer.open) drawer.showModal();
    $("#dock [data-cmd=drawer]").setAttribute("aria-expanded", "true");
    $("#chapters").scrollTop = 0;
    $("#chapters a[aria-current=page]")?.scrollIntoView({ block: "nearest" });
    pushFocus($("[data-cmd=drawerClose]"));
  } else {
    if (drawer.open) drawer.close();
    $("#dock [data-cmd=drawer]").setAttribute("aria-expanded", "false");
  }
}
function showPlan() {
  const items = catalog.filter((i) => !currentChip || i.kind === currentChip);
  renderPlan(items, catalog);
}
function keepState() {
  const prev = history.state || {};
  history.replaceState(
    { ...prev, y: main.scrollTop, place: $("#grid").scrollTop, chip: currentChip, detailMode, contactIndex, selectedEntry },
    "",
    location.href,
  );
}
function navigate(id) {
  const item = findItem(id),
    key = item ? keyOf(item) : id;
  if (key === "menue" || key === "alle") {
    toggleNav(true);
    return;
  }
  const same = location.hash.slice(1) === key;
  if (!same) {
    keepState();
    history.pushState({ from: true }, "", "#" + key);
  }
  showPage(!same);
}
const inTop = matchMedia("(min-width:740px)");
function placeHead() {
  for (const [id, which] of [
    ["liste", ".listHead"],
    ["tabelle", ".tableTop"],
  ]) {
    const el = $(which);
    if (inTop.matches && current?.id === id) $("#bar").insertBefore(el, $("#tools"));
    else if (el.parentElement === $("#bar")) $("#demo-" + id + " .example").prepend(el);
  }
}
inTop.addEventListener("change", placeHead);
function showPage(focus = true, resume = false) {
  toggleNav(false);
  closeModal();
  hideSnack();
  const name = location.hash.slice(1).toLowerCase(),
    prev = resume ? history.state : null;
  const index = chapter(name);
  const isPlan = name === "bauplan";
  if (prev) {
    contactIndex = prev.contactIndex ?? 0;
    selectedEntry = prev.selectedEntry ?? 0;
    detailMode = prev.detailMode || "person";
  }
  if (name.startsWith("detail-")) {
    const [, type, key] = name.split("-");
    detailMode = type === "row" ? "item" : "person";
    if (detailMode === "item") selectedEntry = stock[+key]?.id || 0;
    else contactIndex = persons[+key]?.id || 0;
  }
  const item =
    findItem(name) ||
    (name.startsWith("detail-") || name === "seite" ? byId("detail") : index ? grouping(catalog, index[0])[0] : catalog[0]);
  current = isPlan ? null : item;
  currentChip = prev?.chip || "";
  const pos = catalog.indexOf(item);
  $("#pageTitle").textContent = isPlan ? "Bauplan" : item.title;
  document.title = $("#pageTitle").textContent + " · Bausteine fürs iPad";
  document.body.dataset.current = isPlan ? "bauplan" : item.id;
  reflect(isPlan ? "bauplan" : name.startsWith("detail-") && /^detail-(row|person)-[0-9]+$/.test(name) ? name : keyOf(item));
  for (const it of catalog) $("#demo-" + it.id).hidden = isPlan || it !== item;
  $("#info").innerHTML = isPlan ? "" : onlyBtn("info:" + item.id, "Einordnung von " + item.title, "info-circle");
  $("#tools").innerHTML = isPlan
    ? inline("go:list", "Zur Liste", "arrow-left", "quiet")
    : onlyBtn("prevExample", "Vorheriger Baustein", "chevron-left") +
      `<span class="position" aria-label="Baustein ${pos + 1} von ${catalog.length}">${pos + 1} / ${catalog.length}</span>` +
      onlyBtn("nextExample", "Nächster Baustein", "chevron-right");
  $("#planning").hidden = !isPlan;
  $("#catalog").hidden = isPlan;
  placeHead();
  if (isPlan) showPlan();
  if (!isPlan && item.id === "detail") renderRecord();
  const back = $("#dock [data-cmd=back]");
  back.hidden = !history.state?.from && (name === "" || (item.id === "liste" && !isPlan));
  document.body.toggleAttribute("data-back", !back.hidden);
  main.scrollTop = prev?.y || 0;
  if (item.id === "tabelle") $("#grid").scrollTop = prev?.place || 0;
  if (focus) pushFocus($("#pageTitle"));
  if (name === "menue" || name === "alle" || name === "menu") toggleNav(true);
}
Object.assign(handlers, {
  go: navigate,
  back() {
    if (history.state?.from) history.back();
    else navigate("list");
  },
  clearSearch() {
    $("#query").value = "";
    filterMenu();
    $("#query").focus();
  },
  prevExample() {
    navigate(catalog[(catalog.indexOf(current) + catalog.length - 1) % catalog.length].id);
    pushFocus($("[data-cmd=prevExample]"));
  },
  nextExample() {
    navigate(catalog[(catalog.indexOf(current) + 1) % catalog.length].id);
    pushFocus($("[data-cmd=nextExample]"));
  },
  byKind(kind) {
    currentChip = kind;
    showPlan();
    pushFocus($('[data-cmd="byKind:' + kind + '"]'));
  },
  pickPerson(id) {
    listPicked.has(+id) ? listPicked.delete(+id) : listPicked.add(+id);
    renderList();
  },
  resetList() {
    listPicked.clear();
    activeTeams.clear();
    handlers.clear("listSearch");
  },
  unselect() {
    listPicked.clear();
    renderList();
    pushFocus($("#people .personRow"));
  },
  listApply() {
    const amount = listPicked.size;
    handlers.unselect();
    snack(amount + " Einträge übernommen.");
  },
  teamFilter() {
    draftPick = new Set(activeTeams);
    openModal(
      "Bereich",
      '<div id="teams"></div>',
      inline("allTeams", "Zurücksetzen") + inline("filterTeams", "Anzeigen", "check", "primary"),
    );
    drawTeams();
  },
  team(i, el) {
    const team = [...new Set(persons.map((p) => p.team))][i];
    draftPick.has(team) ? draftPick.delete(team) : draftPick.add(team);
    drawTeams();
    pushFocus($('[data-cmd="team:' + i + '"]'));
  },
  allTeams() {
    draftPick.clear();
    drawTeams();
  },
  filterTeams() {
    activeTeams = new Set(draftPick);
    listPicked.clear();
    renderList(true);
    closeModal();
    main.scrollTop = 0;
  },
  person(i) {
    navigate("detail-person-" + i);
  },
  showEntry(i) {
    navigate("detail-row-" + i);
  },
  editPlace() {
    placeDialog("single", [selectedEntry]);
  },
  detailSelect() {
    handlers.pickPerson(contactIndex);
    renderRecord();
    pushFocus($("[data-cmd=detailSelect]"));
  },
});
$("#chapters").innerHTML = allMenu();
$(".menuFoot").innerHTML =
  button("go:bauplan", "Bauplan", "list-details", "quiet") +
  button("flows", "Abläufe", "player-play", "quiet") +
  onlyBtn("reset", "Beispiele zurücksetzen", "refresh") +
  onlyBtn("theme", "Dunkel anzeigen", "moon");
$("#catalog").innerHTML = catalog
  .map(
    (it) =>
      `<section id="demo-${it.id}" aria-label="${esc(it.title)}" class="sample" hidden><div class="example">${ui[it.id]()}</div></section>`,
  )
  .join("");
setTheme(initialTheme());
observeTheme(setTheme);
syncPlaces();
updateTable(true);
renderList(true);
renderGuests();
renderGuestsFilter();
changeDrink(0);
renderSteps();
renderResults();
installInk({ paths: [] }, handlers, true, hint);
detailFeedback($(".basics"));
displayNotice("info");
displayState("error");
updateDone();
updateProbe();
renderHand();
deviceMode("ready");
const keyword = $("#query");
keyword.oninput = () => {
  filterMenu();
  $("#chapters").scrollTop = 0;
};
keyword.onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#chapters a:not([hidden])")?.click();
  }
  if (e.key === "Escape" && keyword.value) {
    e.preventDefault();
    handlers.clearSearch();
  }
};
$("#listSearch").oninput = () => {
  listPicked.clear();
  renderList(true);
  main.scrollTop = 0;
};
$("#tFind").oninput = (e) => {
  tableTerm = e.target.value;
  picked.clear();
  updateTable(true);
  $("#grid").scrollTop = 0;
};
$("#searchDemo").oninput = renderResults;
$("#headerInput").oninput = syncPlaces;
$("#sigName").oninput = (e) => {
  $("[data-cmd=typed]").disabled = !e.target.value.trim();
};
$("#code").onkeydown = (e) => {
  if (e.key === "Enter") scanTicket("manual");
};
$("#person").onkeydown = (e) => {
  if (e.key === "Enter") handlers.validate();
};
$("#person").oninput = (e) => {
  e.target.removeAttribute("aria-invalid");
  $("#nameHint").textContent = "Bitte nur Beispieldaten eingeben.";
};
$("#demo-wahl").onchange = () => {
  $("#choiceResult").textContent =
    ($("[name=check]:checked").value === "ok" ? "In Ordnung" : "Mangel") + ($("#doubleCheck").checked ? " · Geprüft" : " · Prüfung offen");
};
document.addEventListener("input", (e) => {
  const f = e.target.closest(".find");
  if (f) f.querySelector("button").hidden = !e.target.value;
});
document.addEventListener("click", (e) => {
  const target = e.target.closest("[data-cmd]");
  if (target && !target.disabled) {
    const cmd = target.dataset.cmd;
    if (drawer.open && ["flows", "reset"].includes(cmd)) toggleNav(false);
    action(cmd, target);
    if (["applyMove", "undoMove"].includes(cmd) && current?.id === "detail") renderRecord();
    return;
  }
  const a = e.target.closest('a[href^="#"]');
  if (a && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();

    navigate(a.getAttribute("href").slice(1));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !modal.open && !drawer.open && !live.open && !$("#snack").hidden) hideSnack();
  if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !modal.open && !live.open && !e.target.closest("textarea,input,select")) {
    e.preventDefault();
    toggleNav(true);
    keyword.focus();
  }
});
for (const box of [modal, drawer]) {
  box.addEventListener("click", (e) => {
    if (e.target === box) {
      const r = box.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        box === drawer ? toggleNav(false) : closeModal();
    }
  });
}
drawer.addEventListener("cancel", (e) => {
  e.preventDefault();
  toggleNav(false);
});
modal.addEventListener("cancel", (e) => {
  e.preventDefault();
  closeModal();
});
visualViewport?.addEventListener("resize", fitDialogs);
visualViewport?.addEventListener("scroll", fitDialogs);

window.addEventListener("hashchange", () => showPage(true, true));
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
fitDialogs();
showPage(false);
for (const el of [main, $("#grid"), $("#chapters"), $("#findList")]) scrollHint(el);
$("#startup").remove();
