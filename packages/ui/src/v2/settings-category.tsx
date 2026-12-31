import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  type JSX,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { Notice } from "./components";
import { SectionLevel } from "./section-level";
import { type FoldedSetting, SettingFold } from "./setting-fold";
import { useSettingMessages } from "./setting-messages";
import { DisclosureFrame } from "./structure";

export type SettingsCategoryProps = {
  /** What the settings have in common, such as "Sessions". */
  title: string;
  /** One sentence under the title that says what the category decides. */
  summary?: string;
  /** A warning that concerns the whole category: one sentence at the top of the card. */
  warning?: string;
  /** The level of its heading: 2 on a page by default, one more inside a dialog or `SettingsContent`. */
  level?: 2 | 3 | 4;
  /** An anchor for a link to this category, such as `sessions` for `/settings#sessions`; unique on the page. */
  id?: string;
  /** The category's `Setting`s, one under the other. */
  children: JSX.Element;
  /**
   * `Setting`s that people need rarely: they stand folded at the end of the card. The fold says how many of them have an
   * unsaved change, and it opens by itself when one has an error, also one that comes back from the server.
   */
  rare?: JSX.Element;
  /** The name of the fold; "More settings" without it. */
  rareTitle?: string;
};

/**
 * One category of a settings page: its title and sentence, and one card with its settings. Beside each other in a wide
 * column, above each other in a narrow one. The page or its `SettingsDialog` saves; the category only shows.
 */
export const SettingsCategory = (props: SettingsCategoryProps) => {
  const context = useContext(SectionLevel);
  const title = createUniqueId();
  return (
    <section class="k2-setcat" data-k2-part="SettingsCategory" id={props.id} aria-labelledby={title}>
      <div class="k2-setcat-head">
        <Dynamic component={`h${props.level ?? context}`} id={title}>
          {props.title}
        </Dynamic>
        <Show when={props.summary}>
          <p>{props.summary}</p>
        </Show>
      </div>
      <div
        class="k2-setcat-card"
        // a cut text that has the focus opens past the card's edge (setting-room.ts)
        onFocusIn={(event) => event.currentTarget.toggleAttribute("data-reading", event.target.matches("[data-setting] > * > span"))}
        onFocusOut={(event) => event.currentTarget.removeAttribute("data-reading")}
      >
        <div class="k2-setcat-rows">
          <Show when={props.warning}>{(warning) => <Notice tone="warn">{warning()}</Notice>}</Show>
          {props.children}
          <RareSettings title={props.rareTitle}>{props.rare}</RareSettings>
        </div>
      </div>
    </section>
  );
};

const RareSettings = (props: { title?: string; children: JSX.Element }) => {
  const t = useSettingMessages();
  const [settings, setSettings] = createSignal<readonly FoldedSetting[]>([]);
  const [wanted, setWanted] = createSignal(false);
  // made before the fold, so it knows its errors when it is drawn, on the server as well
  const rows = resolveChildren(() => (
    <SettingFold.Provider
      value={(setting) => {
        setSettings((now) => [...now, setting]);
        onCleanup(() => setSettings((now) => now.filter((other) => other !== setting)));
      }}
    >
      {props.children}
    </SettingFold.Provider>
  ));
  const failed = createMemo(() => settings().some((setting) => setting.failed()));
  const changed = () => settings().filter((setting) => setting.changed()).length;
  let body: HTMLDivElement | undefined;
  // whether a person is typing right now: an error that a key press causes elsewhere never takes the focus away
  let typing = false;
  onMount(() => {
    const note = () => {
      typing = true;
      setTimeout(() => {
        typing = false;
      });
    };
    document.addEventListener("input", note, true);
    onCleanup(() => document.removeEventListener("input", note, true));
  });
  createEffect((first: boolean) => {
    if (!failed()) return false;
    // it stays open when the error is gone, so nothing folds away under the hand that corrected it
    const shut = !wanted();
    setWanted(true);
    // after the save has ended, when its fields can take the focus again
    if (!first && shut && !typing)
      requestAnimationFrame(() => {
        // a picture or a group of choices marks no single control: its first one takes the focus
        const wrong = body?.querySelector(".k2-field:has(> .k2-field-message[data-error])");
        const control =
          wrong?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? wrong?.querySelector<HTMLElement>("input, textarea, button");
        control?.focus();
      });
    return false;
  }, true);
  return (
    <Show when={rows.toArray().some(Boolean)}>
      <DisclosureFrame
        title={props.title ?? t().moreSettings}
        note={changed() ? t().changedInside({ count: changed() }) : undefined}
        keep
        open={wanted() || failed()}
        onOpenChange={setWanted}
      >
        <div ref={body} class="k2-setcat-rare">
          {rows()}
        </div>
      </DisclosureFrame>
    </Show>
  );
};
