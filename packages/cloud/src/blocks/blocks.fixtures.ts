import type { Block } from "./schema";

/**
 * Fictional, bound views for render and browser tests and the screenshots of the capability views: an art inspector,
 * a travel app, a finance overview, and a Grids table. Images are app paths a test serves itself.
 */

const vases = [
  {
    id: "m_12",
    title: "Jugendstil-Vase mit Zinnmontierung",
    meta: "um 1905 · Auktion München, 03/2025",
    source: "artprice",
    hammer: "1.850 €",
    image: "/kunst/images/m_12.svg",
    url: "https://artprice.com/m_12",
  },
  {
    id: "m_31",
    title: "Jugendstil-Vase, Montierung Messing",
    meta: "um 1908 · Auktion Berlin, 09/2025",
    source: "artprice",
    hammer: "1.400 €",
    image: "/kunst/images/m_31.svg",
    url: "https://artprice.com/m_31",
  },
  {
    id: "m_07",
    title: "Vase, Steinzeug, florales Dekor",
    meta: "um 1902 · Auktion Wien, 11/2024",
    source: "artprice",
    hammer: "2.300 €",
    image: "/kunst/images/m_07.svg",
    url: "https://artprice.com/m_07",
  },
];

const categories = [
  { id: "cat_jug", label: "Jugendstil-Vase mit Metallmontierung", hint: "5 von 8 Treffern" },
  { id: "cat_deco", label: "Art-déco-Vase", hint: "2 von 8 Treffern" },
  { id: "cat_hist", label: "Pokalvase, Historismus", hint: "1 von 8 Treffern" },
];

export const artView: Block[] = [
  {
    kind: "Cards",
    title: "Ähnliche Objekte",
    items: vases.slice(0, 2),
    card: {
      id: ["id"],
      title: ["title"],
      subtitle: ["meta"],
      image: ["image"],
      badges: ["badges"],
      facts: [{ label: "Zuschlag", value: ["hammer"] }],
      href: ["url"],
    },
  },
  {
    kind: "Choice",
    id: "category",
    title: "Welche Kategorie passt am besten?",
    description: "Die Suche geht dann nur in dieser Kategorie weiter.",
    mode: "one",
    options: categories,
    option: { id: ["id"], title: ["label"], subtitle: ["hint"] },
    submit: "Vertiefen",
    then: { query: "kunst.query.search-similar", input: { objectId: "o_81" }, field: "categoryId" },
  },
];

export const artFollowUp: Block[] = [
  {
    kind: "Detail",
    title: "Einschätzung",
    items: [
      { label: "Vergleichbare Zuschläge", value: "5 seit 2023" },
      { label: "Median", value: "1.850 €" },
      { label: "Spanne", value: "1.400 € – 2.300 €" },
      { label: "Marke am Boden", value: "Nicht erkannt, Foto von unten fehlt" },
    ],
  },
  {
    kind: "Cards",
    title: "Engste Treffer",
    items: vases,
    card: {
      id: ["id"],
      title: ["title"],
      subtitle: ["meta"],
      image: ["image"],
      facts: [{ label: "Zuschlag", value: ["hammer"] }],
      href: ["url"],
    },
  },
];

const restaurants = [
  {
    id: "lucia",
    name: "Trattoria Lucia",
    kind: "Toskanisch",
    rating: "4,6 (312)",
    price: "€€",
    distance: "350 m",
    image: "/reisen/images/lucia.svg",
  },
  {
    id: "pozzo",
    name: "Osteria del Pozzo",
    kind: "Hausmannskost",
    rating: "4,4 (189)",
    price: "€",
    distance: "600 m",
    image: "/reisen/images/pozzo.svg",
  },
  {
    id: "cortile",
    name: "Il Cortile",
    kind: "Fisch, Saisonal",
    rating: "4,7 (95)",
    price: "€€€",
    distance: "1,1 km",
    image: "/reisen/images/cortile.svg",
  },
  {
    id: "nello",
    name: "Da Nello",
    kind: "Pizza, Pasta",
    rating: "4,3 (540)",
    price: "€",
    distance: "250 m",
    image: "/reisen/images/nello.svg",
  },
];

