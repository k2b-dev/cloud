import { art } from "./art.js";
import { initialTheme, observeTheme, reflect } from "./host.js";
import { installInk } from "./ink.js";

const $ = (q) => document.querySelector(q),
  esc = (s) => String(s ?? "").replace(/[<>"'&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "&": "&amp;" })[c]);
const head = $("#head"),
  view = $("#view"),
  foot = $("#foot"),
  pop = $("#pop"),
  toast = $("#toast");
const icon = (n) => (n ? `<i class="ti ti-${n}" aria-hidden="true"></i>` : ""),
  mark = (n) => `<span class="mark">${icon(n)}</span>`;
const button = (id, label, pic, style = "", attrs = "") =>
  `<button type="button" class="${style}" data-cmd="${id}" ${attrs}>${icon(pic)}${label}</button>`;
const only = (id, label, pic, cls = "quiet", attrs = "") =>
  button(id, "", pic, cls + " icon", `aria-label="${esc(label)}" title="${esc(label)}" ${attrs}`);
const primary = (id, label, pic, disabled = false) => button(id, label, pic, "primary", disabled ? "disabled" : "");
const choice = (id, title, text, pic, attrs = "") =>
  button(
    id,
    `${mark(pic)}<span><strong>${title}</strong>${text ? `<small>${text}</small>` : ""}</span>${icon("chevron-right")}`,
    "",
    "choice",
    attrs,
  );
const hint = (text, err = false) =>
  `<p class="hint ${err ? "error" : ""}" ${err ? 'role="alert"' : ""}>${icon(err ? "alert-circle" : "info-circle")}<span>${text}</span></p>`;
const line = (name, value) => `<div class="infoLine"><span>${name}</span><span>${value}</span></div>`;
const intro = (title, body, lead = "") =>
  `<div class="intro">${lead ? `<p class="eyebrow">${lead}</p>` : ""}<h2>${title}</h2><p>${body}</p></div>`;
const sheet = (body) => `<div class="frame"><div class="sheet">${body}</div></div>`;
const center = (pic, title, body, actions = "") => `<div class="center">${mark(pic)}<h2>${title}</h2><p>${body}</p>${actions}</div>`;
const search = (text, val) =>
  `<label class="search">${icon("search")}<input id="query" type="search" autocomplete="off" aria-label="${text}" placeholder="${text}" value="${esc(val)}" inputmode="search">${only("clear", "Suche leeren", "x", "quiet", val ? "" : "hidden")}</label>`;
const scanner = button("scan", '<span class="word">Scannen</span>', "scan", "scan", 'aria-label="Scannen"');
const names = {
  empfang: ["Empfang", "user-scan", "Warenfluss"],
  retouren: ["Retouren", "package-export", "Warenfluss"],
  einlass: ["Einlass", "ticket", "Konzert im Innenhof"],
  rundgang: ["Rundgang", "list-check", "Werkstatt"],
  cafe: ["Café", "coffee", "Tisch 4"],
};
let app = "retouren",
  guest = false,
  stage = "",
  dismiss,
  toastTimer,
  theme = initialTheme();
const handlers = {};
document.body.dataset.theme = theme;
observeTheme((next) => {
  theme = next;
  document.body.dataset.theme = next;
});
const action = (id, param) => {
  if (Object.hasOwn(handlers, id)) handlers[id](param);
};
document.addEventListener("click", (e) => {
  const target = e.target.closest("button[data-cmd]");
  if (target && !target.disabled) {
    let [key, value] = target.dataset.cmd.split(":");
    action(key, value);
  }
});
function notice(text, act = "") {
  clearTimeout(toastTimer);
  toast.innerHTML = icon("circle-check") + "<span>" + esc(text) + "</span>" + act;
  toastTimer = setTimeout(() => toast.replaceChildren(), act ? 7000 : 3300);
}
const close = () => {
  if (pop.open) pop.close();
  pop.replaceChildren();
  dismiss = undefined;
};
function panel(title, body, buttons = "", menu = false, cancel) {
  dismiss = cancel;
  pop.className = menu ? "menu" : "";
  pop.innerHTML = `<div class="top"><h2 id="dialogTitle">${title}</h2>${only("close", "Schließen", "x")}</div><div class="content">${body}</div>${buttons ? `<div class="popActions">${buttons}</div>` : ""}`;
  if (!pop.open) pop.showModal();
  else pop.querySelector("button").focus();
}
function cancelPanel() {
  const fn = dismiss;
  close();
  fn?.();
}
pop.addEventListener("cancel", (e) => {
  e.preventDefault();
  cancelPanel();
});
pop.addEventListener("click", (e) => {
  if (e.target !== pop) return;
  const b = pop.getBoundingClientRect();
  if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) cancelPanel();
});

function footer(info = "", actions = "", back) {
  const hasTools = info || actions;
  const backName = {
    stock: "Zurück zu den Retouren",
    prev: "Zum vorherigen Prüfpunkt",
    read: "Zurück zur Quittung",
    backCatalog: "Zurück zum Sortiment",
  };
  const left = only(
    "menu",
    guest ? "Hilfe zum Vorgang" : "Menü",
    guest ? "help" : "menu-2",
    "menuBtn",
    'data-v2="Nav.Toggle" aria-haspopup="dialog"',
  );
  const prev = back ? only(back, backName[back] || "Zurück", "arrow-left", "menuBtn backBtn") : "";
  foot.innerHTML = `<div class="frame"><div class="navDock">${left}${prev}</div>${hasTools ? `<div class="floatActions">${info ? `<div class="facts">${info}</div>` : ""}${actions ? `<div class="actions">${actions}</div>` : ""}</div>` : ""}</div>`;
}
function show(content, info = "", actions = "", tools = "", title, subtitle, pic, back) {
  handlers.endStroke?.();
  delete handlers.endStroke;
  close();
  toast.replaceChildren();
  const [name, sign, where] = names[app];
  document.body.dataset.app = app;
  document.body.dataset.guest = String(guest);
  const progress = guest ? info : "";
  const extra = app === "cafe" || app === "einlass" ? subtitle || where : !guest && app === "empfang" ? info : "";
  const tag = extra ? `<span class="byline">${extra}</span>` : "";
  head.innerHTML = `<div class="frame"><div class="title">${icon(pic || sign)}<h1>${title || name}</h1>${tag}</div>${progress ? `<div class="byline">${progress}</div>` : ""}${tools}</div>`;
  view.innerHTML = content;
  view.scrollTop = 0;
  footer(guest || app === "empfang" || app === "einlass" ? "" : info, actions, back);
  view.focus({ preventScroll: true });
}

const menuRow = (id, label, pic, selected = false) =>
  button(
    id,
    `${mark(pic)}${label}<span class="trailing">${selected ? icon("check") : ""}</span>`,
    "",
    "menuRow",
    selected ? 'aria-current="page"' : "",
  );
function menu() {
  if (guest && stage === "fertig") {
    team();
    return;
  }
  if (guest) {
    panel(
      "Ihr Vorgang",
      `<div class="stack"><p>Wenn Sie Hilfe brauchen, geben Sie das iPad bitte kurz an das Team zurück.</p>${menuRow("end", "Vorgang beenden", "logout")}</div>`,
      button("close", "Weiter", "arrow-right"),
    );
    return;
  }
  const group = (title, ids) =>
    `<h3>${title}</h3>` + ids.map((key) => menuRow("switch:" + key, names[key][0], names[key][1], key === app)).join("");
  panel(
    "Menü",
    group("Warenfluss", ["empfang", "retouren"]) +
      group("Weitere Beispiele", ["einlass", "rundgang", "cafe"]) +
      `<h3>Vorschau</h3>${menuRow("theme", theme === "dark" ? "Helle Ansicht" : "Dunkle Ansicht", theme === "dark" ? "sun" : "moon")}${menuRow("reset", "Beispiele zurücksetzen", "refresh")}`,
    "",
    true,
  );
}
function launch(key) {
  if (!Object.hasOwn(names, key)) key = "retouren";
  if (guest) return;
  if (app === "retouren" && view.querySelector("table")) storeScroll = view.scrollTop;
  app = key;
  stage = "";
  history.replaceState(null, "", "#" + key);
  reflect(key);
  ({ retouren: returns, empfang: welcome, einlass: entry, rundgang: tour, cafe: coffeeShop })[key]();
}
Object.assign(handlers, {
  menu,
  close: cancelPanel,
  switch: launch,
  theme() {
    theme = theme === "dark" ? "light" : "dark";
    document.body.dataset.theme = theme;
    menu();
    pop.querySelector("[data-cmd=theme]").focus();
  },
  reset() {
    panel(
      "Beispiele zurücksetzen?",
      `Alle Eingaben und Auswahlen dieser Vorschau gehen verloren.`,
      button("close", "Abbrechen") + primary("doReset", "Zurücksetzen"),
    );
  },
  doReset() {
    location.reload();
  },
  clear() {
    let f = $("#query");
    f.value = "";
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.focus();
  },
  scan() {
    app === "retouren" ? scanStock() : scanPeople();
  },
});
const viewport = () => {
  let vv = window.visualViewport;
  if (!vv || vv.scale !== 1) return;
  const shownHeight = Math.min(vv.height, window.studyHeight ?? Infinity);
  document.documentElement.style.setProperty("--vis", shownHeight + "px");
  document.documentElement.toggleAttribute("data-tight", shownHeight < 560);
  document.documentElement.style.setProperty("--offset", vv.offsetTop + "px");
  const el = document.activeElement;
  if (el?.matches("input:not([type=search]),textarea")) requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" }));
};
if (window.parent !== window)
  window.addEventListener("studykeyboard", (event) => {
    window.studyHeight = event.detail;
    viewport();
  });
viewport();
visualViewport?.addEventListener("resize", viewport);
visualViewport?.addEventListener("scroll", viewport);
function listenQuery(fn) {
  const field = $("#query");
  if (!field) return;
  field.oninput = () => {
    field.closest("label").querySelector("button").hidden = !field.value;
    fn(field.value);
  };
  field.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      handlers.clear();
    }
  };
}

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
let term = "",
  checked = new Set(),
  orderBy = "",
  descending = false,
  storeScroll = 0;
