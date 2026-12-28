import { i18n } from "@k2b/stdlib";

export const markdownMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      invalidMermaid: "Invalid Mermaid syntax",
      showErrorDetails: "Show error details",
      loadingDiagram: "Loading diagram...",
      showSource: "Show source",
      data: "Data",
      diagram: "Diagram",
      formula: "Formula",
      above: "Above",
    },
    de: {
      invalidMermaid: "Ungültige Mermaid-Syntax",
      showErrorDetails: "Fehlerdetails anzeigen",
      loadingDiagram: "Diagramm wird geladen…",
      showSource: "Quelltext anzeigen",
      data: "Daten",
      diagram: "Diagramm",
      formula: "Formel",
      above: "Darüber",
    },
  },
});

/** The language of a page whose host names none. */
export const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");
