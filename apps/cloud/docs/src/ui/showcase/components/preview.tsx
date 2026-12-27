import { Preview } from "@k2b/ui/v2";
import { showcase } from "../showcase";

/** Drawings stand in for the pictures a server would send. */
const drawing = (shapes: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${shapes}</svg>`)}`;
const photo = drawing(
  '<path fill="#c7e0ee" d="M0 0h400v300H0z"/><circle cx="318" cy="62" r="26" fill="#f6d27a"/><path fill="#7d9b86" d="m0 190 110-105 86 84 64-58 140 98v91H0z"/><path fill="#5f8fae" d="M0 230h400v70H0z"/><path fill="#8a4b33" d="M238 166h96v64h-96z"/><path fill="#5b3022" d="m224 170 62-50 62 50z"/><path fill="#f3d9a4" d="M254 184h22v22h-22zM296 184h22v22h-22z"/>',
);
const page = drawing(
  '<path fill="#eceef1" d="M0 0h400v300H0z"/><path fill="#fff" d="M110 28h180v272H110z"/><path fill="#27272a" d="M130 52h92v12h-92z"/><path fill="#cfd3d9" d="M130 86h140v7H130zM130 104h124v7H130zM130 122h140v7H130zM130 140h84v7h-84zM130 176h140v7H130zM130 194h110v7H130zM130 212h132v7H130z"/>',
);

export default showcase(Preview, {
  lead: "The large picture of a file or a thing, at the top of its details.",
  start: { image: "photo", icon: "photo", color: "#be185d", label: "Photo of the lake house", kind: "", count: "", emptyText: "" },
  options: [
    { name: "image", values: { photo: "Photo", page: "Page of a PDF", none: "None", broken: "Failed" } },
    "icon",
    { name: "color", values: { "": "None", "#be185d": "Rose", "#dc2626": "Red", "#0e7490": "Cyan" } },
    { name: "kind", label: "Type or length" },
    { name: "count", label: "Number of photos" },
    { name: "emptyText", label: "Text without a picture" },
    "label",
  ],
  variants: {
    Photo: {},
    "Several photos": { count: "6 photos" },
    PDF: { image: "page", icon: "file-type-pdf", color: "#dc2626", label: "First page of the quote", kind: "PDF" },
    "No picture": { image: "none", icon: "movie", color: "#0e7490", label: "Video of the tour", kind: "2:14" },
    "With a text": { image: "none", icon: "camera", color: "", label: "Product photo", emptyText: "No photo yet" },
  },
  place: "field",
  height: 320,
  example: (p) => (
    <Preview
      label={p.label}
      icon={p.icon || "photo"}
      color={p.color || undefined}
      image={p.image === "photo" ? photo : p.image === "page" ? page : p.image === "broken" ? "data:image/png;base64,broken" : undefined}
      kind={p.kind}
      count={p.count}
      emptyText={p.emptyText}
    />
  ),
});
