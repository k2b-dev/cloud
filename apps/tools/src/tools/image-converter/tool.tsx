import type { Tool } from "../tool";
import ImageConverter from "./ImageConverter.island";

export const imageConverter: Tool = {
  id: "image-converter",
  icon: "arrows-exchange",
  category: "images",
  text: {
    de: { name: "Bilder umwandeln", description: "Mehrere Bilder gemeinsam konvertieren, skalieren, drehen und exportieren." },
    en: { name: "Convert images", description: "Convert, resize, rotate, and export many images at once." },
  },
  keywords: [
    "photo",
    "batch",
    "resize",
    "rotate",
    "heic",
    "heif",
    "jpg",
    "jpeg",
    "png",
    "webp",
    "base64",
    "html",
    "zip",
    "bild",
    "bilder",
    "foto",
    "skalieren",
    "größe ändern",
    "drehen",
  ],
  wasmWorker: true,
  page: (site) => <ImageConverter site={site} />,
};
