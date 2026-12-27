import type { Tool } from "../tool";
import PhotoEditorTool from "./PhotoEditorTool.island";

export const image: Tool = {
  id: "image",
  icon: "photo-edit",
  category: "images",
  featured: true,
  text: {
    de: { name: "Foto bearbeiten", description: "Ein Foto zuschneiden, drehen, anpassen und als Datei speichern." },
    en: { name: "Edit photo", description: "Crop, rotate, and adjust a photo, then save it as a file." },
  },
  keywords: [
    "photo",
    "editor",
    "crop",
    "rotate",
    "straighten",
    "filter",
    "brightness",
    "resize",
    "heic",
    "jpg",
    "png",
    "bild",
    "foto",
    "zuschneiden",
    "drehen",
    "begradigen",
    "helligkeit",
    "bildbearbeitung",
  ],
  wasmWorker: true,
  page: (site) => <PhotoEditorTool site={site} />,
};
