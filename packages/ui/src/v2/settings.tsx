import {
  createComputed,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  onCleanup,
  Show,
  useContext,
} from "solid-js";
import { revealInScroller } from "../internal/reveal-in-scroller";
import { useUiMessages } from "../intl/messages";
import { useSettingsMessages } from "../layout/settings-messages";
import { Button } from "./button";
import type { Draft } from "./draft";
import { Icon } from "./icon";
import { Dialog } from "./overlays";
import { SectionLevel } from "./section-level";
import { Disclosure } from "./structure";
import { UnsavedBar } from "./unsaved-bar";

export type SettingsQuestion = { title: string; body: string; confirm: string; cancel: string };
export type SettingsPart = {
  /** Plain, safe display text only. Never include a password or a token. */
  changes: () => readonly string[];
  invalid?: () => boolean;
  review?: () => SettingsQuestion | undefined;
  /** Check that the values being replaced are still current before the first write. */
  verify?: () => Promise<void>;
  discard: () => void;
  /** Acknowledge successful changes in the draft before returning, including partial success. */
  save: () => Promise<void>;
};

/** One save across independently persisted forms. Only mounted forms with outstanding changes participate. */
export function createSettings() {
  const [parts, setParts] = createSignal<SettingsPart[]>([]);
  const [detail, setDetail] = createSignal<() => JSX.Element>();
  const [locked, setLocked] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [question, setQuestion] = createSignal<SettingsQuestion>();
  const [expanded, setExpanded] = createSignal(false);
  const ui = useUiMessages();
  const t = useSettingsMessages();
  let disposed = false;
  let dismissDetail: (() => void) | undefined;
  let answer: ((value: boolean) => void) | undefined;
  onCleanup(() => {
    disposed = true;
    answer?.(false);
    dismissDetail?.();
  });
  const ask = (next: SettingsQuestion) =>
    new Promise<boolean>((resolve) => {
      if (disposed || answer) return resolve(false);
      const origin = document.activeElement;
      answer = (value) => {
        answer = undefined;
        setQuestion(undefined);
        if (!disposed && origin instanceof HTMLElement) origin.focus({ preventScroll: true });
        resolve(value);
      };
      setQuestion(next);
    });
  // Keep the calling panel mounted behind the detail so going back restores scroll and focus.
  const openDetail = <T,>(render: (close: (result?: T) => void) => JSX.Element) =>
    new Promise<T | undefined>((resolve) => {
      if (disposed || detail() || busy() || question() || locked()) return resolve(undefined);
      const origin = document.activeElement;
      const close = (result?: T) => {
        if (detail() !== content) return;
        dismissDetail = undefined;
        setDetail(undefined);
        if (!disposed && origin instanceof HTMLElement) origin.focus({ preventScroll: true });
        resolve(result);
      };
      const content = () => render(close);
      dismissDetail = () => close();
      setDetail(() => content);
    });
  const confirmDiscard = (dirty: () => boolean) =>
    !dirty() || ask({ title: t().discardTitle, body: t().discardDetail, confirm: t().discard, cancel: ui().cancel });
  const add = (part: SettingsPart) => {
    setParts((current) => [...current, part]);
    onCleanup(() => setParts((current) => current.filter((value) => value !== part)));
  };
  const pending = createMemo(() => parts().filter((part) => part.changes().length));
  const changes = createMemo(() => pending().flatMap((part) => part.changes()));
  const dirty = () => changes().length > 0;
  const invalid = () => pending().some((part) => part.invalid?.());
  const discard = () => {
    if (busy() || locked() || detail() || question()) return;
    for (const part of pending()) part.discard();
    setError(undefined);
    setExpanded(false);
  };
  const save = async () => {
    if (busy() || locked() || detail() || question() || invalid() || !dirty()) return false;
    setBusy(true);
    setError(undefined);
    try {
      const work = pending();
      const reviewed = JSON.stringify(changes());
      for (const part of work) {
        const review = part.review?.();
        if (review && !(await ask(review))) return false;
      }
      for (const part of work) {
        if (disposed || !parts().includes(part)) return false;
        if (!part.verify) continue;
        try {
          await part.verify();
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t().statusFailed);
          return false;
        }
      }
      if (JSON.stringify(changes()) !== reviewed) return false;
      for (const part of work) {
        if (disposed || !parts().includes(part) || invalid()) return false;
        if (!part.changes().length) continue;
        try {
          await part.save();
        } catch (reason) {
          setError([part.changes()[0], reason instanceof Error ? reason.message : t().statusFailed].filter(Boolean).join(" · "));
          return false;
        }
      }
      setExpanded(false);
      return !disposed && !dirty();
    } finally {
      setBusy(false);
    }
  };
  return {
    detail,
    openDetail,
    confirmDiscard,
    locked,
    setLocked,
    add,
    changes,
    dirty,
    invalid,
    busy,
    save,
    discard,
    error,
    ask,
    question,
    answer: (value: boolean) => answer?.(value),
    expanded,
    setExpanded,
  };
}
export type Settings = ReturnType<typeof createSettings>;