export const travelView: Block[] = [
  {
    kind: "Cards",
    title: "Für Freitag, 14.11., ab 19:00",
    items: restaurants,
    card: {
      id: ["id"],
      title: ["name"],
      subtitle: ["kind"],
      image: ["image"],
      rating: ["rating"],
      price: ["price"],
      facts: [{ label: "Zu Fuß", value: ["distance"] }],
    },
    choose: "restaurant",
  },
  {
    kind: "Choice",
    id: "restaurant",
    title: "Wo möchtest du essen?",
    mode: "one",
    options: restaurants,
    option: { id: ["id"], title: ["name"] },
    submit: "Tisch anfragen",
  },
];

export const financeView: Block[] = [
  {
    kind: "Stats",
    items: [
      {
        label: "Girokonto",
        value: 2481.2,
        format: { style: "currency", currency: "EUR" },
        icon: "ti ti-building-bank",
        delta: { value: 0.145, better: "up" },
        note: "seit 01.11.",
      },
      { label: "Tagesgeld", value: 12050, format: { style: "currency", currency: "EUR" }, icon: "ti ti-pig-money", note: "2,1 % Zins" },
      { label: "Haushaltstopf", value: 640, format: { style: "currency", currency: "EUR" }, icon: "ti ti-home", note: "dein Anteil" },
      {
        label: "Kreditkarte",
        value: -312.45,
        format: { style: "currency", currency: "EUR" },
        icon: "ti ti-credit-card",
        note: "Abbuchung 28.11.",
      },
    ],
  },
  {
    kind: "Chart",
    width: "half",
    description: {
      kind: "line",
      title: "Gesamtsaldo",
      area: true,
      series: [
        {
          label: "Saldo",
          data: [
            { x: "2026-06-01", y: 13300 },
            { x: "2026-07-01", y: 13900 },
            { x: "2026-08-01", y: 12900 },
            { x: "2026-09-01", y: 14000 },
            { x: "2026-10-01", y: 14800 },
            { x: "2026-11-01", y: 15400 },
          ],
        },
      ],
    },
  } as Block,
  {
    kind: "Table",
    title: "Anstehende Zahlungen",
    subtitle: "bis 30.11., alle vom Girokonto",
    width: "half",
    columns: [
      { path: ["date"], label: "Datum" },
      { path: ["payee"], label: "Empfänger" },
      { path: ["amount"], label: "Betrag", type: "amount", format: { style: "currency", currency: "EUR" } },
    ],
    rows: [
      { date: "15.11.", payee: "Miete", amount: -980 },
      { date: "18.11.", payee: "Stadtwerke", amount: -74 },
      { date: "20.11.", payee: "Kita Sonnenhof", amount: -210 },
      { date: "28.11.", payee: "Hausratversicherung", amount: -41.2 },
    ],
  },
];

export const gridsView: Block[] = [
  {
    kind: "Table",
    title: "Knappe Artikel · Lager Nord",
    columns: [
      { path: ["sku"], label: "Artikel" },
      { path: ["place"], label: "Lagerort" },
      { path: ["stock"], label: "Bestand", type: "number" },
      {
        path: ["state"],
        label: "Status",
        type: "status",
        states: { low: { label: "Knapp", tone: "warning" }, out: { label: "Leer", tone: "error" } },
      },
    ],
    rows: [
      { sku: "Vitrinenglas 40 × 60", place: "N-02", stock: 3, state: "low", href: "/grids/lager-nord/r/12" },
      { sku: "Samtkissen, grün", place: "N-04", stock: 0, state: "out", href: "/grids/lager-nord/r/31" },
      { sku: "Messingständer klein", place: "N-02", stock: 2, state: "low", href: "/grids/lager-nord/r/7" },
    ],
    rowHref: ["href"],
  },
];

/**
 * Gustav's own analysis in the chat, as `show` or a presented `cloud.view` file stores it: a chart and a table under
 * one heading. His lines are straight with a point on every value (`gustavLine`).
 */
const months = ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01"];
export const gustavView: Block[] = [
  {
    kind: "Section",
    title: "Umsatz erstes Halbjahr",
    description: "EUR · Rechnungen aus Finanzen",
    children: [
      {
        kind: "Chart",
        width: "half",
        description: {
          kind: "line",
          title: "Umsatz je Monat",
          smooth: false,
          points: true,
          series: [{ label: "Umsatz", data: months.map((x, index) => ({ x, y: [8200, 7600, 9100, 10400, 9800, 11200][index]! })) }],
        },
      },
      {
        kind: "Table",
        width: "half",
        title: "Größte Kunden",
        columns: [
          { path: ["customer"], label: "Kunde" },
          { path: ["amount"], label: "Umsatz", type: "amount", format: { style: "currency", currency: "EUR" } },
          { path: ["share"], label: "Anteil", type: "number", format: { style: "percent", decimals: 1 }, priority: 2 },
        ],
        rows: [
          { customer: "Galerie Albers", amount: 14200, share: 0.252 },
          { customer: "Auktionshaus Brandt", amount: 11850, share: 0.21 },
          { customer: "Sammlung Novak", amount: 9100, share: 0.161 },
          { customer: "Antiquariat Lenz", amount: 6400, share: 0.113 },
        ],
      },
    ],
  },
];