const selected = () => stock.filter((r) => checked.has(r.id));

let filtersNow = {},
  pendingFilters = {},
  currentArticle = null,
  anchorArticle = null;
const facets = [
  ["place", "Lagerplatz", "map-pin"],
  ["hold", "Mitgabe", "package-export"],
  ["owner", "Person", "user"],
];
const labelOf = (item, key) => (key === "hold" ? (item.hold ? "Rückfrage" : "Bereit") : item[key]);
const entriesFor = (key) =>
  [...new Set(stock.filter((item) => !item.done).map((item) => labelOf(item, key)))].sort((a, b) =>
    a.localeCompare(b, "de", { numeric: true }),
  );
const countFilter = (f) => Object.values(f).reduce((n, values) => n + values.length, 0);
function results(f = filtersNow, except = "") {
  const words = term.toLocaleLowerCase("de").trim().split(/\s+/);
  return stock.filter(
    (item) =>
      !item.done &&
      Object.entries(f).every(([key, values]) => key === except || !values.length || values.includes(labelOf(item, key))) &&
      words.every((word) => [item.code, item.name, item.owner, item.place].some((v) => v.toLocaleLowerCase("de").includes(word))),
  );
}
const shown = () =>
  results().sort((a, b) => (orderBy ? (descending ? -1 : 1) * a[orderBy].localeCompare(b[orderBy], "de", { numeric: true }) : 0));
function applyFilter(next) {
  history.replaceState(null, "", "#retouren");
  const same = facets.every(([key]) => JSON.stringify(filtersNow[key] || []) === JSON.stringify(next[key] || []));
  if (checked.size && !same) checked.clear();
  if (same && view.querySelector("table")) {
    close();
    return;
  }
  filtersNow = next;
  storeScroll = 0;
  returns();
}

function filters() {
  pendingFilters = structuredClone(filtersNow);
  const tabs = facets
    .map(
      ([key, title, pic], idx) =>
        `<button role="tab" id="select-${key}" aria-controls="group-${key}" data-index="${idx}" aria-selected="${!idx}" tabindex="${idx ? "-1" : "0"}" type="button">${icon(pic)}<span>${title}</span><small class="badge" hidden></small></button>`,
    )
    .join("");
  const panels = facets
    .map(([key, title], idx) => {
      const choices =
        key === "place"
          ? placeSearch("filter")
          : entriesFor(key)
              .map(
                (value, index) =>
                  `<button class="facet" data-cmd="facet:${key}-${index}" data-key="${key}" role="checkbox" aria-checked="false" aria-label="${esc(value)}"><span class="box"></span><span>${esc(value)}</span><small class="end"></small></button>`,
              )
              .join("");
      return `<section id="group-${key}" role="tabpanel" aria-labelledby="select-${key}" ${idx ? "hidden" : ""}>${choices}</section>`;
    })
    .join("");
  panel(
    "Filter",
    `<div class="facets"><div class="facetNav"><div role="tablist" aria-label="Filterkriterien">${tabs}</div></div>${panels}</div>`,
    button("resetFilters", "Zurücksetzen", "", "quiet") + primary("applyFilters", "Anzeigen", ""),
  );
  pop.classList.add("filterPanel");
  pop.querySelector(".facets").append(pop.querySelector(".popActions"));
  const tablist = pop.querySelector("[role=tablist]"),
    buttons = [...tablist.children];
  const orient = () => tablist.setAttribute("aria-orientation", innerWidth >= 660 ? "vertical" : "horizontal");
  orient();
  const obs = new ResizeObserver(orient);
  obs.observe(tablist);
  pop.addEventListener("close", () => obs.disconnect(), { once: true });
  function activate(i) {
    buttons.forEach((b, j) => {
      b.setAttribute("aria-selected", String(j === i));
      b.tabIndex = j === i ? 0 : -1;
      document.getElementById(b.getAttribute("aria-controls")).hidden = i !== j;
    });
    buttons[i].focus({ preventScroll: true });
  }
  buttons.forEach((b, i) => {
    b.onclick = () => activate(i);
    b.onkeydown = (e) => {
      const j = { ArrowDown: (i + 1) % 3, ArrowRight: (i + 1) % 3, ArrowUp: (i + 2) % 3, ArrowLeft: (i + 2) % 3, End: 2, Home: 0 }[e.key];
      if (j !== undefined) {
        e.preventDefault();
        activate(j);
      }
    };
  });
  connectPlaces();
  drawFilters();
}
function drawFilters() {
  updatePlaces();
  const n = results(pendingFilters).length;
  pop.querySelector("[data-cmd=applyFilters]").innerHTML = `<span aria-live="polite">${n} anzeigen</span>`;
  pop.querySelector("[data-cmd=resetFilters]").disabled = !countFilter(pendingFilters);
  for (const [key] of facets) {
    const b = pop.querySelector("#select-" + key + " .badge"),
      count = pendingFilters[key]?.length || 0;
    b.hidden = !count;
    b.textContent = count ? String(count) : "";
  }
  for (const b of pop.querySelectorAll(".facet")) {
    const key = b.dataset.key;
    const name = b.getAttribute("aria-label");
    const on = pendingFilters[key]?.includes(name) ?? false;
    b.setAttribute("aria-checked", String(on));
    b.querySelector(".box").innerHTML = on ? icon("check") : "";
    b.querySelector("small").textContent = results(pendingFilters, key).filter((row) => labelOf(row, key) === name).length;
  }
}

function filterChips() {
  const number = countFilter(filtersNow);
  const list = facets.flatMap(([key, title, pic]) =>
    (filtersNow[key]?.length || 0) > 2
      ? [button("filters", title + " · " + filtersNow[key].length, pic, "filterChip")]
      : (filtersNow[key] || []).map((value, index) =>
          button(
            "dropFilter:" + key + "-" + index,
            esc(value) + icon("x"),
            pic,
            "filterChip",
            `aria-label="Filter entfernen: ${title} ${esc(value)}"`,
          ),
        ),
  );
  return number
    ? `<div class="frame activeFilters">${list.join("")}${number > 1 ? button("allFilters", "Alle löschen", "", "quiet") : ""}</div>`
    : "";
}
Object.assign(handlers, {
  filters,
  facet(token) {
    const [key, index] = token.split("-"),
      name = entriesFor(key)[+index];
    const values = pendingFilters[key] || [];
    pendingFilters[key] = values.includes(name) ? values.filter((v) => v !== name) : [...values, name];
    drawFilters();
  },
  applyFilters() {
    applyFilter(pendingFilters);
  },
  resetFilters() {
    const root = pop.querySelector(".placeBox");
    pendingFilters = {};
    root.removeAttribute("data-picked");
    delete root.dataset.term;
    $("#placeQuery").value = "";
    listPlaces();
    drawFilters();
  },
  dropFilter(token) {
    const [key, index] = token.split("-");
    applyFilter({ ...filtersNow, [key]: filtersNow[key].filter((_, i) => i !== +index) });
  },
  allFilters() {
    applyFilter({});
  },
  resetView() {
    term = "";
    applyFilter({});
  },
});

const amount = (n) => `${n} Artikel`;
const box = (flag) => `<span aria-hidden="true" class="box">${flag ? icon(flag === "mixed" ? "minus" : "check") : ""}</span>`;
const check = (id, label, state) => button(id, box(state), "", "", `role="checkbox" aria-label="${esc(label)}" aria-checked="${state}"`);
const sortHead = (key, label) =>
  `<th scope="col" class="${key}" ${orderBy === (key === "person" ? "owner" : key) ? `aria-sort="${descending ? "descending" : "ascending"}"` : ""}>${button("sort:" + key, label + icon(orderBy === (key === "person" ? "owner" : key) ? (descending ? "arrow-down" : "arrow-up") : "arrows-sort"), "", "sort")}</th>`;