const SettingsContext = createContext<Settings>();
export const useSettingsDialog = () => useContext(SettingsContext);

/** Compact fields and groups below a linked page's section heading. The page owns scrolling.
 * A dialog tab already supplies the same layout and the next heading level. */
export function SettingsContent(props: { children: JSX.Element }) {
  if (useSettingsDialog()) return <>{props.children}</>;
  return (
    <div class="k2-settings-panel" data-inline>
      <SectionLevel.Provider value={3}>{props.children}</SectionLevel.Provider>
    </div>
  );
}

function SettingsActions(props: { settings: Settings; onClose?: () => void; disabled?: boolean }) {
  const t = useSettingsMessages();
  const ui = useUiMessages();
  const s = props.settings;
  const blocked = () => s.busy() || props.disabled;
  return (
    <div class="k2-settings-actions">
      <Show
        when={s.question()}
        fallback={
          <Show
            when={s.dirty()}
            fallback={
              <Show when={props.onClose && !s.locked()}>
                <Button onClick={props.onClose}>{ui().close}</Button>
              </Show>
            }
          >
            <Button variant="text" disabled={blocked()} onClick={() => s.setExpanded(!s.expanded())}>
              {t().changes({ count: s.changes().length })}
            </Button>
            <Button disabled={blocked()} onClick={s.discard}>
              {t().discard}
            </Button>
            <Button
              variant="primary"
              busy={s.busy()}
              disabled={props.disabled || s.invalid()}
              onClick={async () => {
                await s.save();
              }}
            >
              {t().save}
            </Button>
          </Show>
        }
      >
        {(question) => {
          let cancel: HTMLDivElement | undefined;
          queueMicrotask(() => cancel?.querySelector("button")?.focus());
          return (
            <>
              <div ref={cancel}>
                <Button onClick={() => s.answer(false)}>{question().cancel}</Button>
              </div>
              <Button variant="primary" onClick={() => s.answer(true)}>
                {question().confirm}
              </Button>
            </>
          );
        }}
      </Show>
    </div>
  );
}

function Review(props: { settings: Settings }) {
  const s = props.settings;
  return (
    <Show when={s.question() || (s.dirty() && (s.expanded() || s.error()))}>
      <div class="k2-settings-review">
        <Show when={s.question()} fallback={<Show when={s.error()}>{(error) => <span role="alert">{error()}</span>}</Show>}>
          {(question) => (
            <div role="alert">
              <strong>{question().title}</strong> {question().body}
            </div>
          )}
        </Show>
        <Show when={s.dirty()}>
          <Changes settings={s} />
        </Show>
      </div>
    </Show>
  );
}
function Changes(props: { settings: Settings }) {
  return (
    <ul class="k2-settings-changes">
      <For each={props.settings.changes()}>{(change) => <li>{change}</li>}</For>
    </ul>
  );
}

export type SettingsTab = { id: string; label: string; icon: string; group?: string; content: () => JSX.Element };
export type SettingsDialogProps = {
  title: string;
  meta?: string;
  icon: string;
  settings: Settings;
  tabs: readonly SettingsTab[];
  initialTab?: string;
  onClose: () => void;
  busy?: boolean;
  unsaved?: boolean;

  notice?: JSX.Element;
};

