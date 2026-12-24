import { type Tile, Tiles } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

/** A small drawing stands in for a photo. */
const drawing = (shapes: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120">${shapes}</svg>`)}`;

const files: Tile[] = [
  { icon: "file-type-pdf", title: "Quote 118.pdf", meta: "312 KB", href: "#quote" },
  { icon: "photo", title: "Front view.jpg", meta: "4.2 MB", href: "#front" },
  { icon: "file-spreadsheet", title: "Materials.xlsx", meta: "48 KB", href: "#materials" },
];
const photos: Tile[] = [
  {
    icon: "photo",
    title: "Lake house.jpg",
    meta: "15 Dec",
    href: "#lake",
    image: drawing(
      '<path fill="#c7e0ee" d="M0 0h160v120H0z"/><path fill="#7d9b86" d="M0 76 44 34l34 34 26-24 56 40v36H0z"/><path fill="#5f8fae" d="M0 92h160v28H0z"/><path fill="#8a4b33" d="M96 66h38v26H96z"/><path fill="#5b3022" d="m90 68 25-20 25 20z"/>',
    ),
  },
  {
    icon: "photo",
    title: "Kitchen.jpg",
    meta: "14 Dec",
    href: "#kitchen",
    image: drawing(
      '<path fill="#ece7df" d="M0 0h160v120H0z"/><path fill="#5d4330" d="M0 60h160v6H0z"/><path fill="#a87d52" d="M0 66h160v54H0z"/><path stroke="#5d4330" stroke-width="2" d="M53 66v54M107 66v54"/><circle cx="80" cy="26" r="14" fill="#f3b94d"/>',
    ),
  },
  {
    icon: "photo",
    title: "Oak sample.jpg",
    meta: "9 Dec",
    href: "#oak",
    image: drawing(
      '<path fill="#c99d66" d="M0 0h160v120H0z"/><path fill="none" stroke="#a5773f" stroke-width="3" d="M0 24q40-12 80 0t80 0M0 52q40 12 80 0t80 0M0 80q40-12 80 0t80 0M0 106q40 10 80 0t80 0"/>',
    ),
  },
  { icon: "file-type-pdf", title: "Site plan.pdf", meta: "2 Dec", kind: "PDF", color: "#dc2626", href: "#plan" },
];
const projects: Tile[] = [
  {
    icon: "home",
    color: "#0e7490",
    title: "Lake house",
    meta: "Kitchen and stairs",
    stats: [{ label: "8 tasks" }, { label: "2 overdue", status: "warn" }],
    people: [{ name: "Mira Solberg" }, { name: "Jonas Kern" }],
    foot: "Mira, today",
    href: "#lake-house",
  },
  {
    icon: "building-store",
    color: "#b45309",
    title: "Market hall",
    meta: "Shop fittings",
    stats: [{ label: "14 tasks" }, { label: "On time", status: "ok" }],
    people: [{ name: "Felix Thal" }],
    foot: "Felix, yesterday",
    href: "#market-hall",
  },
];

export default showcase(Tiles, {
  lead: "Files, photos or projects side by side. Each one opens when it is pressed.",
  start: { variant: "", select: false, flat: false, create: false, menu: false },
  options: [
    { name: "variant", values: { "": "small", media: "media", card: "card" } },
    { name: "select", label: "Selection" },
    { name: "flat", label: "Flat pictures" },
    { name: "create", label: "Tile for a new one" },
    { name: "menu", label: "Action after the tiles" },
  ],
  variants: {
    Attachments: {},
    Photos: { variant: "media" },
    Selection: { variant: "media", select: true },
    "Flat pictures": { variant: "media", flat: true },
    Cards: { variant: "card" },
    "With a new one": { variant: "card", create: true },
  },
  place: "card",
  height: 320,
  example: (p) => {
    const [selected, setSelected] = createSignal<string[]>(["#lake", "#oak"]);
    const select = (key: string, on: boolean) => setSelected(on ? [...selected(), key] : selected().filter((each) => each !== key));
    return (
      <Tiles
        label={p.variant === "card" ? "Projects" : "Files"}
        variant={p.variant || undefined}
        items={p.variant === "card" ? projects : p.variant === "media" ? photos : files}
        select={p.variant === "media" && p.select ? { selected: selected(), onChange: select } : undefined}
        flat={p.variant === "media" && p.flat}
        create={p.variant && p.create ? { title: "New project", meta: "Empty or from a template", onClick: () => {} } : undefined}
        more={p.menu ? { label: "Download all", icon: "download", onClick: () => {} } : undefined}
      />
    );
  },
});
