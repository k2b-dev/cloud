import type { IllustrationName } from "./illustration";

// The first pattern that fits wins. The situation decides, not the thing: a list of calendars without a match is `search`.
const motifs: readonly (readonly [RegExp, IllustrationName])[] = [
  [/alert|exclamation|bug/, "error"],
  [/search|zoom/, "search"],
  [/filter|chart|adjustments/, "filter"],
  // a whole word: a clock is no lock
  [/(?:^|-)lock/, "lock"],
  [/check(?!box|list)|floppy/, "done"],
  [/calendar|clock|alarm|hourglass/, "calendar"],
  [/mail|inbox|message|send/, "inbox"],
  [/cloud-off|wifi|offline|plug-(?:x|off|connected-x)/, "offline"],
  [/upload/, "upload"],
  [/click|pointer|sidebar|device-desktop/, "preview"],
  [/(file|folder|photo|map|map-pin|compass|video|qrcode)-off|unknown|question/, "missing"],
  [/file|folder|book|note|photo/, "folder"],
];

/** The motif for a state that names a Tabler icon or nothing: older call sites say `icon="search-off"`. */
export const motifFor = (icon?: string, tone?: string): IllustrationName =>
  tone === "bad" ? "error" : (motifs.find(([pattern]) => icon && pattern.test(icon))?.[1] ?? "welcome");