/** A visited section stays mounted and keeps its input, focusable controls and scroll offset. */
export function SettingsDialog(props: SettingsDialogProps) {
  const s = props.settings;
  const t = useSettingsMessages();
  const ui = useUiMessages();
  const uid = createUniqueId();
  const [selected, select] = createSignal(props.initialTab);
  const ids = createMemo(() => props.tabs.map((tab) => tab.id));
  const active = createMemo(() => ids().find((id) => id === selected()) ?? ids()[0]);
  const [visited, setVisited] = createSignal(new Set<string>());
  let rail: HTMLElement | undefined;
  // WebKit can reset a scrolling panel when it is hidden. Remember its offset before the DOM
  // changes, both for a tab switch and for a detail such as the file chooser.
  const keepScroll = (panel: HTMLDivElement, id: string) => {
    let visible = false;
    let top = 0;
    createComputed(() => {
      const shown = active() === id && !s.detail();
      if (visible && !shown) top = panel.scrollTop;
      if (!visible && shown && top)
        queueMicrotask(() => {
          if (visible) panel.scrollTop = top;
        });
      visible = shown;
    });
  };
  const buttons = new Map<string, HTMLButtonElement>();
  const blocked = () => props.busy || s.busy() || !!s.question();
  createEffect(() => {
    const id = active();
    if (!id) return;
    setVisited((current) => (current.has(id) ? current : new Set([...current, id])));
    queueMicrotask(() => revealInScroller(rail, buttons.get(id)));
  });
  const close = async () => {
    if (s.question()) return s.answer(false);
    if (blocked() || s.locked() || s.detail()) return;
    if (
      (s.dirty() || props.unsaved) &&
      !(await s.ask({ title: t().discardTitle, body: t().discardBody, confirm: t().discard, cancel: ui().cancel }))
    )
      return;
    props.onClose();
  };
  const move = (event: KeyboardEvent, index: number) => {
    const keys: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: ids().length - 1,
    };
    const next = keys[event.key];
    if (next === undefined || s.locked()) return;
    event.preventDefault();
    const id = ids()[(next + ids().length) % ids().length]!;
    select(id);
    buttons.get(id)?.focus();
  };
  return (
    <SettingsContext.Provider value={s}>
      <Dialog
        open
        stage
        title={props.title}
        meta={props.meta}
        mark={{ icon: props.icon }}
        dismissible={!props.unsaved && !s.dirty() && !s.locked() && !s.question()}
        busy={!!(s.locked() || s.detail() || blocked()) && !s.question()}
        onOpenChange={(open) => {
          if (!open) void close();
        }}
        foot={
          <Show when={!s.detail() || s.question()}>
            <SettingsActions settings={s} disabled={props.busy || s.locked()} onClose={close} />
          </Show>
        }
      >
        <div class="k2-settings-body">
          <div class="k2-settings-layout" hidden={!!s.detail()} inert={!!blocked()}>
            <nav class="k2-settings-rail" role="tablist" aria-label={t().sectionsLabel({ title: props.title })} ref={rail}>
              <For each={ids()}>
                {(id, index) => {
                  const tab = () => props.tabs[index()]!;
                  const current = () => active() === id;
                  return (
                    <>
                      <Show when={tab().group && tab().group !== props.tabs[index() - 1]?.group}>
                        <span>{tab().group}</span>
                      </Show>
                      <button
                        type="button"
                        ref={(el) => buttons.set(id, el)}
                        role="tab"
                        id={uid + id}
                        aria-controls={current() ? uid + "-panel-" + id : undefined}
                        aria-selected={current()}
                        tabIndex={current() ? 0 : -1}
                        disabled={s.locked()}
                        onClick={() => select(id)}
                        onKeyDown={(event) => move(event, index())}
                      >
                        <Icon name={tab().icon} />
                        {tab().label}
                      </button>
                    </>
                  );
                }}
              </For>
            </nav>
            <For each={ids()}>
              {(id) => {
                const tab = () => props.tabs.find((item) => item.id === id)!;
                const render = tab().content;
                return (
                  <Show when={visited().has(id) || active() === id}>
                    <div
                      ref={(panel) => keepScroll(panel, id)}
                      class="k2-settings-panel"
                      id={uid + "-panel-" + id}
                      role="tabpanel"
                      aria-labelledby={uid + id}
                      hidden={active() !== id}
                    >
                      <h3 class="k2-settings-title">{tab().label}</h3>
                      <Show when={active() === id}>{props.notice}</Show>
                      <SectionLevel.Provider value={4}>{render()}</SectionLevel.Provider>
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
          <Show when={s.detail()} keyed>
            {(render) => (
              <div class="k2-settings-panel" inert={!!blocked()} tabIndex={-1} ref={(el) => queueMicrotask(() => el.focus())}>
                {render()}
              </div>
            )}
          </Show>
          <Show when={!s.detail() || s.question()}>
            <Review settings={s} />
          </Show>
        </div>
      </Dialog>
    </SettingsContext.Provider>
  );
}

/** Describe only the fields whose labels the caller supplies. Leave sensitive fields out. */
export function describeChanges<T extends object>(draft: Draft<T>, labels: Partial<Record<keyof T, string>>) {
  const changes: string[] = [];
  for (const key in labels) {
    if (!draft.changed(key)) continue;
    const value = (entry: T[keyof T]) => (entry == null || entry === "" ? "—" : String(entry));
    changes.push(labels[key] + " · " + value(draft.stored()[key]) + " → " + value(draft.value()[key]));
  }
  return changes;
}

/** On a linked settings page the existing floating bar owns navigation protection. */
export function SettingsBar(props: { settings: Settings; onSaved?: () => void }) {
  const s = props.settings;
  const t = useSettingsMessages();
  createEffect(() => {
    if (!s.question()) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      s.answer(false);
    };
    document.addEventListener("keydown", escape);
    onCleanup(() => document.removeEventListener("keydown", escape));
  });
  return (
    <>
      <Show when={s.dirty() && !s.question() && !s.error()}>
        <Disclosure title={t().changes({ count: s.changes().length })}>
          <Changes settings={s} />
        </Disclosure>
      </Show>
      <Review settings={s} />
      <Show when={s.question()}>
        <SettingsActions settings={s} />
      </Show>
      <UnsavedBar
        changes={{
          count: () => s.changes().length,
          discard: s.discard,
          save: async () => {
            if (s.invalid()) throw new Error(t().statusInvalid({ count: 1 }));
            if (await s.save()) props.onSaved?.();
            else if (s.error()) throw new Error(s.error());
          },
        }}
      />
    </>
  );
}
