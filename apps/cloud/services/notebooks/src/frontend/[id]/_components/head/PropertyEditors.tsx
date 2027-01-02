import { FACT_KINDS, isFactKind, isMemberKind, type ValueKind } from "@k2b/editor/values";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { prompts, toast, useLocale } from "@k2b/ui";
import { Canvas, DatePicker, Field, Input, Popover } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import {
  type NoteProperty,
  PROPERTY_KINDS,
  PROPERTY_NAME_MAX,
  propertyInput,
  propertyName,
  samePropertyName,
  writtenInput,
} from "../../../../lib/note-properties";
import { propertyMessages } from "../../../../lib/property-messages";
import { reportUnsent } from "../../../lib/unsent-words";
import { readErrorMessage } from "../settings/utils";
import {
  HEAD_HISTORY_EVENT,
  type HeadHistoryEventDetail,
  PROPERTIES_LEFT_EVENT,
  PROPERTY_ADD_EVENT,
  type PropertiesLeftEventDetail,
  type PropertyAddEventDetail,
} from "./head-events";
import type { NoteHeadStore } from "./head-store";
import { MemberPicker } from "./MemberPicker";
import { type HeadProperty, KIND_ICONS } from "./note-head";
import { notePropertyMessages } from "./property-messages";

type Panel = { kind: "settings" | "date" | "members"; key: string } | { kind: "add" };
/** What a panel opens beside: its button, which the markup may draw anew (`MutationObserver` below). */
type Shown = { panel: Panel; element: HTMLElement };

const WIDTHS = { settings: 322, date: 264, members: 284, add: 322 } as const;
/** The panel that opens at the value of a kind; any other value is written in its row or checked. */
const panelOf = (kind: ValueKind | undefined) => (kind === "date" ? "date" : kind && isMemberKind(kind) ? "members" : undefined);
const selectorOf = (panel: Panel) =>
  panel.kind === "add"
    ? "[data-nb-add-property]"
    : `[${panel.kind === "settings" ? "data-nb-property" : "data-nb-value"}="${CSS.escape(panel.key)}"]`;
const valueSelector = (key: string) => `[data-nb-value="${CSS.escape(key)}"]`;

/** The kinds as a grid of buttons; a press chooses one. */
const Kinds = (props: { chosen?: ValueKind; busy?: boolean; onPick: (kind: ValueKind) => void }) => {
  const locale = useLocale();
  const t = () => notePropertyMessages.resolve([locale()]).t;
  const names = () => propertyMessages.resolve([locale()]).t;
  const Group = (group: { title: string; kinds: readonly ValueKind[] }) => (
    <fieldset class="nb-prop-kinds" aria-busy={props.busy}>
      <legend>{group.title}</legend>
      <For each={group.kinds}>
        {(kind) => (
          <button
            type="button"
            class="nb-prop-choice"
            aria-pressed={props.chosen === undefined ? undefined : props.chosen === kind}
            disabled={props.busy}
            onClick={() => props.onPick(kind)}
          >
            <i class={`ti ti-${KIND_ICONS[kind]}`} aria-hidden="true" />
            {names()[kind]}
          </button>
        )}
      </For>
    </fieldset>
  );
  return (
    <>
      <Group title={t().kind} kinds={PROPERTY_KINDS.filter((kind) => !isFactKind(kind))} />
      <Group title={t().fillsItself} kinds={FACT_KINDS} />
    </>
  );
};

const Choice = (props: { icon: string; danger?: boolean; onClick: () => void; children: JSX.Element }) => (
  <button type="button" class="nb-prop-choice" data-danger={props.danger ? "" : undefined} onClick={() => props.onClick()}>
    <i class={`ti ti-${props.icon}`} aria-hidden="true" />
    {props.children}
  </button>
);

/**
 * Changes the properties under the title. Their rows are markup of the text (`noteHeadHtml`), which the server, the
 * preview and the editor draw, so presses and keys are taken here at the note's surface, whoever drew the row. A value
 * goes through the store into the text; a name or a kind goes to the server, because it belongs to the notebook.
 */
