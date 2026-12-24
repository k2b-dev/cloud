import { Avatar, Inline, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const portrait =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><path fill='lightsteelblue' d='M0 0h8v8H0z'/><circle cx='4' cy='3' r='1.6' fill='sienna'/><path fill='midnightblue' d='M1 8a3 3 0 0 1 6 0z'/></svg>";

export default showcase(Avatar, {
  lead: "A person as a round picture, or as initials in the colour of the name.",
  start: { name: "Lea Brandt", words: true, soft: false, image: false, large: false, color: "" },
  options: [
    "name",
    { name: "words", label: "Name beside it" },
    "soft",
    { name: "image", label: "Picture" },
    { name: "large", label: "Two-line size" },
    { name: "color", values: { "": "From the name", "#7c3aed": "Violet", "#0e7490": "Cyan", "#c2410c": "Orange" } },
  ],
  variants: {
    Initials: {},
    Soft: { name: "Jonas Roth", soft: true },
    Picture: { image: true },
    "Two-line size": { name: "Mira Solberg", large: true },
    "Own colour": { name: "Northwind Ltd", color: "#c2410c" },
    "Without the name": { name: "Clara Vogel", words: false },
  },
  height: 220,
  example: (p) =>
    p.words ? (
      <Inline>
        <Avatar
          name={p.name}
          image={p.image ? portrait : undefined}
          color={p.color || undefined}
          soft={p.soft}
          lines={p.large ? 2 : undefined}
          decorative
        />
        <Text weight="medium">{p.name}</Text>
      </Inline>
    ) : (
      <Avatar
        name={p.name}
        image={p.image ? portrait : undefined}
        color={p.color || undefined}
        soft={p.soft}
        lines={p.large ? 2 : undefined}
      />
    ),
});