const articleLabel = (r) =>
  `${art(r.kind)}<span><span data-v2="Row.Title">${r.name}</span><small>${r.code}<span class="revealSmall"> · ${r.place}</span>${r.hold ? '<span class="warn revealSmall"> · Rückfrage</span>' : ""}</small></span>`;
function inventory() {
  const rows = shown(),
    n = rows.filter((r) => checked.has(r.id)).length;
  const all = n > 0 && n < rows.length ? "mixed" : n > 0;
  if (!rows.length)
    return term || countFilter(filtersNow)
      ? center(
          "package-off",
          "Keine Artikel gefunden",
          "Ändere die Suche oder die Filter.",
          button("resetView", "Suche und Filter löschen"),
        )
      : center(
          "package-off",
          "Alle Artikel mitgegeben",
          "Für diese Vorschau sind keine Retouren mehr offen.",
          button("reset", "Beispiele zurücksetzen"),
        );
  return `<div class="frame stockFrame"><table class="list" aria-label="Retouren"><thead><tr><th class="sel">${check("all", "Alle angezeigten Artikel auswählen", all)}</th>${sortHead("name", "Artikel")}${sortHead("place", "Lagerplatz")}${sortHead("person", "Person")}<th scope="col" class="condition">Mitgabe</th><th class="go"><span class="sr">Details</span></th></tr></thead><tbody>${rows
    .map(
      (r) => `<tr data-row="${r.id}" aria-selected="${checked.has(r.id)}">
 <td class="sel">${check("pick:" + r.id, r.name, checked.has(r.id))}</td><td><span class="productName">${articleLabel(r)}</span></td>
 <td class="place">${r.place}</td><td class="person">${r.owner}</td><td class="condition">${r.hold ? '<span class="status warn">Rückfrage</span>' : '<span class="status ok">Bereit</span>'}</td>
 <td class="go">${only("details:" + r.id, "Details zu " + r.name, "chevron-right")}</td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}

function stockFoot() {
  const n = checked.size;
  const count = $("#stockCount");
  if (count) count.textContent = String(shown().length);
  if (!n) {
    footer();
    return;
  }
  footer(
    `<span aria-live="polite">${n} <span class="hideSmall">ausgewählt</span></span>${only("unpick", "Auswahl aufheben", "x")}`,
    button("move", '<span class="moveWord">Ort ändern</span>', "map-pin", "secondaryPlace", 'aria-label="Ort ändern"') +
      primary("hand", "Mitgeben", "arrow-right"),
  );
}
function refreshStock(reset = false) {
  const y = reset ? 0 : view.scrollTop,
    focus = document.activeElement,
    cmd = focus?.dataset.cmd,
    inTable = view.contains(focus) || foot.contains(focus);
  view.innerHTML = inventory();
  stockFoot();
  view.scrollTop = y;
  if (inTable && cmd) ($('[data-cmd="' + cmd + '"]') || view).focus({ preventScroll: true });
}
function returns() {
  currentArticle = null;
  const n = countFilter(filtersNow);
  const filterButton = button(
    "filters",
    `<span class="wideText">Filter</span>${n ? `<span class="filterN">${n}</span>` : ""}`,
    "filter",
    n ? "filterTrigger tone" : "filterTrigger",
    `aria-label="Filter${n ? ", " + n + " aktiv" : ""}" aria-haspopup="dialog"`,
  );
  show(inventory(), "", "", search("Artikel, Nummer oder Person", term) + filterButton + scanner);
  head.querySelector(".title").insertAdjacentHTML("beforeend", `<span id="stockCount" class="byline num" aria-live="polite"></span>`);
  head.insertAdjacentHTML("beforeend", filterChips());
  stockFoot();
  view.scrollTop = storeScroll;
  listenQuery((value) => {
    term = value;
    checked.clear();
    refreshStock(true);
  });
}
function relocate(rows) {
  const previous = rows.map((r) => [r, r.place]);
  return function (place) {
    for (const [r, old] of previous) r.place = place ?? old;
    const detail = currentArticle;
    close();
    if (detail !== null) details(detail, true);
    else {
      checked.clear();
      refreshStock();
    }
    if (place) notice(`${amount(rows.length)} in ${place}`, button("undoPlace", "Rückgängig"));
  };
}

const series = (name, n) => Array.from({ length: n }, (_, i) => name + (i + 1));
const storage = ["A", "B", "C", "D", "E", "F"]
  .flatMap((letter) => series("Regal " + letter, 6))
  .concat(series("Halle ", 4), series("Vitrine ", 4), series("Wand ", 6));
let recent = ["Regal A2", "Halle 1", "Regal B4"];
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
const placeTitle = (text, count) => `<div class="placeSection"><span>${text}</span><small class="num">${count}</small></div>`;
const placeSearch = (mode) => `<div class="placeBox" data-mode="${mode}">
 <div class="placeSearch"><label class="search">${icon("search")}<input type="search" id="placeQuery" inputmode="search" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Lagerplatz suchen" placeholder="Lagerplatz suchen" aria-controls="placeRows">${only("clearPlace", "Ortssuche leeren", "circle-x", "quiet", "hidden")}</label>${mode === "filter" ? button("onlyPicked", "", "", "pickedToggle", 'hidden aria-pressed="false" aria-controls="placeRows"') : ""}</div>
 <div class="placeList" id="placeRows" role="${mode === "move" ? "radiogroup" : "group"}" aria-label="${mode === "move" ? "Neuer Lagerplatz" : "Lagerplätze"}"></div>
 <span class="sr" id="placeStatus" role="status"></span></div>`;
