import { color } from "./color/tool";
import { imageConverter } from "./image-converter/tool";
import { qr } from "./qr/tool";
import type { Tool } from "./tool";

/** Every tool of the site. Within its category a tool stands on the overview in the order of this list. */
export const tools: readonly Tool[] = [
  // Images
  imageConverter,
  // Text and codes
  qr,
  color,
];