/** The result scenes of the concept, each as its app answers it and with the state of its choice. */
export type BlockScene = {
  name: string;
  app: string;
  blocks: Block[];
  choice?: { state: "open" | "busy" | "answered" | "superseded"; chosen?: string[]; answeredAt?: string };
};
/**
 * The kinds of the start page's widgets in a conversation's result (#4782): a day with its appointments, filled
 * shifts, one figure, states with their history, requests with a deed, and a line of places.
 */
const dayView: Block[] = [
  {
    kind: "Timeline",
    label: "Heute, 07 bis 20 Uhr: 3 Termine",
    from: 7,
    to: 20,
    now: 10.6,
    spans: [
      { start: 8.5, end: 9.5, label: "Teamrunde Werkstatt", color: "#2563eb" },
      { start: 10, end: 11.5, label: "Kundentermin Bäckerei Roth", color: "#c2410c" },
      { start: 18.5, end: 20, label: "Elternabend", color: "#db2777" },
    ],
  },
  {
    kind: "List",
    items: [
      {
        id: "e1",
        t: "Teamrunde Werkstatt",
        p: "Besprechungsraum 2",
        at: "08:30",
        c: "#2563eb",
        s: "past",
        who: ["Jonas Keller", "Mira Sander"],
      },
      {
        id: "e2",
        t: "Kundentermin Bäckerei Roth mit einem sehr langen Namen",
        p: "läuft · bis 11:30",
        at: "10:00",
        c: "#c2410c",
        s: "current",
        who: ["Tilo Roth"],
      },
      { id: "e3", t: "Elternabend", p: "privat · Grundschule am Park", at: "18:30", c: "#db2777" },
    ],
    row: { id: ["id"], title: ["t"], subtitle: ["p"], time: ["at"], color: ["c"], state: ["s"], people: ["who"] },
  },
  {
    kind: "List",
    items: [
      { id: "early", n: "Frühdienst", h: "07–15", u: { filled: 4, total: 4 } },
      { id: "late", n: "Spätdienst", h: "15–23", u: { filled: 3, total: 4 } },
    ],
    row: { id: ["id"], title: ["n"], meta: ["h"], units: ["u"] },
  },
  {
    kind: "Figure",
    value: "8,4°",
    icon: "ti ti-cloud",
    text: "bewölkt · Regen ab 17:00",
    range: { min: -5, max: 25, low: 2.9, high: 9.1, label: "heute 2,9° bis 9,1°" },
    foot: "Ulm · 2,9° bis 9,1°",
  },
  {
    kind: "Status",
    items: [
      { tone: "ok", text: "14 Dienste antworten" },
      { tone: "warning", text: "Mail langsam · 1,8 s" },
    ],
  },
  {
    kind: "Ticks",
    label: "letzte 24 Stunden: 22 in Ordnung, 2 langsam",
    slots: Array.from({ length: 24 }, (_, hour) => (hour === 19 || hour === 20 ? "warn" : "ok")),
    foot: "letzte 24 Stunden",
  },
  {
    kind: "List",
    items: [
      { id: "r1", n: "Lena Brandt", m: "möchte ein Konto · vor 1 h", person: "Lena Brandt", go: "/spaces/requests/1" },
      { id: "r2", n: "Werkstatt", m: "Gruppe wartet auf Freigabe", i: "ti ti-users-group", go: "/spaces/requests/3" },
    ],
    row: { id: ["id"], title: ["n"], meta: ["m"], person: ["person"], icon: ["i"], action: { label: "Prüfen", href: ["go"] } },
  },
  {
    kind: "Links",
    label: "Orte",
    items: [
      { label: "Wochenplan", href: "/spaces/plan", icon: "ti ti-notebook", color: "#7c3aed" },
      { label: "Lieferanten", href: "https://example.org/lieferanten", icon: "ti ti-truck" },
    ],
  },
];

