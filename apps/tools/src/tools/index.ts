import { color } from "./color/tool";
import { qr } from "./qr/tool";
import { speedtest } from "./speedtest/tool";
import type { Tool } from "./tool";

/** Every tool of the site. Within its category a tool stands on the overview in the order of this list. */
export const tools: readonly Tool[] = [
  // Text and codes
  qr,
  color,
  // Network
  speedtest,
];