const origin = () => (moving.length && moving.every((r) => r.place === moving[0].place) ? moving[0].place : null);
const placePicked = () => pendingFilters.place ?? [];
function listPlaces() {
  const field = $("#placeQuery"),
    root = field.closest(".placeBox"),
    list = $("#placeRows");
  const single = root.dataset.mode === "move",
    term = placeWord(field.value);
  const onlyPicked = !single && root.dataset.picked !== undefined;
  const options = storage.filter(
    (name) =>
      (!onlyPicked || placePicked().includes(name)) &&
      (placeWord(name).startsWith(term) || name.split(" ").some((word) => placeWord(word).startsWith(term))),
  );
  const pinned = term || onlyPicked ? [] : recent.filter((p) => options.includes(p) && (!single || p !== origin()));

  const rest = options.filter((p) => !pinned.includes(p));
  const option = (
    place,
  ) => `<button type="button" class="placeRow" data-cmd="choosePlace:${storage.indexOf(place)}" data-place="${esc(place)}" role="${single ? "radio" : "checkbox"}" aria-label="${esc(place)}" aria-checked="false" ${single && origin() === place ? "disabled" : ""}>
 <span class="${single ? "placeMark" : "box"}">${single ? icon("map-pin") : ""}</span><span>${esc(place)}${pinned.includes(place) ? icon("history") : ""}</span><small class="end num"></small></button>`;
  const group = (title, places) => (places.length ? (term ? "" : placeTitle(title, places.length)) + places.map(option).join("") : "");
  list.innerHTML = options.length
    ? onlyPicked
      ? rest.map(option).join("")
      : group("Zuletzt verwendet", pinned) + group(term ? "Treffer" : "Alle weiteren Lagerplätze", rest)
    : `<div class="noPlace">${icon("map-pin-off")}<b>Kein Lagerplatz gefunden</b>${button("clearPlace", "Suche leeren", "", "quiet")}</div>`;
  $("#placeStatus").textContent = `${options.length} von ${storage.length} Lagerplätzen`;
  root.querySelector(".placeSearch button").hidden = !field.value;
  list.scrollTop = 0;
  updatePlaces();
}
function updatePlaces() {
  const root = pop.querySelector(".placeBox");
  if (!root) return;
  const single = root.dataset.mode === "move",
    list = $("#placeRows");
  const matches = single ? stock.filter((row) => !row.done) : results(pendingFilters, "place");
  const counts = new Map();
  for (const row of matches) counts.set(row.place, (counts.get(row.place) || 0) + 1);
  const selected = single ? (destination ? [destination] : []) : placePicked();
  for (const b of list.querySelectorAll("[data-place]")) {
    const name = b.dataset.place,
      selectedNow = selected.includes(name),
      n = counts.get(name) ?? 0;
    b.setAttribute("aria-checked", String(selectedNow));
    if (!single) b.querySelector(".box").innerHTML = selectedNow ? icon("check") : "";
    b.querySelector("small").innerHTML = single ? (selectedNow ? icon("check") : origin() === name ? "Aktuell" : "") : String(n);
  }
  if (!single) {
    const toggle = root.querySelector(".pickedToggle"),
      n = selected.length,
      only = root.hasAttribute("data-picked");
    toggle.hidden = !n;
    toggle.setAttribute("aria-pressed", String(only));
    toggle.setAttribute("aria-label", only ? `Alle ${storage.length} Lagerplätze zeigen` : `${n} gewählt · Nur Auswahl zeigen`);
    toggle.innerHTML = only ? icon("list") + "Alle " + storage.length : `${n} gewählt`;
    fieldHint(root, only);
  }
  if (single) {
    const confirm = pop.querySelector("[data-cmd=saveMove]");
    confirm.hidden = confirm.disabled = !destination;
    root.toggleAttribute("data-target", !!destination);
    confirm.setAttribute("aria-label", destination ? "Ort ändern nach " + destination : "Ort ändern");
    if (destination) $("#placeStatus").textContent = destination + " ausgewählt";
    const first = list.querySelector("[aria-checked=true]") || list.querySelector("button[data-place]:enabled");
    for (const row of list.querySelectorAll("button[data-place]")) row.tabIndex = first === row ? 0 : -1;
  }
}
function fieldHint(root, selected) {
  const q = root.querySelector("input");
  q.placeholder = selected
    ? innerWidth < 410
      ? "Auswahl"
      : `In Auswahl suchen (${placePicked().length})`
    : innerWidth < 410 && placePicked().length
      ? "Suchen"
      : "Lagerplatz suchen";
}
function revealTarget(row) {
  if (!row) return;
  const list = $("#placeRows"),
    a = row.getBoundingClientRect(),
    b = list.getBoundingClientRect();
  const confirm = pop.querySelector("[data-cmd=saveMove]:not([hidden])")?.getBoundingClientRect();
  const limit = confirm && confirm.left < a.right ? Math.min(b.bottom, confirm.top - 8) : b.bottom;
  if (a.top < b.top) list.scrollTop += a.top - b.top - 2;
  else if (a.bottom > limit) list.scrollTop += a.bottom - limit + 2;
}
// Keep an iPad's own touch indicator. Desktop scrollbars take up room even inside a scaled device frame.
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
function connectPlaces() {
  const field = $("#placeQuery");
  field.oninput = () => {
    if (pop.classList.contains("moveSheet")) destination = undefined;
    listPlaces();
  };
  // A tap on a filter result can be followed by the next letter.
  if (pop.classList.contains("filterPanel"))
    pop.querySelector("#placeRows").addEventListener("pointerdown", (e) => {
      if (e.target.closest("[data-place]") && document.activeElement === field) e.preventDefault();
    });
  field.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape" && field.value) {
      e.preventDefault();
      e.stopPropagation();
      handlers.clearPlace();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
    const items = pop.querySelectorAll(".placeRow:enabled");
    const first = items[e.key === "ArrowUp" ? items.length - 1 : 0];
    e.preventDefault();
    if (!first) return;
    if (e.key === "Enter" && items.length === 1) {
      first.click();
      return;
    }
    first.focus();
  };
  $("#placeRows").onfocusin = (e) => {
    if (e.target.matches("[data-place]")) revealTarget(e.target);
  };
  $("#placeRows").onkeydown = (event) => {
    if (event.altKey || event.metaKey || !event.target.matches("button[data-place]")) return;
    const items = [...pop.querySelectorAll(".placeRow:enabled")],
      at = items.indexOf(event.target);
    const end = items.length - 1,
      target = {
        ArrowDown: Math.min(end, at + 1),
        ArrowRight: Math.min(end, at + 1),
        ArrowUp: Math.max(0, at - 1),
        ArrowLeft: Math.max(0, at - 1),
        Home: 0,
        End: end,
      }[event.key];
    if (typeof target !== "number") return;
    event.preventDefault();
    items[target]?.focus();
    if (items[target]?.getAttribute("role") === "radio") items[target]?.click();
  };
  listPlaces();
  scrollHint($("#placeRows"));
}
let moving = [],
  destination;
function move(ids) {
  moving = ids;
  destination = undefined;
  panel(
    "Lagerplatz ändern",
    placeSearch("move"),
    primary("saveMove", ids.length > 1 ? `Ort für ${ids.length} ändern` : "Ort ändern", "check", true),
  );
  pop.classList.add("moveSheet");
  connectPlaces();
}
Object.assign(handlers, {
  clearPlace() {
    const input = $("#placeQuery");
    input.value = "";
    listPlaces();
    input.focus({ preventScroll: true });
  },
  onlyPicked() {
    const root = pop.querySelector(".placeBox"),
      q = $("#placeQuery");
    const on = root.toggleAttribute("data-picked");
    if (on) {
      root.dataset.term = q.value;
      q.value = "";
    } else {
      q.value = root.dataset.term || "";
      delete root.dataset.term;
    }
    listPlaces();
  },
  choosePlace(index) {
    const name = storage[+index];
    if (!name) return;
    if (pop.classList.contains("moveSheet")) {
      if (origin() === name) return;
      destination = name;
      updatePlaces();
      revealTarget($("#placeRows").querySelector("[aria-checked=true]"));
      return;
    }
    const picked = placePicked();
    pendingFilters.place = picked.includes(name) ? picked.filter((place) => place !== name) : [...picked, name];
    const root = pop.querySelector(".placeBox[data-picked]");
    if (root) {
      const current = pop.querySelector("[data-place]:focus"),
        old = [...$("#placeRows").querySelectorAll("[data-place]")].indexOf(current),
        scroll = $("#placeRows").scrollTop;
      if (!placePicked().length) {
        handlers.onlyPicked();
        $("#placeQuery").focus({ preventScroll: true });
      } else {
        listPlaces();
        $("#placeRows").scrollTop = scroll;
        const buttons = $("#placeRows").querySelectorAll("[data-place]");
        if (current) (buttons[Math.min(old, buttons.length - 1)] || $("#placeQuery")).focus({ preventScroll: true });
      }
    }
    drawFilters();
  },
  saveMove() {
    if (!destination || destination === origin()) return;
    recent = [destination, ...recent.filter((place) => place !== destination)].slice(0, 3);
    const put = relocate(moving);
    put(destination);
    handlers.undoPlace = () => {
      put();
      toast.replaceChildren();
    };
  },
});
function scanStock() {
  panel(
    "Artikel scannen",
    `<div class="stack"><div class="ticketIcon">${icon("barcode")}</div><p>Probiere den Scan mit einem Etikett aus.</p><div class="choices">${stock
      .filter((r) => !r.done)
      .slice(0, 3)
      .map((r) => choice("details:" + r.id, r.code, r.name, "tag"))
      .join("")}</div></div>`,
  );
}
function hand() {
  const rows = selected();
  if (new Set(rows.map((x) => x.owner)).size > 1 || rows.some((x) => x.hold)) {
    const valid = rows.filter((x) => !x.hold);
    panel(
      "Auswahl prüfen",
      `<div class="stack"><p>${rows.some((x) => x.hold) ? "Für einzelne Artikel ist noch eine Rückfrage offen. " : ""}Eine Quittung gilt jeweils für eine Person.</p>${[...new Set(valid.map((r) => r.owner))].map((owner) => choice("forPerson:" + owner, owner, amount(valid.filter((r) => r.owner === owner).length) + " bereit", "user")).join("")}</div>`,
      button("close", "Zurück zur Auswahl"),
    );
    return;
  }
  handReview(rows);
}
Object.assign(handlers, {
  pick(key) {
    let i = +key;
    if (checked.has(i)) checked.delete(i);
    else checked.add(i);
    refreshStock();
  },
  unpick() {
    checked.clear();
    refreshStock();
  },
  all() {
    const rows = shown(),
      on = rows.some((r) => !checked.has(r.id));
    for (let r of rows) on ? checked.add(r.id) : checked.delete(r.id);
    refreshStock();
  },
  sort(key) {
    let order = key === "person" ? "owner" : key;
    descending = orderBy === order && !descending;
    orderBy = order;
    refreshStock(true);
  },
  details,
  move() {
    move(selected());
  },
  singleMove(i) {
    move([stock[+i]]);
  },
  togglePanel(i) {
    close();
    let k = +i;
    if (checked.has(k)) checked.delete(k);
    else checked.add(k);
    backToStock();
  },

  hand,
  forPerson(owner) {
    checked = new Set(
      selected()
        .filter((r) => r.owner === owner && !r.hold)
        .map((r) => r.id),
    );
    close();
    refreshStock();
    hand();
  },
});
view.addEventListener("click", (e) => {
  const row = e.target.closest("tr[data-row]");
  if (row && !e.target.closest("button")) handlers.pick(row.dataset.row);
});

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
        if (button.isConnected && !pop.open) action(...button.dataset.cmd.split(":"));
      }, left);
    };
  }
}

