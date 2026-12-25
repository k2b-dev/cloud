import type { Tool } from "../tool";
import EncodingTool from "./EncodingTool.island";

export const encoding: Tool = {
  id: "encoding",
  icon: "transform",
  category: "text",
  text: {
    de: { name: "Text kodieren", description: "Text als Base64, Hex oder Base32 kodieren und dekodieren." },
    en: { name: "Encode text", description: "Encode and decode text as Base64, Hex, or Base32." },
  },
  keywords: ["base64", "hex", "base32", "decode", "text", "data", "kodieren", "dekodieren", "daten"],
  page: (site) => <EncodingTool site={site} />,
};
