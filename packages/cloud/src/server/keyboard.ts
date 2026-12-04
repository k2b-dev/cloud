import type { KeyboardPlatform } from "@k2b/ui";

/**
 * The keyboard of the request, resolved once per request beside its locale: the `Sec-CH-UA-Platform` client hint,
 * else the User-Agent. macOS, iOS and iPadOS (which sends a Mac User-Agent) are `"apple"`; everything else, and a
 * request with neither, is `"other"`. It drives `<html data-k2-keyboard>` and the Layout's `KeyboardPlatformProvider`,
 * so a shortcut shows the same caps in the server's markup and in an island's first render.
 */
export const requestKeyboardPlatform = (headers: Headers): KeyboardPlatform => {
  const hint = headers.get("Sec-CH-UA-Platform")?.replaceAll('"', "").trim();
  if (hint) return /^(macOS|iOS|iPadOS)$/i.test(hint) ? "apple" : "other";
  return /Mac|iPhone|iPad|iPod/.test(headers.get("User-Agent") ?? "") ? "apple" : "other";
};