const notes = {
  vase: ["Steinzeug, grün glasiert", "28 cm hoch · Ø 19 cm", "In Seidenpapier wickeln und stehend übergeben."],
  lamp: ["Messing und Stoff", "46 cm hoch", "Leuchtmittel und Schirm zusammen mitgeben."],
  chair: ["Holz und Polster", "Sitzhöhe 45 cm", "Bitte zu zweit aus dem Regal nehmen."],
  picture: ["Holzrahmen mit Glas", "42 × 56 cm", "Glas mit Pappe schützen."],
  teapot: ["Porzellan, glasiert", "1,2 l", "Den Deckel separat einwickeln."],
  clock: ["Holz und Glas", "24 × 30 cm", "Der Schlüssel liegt im Fach auf der Rückseite."],
};
const dates = ["18. Dezember", "17. Dezember", "16. Dezember", "15. Dezember", "14. Dezember"];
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
function details(key, replacing = false) {
  const r = stock[+key];
  if (!r || r.done) return;
  if (currentArticle === null && view.querySelector("table")) {
    storeScroll = view.scrollTop;
    anchorArticle = r.id;
  }
  currentArticle = r.id;
  const result = shown(),
    i = result.indexOf(r);
  const [material, size, tip] = notes[r.kind];
  const title = `<div class="detailHeading"><div class="cluster"><span class="byline num">${r.code}</span>${r.hold ? '<span class="status warn">Rückfrage</span>' : '<span class="status ok">Bereit zur Mitgabe</span>'}</div><h2>${r.name}</h2><p>${material} · ${size}</p></div>`;
  const control = (name, value, id, pic, end) =>
    button(
      id,
      `${icon(pic)}<span><small>${name}</small><strong>${esc(value)}</strong></span><span class="end">${end}${icon("chevron-right")}</span>`,
      "",
      "datum",
    );
  const article = `<article class="frame itemPage">
 <div class="visual"><button type="button" class="photo" data-cmd="zoom" aria-label="Bild vergrößern">${pictureOf(r)}<span>${icon("arrows-maximize")}</span></button></div>
 <div class="story">${title}<div class="basics">
 ${control("Lagerplatz", r.place, "singleMove:" + key, "map-pin", "Ändern")}
 ${control("Einliefernde Person", r.owner, "ownerStock", "user", "Retouren")}
 </div>
 <div class="note"><h3>${icon(r.hold ? "alert-triangle" : "notes")}${r.hold ? "Vor der Mitgabe klären" : "Hinweis zur Mitgabe"}</h3><p>${r.hold ? "Das Team im Büro muss die Freigabe bestätigen." : tip}</p></div>
 <details class="past"><summary>${icon("history")}Verlauf<span class="end">${icon("chevron-down")}</span></summary>${line("Zur Retoure gelegt", dates[r.id % dates.length])}${line("Eingeliefert", "24. Oktober")}${line("Einlieferung", "E " + (724 - r.id))}</details>
 </div></article>`;
  const nav =
    i < 0
      ? ""
      : `<div class="pager">${only("browse:-1", "Vorheriger Artikel", "chevron-left", "quiet", i === 0 ? "disabled" : "")}<span class="num">${i + 1} von ${result.length}</span>${only("browse:1", "Nächster Artikel", "chevron-right", "quiet", i === result.length - 1 ? "disabled" : "")}</div>`;
  const pick = button(
    "togglePanel:" + key,
    `<span>${checked.has(r.id) ? "Abwählen" : "Auswählen"}</span>`,
    checked.has(r.id) ? "square-check" : "square",
    "detailPick",
  );
  show(article, "", pick + (!r.hold ? primary("handSingle", "Mitgeben", "arrow-right") : ""), nav, "Retouren", "", "", "stock");
  detailFeedback(view.querySelector(".basics"));
  if (!replacing) history.pushState({ detail: true }, "", "#artikel-" + r.id);
}
function backToStock() {
  const key = anchorArticle ?? currentArticle;
  if (history.state?.detail) {
    history.back();
    return;
  }
  history.replaceState(null, "", "#retouren");
  returns();
  restoreLink(key);
}
function restoreLink(id) {
  const target = view.querySelector(`[data-cmd="details:${id}"]`);
  target?.focus({ preventScroll: true });
  anchorArticle = null;
}
window.addEventListener("popstate", () => {
  if (guest || app !== "retouren") return;
  if (history.state?.detail && location.hash.startsWith("#artikel-")) {
    details(location.hash.slice(8), true);
    return;
  }
  const key = anchorArticle ?? currentArticle;
  returns();
  restoreLink(key);
});
Object.assign(handlers, {
  stock: backToStock,
  browse(direction) {
    const list = shown(),
      i = list.indexOf(stock[currentArticle]),
      next = list[i + +direction];
    if (next) {
      details(next.id, true);
      history.replaceState(history.state, "", "#artikel-" + next.id);
    }
  },
  zoom() {
    const r = stock[currentArticle];
    panel(
      r.name,
      `<div class="largePhoto">${pictureOf(r).replaceAll('id="', 'id="zoom-').replaceAll("url(#", "url(#zoom-").replaceAll('href="#', 'href="#zoom-')}</div>`,
    );
    pop.classList.add("lightbox");
  },
  ownerStock() {
    const person = stock[currentArticle].owner;
    term = "";
    history.replaceState(null, "", "#retouren");
    applyFilter({ owner: [person] });
  },
  handSingle() {
    const r = stock[currentArticle];
    if (r && !r.hold) handReview([r]);
  },
});

let mode = "",
  receipt = [],
  inkModel = { paths: [] },
  failedOnce = false,
  visitResult = "";
function welcome() {
  show(
    sheet(
      intro("Was möchten Sie vorbereiten?", "Wählen Sie, was die Person am iPad sehen soll.") +
        `<div class="choices">${choice("prepare:contact", "Kundendaten aufnehmen", "Name und Kontakt selbst eintragen lassen.", "user-plus")}${choice("prepare:sign", "Herausgabe quittieren", "Artikel prüfen und den Empfang unterschreiben.", "writing-sign")}${choice("prepare:confirm", "Einlieferung bestätigen", "Die einliefernde Person bestätigt den Beleg.", "file-check")}</div>`,
    ),
    "Für das Team",
  );
}
function prepare(next) {
  mode = next;
  receipt = next === "contact" ? [] : stock.slice(0, 2);
  handReview(receipt);
}
function handReview(rows) {
  if (app === "retouren") {
    mode = "sign";
    receipt = rows;
    if (view.querySelector("table")) storeScroll = view.scrollTop;
  }
  const contact = mode === "contact";
  panel(
    "iPad weitergeben",
    `<div class="stack"><p>${contact ? "Die Person kann jetzt ihre Angaben eintragen." : `${receipt[0].owner} kann ${amount(rows.length)} prüfen und ${mode === "sign" ? "den Empfang quittieren" : "die Einlieferung bestätigen"}.`}</p>${contact ? "" : `<div>${rows.map((r) => line(r.name, r.code)).join("")}</div>`}<p class="muted">Die Person sieht nur diesen Vorgang. Für die Rückkehr braucht es wieder den Teamzugang.</p></div>`,
    button("close", "Abbrechen") + primary("begin", "Weitergeben", "arrow-right"),
  );
}
function begin() {
  guest = true;
  inkModel = { paths: [] };
  failedOnce = false;
  typedMode = false;
  typedName = "";
  if (mode === "contact") contactForm();
  else readReceipt();
}

const requiredLabel = (label, need = true) =>
  `<span class="fieldName">${label}<small aria-hidden="true">${need ? "Pflichtfeld" : "Optional"}</small></span>`;
const fieldError = (id) => `<span id="${id}-error" class="fieldError" hidden></span>`;
function errorAt(input, text) {
  const out = document.getElementById(input.id + "-error");
  out.hidden = !text;
  out.textContent = text;
  input.setAttribute("aria-invalid", String(!!text));
  if (text) {
    input.setAttribute("aria-describedby", out.id);
    input.addEventListener("input", () => errorAt(input, ""), { once: true });
  } else input.removeAttribute("aria-describedby");
}
function field(name, label, example, type = "text", need = true) {
  return `<label class="field" for="${name}">${requiredLabel(label, need)}<input name="${name}" id="${name}" type="${type}" ${need ? "required" : ""} autocomplete="off" placeholder="${example}">${fieldError(name)}</label>`;
}
function contactForm() {
  stage = "angaben";
  show(
    sheet(
      intro("Wie erreichen wir Sie?", "Wir nehmen Ihre Angaben zur Prüfung entgegen. Bitte verwenden Sie hier nur Beispieldaten.") +
        `<form id="contact" class="stack" autocomplete="off" novalidate><div class="cluster fieldRow">${field("given", "Vorname", "Lina")}${field("family", "Nachname", "Vogt")}</div>${field("mail", "E-Mail-Adresse", "lina@example.org", "email")}${field("phone", "Telefon", "", "tel", false)}<span class="sr" id="formError" role="alert"></span></form>`,
    ),
    "",
    primary("sendForm", "Angaben abgeben", "check"),
    "",
    "Ihre Angaben",
    "Empfang",
    "user",
  );
  $("#contact").onsubmit = (e) => {
    e.preventDefault();
    handlers.sendForm();
  };
  $("#contact").onkeydown = (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const inputs = [...$("#contact").querySelectorAll("input")],
      next = inputs[inputs.indexOf(e.target) + 1];
    if (next) next.focus();
    else handlers.sendForm();
  };
}
function sendForm() {
  const messages = {
    given: "Bitte geben Sie Ihren Vornamen ein.",
    family: "Bitte geben Sie Ihren Nachnamen ein.",
    mail: "Bitte geben Sie Ihre E-Mail-Adresse ein.",
  };
  let first;
  for (const f of $("#contact").querySelectorAll("[required]")) {
    let text = !f.value.trim()
      ? messages[f.name]
      : f.validity.typeMismatch
        ? "Bitte geben Sie eine gültige E-Mail-Adresse wie lina@example.org ein."
        : "";
    errorAt(f, text);
    if (text && !first) first = f;
  }
  if (first) {
    $("#formError").textContent = "Bitte prüfen Sie die markierten Felder.";
    first.focus({ preventScroll: true });
    first.closest("label").scrollIntoView({ block: "nearest" });
    return;
  }
  finish(true);
}

