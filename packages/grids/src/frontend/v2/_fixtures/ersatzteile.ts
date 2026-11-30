import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import type { TileRecord } from "../tiles/tiles-model";
import type { ViewKind } from "../views/view-kind";

// The table "Ersatzteile" of the base "Werkstatt" as the mockup shows it (cloud-dev/grids-v2-neu v19, part 2): the
// view "Katalog" as tiles, filtered to "Lagerort ist Regal B". Invented data. `worst` is the break-ui state (long and
// unbreakable names, missing pictures and fields, huge numbers, non-Latin text), `many` a full page of 96 tiles,
// `empty` a filter nothing matches.

export type TilesVariant = "plain" | "worst" | "many" | "empty";

export type ViewSummary = { id: string; name: string; kind: ViewKind; count: number };

export const ERSATZTEILE = {
  baseId: "werkstatt",
  tableId: "ersatzteile",
  name: "Ersatzteile",
  record: "Ersatzteil",
  total: 642,
  views: [
    { id: "katalog", name: "Katalog", kind: "tiles", count: 642 },
    { id: "liste", name: "Liste", kind: "table", count: 642 },
  ] satisfies ViewSummary[],
} as const;

export const ersatzteileQuery = defineListQuery({
  key: "grids.v2.ersatzteile",
  fields: {
    lagerort: field.choice({
      label: "Lagerort",
      options: [
        { value: "regal-a", label: "Regal A" },
        { value: "regal-b", label: "Regal B" },
        { value: "regal-c", label: "Regal C" },
        { value: "keller", label: "Keller" },
      ],
      common: true,
    }),
    bestellstatus: field.choice({
      label: "Bestellstatus",
      options: [
        { value: "vorraetig", label: "Vorrätig" },
        { value: "bestellt", label: "Bestellt" },
      ],
      common: true,
    }),
  },
  search: { label: "Name oder Art.-Nr." },
  sort: {
    options: { name: { label: "Name" }, preis: { label: "Preis" }, bestand: { label: "Bestand" } },
    default: { field: "name", direction: "asc" },
  },
});

const href = (id: string) => `/app/grids/v2/werkstatt/ersatzteile/${id}`;
const tile = (
  id: string,
  title: string,
  code: string,
  stock: string,
  price: string,
  picture: TileRecord["picture"],
  ordered = false,
): TileRecord => ({
  id,
  href: href(id),
  title,
  meta: { text: code, mono: true },
  foot: [{ text: stock, tone: stock.startsWith("0 ") ? "bad" : undefined }, { text: price }],
  picture,
  choice: ordered ? { label: "Bestellt", tone: "warn" } : undefined,
});

const plain: TileRecord[] = [
  tile("et-001", "Bremsbelag Shimano B01S", "SH-B01S", "0 Stück", "24,90 €", { color: "#64748b", icon: "disc" }, true),
  tile("et-002", "Kette KMC X9", "KMC-X9-114", "14 Stück", "32,50 €", { color: "#78716c", icon: "link" }),
  tile("et-003", "Rücklicht Spanninga Lineo", "SP-LINEO", "6 Stück", "19,90 €", { color: "#b91c1c", icon: "bulb" }),
  tile("et-004", "Bremsscheibe 160 mm", "SH-RT56-160", "3 Stück", "38,00 €", { color: "#334155", icon: "circle-dot" }),
  tile("et-005", "Schlauch 28″ Sclaverand", "SW-28-SV", "42 Stück", "6,90 €", { color: "#1f2937", icon: "circle" }),
  tile("et-006", "Reifen 20″ Kinderrad", "SW-20-KID", "2 Stück", "21,50 €", { color: "#4d7c0f", icon: "circle-dashed" }, true),
  tile("et-007", "Akku-Kontakt Bosch PowerPack", "BO-PP-KONTAKT", "1 Stück", "12,40 €", null),
  tile("et-008", "Speichen 2,0 mm, 50 Stück", "SA-SP20-50", "8 Pack", "18,00 €", { color: "#57534e", icon: "line-dashed" }),
];

const worst: TileRecord[] = [
  tile(
    "et-w1",
    "Hinterradnabe mit Freilaufkörper für Lastenräder und Kinderanhänger, verstärkte Ausführung",
    "HR-NABE-FREILAUF-LASTENRAD-VERSTAERKT-2026-XXL",
    "0 Stück",
    "1.249.999,99 €",
    { color: "#64748b", icon: "settings" },
    true,
  ),
  { id: "et-w2", href: href("et-w2"), title: "X", foot: [], picture: null },
  tile("et-w3", "Кассета Shimano 11-34T", "SH-CS-HG50", "120.000 Stück", "0,01 €", { color: "#78716c", icon: "settings-2" }),
  tile("et-w4", "Klingel 🔔 Retro", "KL-🔔", "3 Stück", "9,90 €", { color: "#b45309", icon: "bell" }),
  {
    id: "et-w5",
    href: href("et-w5"),
    title: "Schlauchventiladapterübergangsstückverlängerung",
    meta: { text: "https://lieferant.example.org/katalog/ersatzteile/ventiladapter/sclaverand-auf-autoventil" },
    foot: [{ text: "5 Stück" }],
    picture: { color: "#1f2937", icon: "tool" },
    choice: { label: "Nachbestellung dringend erforderlich", tone: "bad" },
  },
];

const many = (): TileRecord[] =>
  Array.from({ length: 96 }, (_, index) => {
    const base = plain[index % plain.length]!;
    return { ...base, id: `${base.id}-${index}`, href: href(`${base.id}-${index}`) };
  });

export const tilesFixture = (variant: TilesVariant = "plain") => ({
  tiles: variant === "worst" ? worst : variant === "many" ? many() : variant === "empty" ? [] : plain,
  shown: variant === "many" ? 96 : variant === "empty" ? 0 : variant === "worst" ? worst.length : 8,
  // the address the page was opened at: Lagerort ist Regal B (empty: Keller, where nothing lies)
  search: variant === "empty" ? "lagerort=keller" : "lagerort=regal-b",
  current: variant === "plain" ? "et-002" : undefined,
});