/** The Grids record of the approved search mockup (cloud-dev/v2-global-search v9): its figures and its fields. */
const recordView: Block[] = [
  {
    kind: "Stats",
    items: [
      { label: "Brutto", value: "16.993,20 €" },
      { label: "Bezahlt", value: "8.500,00 €", note: "Anzahlung 15.10." },
      { label: "Offen", value: "8.493,20 €", tone: "amber", note: "fällig seit 26.11." },
    ],
  },
  {
    kind: "Detail",
    title: "Felder",
    items: [
      { label: "Rechnungsnr.", value: "2026-118" },
      { label: "Kunde", value: "Sabine & Markus Berger" },
      { label: "Projekt", value: "Küche Eiche massiv, Granit Nero Assoluto" },
      { label: "Rechnungsdatum", value: "12.11.2026" },
      { label: "Fällig", value: "26.11.2026" },
      { label: "Status", value: "overdue", type: "status", states: { overdue: { label: "Überfällig", tone: "warning" } } },
      { label: "Beleg", value: "Rechnung_2026-118.pdf" },
    ],
  },
];

/** A mail of the same mockup: who wrote to whom and when, then the message's text. */
const messageView: Block[] = [
  {
    kind: "Detail",
    title: "Nachricht",
    items: [
      { label: "Von", value: "Sabine Berger <s.berger@example.org>" },
      { label: "An", value: "Buchhaltung <buchhaltung@example.org>" },
      { label: "Datum", value: "29.11.2026, 09:14" },
    ],
  },
  {
    kind: "Text",
    text: "Guten Morgen Frau Huber,\n\ndie Rechnung 2026-118 haben wir erhalten, vielen Dank. Die Restzahlung von 8.493,20 € überweisen wir bis Freitag.\n\nViele Grüße\nSabine Berger",
  },
];

export const blockScenes: BlockScene[] = [
  { name: "01-kunst-offen", app: "/kunst", blocks: artView, choice: { state: "open" } },
  { name: "02-kunst-gewaehlt", app: "/kunst", blocks: artFollowUp },
  { name: "03-reise-gewaehlt", app: "/reisen", blocks: travelView, choice: { state: "answered", chosen: ["lucia"], answeredAt: "14:41" } },
  { name: "04-finanzen-uebersicht", app: "/finanzen", blocks: financeView },
  { name: "07-tabelle-grids", app: "/grids", blocks: gridsView },
  { name: "08-gustav-auswertung", app: "/assistant", blocks: gustavView },
  { name: "09-datensatz-grids", app: "/grids", blocks: recordView },
  { name: "10-nachricht-mail", app: "/mail", blocks: messageView },
  { name: "11-tag-und-zustand", app: "/spaces", blocks: dayView },
];

/**
 * The search preview of an image file (concept image 15): its picture from the app's own route, then the facts. The
 * same view three ways: drawn, still loading, and refused or missing, which must all keep one place.
 */
const filePreview = (src: string): Block[] => [
  { kind: "Image", src, alt: "Vase_Albers_Boden.jpg", ratio: 4 / 3 },
  {
    kind: "Detail",
    title: "Details",
    items: [
      { label: "Größe", value: 2_400_000, format: { unit: "B" } },
      { label: "Geändert", value: "03.11.2026, 10:01" },
      { label: "Ordnerpfad", value: "Ankauf / Nachlass Albers" },
    ],
  },
];
export const imageStateScenes: BlockScene[] = [
  { name: "15-suche-datei", app: "/kunst", blocks: filePreview("/kunst/images/m_12.svg") },
  { name: "15-suche-datei-laedt", app: "/kunst", blocks: filePreview("/kunst/images/waiting.svg") },
  { name: "15-suche-datei-fehlt", app: "/kunst", blocks: filePreview("/kunst/images/missing.svg") },
];

/**
 * The shared picture layout outside the search preview: a result's picture with its own ratio, and an approval's
 * picture beside the details of the same thing, as the thumbnail of what changes.
 */
export const imageLayoutScenes: (BlockScene & { host: "result" | "review" })[] = [
  {
    name: "16-ergebnis-bild",
    app: "/kunst",
    host: "result",
    blocks: [
      { kind: "Image", src: "/kunst/images/m_12.svg", alt: "Vase_Albers_Boden.jpg", ratio: 16 / 9 },
      { kind: "Text", text: "Die Vase steht seit März im Lager Nord." },
    ],
  },
  {
    name: "17-freigabe-bild",
    app: "/kunst",
    host: "review",
    blocks: [
      { kind: "Image", src: "/kunst/images/m_12.svg", alt: "Vase_Albers_Boden.jpg" },
      { kind: "Detail", title: "Neuer Preis", items: [{ label: "Preis", value: "480 €" }] },
    ],
  },
];