function readReceipt() {
  stage = "beleg";
  const sign = mode === "sign";
  show(
    sheet(
      intro(
        sign ? "Stimmen die Artikel?" : "Stimmt die Einlieferung?",
        sign
          ? "Prüfen Sie die Liste. Im nächsten Schritt können Sie den Empfang unterschreiben."
          : "Bitte prüfen Sie die aufgeführten Artikel. Sie können den Beleg direkt bestätigen.",
        `${sign ? "Herausgabe" : "Einlieferung"} · Q 2841`,
      ) +
        `<div class="stack"><div class="paper">${line("Name", receipt[0].owner)}${receipt.map((r) => line(`<span class="cluster">${art(r.kind)}${r.name}</span>`, `<small>${r.code}</small>`)).join("")}</div>${hint("Stimmt etwas nicht? Geben Sie das iPad bitte zur Klärung zurück.")}</div>`,
    ),
    '<span class="hideSmall">' + (sign ? "1 von 2" : "") + "</span>",
    button("end", "Ablehnen", "", "quiet") +
      primary(sign ? "draw" : "submit", sign ? "Weiter" : "Bestätigen", sign ? "arrow-right" : "check"),
    "",
    "Ihre Quittung",
    "Empfang",
    "file-text",
  );
}

let typedMode = false,
  typedName = "";
function draw() {
  stage = "zeichnen";
  const test = document.body.dataset.state === "stifttest";
  const text = typedMode ? "Geben Sie Ihren Vor- und Nachnamen ein." : "Bitte unterschreiben Sie.";
  const tools = typedMode
    ? button("write", "Mit dem Stift zeichnen", "writing-sign", "quiet")
    : button("typeName", "Namen eingeben", "keyboard", "quiet");
  const ink = `<div class="pad"><div class="prompt">${icon("writing-sign")}<span>Hier mit Stift oder Finger zeichnen</span></div><svg id="ink" role="img" aria-label="Unterschriftsfeld" xmlns="http://www.w3.org/2000/svg"></svg></div>
 <div class="signatureTools">${tools}<span class="fill"></span>${button("undo", "Rückgängig", "arrow-back-up", "quiet")}${button("erase", "Löschen", "trash", "quiet")}</div>
 <div id="sigStatus" role="status" class="${test ? "diagnosis" : "sr"}"></div>`;
  show(
    sheet(
      intro(
        text,
        `Mit Ihrer Unterschrift bestätigen Sie den Empfang ${receipt.length === 1 ? "dieses Artikels" : `der ${receipt.length} Artikel`}.`,
        "Herausgabe · Q 2841",
      ) +
        (typedMode ? `<div class="stack">${field("signatureName", "Vor- und Nachname", "Lina Vogt")}<div>${tools}</div></div>` : ink) +
        `<small>Bitte verwenden Sie nur Beispieldaten. Die Vorschau speichert keine Unterschriften.</small><div id="formError"></div>`,
    ),
    '<span class="hideSmall">2 von 2</span>',
    primary("submit", "Unterschreiben", "check", !typedMode && !inkModel.paths.length),
    "",
    "Ihre Quittung",
    "Empfang",
    "file-text",
    "read",
  );
  if (typedMode) {
    const name = $("#signatureName");
    name.value = typedName;
    name.oninput = () => {
      typedName = name.value;
      errorAt(name, "");
    };
    name.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) handlers.submit();
    };
    name.focus();
    return;
  }
  installInk(inkModel, handlers, test, hint);
}

function end() {
  panel(
    "Vorgang beenden?",
    `<p>Ihre Eingaben werden verworfen. Geben Sie das iPad anschließend an das Team zurück.</p>`,
    button("close", "Zurück") + primary("abandon", "Beenden"),
  );
}
function finish(success) {
  if (success && app === "retouren") {
    for (let r of receipt) r.done = true;
    checked.clear();
  }
  inkModel = { paths: [] };
  typedName = "";
  typedMode = false;
  receipt = [];
  stage = "fertig";
  visitResult = success
    ? mode === "sign"
      ? "Empfang quittiert"
      : mode === "confirm"
        ? "Einlieferung bestätigt"
        : "Angaben abgegeben"
    : "Vorgang beendet";
  show(
    center(
      success ? "circle-check" : "lock",
      success ? "Vielen Dank." : "Vorgang beendet.",
      "Bitte geben Sie das iPad an das Team zurück.",
    ),
    "",
    button("team", "Für das Team", "lock"),
    "",
    "Empfang",
    "",
    "lock",
  );
}
function team() {
  panel(
    "Teamzugang",
    `<div class="stack"><p>In der App meldet sich hier das Team wieder an. In der Vorschau kannst du den Wechsel ausprobieren.</p></div>`,
    button("close", "Zurück") + primary("resume", "Zugang simulieren"),
  );
}
Object.assign(handlers, {
  prepare,
  begin,
  read: readReceipt,
  draw,
  end,
  abandon: () => finish(false),
  team,
  submit() {
    if (mode === "sign" && typedMode) {
      let name = $("#signatureName");
      if (!/\p{L}.*\p{L}/u.test(name.value.trim())) {
        errorAt(name, "Bitte geben Sie Ihren Vor- und Nachnamen ein.");
        name.focus();
        return;
      }
    } else if (mode === "sign" && !inkModel.paths.length) return;
    if (document.body.dataset.state === "stoerung" && !failedOnce) {
      failedOnce = true;
      $("#formError").innerHTML = hint("Die Quittung ist noch offen. Die Zeichnung ist erhalten. Bitte versuchen Sie es erneut.", true);
      $("#formError").scrollIntoView({ block: "nearest" });
      $("[data-cmd=submit]").innerHTML = "Erneut versuchen";
      return;
    }
    finish(true);
  },
  sendForm,
  typeName() {
    typedMode = true;
    draw();
  },
  write() {
    typedMode = false;
    draw();
  },
  resume() {
    guest = false;
    close();
    if (app === "retouren") returns();
    else welcome();
    notice(visitResult);
  },
});

let guestSearch = "";
const tickets = [
  "Ada Kern",
  "Nora Pfeil",
  "Juri Bach",
  "Toni Grün",
  "Hanna Sommer",
  "Samir Hahn",
  "Lina Vogt",
  "Theo Marx",
  "Vera Berg",
  "Luka Santos",
  "Nina Maurer",
  "Karl Bauer",
].map((name, id) => ({ name, id, code: "E-" + (1264 + id), inside: [2, 3, 7, 9].includes(id), type: id % 3 ? "Parkett" : "Empore" }));
const people = () => tickets.filter((p) => (p.name + " " + p.code).toLowerCase().includes(guestSearch.trim().toLowerCase()));
function audience() {
  const rows = people(),
    num = tickets.filter((p) => p.inside).length;
  return !rows.length
    ? center("search", "Keine Gäste gefunden", "Suche nach einem Namen oder einer Ticketnummer.", button("clear", "Suche leeren"))
    : `<div class="frame"><div class="people"><div class="stats"><strong>${num} von ${tickets.length}</strong><span>anwesend</span><div class="progress"><span style="width:${(num / tickets.length) * 100}%"></span></div></div>${rows
        .map(
          (p) =>
            `<div class="personRow"><span class="personIcon" style="--hue:${["#48807c", "#864c80", "#42699d", "#935524"][p.id % 4]}">${p.name
              .split(" ")
              .map((s) => s[0])
              .join(
                "",
              )}</span><span class="identity"><b>${p.name}</b><small>${p.code} · ${p.type}</small></span>${p.inside ? `<span class="done">${icon("check")}Im Saal</span>` : button("admit:" + p.id, "Einlassen", "", "tone", `aria-label="${p.name} einlassen"`)}</div>`,
        )
        .join("")}</div></div>`;
}
function entry() {
  show(
    audience(),
    '<span class="hideSmall">Gästeliste</span>',
    primary("scan", "Ticket scannen", "qrcode"),
    search("Name oder Ticketnummer", guestSearch),
  );
  listenQuery((q) => {
    guestSearch = q;
    view.innerHTML = audience();
    view.scrollTop = 0;
  });
}
function scanPeople() {
  const input = tickets.find((t) => !t.inside),
    dup = tickets.find((t) => t.inside);
  panel(
    "Ticket scannen",
    `<div class="stack"><div class="ticketIcon">${icon("qrcode")}</div><p>Welches Ticket möchtest du als Scan ausprobieren?</p>${[
      input,
      dup,
    ]
      .filter(Boolean)
      .map((p) => choice("ticket:" + p.id, p.code, p.inside ? "Schon eingelassen" : "Neuer Gast", "ticket"))
      .join("")}</div>`,
  );
}
function ticket(key) {
  let p = tickets[+key];
  panel(
    p.inside ? "Schon eingelassen" : "Ticket gültig",
    `<div class="stack">${line(p.name, p.code)}${line("Bereich", p.type)}${p.inside ? hint("Der Gast wurde bereits gezählt. Bitte prüfe das Ticket.") : ""}</div>`,
    button("scan", "Weiter scannen") + (p.inside ? "" : primary("admit:" + key, "Einlassen", "check")),
  );
}
Object.assign(handlers, {
  ticket,
  admit(k) {
    let p = tickets[+k];
    if (p.inside) {
      ticket(k);
      return;
    }
    p.inside = true;
    close();
    let y = view.scrollTop;
    view.innerHTML = audience();
    view.scrollTop = y;
    notice(p.name + " ist im Saal.", button("undoTicket:" + k, "Rückgängig"));
    view.querySelector("button")?.focus({ preventScroll: true });
  },
  undoTicket(k) {
    let p = tickets[+k];
    p.inside = false;
    view.innerHTML = audience();
    toast.replaceChildren();
  },
});
const steps = [
  ["Ausgang freihalten", "Ist der Fluchtweg frei?", "Vom Arbeitsplatz bis zur Tür muss der Weg frei bleiben.", "door-exit"],
  ["Löschgerät", "Ist der Feuerlöscher erreichbar?", "Prüfe, ob das Gerät am markierten Platz hängt.", "fire-extinguisher"],
  ["Erste Hilfe", "Ist der Kasten vollständig?", "Prüfe den Bestand anhand der Liste im Deckel.", "first-aid-kit"],
  ["Abschluss", "Sind die Fenster geschlossen?", "Prüfe beide Fenster vor dem Verlassen der Werkstatt.", "window"],
];
let step = 0,
  reports = [],
  draftNote = "";
