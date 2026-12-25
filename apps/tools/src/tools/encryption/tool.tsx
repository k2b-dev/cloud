import type { Tool } from "../tool";
import EncryptionTool from "./EncryptionTool.island";

export const encryption: Tool = {
  id: "encryption",
  icon: "lock",
  category: "security",
  text: {
    de: { name: "Text verschlüsseln", description: "Daten mit AES-GCM oder ECDH verschlüsseln." },
    en: { name: "Encrypt text", description: "Encrypt data with AES-GCM or ECDH." },
  },
  keywords: ["aes", "gcm", "ecdh", "symmetric", "asymmetric", "decrypt", "verschlüsseln", "entschlüsseln"],
  page: (site) => <EncryptionTool site={site} />,
};
