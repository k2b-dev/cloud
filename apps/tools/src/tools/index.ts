import { color } from "./color/tool";
import { encoding } from "./encoding/tool";
import { encryption } from "./encryption/tool";
import { hash } from "./hash/tool";
import { image } from "./image/tool";
import { imageConverter } from "./image-converter/tool";
import { lorem } from "./lorem/tool";
import { mailto } from "./mailto/tool";
import { password } from "./password/tool";
import { pdfPages } from "./pdf/tool";
import { qr } from "./qr/tool";
import { speedtest } from "./speedtest/tool";
import type { Tool } from "./tool";
import { uuid } from "./uuid/tool";

/** Every tool of the site. Within its category a tool stands on the overview in the order of this list. */
export const tools: readonly Tool[] = [
  // Images
  image,
  imageConverter,
  // Documents
  pdfPages,
  // Text and codes
  qr,
  mailto,
  encoding,
  color,
  lorem,
  uuid,
  // Security
  password,
  encryption,
  hash,
  // Network
  speedtest,
];