function scene(index) {
  const station = [
    `<path fill="#405650" d="M66 70h160v185H66z"/><path fill="#759b8e" d="M74 78h144v177H74z"/><path fill="#c1d4cc" d="M92 96h108v75H92z"/><path fill="#f3f5e8" d="M92 96h24l51 75h-25zm36 0h8l51 75h-8z" opacity=".55"/><rect x="83" y="188" width="126" height="9" rx="4" fill="#485750"/><path fill="#267260" d="M109 22h76v38h-76z"/><path stroke="#fff" stroke-width="4" fill="none" d="M116 36h18m-10-8-8 8 8 8m38-16h12v27h-12m-7-11-8-8 11-2 5 5m-8 5-7 9m7-9 12 9"/><circle cx="153" cy="29" r="3" fill="white"/><g fill="#c09167"><rect x="267" y="170" width="87" height="83"/><rect x="285" y="116" width="61" height="53"/></g><path fill="#a07250" d="M308 171h11v82h-11zm1-55h10v53h-10z"/>`,
    `<rect x="130" y="72" width="120" height="160" fill="#c9d1c9" rx="6"/><path d="M190 110q-59-21-46 65" fill="none" stroke="#394640" stroke-width="8"/><rect x="165" y="110" width="54" height="110" rx="19" fill="#bf493c"/><path fill="#34413b" d="M184 111V93l42-4-1 7-25 5v10zM143 155l11 30-18-1z"/><rect x="171" y="130" width="40" height="62" rx="6" fill="#ffefdb"/><path stroke="#a86455" stroke-width="4" d="M179 145h24m-24 9h24m-24 9h18"/><rect x="161" y="12" width="63" height="52" rx="5" fill="#bf493c"/><path fill="white" d="M181 48v-9l7-10 4 11 7-17q22 28-5 32z"/>`,
    `<rect x="98" y="57" width="182" height="156" fill="#c7cec4" rx="7"/><rect x="114" y="66" width="156" height="136" fill="#548471" rx="9"/><path fill="#f6faf8" d="M181 99h23v23h24v23h-24v23h-23v-23h-24v-23h24Z"/><path fill="#e1e9df" d="M249 115h7v36h-7z"/>`,
    `<path fill="#495e58" d="M42 35h286v169H42z"/><path fill="#a4c7cb" d="M51 44h268v151H51z"/><circle cx="248" cy="98" r="35" fill="#f4e3b1"/><path fill="#779688" d="M51 174q55-72 129-8t139-20v49H51z"/><path stroke="#495e58" stroke-width="8" d="M185 40v163M48 120h273"/><path fill="#e6c19a" d="M30 205h315v14H30z"/>`,
  ];
  return `<div class="scene" aria-hidden="true"><svg viewBox="0 0 380 300"><path fill="#e0e6df" d="M0 0h380v300H0z"/><path fill="#c3ccc4" d="M0 240h380v60H0z"/><path fill="#aebaaf" d="M0 240h380v7H0z"/><path stroke="#a8b7ae" fill="none" d="M0 274h380m-327 26 74-53m148 53-32-53"/><path fill="#f2f4eb" d="M0 0h255L0 160Z" opacity=".62"/>${station[index]}</svg></div>`;
}

function tour() {
  if (step === steps.length) {
    review();
    return;
  }
  if (step > steps.length) {
    reported();
    return;
  }
  let [name, question, desc, pic] = steps[step];
  show(
    `<div class="frame review">${scene(step)}<div class="fields">
 ${intro(question, desc, icon(pic) + name)}<div class="choices">${choice("good", "In Ordnung", "Zum nächsten Prüfpunkt", "check")}${choice("note", "Mangel festhalten", "Eine kurze Notiz hinterlegen", "alert-triangle")}</div>
 ${reports[step] ? `<small>Festgehalten · ${esc(reports[step].note || "In Ordnung")}</small>` : ""}</div></div>`,
    "",
    "",
    `<span class="stepCount">${step + 1} von ${steps.length}</span><div class="steps" aria-hidden="true" style="max-width:180px">${steps.map((s, i) => `<span class="${i <= step ? "passed" : ""}"></span>`).join("")}</div>`,
    undefined,
    undefined,
    undefined,
    step ? "prev" : undefined,
  );
}
function review() {
  const missing = reports.filter((r) => r?.note).length;
  show(
    sheet(
      intro(
        "Rundgang prüfen",
        missing ? `${missing} ${missing === 1 ? "Mangel wurde" : "Mängel wurden"} festgehalten.` : "Alle Prüfpunkte sind in Ordnung.",
      ) +
        `<div class="choices">${steps.map(([label], i) => choice("jump:" + i, label, esc(reports[i]?.note || "In Ordnung"), reports[i]?.note ? "alert-triangle" : "check")).join("")}</div>`,
    ),
    "",
    primary("report", "Abschließen", "check"),
    '<span class="stepCount">4 von 4</span>',
    "Rundgang",
    "Werkstatt",
    "list-check",
    "prev",
  );
}
function reported() {
  show(
    center(
      "clipboard-check",
      "Rundgang abgeschlossen.",
      `${reports.length} Prüfpunkte im Protokoll.`,
      button("again", "Neuer Rundgang", "refresh"),
    ),
    "",
    button("review", "Protokoll ansehen"),
  );
}
function saveFinding(note) {
  reports[step] = { note };
  draftNote = "";
  step++;
  tour();
}
Object.assign(handlers, {
  good() {
    saveFinding("");
  },
  note() {
    panel(
      "Mangel festhalten",
      `<div class="stack"><p>${steps[step][0]}</p><label class="field">${requiredLabel("Was ist aufgefallen?")}<textarea id="note" rows="3" placeholder="Kurz beschreiben" required>${esc(draftNote || reports[step]?.note || "")}</textarea>${fieldError("note")}</label></div>`,
      button("close", "Abbrechen") + primary("noted", "Übernehmen", "check"),
    );
    $("#note").oninput = (e) => {
      draftNote = e.target.value;
    };
    $("#note").focus();
  },
  noted() {
    let val = $("#note").value.trim();
    if (!val) {
      $("#note").value = "";
      errorAt($("#note"), "Beschreibe kurz den Mangel.");
      $("#note").focus();
      return;
    }
    saveFinding(val);
  },
  prev() {
    step = Math.max(0, step - 1);
    draftNote = "";
    tour();
  },
  jump(k) {
    step = +k;
    tour();
  },
  review() {
    step = steps.length;
    review();
  },
  report() {
    step = steps.length + 1;
    reported();
  },
  again() {
    step = 0;
    reports = [];
    tour();
  },
});
const products = [
  ["espresso", "Espresso", 240],
  ["latte", "Cappuccino", 370],
  ["coffee", "Kaffee", 310],
  ["tea", "Minztee", 350],
  ["soda", "Zitronenlimo", 410],
  ["water", "Wasser", 260],
  ["croissant", "Croissant", 290],
  ["cake", "Käsekuchen", 440],
  ["cookie", "Schokokeks", 220],
].map(([kind, name, price], index) => ({ kind, name, price, qty: 0, index }));
const eur = (amount) => new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(amount / 100);
const cart = () => products.filter((p) => p.qty > 0),
  total = () => cart().reduce((s, p) => s + p.price * p.qty, 0),
  qty = () => cart().reduce((s, p) => s + p.qty, 0);
