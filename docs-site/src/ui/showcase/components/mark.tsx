import { Inline, List, Mark, Row, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const photo =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 4'><path fill='skyblue' d='M0 0h4v4H0z'/><path fill='seagreen' d='M0 3l1.5-1.5L4 4H0z'/></svg>";

export default showcase(Mark, {
  lead: "The symbol of one thing on its colour, or a small picture of it, the same everywhere.",
  start: { text: "Workshop", icon: "tool", color: "#c2410c", kind: "", image: false, place: "row" },
  options: [
    "text",
    { name: "icon", values: ["tool", "folder", "table", "file-text", "users", "photo"] },
    {
      name: "color",
      values: { "#c2410c": "Orange", "#2563eb": "Blue", "#047857": "Green", "#7c3aed": "Violet", "": "None" },
    },
    { name: "kind", values: { "": "None", PDF: "PDF", XLS: "XLS", JPG: "JPG" } },
    { name: "image", label: "Picture" },
    { name: "place", label: "Stands in", values: { row: "A row", text: "A line of text" } },
  ],
  variants: {
    "In a row": {},
    "Beside a name": { place: "text", text: "Customers", icon: "users", color: "#2563eb" },
    "Without colour": { text: "Archive", icon: "folder", color: "" },
    "File type": { text: "Offer 118", icon: "file-text", color: "#dc2626", kind: "PDF" },
    Picture: { text: "Garden", icon: "photo", color: "#047857", image: true },
    "Picture and type": { text: "Garden", icon: "photo", color: "#047857", image: true, kind: "JPG" },
  },
  place: "field",
  height: 220,
  example: (p) =>
    p.place === "row" ? (
      <List label="Things">
        <Row
          mark={{ icon: p.icon, color: p.color || undefined, kind: p.kind || undefined, image: p.image ? photo : undefined }}
          lines={[p.text]}
        />
      </List>
    ) : (
      <Inline>
        <Mark icon={p.icon} color={p.color || undefined} kind={p.kind || undefined} image={p.image ? photo : undefined} />
        <Text weight="strong">{p.text}</Text>
      </Inline>
    ),
});
