import type { Tool } from "../tool";
import PasswordGenerator from "./PasswordGenerator.island";

export const password: Tool = {
  id: "password",
  icon: "key",
  category: "security",
  text: {
    de: { name: "Passwort", description: "Ein zufälliges, merkbares oder PIN-basiertes Passwort erzeugen." },
    en: { name: "Password", description: "Create a secure random, memorable, or PIN-style password." },
  },
  keywords: [
    "random",
    "memorable",
    "pin",
    "secure",
    "credentials",
    "passwort",
    "kennwort",
    "passwortgenerator",
    "zufällig",
    "sicher",
    "merkbar",
  ],
  featured: true,
  page: (site) => <PasswordGenerator site={site} />,
};