const small = matchMedia("(max-width:800px)");
let onlyCart = false,
  category = "Alle",
  orderCount = 0,
  sent = false;
function tiles() {
  return `<div class="tabs" role="group" aria-label="Sortiment">${["Alle", "Getränke", "Gebäck"].map((c) => button("category:" + c, c, "", "", `aria-pressed="${category === c}"`)).join("")}</div><div class="goods">${products
    .filter((p) => category === "Alle" || (category === "Gebäck" ? p.index >= 6 : p.index < 6))
    .map((p) =>
      button(
        "plus:" + p.index,
        `${art(p.kind)}${p.qty ? `<span class="qty">${p.qty}</span>` : ""}<span>${p.name}<small class="num">${eur(p.price)}</small></span>`,
        "",
        "product",
        `aria-label="${p.name} hinzufügen, ${p.qty} im Bon" ${p.qty ? "data-picked" : ""}`,
      ),
    )
    .join("")}</div>`;
}
function bill() {
  return (
    `<div class="cluster"><h3>Bestellung</h3>${qty() ? only("removeOrder", "Bestellung leeren", "trash", "quiet end") : ""}</div>` +
    (qty()
      ? `<div class="lines">${cart()
          .map(
            (p) =>
              `<div class="billLine"><div class="cluster"><strong>${p.name}</strong><span class="end num">${eur(p.price * p.qty)}</span></div><div class="counter">${only("minus:" + p.index, p.name + " weniger", "minus")}<span class="num">${p.qty}</span>${only("plus:" + p.index, p.name + " mehr", "plus")}</div></div>`,
          )
          .join("")}</div><div class="cluster total"><b>Summe</b><span class="end num">${eur(total())}</span></div>`
      : `<div class="noItems">${icon("receipt")}<span>Tippe auf ein Produkt, um es hinzuzufügen.</span></div>`)
  );
}
function coffeeShop() {
  if (sent) {
    show(center("receipt", "Bestellung aufgenommen.", `Tisch 4 · Bon ${orderCount}`, primary("againCoffee", "Neue Bestellung", "plus")));
    return;
  }
  const { activeElement } = document,
    inside = activeElement?.closest(".basket") ? ".basket " : activeElement?.closest(".catalog") ? ".catalog " : "";
  let focus = activeElement?.dataset.cmd,
    y = $(".catalog")?.scrollTop || 0,
    b = $(".lines")?.scrollTop || 0;
  const checkout = small.matches && onlyCart;
  show(
    `<div class="frame order${checkout ? " cartOnly" : ""}"><div class="catalog">${tiles()}</div><div class="basket">${bill()}</div></div>`,
    qty()
      ? `<span aria-live="polite">${qty()} <span class="hideSmall">gewählt</span>${small.matches ? " · " + eur(total()) : ""}</span>`
      : "",
    !qty()
      ? ""
      : small.matches && !checkout
        ? primary("cart", "Zum Bon", "receipt", !qty())
        : primary("order", "Bestellen", "check", !qty()),
    "",
    checkout ? "Bon" : "Café",
    undefined,
    undefined,
    checkout ? "backCatalog" : null,
  );
  $(".catalog").scrollTop = y;
  if ($(".lines")) $(".lines").scrollTop = b;
  if (focus) $(inside + '[data-cmd="' + focus + '"]')?.focus({ preventScroll: true });
}
Object.assign(handlers, {
  category(c) {
    category = c;
    coffeeShop();
    $(".catalog").scrollTop = 0;
  },
  plus(k) {
    products[+k].qty++;
    coffeeShop();
  },
  minus(k) {
    products[+k].qty--;
    if (qty() === 0) onlyCart = false;
    coffeeShop();
  },
  cart() {
    onlyCart = true;
    coffeeShop();
  },
  backCatalog() {
    onlyCart = false;
    coffeeShop();
  },
  removeOrder() {
    panel("Bestellung leeren?", `Alle Produkte vom Bon entfernen?`, button("close", "Zurück") + primary("wipe", "Leeren"));
  },
  wipe() {
    products.forEach((p) => (p.qty = 0));
    onlyCart = false;
    coffeeShop();
  },
  order() {
    panel(
      "Bestellung für Tisch 4",
      `<div>${cart()
        .map((p) => line(p.qty + " × " + p.name, eur(p.qty * p.price)))
        .join("")}${line("<b>Summe</b>", `<b>${eur(total())}</b>`)}</div>`,
      button("close", "Zurück") + primary("confirm", "Bestätigen", "check"),
    );
  },
  confirm() {
    sent = true;
    orderCount++;
    coffeeShop();
  },
  againCoffee() {
    sent = false;
    category = "Alle";
    handlers.wipe();
  },
});
small.addEventListener("change", () => {
  if (app === "cafe" && !pop.open) {
    onlyCart = false;
    coffeeShop();
  }
});

function route() {
  if (guest) return;
  if (location.hash === "#retouren" && app === "retouren" && currentArticle === null && view.querySelector("table")) return;
  const key = location.hash.slice(1).toLowerCase();
  document.body.dataset.state = key;
  if (key === "unterschrift" || key === "stifttest" || key === "stoerung" || key === "beleg" || key === "angaben") {
    app = "empfang";
    mode = key === "angaben" ? "contact" : "sign";
    receipt = stock.slice(0, 2);
    begin();
    if (key === "unterschrift" || key === "stifttest" || key === "stoerung") draw();
    return;
  }
  if (key.startsWith("artikel-") && /^artikel-[0-9]+$/.test(key) && stock[+key.slice(8)] && !stock[+key.slice(8)].done) {
    app = "retouren";
    if (currentArticle !== +key.slice(8)) details(+key.slice(8), true);
    return;
  }
  if (key === "umlagern" || key === "ortssuche") {
    applyFilter({ place: ["Regal A2"] });
    details(0, true);
    history.replaceState(null, "", "#artikel");
    move([stock[0]]);
    if (key === "ortssuche") {
      $("#placeQuery").value = "B";
      listPlaces();
      handlers.choosePlace(storage.indexOf("Regal B4"));
    }
    return;
  }
  if (key === "filterplatz") {
    applyFilter({ place: ["Regal A2"] });
    filters();
    return;
  }
  if (key === "mehrere" || key === "gewaehlt") {
    applyFilter({ place: ["Regal A2", "Regal A3", "Regal A4", "Regal B4", "Regal A1", "Halle 1"] });
    filters();
    if (key === "gewaehlt") handlers.onlyPicked();
    return;
  }
  if (key === "filtersuche") {
    launch("retouren");
    filters();
    $("#placeQuery").value = "A";
    listPlaces();
    return;
  }
  if (key === "artikel" || key === "verlauf") {
    applyFilter({ place: ["Regal A2"] });
    details(0, true);
    history.replaceState(null, "", "#" + key);
    reflect(key);
    if (key === "verlauf") {
      view.querySelector("details.past").open = true;
      view.scrollTop = view.scrollHeight;
    }
    return;
  }
  if (key === "filter") {
    launch("retouren");
    filters();
    return;
  }
  if (key === "regal") {
    applyFilter({ place: ["Regal A2"] });
    history.replaceState(null, "", "#regal");
    return;
  }
  if (key === "auswahl") {
    checked = new Set([0, 1]);
    launch("retouren");
    return;
  }
  if (key === "menue") {
    launch("retouren");
    menu();
    return;
  }
  if (key === "bon") {
    products[1].qty = 2;
    products[6].qty = 1;
    launch("cafe");
    return;
  }
  if (key === "laden") {
    app = "retouren";
    show(
      '<div class="frame" aria-busy="true">' +
        '<div class="skel"><span></span><span></span><span></span><span></span></div>'.repeat(10) +
        "</div>",
      "Artikel werden geladen",
    );
    setTimeout(() => {
      if (app === "retouren" && !guest && !view.querySelector("table")) returns();
    }, 1800);
    return;
  }
  if (key === "lang") {
    stock[0].name = "Handbemalte Steinzeugvase mit umlaufendem Blütenmotiv und abnehmbarem Deckel";
    stock[1].owner = "Leonie von der Linden-Westerfeld";
  }
  if (key === "leer") term = "Glaskrug";
  launch(key);
}
window.addEventListener("hashchange", route);
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    !pop.open &&
    !e.defaultPrevented &&
    !e.isComposing &&
    !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
  ) {
    if (app === "retouren" && !guest && currentArticle !== null) backToStock();
    else menu();
  }
});
route();

scrollHint(view);
$("#startup").remove();
