import { createContext, type JSX, useContext } from "solid-js";
import { isServer } from "solid-js/web";
import type { KeyboardPlatform } from "./shortcut";

const KeyboardPlatformContext = createContext<() => KeyboardPlatform>();

export type KeyboardPlatformProviderProps = {
  /** The keyboard of the request, such as `"apple"` from its `Sec-CH-UA-Platform` or User-Agent. */
  platform: KeyboardPlatform;
  children?: JSX.Element;
};

/**
 * Provides the request's keyboard to all descendant `@k2b/ui` components, as `LocaleProvider` provides the locale, so
 * a shortcut shows the caps of the person's keyboard (⌘ K or Strg + K) from the server's markup on.
 *
 * A browser island is an independent Solid root: an outer server-side provider does not survive its browser render,
 * which reads `<html data-k2-keyboard>` instead. A server that knows the keyboard writes it there too, so both passes
 * show the same caps. Nothing is detected in the browser: without either, both show the other keyboards' caps.
 */
export const KeyboardPlatformProvider = (props: KeyboardPlatformProviderProps): JSX.Element => (
  <KeyboardPlatformContext.Provider value={() => props.platform}>{props.children}</KeyboardPlatformContext.Provider>
);

/**
 * The keyboard to show shortcuts for: the nearest `KeyboardPlatformProvider`, then the document's
 * `<html data-k2-keyboard>`, then `"other"`. The same on the server and in the first browser render.
 */
export const useKeyboardPlatform = (): (() => KeyboardPlatform) => {
  const provided = useContext(KeyboardPlatformContext);
  if (provided) return provided;
  if (isServer) return () => "other";
  return () => (document.documentElement.getAttribute("data-k2-keyboard") === "apple" ? "apple" : "other");
};