export function PropertyEditors(props: { head: NoteHeadStore; surface: () => HTMLElement | undefined; dateConfig: DateContext }) {
  const locale = useLocale();
  const t = () => notePropertyMessages.resolve([locale()]).t;
  const kindNames = () => propertyMessages.resolve([locale()]).t;
  const properties = props.head.properties;
  const context = () => ({ locale: locale(), today: dates.formatDateKey(new Date(), props.dateConfig) });
  const find = (key: string): HeadProperty | undefined => properties.shown().find((property) => property.key === key);
  const inputOf = (property: HeadProperty) => (property.value === null ? "" : propertyInput(property, locale()));
  const element = (selector: string) => props.surface()?.querySelector<HTMLElement>(selector) ?? null;

  const [shown, setShown] = createSignal<Shown>();
  const [open, setOpen] = createSignal(false);
  /** What a panel still has to save when a press beside it closes it. */
  let closing: (() => void) | undefined;
  const close = (save = true) => {
    const last = closing;
    closing = undefined;
    setOpen(false);
    if (save) last?.();
  };
  /** After the panel has given the focus back. */
  const afterPanel = (next: () => void) => requestAnimationFrame(() => next());

  // ── A value in its row ──
  type Writing = { key: string; name: string; kind: ValueKind; field: HTMLTextAreaElement; before: string };
  let writing: Writing | undefined;
  const [dirty, setDirty] = createSignal(false);
  onCleanup(reportUnsent(dirty));
  const grow = (field: HTMLTextAreaElement) => {
    field.style.height = "0px";
    field.style.height = `${Math.max(34, field.scrollHeight + 4)}px`;
  };
  const endWriting = (save: boolean, back = false) => {
    const last = writing;
    if (!last) return;
    writing = undefined;
    setDirty(false);
    const { key, name, field, before } = last;
    const typed = field.value;
    field.remove();
    if (save && typed !== before) {
      const property = properties.all().find((other) => other.key === key);
      // Deleted meanwhile: the words still go where the note keeps them.
      properties.write(key, writtenInput(property?.kind ?? last.kind, typed, context()));
      if (!property) toast(t().goneWhileTyping({ name }), { title: t().goneTitle });
    }
    if (back) element(valueSelector(key))?.focus({ preventScroll: true });
  };
  const place = (field: HTMLTextAreaElement, row: Element) => {
    const [from, to] = [field.selectionStart, field.selectionEnd];
    row.append(field);
    grow(field);
    field.focus({ preventScroll: true });
    field.setSelectionRange(from, to);
  };
  const write = (property: HeadProperty) => {
    endWriting(true);
    const row = element(valueSelector(property.key))?.parentElement;
    if (!row) return;
    properties.show(property.key);
    const field = document.createElement("textarea");
    field.className = "nb-prop-field";
    field.setAttribute("data-nb-own", "");
    field.setAttribute("aria-label", property.name);
    field.rows = 1;
    if (property.kind !== "text") field.inputMode = "decimal";
    field.value = inputOf(property);
    field.select();
    field.addEventListener("input", () => {
      // A value is one line; a pasted line break is a space.
      if (/[\r\n]/.test(field.value)) field.value = field.value.replace(/[\r\n]+/g, " ");
      grow(field);
      setDirty(field.value !== writing?.before);
    });
    field.addEventListener("keydown", (event) => {
      if (isComposingKey(event) || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      endWriting(event.key === "Enter", true);
    });
    // The markup around the field may be drawn anew, which takes the focus for a moment (the observer gives it back).
    // So does another window, and then the field is still the active one.
    field.addEventListener("blur", () =>
      setTimeout(() => {
        if (writing?.field === field && field.isConnected && document.activeElement !== field) endWriting(true);
      }),
    );
    writing = { key: property.key, name: property.name, kind: property.kind, field, before: field.value };
    place(field, row);
  };

  const change = (key: string) => {
    const property = find(key);
    if (!property) return;
    const unfit = property.value !== null && property.unfit;
    if (property.kind === "checkbox" && !unfit) properties.write(key, String(property.value !== true));
    else if (panelOf(property.kind)) element(valueSelector(key))?.click();
    else write(property);
  };

  // ── What a property is, for the whole notebook ──
  const failed = (title: string, error: unknown) =>
    void toast.error(error instanceof Error && error.message ? error.message : t().tryAgain, { title });
  /** Shows at once in this note; the server's answer decides. */
  const redefine = async (key: string, patch: { name?: string; kind?: ValueKind }): Promise<string | null> => {
    const before = properties.all().find((property) => property.key === key);
    if (!before) return t().gone({ name: patch.name ?? key });
    const put = (next: NoteProperty) => properties.define((all) => all.map((property) => (property.key === key ? next : property)));
    put({ ...before, ...patch });
    try {
      const response = await apiClient[":id"].properties[":key"].$patch({ param: { id: props.head.notebookId, key }, json: patch });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().tryAgain));
      put(await response.json());
      return null;
    } catch (error) {
      put(before);
      return error instanceof Error ? error.message : t().tryAgain;
    }
  };
  const usageOf = async (key: string, kind?: ValueKind) => {
    try {
      const response = await apiClient[":id"].properties[":key"].usage.$get({
        param: { id: props.head.notebookId, key },
        query: kind ? { kind } : {},
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().tryAgain));
      return await response.json();
    } catch (error) {
      failed(t().countFailed, error);
      return null;
    }
  };
  const changeKind = async (property: NoteProperty, kind: ValueKind) => {
    close();
    if (kind === property.kind) return;
    const usage = await usageOf(property.key, kind);
    if (!usage) return;
    const words = { name: property.name, kind: kindNames()[kind] };
    if (
      usage.unfit > 0 &&
      !(await prompts.confirm(
        isFactKind(kind) ? t().factKindDetail({ count: usage.unfit }) : t().kindDetail({ count: usage.unfit, kind: words.kind }),
        {
          title: t().kindQuestion(words),
          confirmText: t().changeKind,
        },
      ))
    )
      return;
    const error = await redefine(property.key, { kind });
    if (error) failed(t().changeFailed, new Error(error));
  };
  const remove = async (property: NoteProperty) => {
    close(false);
    const usage = await usageOf(property.key);
    if (!usage) return;
    const sure = await prompts.confirm(t().deleteDetail({ count: usage.notes }), {
      title: t().deleteQuestion({ name: property.name }),
      variant: "danger",
      confirmText: t().delete,
    });
    if (!sure) return;
    try {
      const response = await apiClient[":id"].properties[":key"].$delete({ param: { id: props.head.notebookId, key: property.key } });
      if (!response.ok && response.status !== 404) throw new Error(await readErrorMessage(response, t().tryAgain));
      properties.define((all) => all.filter(({ key }) => key !== property.key));
    } catch (error) {
      failed(t().deleteFailed, error);
    }
  };

  const nameError = (given: string, own?: string): string | null => {
    const name = propertyName(given);
    if (!name) return t().nameInvalid({ count: PROPERTY_NAME_MAX });
    return properties.all().some((other) => other.key !== own && samePropertyName(other.name, name)) ? t().nameTaken({ name }) : null;
  };

  const Settings = (panel: { property: NoteProperty }) => {
    // The panel holds what it opened with: another person's new name does not replace what is typed here.
    const { key, name: before } = panel.property;
    const [name, setName] = createSignal(before);
    const [error, setError] = createSignal<string>();
    const changed = () => name().trim() !== before;
    const rename = async (stay: boolean) => {
      if (!changed()) return true;
      const wrong = nameError(name(), key) ?? (await redefine(key, { name: propertyName(name())! }));
      if (!wrong) return true;
      if (stay) setError(wrong);
      else failed(t().changeFailed, new Error(wrong));
      return false;
    };
    closing = () => void rename(false);
    return (
      <div class="nb-prop-panel">
        <Field label={t().name} error={error()}>
          <Input
            value={name()}
            ref={(input) => queueMicrotask(() => input.select())}
            onInput={(next) => {
              setName(next);
              setError(undefined);
            }}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return;
              if (event.key === "Escape") closing = undefined;
              if (event.key !== "Enter") return;
              event.preventDefault();
              void rename(true).then((done) => done && close(false));
            }}
          />
        </Field>
        <p>{t().everyNote}</p>
        <Kinds chosen={panel.property.kind} onPick={(kind) => void changeKind(panel.property, kind)} />
        <Show when={isFactKind(panel.property.kind)}>
          <p>{t().factDetail}</p>
        </Show>
        <div>
          <Show when={!isFactKind(panel.property.kind)}>
            <Choice
              icon="x"
              onClick={() => {
                close();
                properties.write(key, "");
                properties.hide(key);
              }}
            >
              {t().removeHere}
            </Choice>
          </Show>
          <Choice icon="trash" danger onClick={() => void remove(panel.property)}>
            {t().deleteProperty}
          </Choice>
        </div>
      </div>
    );
  };

  const DateValue = (panel: { property: HeadProperty }) => {
    const { key } = panel.property;
    const before = inputOf(panel.property);
    const [typed, setTyped] = createSignal(before);
    const put = (text: string) => {
      close(false);
      if (text !== before) properties.write(key, writtenInput("date", text, context()));
    };
    closing = () => put(typed());
    const day = () => (panel.property.value !== null && !panel.property.unfit ? String(panel.property.value) : undefined);
    return (
      <div class="nb-prop-panel">
        <Field hint={t().dateExample}>
          <Input
            label={panel.property.name}
            value={typed()}
            ref={(input) => queueMicrotask(() => input.select())}
            onInput={setTyped}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return;
              if (event.key === "Escape") closing = undefined;
              if (event.key !== "Enter") return;
              event.preventDefault();
              put(typed());
            }}
          />
        </Field>
        <DatePicker
          label={panel.property.name}
          value={day()}
          timeZone={props.dateConfig.timeZone}
          onPick={(picked) => {
            close(false);
            properties.write(key, picked);
          }}
          onClear={panel.property.value === null ? undefined : () => put("")}
        />
      </div>
    );
  };

  const Members = (panel: { property: HeadProperty }) => (
    <Show when={isMemberKind(panel.property.kind) ? panel.property.kind : undefined} keyed>
      {(kind) => <MemberPicker head={props.head} property={panel.property} kind={kind} />}
    </Show>
  );

  /** Shows the row, and opens its value to type in at once. */
  const addToNote = (key: string) => {
    close();
    properties.show(key);
    afterPanel(() => {
      const property = find(key);
      if (!property || isFactKind(property.kind)) element(`[data-nb-property="${CSS.escape(key)}"]`)?.focus();
      else if (property.kind === "checkbox") element(valueSelector(key))?.focus();
      else change(key);
    });
  };
  const Add = () => {
    const rest = createMemo(() => {
      const here = new Set(properties.shown().map(({ key }) => key));
      return properties.all().filter(({ key }) => !here.has(key));
    });
    const [fresh, setFresh] = createSignal(rest().length === 0);
    const [name, setName] = createSignal("");
    const [error, setError] = createSignal<string>();
    let left = false;
    onCleanup(() => {
      left = true;
    });
    const creating = mutation.create<NoteProperty, { name: string; kind: ValueKind }>({
      mutation: async (json, { abortSignal }) => {
        const response = await apiClient[":id"].properties
          .$post({ param: { id: props.head.notebookId }, json }, { init: { signal: abortSignal } })
          .catch(() => {
            throw new Error(`${t().createFailed} ${t().tryAgain}`);
          });
        if (!response.ok) throw new Error(await readErrorMessage(response, t().createFailed));
        return response.json();
      },
      onSuccess: (created) => {
        properties.define((all) => [...all.filter(({ key }) => key !== created.key), created]);
        addToNote(created.key);
      },
      // A press beside the panel can close it before the answer comes.
      onError: (error) => (left ? failed(t().createFailed, error) : setError(error.message)),
    });
    const create = (kind: ValueKind) => {
      const given = name().trim() || freeName(kindNames()[kind]);
      const wrong = nameError(given);
      if (wrong) setError(wrong);
      else void creating.mutate({ name: given, kind });
    };
    return (
      <div class="nb-prop-panel">
        <Show
          when={fresh()}
          fallback={
            <div>
              <div class="nb-prop-choices">
                <For each={rest()}>
                  {(property) => (
                    <Choice icon={KIND_ICONS[property.kind]} onClick={() => addToNote(property.key)}>
                      {property.name}
                    </Choice>
                  )}
                </For>
              </div>
              <Choice icon="plus" onClick={() => setFresh(true)}>
                {t().newProperty}
              </Choice>
            </div>
          }
        >
          <Field label={t().name} error={error()}>
            <Input
              value={name()}
              ref={(input) => queueMicrotask(() => input.focus())}
              onInput={(next) => {
                setName(next);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isComposingKey(event)) return;
                event.preventDefault();
                create("text");
              }}
            />
          </Field>
          <Kinds busy={creating.loading()} onPick={create} />
          <p>{t().everyNote}</p>
        </Show>
      </div>
    );
  };
  /** A property without a name is called after its kind. */
  const freeName = (kind: string): string => {
    for (let count = 1; ; count++) {
      const name = count === 1 ? kind : `${kind} ${count}`;
      if (!properties.all().some((other) => samePropertyName(other.name, name))) return name;
    }
  };

  const leave = (to: PropertiesLeftEventDetail["to"]) =>
    !window.dispatchEvent(new CustomEvent<PropertiesLeftEventDetail>(PROPERTIES_LEFT_EVENT, { detail: { to }, cancelable: true }));
  /** The undo and redo keys of the text; the editor takes no key that is pressed in a row. */
  const historyKey = (event: KeyboardEvent): HeadHistoryEventDetail["direction"] | undefined => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
    const key = event.key.toLowerCase();
    return key === "z" ? (event.shiftKey ? "redo" : "undo") : key === "y" ? "redo" : undefined;
  };
  /** The arrow keys walk through the rows and out of them; a letter starts a new value. */
  const onKeyDown = (event: KeyboardEvent) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLElement>(".nb-props > .nb-prop-add, .nb-prop[data-kind] > button") : null;
    const surface = props.surface();
    if (!button || !surface || isComposingKey(event)) return;
    const direction = historyKey(event);
    if (direction) {
      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent<HeadHistoryEventDetail>(HEAD_HISTORY_EVENT, { detail: { direction } }));
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const column = button.hasAttribute("data-nb-property") ? "data-nb-property" : "data-nb-value";
    const key = button.getAttribute("data-nb-value");
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const rows = [...surface.querySelectorAll<HTMLElement>(`.nb-props :is([${column}], [data-nb-add-property])`)];
      const next = rows[rows.indexOf(button) + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) next.focus();
      else if (!leave(event.key === "ArrowDown" ? "text" : "title")) return;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const other = button.parentElement?.querySelector<HTMLElement>(event.key === "ArrowLeft" ? "[data-nb-property]" : "[data-nb-value]");
      if (!other || button.classList.contains("nb-prop-add")) return;
      other.focus();
    } else if (key && (event.key === "Enter" || event.key === "F2")) {
      const property = find(key);
      // A date opens its panel, and a box is checked, as their buttons do by themselves.
      if (!property || (panelOf(property.kind) && event.key === "Enter") || (property.kind === "checkbox" && event.key === "Enter")) return;
      change(key);
    } else if (key && event.key.length === 1 && event.key !== " ") {
      const property = find(key);
      if (!property || panelOf(property.kind) || property.kind === "checkbox") return;
      // The field takes the focus with its value selected, so this very key replaces it.
      write(property);
      return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  onMount(() => {
    const surface = props.surface();
    if (!surface) return;
    const onClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>(".nb-head button") : null;
      if (!button) return;
      const key = button.getAttribute("data-nb-value");
      const property = key ? find(key) : undefined;
      const panel: Panel | undefined = button.hasAttribute("data-nb-property")
        ? { kind: "settings", key: button.getAttribute("data-nb-property")! }
        : button.hasAttribute("data-nb-add-property")
          ? { kind: "add" }
          : property && panelOf(property.kind)
            ? { kind: panelOf(property.kind)!, key: property.key }
            : undefined;
      // Known before the press reaches the button, so its own popover answers this very press.
      if (panel) {
        if (shown()?.element !== button) setShown({ panel, element: button });
      } else if (key) change(key);
    };
    const onAdd = (event: Event) => {
      const from =
        (event as CustomEvent<PropertyAddEventDetail>).detail.from ??
        element("[data-nb-add-property]") ??
        element(".nb-title-meta .nb-part");
      if (!from) return;
      event.preventDefault();
      setShown({ panel: { kind: "add" }, element: from });
      queueMicrotask(() => setOpen(true));
    };
    surface.addEventListener("click", onClick, true);
    surface.addEventListener("keydown", onKeyDown, true);
    window.addEventListener(PROPERTY_ADD_EVENT, onAdd);
    onCleanup(() => {
      surface.removeEventListener("click", onClick, true);
      surface.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(PROPERTY_ADD_EVENT, onAdd);
    });
    // The markup is drawn anew around an open panel or field, such as when the editor takes over: the new one takes it.
    const redrawn = new MutationObserver(() => {
      if (writing && !writing.field.isConnected) {
        const row = element(valueSelector(writing.key))?.parentElement;
        if (row) place(writing.field, row);
        else endWriting(true);
      }
      const now = shown();
      if (!now || now.element.isConnected) return;
      const next = element(selectorOf(now.panel));
      if (next) setShown({ panel: now.panel, element: next });
      else if (open()) close(false);
    });
    redrawn.observe(surface, { childList: true, subtree: true });
    onCleanup(() => redrawn.disconnect());
  });
  // Another note is open now: what was typed belongs to the one before.
  createEffect(
    on(
      props.head.noteId,
      () => {
        writing?.field.remove();
        writing = undefined;
        setDirty(false);
        close(false);
      },
      { defer: true },
    ),
  );

  /** The property a panel is about, as it is now; the last one while the panel closes. */
  const subject = createMemo<HeadProperty | undefined>((last) => {
    const panel = shown()?.panel;
    return panel && panel.kind !== "add" ? (find(panel.key) ?? (last?.key === panel.key ? last : undefined)) : undefined;
  });
  const label = () => {
    const panel = shown()?.panel;
    return panel?.kind === "settings"
      ? t().settings({ name: subject()?.name ?? "" })
      : panel?.kind === "date" || panel?.kind === "members"
        ? subject()?.name
        : t().addProperty;
  };
  return (
    <Show when={shown()}>
      {(now) => (
        <Popover
          trigger={now().element}
          label={label()}
          width={WIDTHS[now().panel.kind]}
          open={open()}
          onOpenChange={(next) => (next ? setOpen(true) : close())}
          content={
            <Canvas label={label() ?? ""}>
              <Switch>
                <Match when={now().panel.kind === "add"}>
                  <Add />
                </Match>
                <Match when={now().panel.kind === "settings" && subject()?.key}>
                  <Settings property={subject()!} />
                </Match>
                <Match when={now().panel.kind === "date" && subject()?.key}>
                  <DateValue property={subject()!} />
                </Match>
                <Match when={now().panel.kind === "members" && subject()?.key}>
                  <Members property={subject()!} />
                </Match>
              </Switch>
            </Canvas>
          }
        />
      )}
    </Show>
  );
}
