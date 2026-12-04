import { createMemo, For, type JSX, Show } from "solid-js";
import { useKeyboardPlatform } from "../intl/keyboard-platform";
import { useLocale } from "../intl/locale";
import { formatShortcut, type KeyboardPlatform } from "../intl/shortcut";

export type KbdProps = {
  /**
   * The shortcut, plus-separated: `mod+k`, `mod+shift+p`, `escape`, `enter`. `mod` is Command on Apple keyboards and
   * Ctrl ("Strg" in German) elsewhere.
   */
  keys: string;
  /**
   * The keyboard to show caps for, where this one shortcut is for one keyboard. Without it the keyboard comes from the
   * request, as the locale does: a `KeyboardPlatformProvider` on the server, `<html data-k2-keyboard>` in an island,
   * else the other keyboards' caps. Nothing is detected in the browser, so the server and the first render agree.
   */
  platform?: KeyboardPlatform;
};

/**
 * A shortcut as keycaps, such as ⌘ K on a Mac and Strg + K elsewhere: small round caps in the meta type, beside a menu
 * entry, a button's hint or a sentence. Assistive technology hears the keys by name ("Command K").
 */
export const Kbd = (props: KbdProps) => {
  const locale = useLocale();
  // the request's keyboard, the same on the server and in the first render in the browser
  const platform = useKeyboardPlatform();
  const shortcut = createMemo(() => formatShortcut(props.keys, { platform: props.platform ?? platform(), locale: locale() }));
  return (
    <Show when={shortcut().keys.length > 0}>
      <kbd class="k2-kbd" data-k2-part="Kbd">
        <span class="k2-kbd-name">{shortcut().name}</span>
        <For each={shortcut().keys}>
          {(key) => (
            <kbd class="k2-kbd-key" aria-hidden="true">
              {key.label}
            </kbd>
          )}
        </For>
      </kbd>
    </Show>
  );
};

/** What `menuKeys` makes: the keycaps a menu entry shows at its end. */
export type MenuKeys = { readonly Caps: () => JSX.Element };

/**
 * The shortcut of a menu entry as keycaps: `{ label: "Duplizieren", keys: menuKeys("mod+d") }`, which brings the
 * keycaps' code along, so a menu without shortcuts loads none of it.
 */
export const menuKeys = (keys: string, platform?: KeyboardPlatform): MenuKeys => ({
  Caps: () => <Kbd keys={keys} platform={platform} />,
});
