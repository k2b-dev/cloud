import type { Tool } from "../tool";
import QrCodeGenerator from "./QrCodeGenerator.island";

export const qr: Tool = {
  id: "qr",
  icon: "qrcode",
  category: "text",
  text: {
    de: { name: "QR-Code", description: "Links, WLAN-Zugänge, Kontakte und Text als QR-Codes ausgeben." },
    en: { name: "QR Code", description: "Turn links, WiFi access, contacts, and text into QR codes." },
  },
  keywords: ["url", "link", "wifi", "vcard", "contact", "scan", "wlan", "kontakt"],
  featured: true,
  page: (site) => <QrCodeGenerator site={site} />,
};
