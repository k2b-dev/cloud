import type { Tool } from "../tool";
import ColorConverter from "./ColorConverter.island";

export const color: Tool = {
  id: "color",
  icon: "palette",
  category: "text",
  text: {
    de: { name: "Farben", description: "Farben zwischen HEX, RGB und HSL umrechnen." },
    en: { name: "Colors", description: "Convert colors between HEX, RGB, and HSL." },
  },
  keywords: ["hex", "rgb", "hsl", "palette", "farbe", "farben"],
  page: (site) => <ColorConverter site={site} />,
};
