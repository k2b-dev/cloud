import type { Tool } from "../tool";
import MailtoGenerator from "./MailtoGenerator.island";

export const mailto: Tool = {
  id: "mailto",
  icon: "mail-forward",
  category: "text",
  text: {
    de: { name: "E-Mail-Link", description: "E-Mail-Links mit Empfängern, Betreff und Text erstellen." },
    en: { name: "Email link", description: "Build email links with recipients, subject, and body." },
  },
  keywords: ["email", "compose", "recipient", "subject", "e-mail", "empfänger", "betreff"],
  page: (site) => <MailtoGenerator site={site} />,
};
