import type { Tool } from "../tool";
import PdfEditor from "./PdfEditor.island";

export const pdfPages: Tool = {
  id: "pdf",
  icon: "file-type-pdf",
  category: "documents",
  text: {
    de: { name: "PDF bearbeiten", description: "Die Seiten eines PDFs ansehen, umstellen und drehen." },
    en: { name: "Edit PDF", description: "See, reorder, and rotate the pages of a PDF." },
  },
  keywords: ["pdf", "rotate", "reorder", "sort", "pages", "seiten", "drehen", "sortieren", "umsortieren"],
  // pdf.js and its scanned-page decoders run in workers from `blob:` addresses
  wasmWorker: true,
  page: (site) => <PdfEditor site={site} />,
};
