import type { Tool } from "../tool";
import HashGenerator from "./HashGenerator.island";

export const hash: Tool = {
  id: "hash",
  icon: "hash",
  category: "security",
  text: {
    de: { name: "Prüfsumme", description: "SHA-2-Prüfsummen, Git-Blob-IDs und FNV-1a-Hashes berechnen." },
    en: { name: "Checksum", description: "Calculate SHA-2 checksums, Git blob IDs and FNV-1a hashes." },
  },
  keywords: ["sha", "sha256", "sha384", "sha512", "git", "blob", "fnv", "checksum", "digest", "prüfsumme"],
  page: (site) => <HashGenerator site={site} />,
};
