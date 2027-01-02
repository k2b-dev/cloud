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
import { isVisible } from "../internal/visible";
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
  /** The category's `Setting`s, one under the other. */
  children: JSX.Element;
  /**
   * `Setting`s that people need rarely: they stand folded at the end of the card. The fold says how many of them have an
   * unsaved change, and it opens by itself when one has an error, also one that comes back from the server.
   */
  rare?: JSX.Element;
};

/**
 * One category of a settings page: its title and sentence, and one card with its settings. Beside each other in a wide
 * column, above each other in a narrow one. The page or its `SettingsDialog` saves; the category only shows.
 */
export const SettingsCategory = (props: SettingsCategoryProps) => {
  // a page has an h2 here, a dialog or `SettingsContent` one level more
  const level = useContext(SectionLevel);
  const title = createUniqueId();
  return (
    <section class="k2-setcat" data-k2-part="SettingsCategory" aria-labelledby={title}>
      <div class="k2-setcat-head">
        <Dynamic component={`h${level}`} id={title}>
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
          <RareSettings>{props.rare}</RareSettings>
        </div>
      </div>
    </section>
  );
};

/** Where a person fills something in: a field with all its parts, and the list, the menu or the calendar that it opens. */
const workplace = ".k2-field, input, textarea, select, [contenteditable], .k2-pop, .k2-menu";
const acts = ["pointerdown", "keydown", "input", "click", "focusin"] as const;
const isAtWork = (target: EventTarget | null) => target instanceof Element && target.closest(workplace) !== null;

const RareSettings = (props: { children: JSX.Element }) => {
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
  // Whether the last thing a person did was in a field or in its open list. The focus alone does not say it: Safari
  // gives a pressed switch none, and between the choice in a list and its end nothing has it.
  let atWork = false;
  onMount(() => {
    atWork = isAtWork(document.activeElement);
    const note = (event: Event) => {
      atWork = isAtWork(event.target);
    };
    for (const act of acts) document.addEventListener(act, note, true);
    onCleanup(() => {
      for (const act of acts) document.removeEventListener(act, note, true);
    });
  });
  createEffect((first: boolean) => {
    if (!failed()) return false;
    // it stays open when the error is gone, so nothing folds away under the hand that corrected it
    const shut = !wanted();
    setWanted(true);
    // after the save has ended, when its fields can take the focus again
    if (!first && shut)
      requestAnimationFrame(() => {
        // an error never takes the focus from a person who fills in another field meanwhile
        if (atWork) return;
        // the first wrong field that shows, on the whole page or in the whole dialog: it can stand before the fold
        const room = body?.closest("[role=dialog], .k2-pane") ?? document;
        const wrong = [...room.querySelectorAll(".k2-field:has(> .k2-field-message[data-error])")].find((field) => isVisible(field));
        // a picture or a group of choices marks no single control: its first one takes the focus
        const control =
          wrong?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? wrong?.querySelector<HTMLElement>("input, textarea, button");
        control?.focus({ preventScroll: true });
        // the whole row, not its field alone: on a narrow column its name and its error stand above the field. In the
        // middle neither the head nor the bar of changes covers it, which grows with the reason of the refusal.
        wrong?.scrollIntoView({ block: "center" });
      });
    return false;
  }, true);
  return (
    <Show when={rows.toArray().some(Boolean)}>
      <DisclosureFrame
        title={t().moreSettings}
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
