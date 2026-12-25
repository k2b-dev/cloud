import type { Tool } from "../tool";
import UuidGenerator from "./UuidGenerator.island";

export const uuid: Tool = {
  id: "uuid",
  icon: "fingerprint",
  category: "text",
  text: {
    de: { name: "UUID", description: "Eine oder mehrere zufällige UUIDs erzeugen." },
    en: { name: "UUID", description: "Generate one or many random UUIDs." },
  },
  keywords: ["random", "id", "identifier", "v4", "zufällig", "kennung"],
  page: (site) => <UuidGenerator site={site} />,
};
