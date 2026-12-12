import { createMemo, For, type JSX, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { type FormattedShortcut, formatShortcut, type KeyboardPlatform } from "../intl/shortcut";

export type KbdProps = {
  /**
   * The shortcut, plus-separated: `mod+k`, `mod+shift+p`, `escape`, `enter`. `mod` is Command on Apple keyboards and
   * Ctrl ("Strg" in German) elsewhere.
   */
  keys: string;
  /**
   * The keyboard to show caps for, where this one shortcut is for one keyboard. Without it the markup holds both
   * keyboards' caps, and `<html data-k2-keyboard="apple">` (set by `keyboardPlatformScript` before the first paint)
   * shows the Apple ones; without that attribute the other keyboards' caps show.
   */
  platform?: KeyboardPlatform;
};

type Variant = { shortcut: FormattedShortcut; platform?: KeyboardPlatform };

/**
 * A shortcut as one quiet hint, such as ⌘ K on a Mac and Strg K elsewhere: its keys in one thin chip in the meta type,
 * one meta line high and on the text's baseline, beside a menu entry, a button's hint or a sentence. Assistive technology hears the keys by name ("Command K"), once: the
 * keyboard that does not show is not rendered for anyone.
 */
export const Kbd = (props: KbdProps) => {
  const locale = useLocale();
  // the same markup on every device and on the server: a shortcut whose caps differ by keyboard holds both, and CSS
  // shows the one of `<html data-k2-keyboard>`
  const variants = createMemo((): Variant[] => {
    const format = (platform: KeyboardPlatform) => formatShortcut(props.keys, { platform, locale: locale() });
    if (props.platform) return [{ shortcut: format(props.platform) }];
    const other = format("other");
    const apple = format("apple");
    return other.label === apple.label && other.name === apple.name
      ? [{ shortcut: other }]
      : [
          { shortcut: other, platform: "other" },
          { shortcut: apple, platform: "apple" },
        ];
  });
  return (
    <Show when={variants()[0]?.shortcut.keys.length}>
      <kbd class="k2-kbd" data-k2-part="Kbd">
        <For each={variants()}>
          {(variant) => (
            <span
              class="k2-kbd-variant"
              data-k2-kbd-other={variant.platform === "other" ? "" : undefined}
              data-k2-kbd-apple={variant.platform === "apple" ? "" : undefined}
            >
              <span class="k2-kbd-name">{variant.shortcut.name}</span>
              <For each={variant.shortcut.keys}>
                {(key) => (
                  <kbd class="k2-kbd-key" aria-hidden="true">
                    {key.label}
                  </kbd>
                )}
              </For>
            </span>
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
