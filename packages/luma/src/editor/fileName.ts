import type { SaveFormat } from "../save";

const endings: Record<SaveFormat, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
/** The ending of a file with this media type. */
export const endingOf = (type: string): string => Object.entries(endings).find(([format]) => format === type)?.[1] ?? ".png";

/** Only what is surely the ending of a picture, so that "Walk 12.5 km" and "logo.v2" keep every part. */
const pictureEnding = /\.(?:jpe?g|jpe|jfif|png|apng|webp|hei[cf]|hif|avif|jxl|gif|bmp|svg|tiff?|ico)$/i;
/** The name of a photo without the ending that says its format. */
export const stemOf = (name: string): string => name.replace(pictureEnding, "");

/** The name for a file that is saved in another format than the photo has: `IMG_1.heic` as JPEG is `IMG_1.jpg`. */
export const nameAs = (name: string, type: string): string => `${stemOf(name)}${endingOf(type)}`;

/** A file system takes 255 bytes. The rest is for the ending, and for the number that a browser adds to a second file. */
const longest = 240;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const cut = (text: string): string => {
  let [end, used] = ["", 0];
  // Whole characters only.
  for (const character of text) {
    used += bytes(character);
    if (used > longest) break;
    end += character;
  }
  return end;
};

/**
 * What a person wrote as a name, as a file on every system can have it, without its ending: signs that a system keeps for itself
 * become a hyphen, and what nobody can see goes. Nothing is left of a text without a name in it.
 */
export const asFileStem = (text: string): string =>
  cut(
    stemOf(text.trim())
      // Control characters, and those that turn the direction of the text, which can make a name look like another one.
      .replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
      .replace(/[/\\:*?"<>|]/g, "-")
      // A dot at the start hides a file.
      .replace(/^[.\s]+/, ""),
  ).replace(/[.\s]+$/, "");