/**
 * A picture of another shape than its place: portrait and landscape, each fitted whole into the same fixed place, in a
 * search preview (declared 4:3) and as an approval's thumbnail. The 4:3 vase is the place they must match.
 */
const approvalPicture = (src: string): Block[] => [
  { kind: "Image", src, alt: "Vase_Albers_Boden.jpg" },
  { kind: "Detail", title: "Neuer Preis", items: [{ label: "Preis", value: "480 €" }] },
];
export const imageFitScenes: (BlockScene & { host: "preview" | "review"; shape: "m_12" | "hoch" | "quer" })[] = (
  ["preview", "review"] as const
).flatMap((host) =>
  (["m_12", "hoch", "quer"] as const).map((shape) => ({
    name: `18-einpassen-${host}-${shape}`,
    app: "/kunst",
    host,
    shape,
    blocks: (host === "preview" ? filePreview : approvalPicture)(`/kunst/images/${shape}.svg`),
  })),
);

/**
 * A captioned picture with a ratio, whose caption must not shrink it, and a picture without a ratio whose later try is
 * still under way after its first one failed.
 */
export const imageEdgeScenes: BlockScene[] = [
  {
    name: "19-bild-unterschrift",
    app: "/kunst",
    blocks: [
      {
        kind: "Image",
        src: "/kunst/images/m_12.svg",
        alt: "Vase_Albers_Boden.jpg",
        ratio: 16 / 9,
        caption: "Vase aus dem Nachlass Albers, seit März im Lager Nord",
      },
    ],
  },
  {
    name: "20-bild-ohne-format-wartet",
    app: "/kunst",
    blocks: [
      { kind: "Image", src: "/kunst/images/later.svg", alt: "Vase_Albers_Boden.jpg" },
      { kind: "Text", text: "Die Vase steht seit März im Lager Nord." },
    ],
  },
  {
    name: "21-bild-flach-wartet",
    app: "/kunst",
    blocks: [
      { kind: "Image", src: "/kunst/images/later.svg", alt: "Fries_Ostwand.jpg", ratio: 12 },
      { kind: "Text", text: "Der Fries läuft über die ganze Ostwand." },
    ],
  },
];

/** The colour of the portrait and landscape stand-ins: one flat field, so a test can find their edges. */
export const FIT_FIXTURE_COLOUR = [31, 111, 139] as const;

/** An SVG stand-in for an app image: a vase or a plate in one quiet colour, or a flat portrait or landscape field. */
export const fixtureImage = (path: string): string => {
  const shape = { hoch: "0 0 90 160", quer: "0 0 160 90" }[
    path
      .split("/")
      .at(-1)!
      .replace(/\.svg$/, "")
  ];
  if (shape) {
    const [, , width, height] = shape.split(" ");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${shape}"><rect width="${width}" height="${height}" fill="rgb(${FIT_FIXTURE_COLOUR.join(",")})"/></svg>`;
  }
  const palette: Record<string, [string, string]> = {
    m_12: ["#eceee6", "#5f8a6f"],
    m_31: ["#f1e8de", "#8b5a3c"],
    m_07: ["#e6ebf0", "#3f5f7f"],
    lucia: ["#f3e6d4", "#d9a441"],
    pozzo: ["#eef1e6", "#9bb27a"],
    cortile: ["#f5e9e7", "#d98a7a"],
    nello: ["#eceff2", "#b9a07a"],
  };
  const key = path
    .split("/")
    .at(-1)!
    .replace(/\.svg$/, "");
  const [ground, ink] = palette[key] ?? ["#eee", "#888"];
  const vase = path.includes("/kunst/");
  return vase
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="${ground}"/><path d="M70 18h20v10c18 10 24 30 18 52-4 14-12 22-18 24H70c-6-2-14-10-18-24-6-22 0-42 18-52z" fill="${ink}"/><rect x="68" y="14" width="24" height="6" rx="2" fill="#9aa3a8"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="${ground}"/><circle cx="80" cy="60" r="38" fill="#fff"/><circle cx="80" cy="60" r="28" fill="${ink}"/><rect x="24" y="30" width="5" height="60" rx="2" fill="#fff"/><rect x="131" y="30" width="5" height="60" rx="2" fill="#fff"/></svg>`;
};
