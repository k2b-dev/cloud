import { batch, createEffect, createMemo, createSignal, type JSX, Match, on, onCleanup, Show, Switch } from "solid-js";
import { isServer } from "solid-js/web";
import { Button } from "./button";
import { Notice } from "./components";
import { Icon } from "./icon";
import { useSuggestionMessages } from "./suggestion-messages";
import { type SuggestionField, type SuggestionPart, SuggestionSlot, suggestedWords } from "./suggestion-slot";

type Entry = {
  id: () => string | undefined;
  view: SuggestionPart["view"];
  low: () => boolean;
  eligible: () => boolean;
  name: () => string | undefined;
  /** Writes the suggestion into the control; false when it was written already and the control has not changed since. */
  take: () => boolean;
  focus: () => void;
};

type Group = { source: () => string | undefined; register: (entry: Entry) => () => void };

/** A field's suggestion: its state, the status beside its name, what assistive technology hears, and its "Übernehmen". */
const createSuggestion = (field: SuggestionField, group: Group): SuggestionPart => {
  const t = useSuggestionMessages();
  const { held } = field;
  const [said, setSaid] = createSignal("");
  const ready = () => {
    const current = field.suggestion();
    return current?.state === "ready" ? current : undefined;
  };
  // The control's value decides: the suggestion's value is "von KI" while it stands there, a value of the person's
  // stays with the suggestion beside it, and an emptied control offers it again.
  const view = createMemo((): ReturnType<SuggestionPart["view"]> => {
    const current = field.suggestion();
    if (!current) return "none";
    if (current.state !== "ready") return current.state;
    if (!held.filled()) return "open";
    if (held.value() === current.value) return current.accepted ? "accepted" : "matches";
    return "differs";
  });
  const low = () => ready()?.confidence === "low";
  const words = () => {
    const current = ready();
    return current ? suggestedWords(current, held) : "";
  };
  const retry = () => {
    const current = field.suggestion();
    return current?.state === "error" ? current.onRetry : undefined;
  };
  const source = () => field.suggestion()?.source ?? group.source();
  const offered = () => view() === "open" || view() === "differs";
  // without a way to change the control's value there is nothing to take over
  const writable = () => held.write !== undefined && !held.locked();
  const description = () => {
    const unsure = low() ? ` ${t().describeUnsure({ reason: ready()?.reason })}` : "";
    switch (view()) {
      case "loading":
        return t().describeLoading({ source: source() });
      case "error":
        return t().describeFailed;
      case "open":
        return `${t().describeOpen({ source: source(), value: words() })}${unsure}`;
      case "differs":
        return `${t().describeOffered({ source: source(), value: words() })}${unsure}`;
      case "accepted":
        return t().describeAccepted({ source: source() });
      default:
        return "";
    }
  };
  // A second press before the owner answered (a quick double click) writes nothing again: the suggestion counts as
  // taken until the control's value or the suggestion changes.
  let took: string | undefined;
  // compared by value: the owner hands a new suggestion object with the same id when it marks one accepted
  const changed = createMemo(() => [held.value(), field.suggestion()?.id].join("\u0000"));
  createEffect(
    on(
      changed,
      () => {
        took = undefined;
      },
      { defer: true },
    ),
  );
  const take = (report: boolean) => {
    const current = ready();
    const write = held.write;
    if (!current || !write || held.locked() || !offered() || took === current.id) return false;
    took = current.id;
    // the owner may replace the suggestion when told, so what is taken over is read first
    const { id, value } = current;
    batch(() => {
      if (report) field.report(id);
      write(value);
    });
    return true;
  };
  const accept = () => {
    const current = ready();
    if (!current) return;
    const words = t().announceAccepted({ label: field.name(), value: suggestedWords(current, held) });
    if (!take(true)) return;
    setSaid(words);
    // "Übernehmen" goes with the open suggestion, so the focus goes on in the control
    if (!isServer) field.focus();
  };
  onCleanup(
    group.register({
      id: () => field.suggestion()?.id,
      view,
      low,
      // "Alle übernehmen" never writes over a value of the person's, an unsure value, a locked or a wrong field
      eligible: () => view() === "open" && !low() && writable() && !field.invalid(),
      name: field.name,
      take: () => take(false),
      focus: field.focus,
    }),
  );
  const status = (
    <span class="k2-field-suggest" data-view={view()} data-low={low() ? "" : undefined}>
      <span class="k2-hidden-text" id={field.note}>
        {description()}
      </span>
      <span class="k2-hidden-text" aria-live="polite">
        {said()}
      </span>
      <Switch>
        <Match when={view() === "loading"}>
          <span class="k2-field-suggest-words" aria-hidden="true">
            <Icon name="sparkles" />
            <span>{t().loading({ source: source() })}</span>
          </span>
        </Match>
        <Match when={view() === "error"}>
          <span class="k2-field-suggest-words" aria-hidden="true">
            <Icon name="sparkles-off" />
            <span>{t().failed}</span>
          </span>
          <Show when={!held.locked() && retry()}>
            {(again) => (
              <Button variant="text" icon="refresh" about={field.label} onClick={() => again()()}>
                {t().retry}
              </Button>
            )}
          </Show>
        </Match>
        <Match when={view() === "accepted"}>
          <span class="k2-field-suggest-words" aria-hidden="true">
            <Icon name="sparkles" />
            <span>{t().acceptedFrom({ source: source() })}</span>
          </span>
        </Match>
        <Match when={offered()}>
          {/* an unsure value says why under the pointer; the control's description says it too */}
          <span
            class="k2-field-suggest-words"
            aria-hidden="true"
            title={view() === "differs" ? words() : low() ? ready()?.reason : undefined}
          >
            <Icon name={low() ? "alert-triangle" : "sparkles"} />
            <span>{low() ? t().unsure : view() === "differs" ? t().offered({ source: source(), value: words() }) : t().suggestion}</span>
          </span>
          <Show when={writable()}>
            <Button variant="text" icon="check" about={field.label} onClick={accept}>
              {t().accept}
            </Button>
          </Show>
        </Match>
      </Switch>
    </span>
  );
  return { view, low, status };
};

export type SuggestionGroupProps = {
  /** The line above the fields, such as "KI hat 8 Felder aus Beleg 4471.pdf gelesen"; "Vorschläge von {source}" when not set. */
  title?: string;
  /** Who proposes the values, such as "KI"; fields without their own `source` use it. */
  source?: string;
  /**
   * Told once which suggestions "Alle übernehmen" took over, after it wrote each into its control as a person's change
   * goes: mark them `accepted`. It takes every open, certain suggestion of an empty, unlocked field without an error.
   */
  onAcceptAll?: (ids: string[]) => void;
  /** Shown while a field's suggestion failed. */
  onRetryAll?: () => void;
  /** `Field`s with a `suggestion`, in `Section`s or `Field.Row`s. */
  children: JSX.Element;
};

/**
 * Fields whose values software proposes, under one AI notice: what was read, and "Alle übernehmen (n)" for the certain
 * ones. Each field says its own state, so the notice counts nothing. A field shows its `suggestion` only inside a
 * group, so forms without one load none of this.
 */
export const SuggestionGroup = (props: SuggestionGroupProps) => {
  const t = useSuggestionMessages();
  const [entries, setEntries] = createSignal<readonly Entry[]>([]);
  const [said, setSaid] = createSignal("");
  let live: HTMLSpanElement | undefined;
  let taken: readonly Entry[] = [];
  const group: Group = {
    source: () => props.source,
    register: (entry) => {
      setEntries((list) => [...list, entry]);
      return () => setEntries((list) => list.filter((item) => item !== entry));
    },
  };
  // the fields register while they are made, so they are made before the notice that reads them; server and browser agree
  const fields = <SuggestionSlot.Provider value={(field) => createSuggestion(field, group)}>{props.children}</SuggestionSlot.Provider>;
  const eligible = createMemo(() => entries().filter((entry) => entry.eligible()));
  const failed = () => entries().some((entry) => entry.view() === "error");
  const acceptAll = () => {
    const chosen = eligible();
    const unsure = entries()
      .filter((entry) => entry.view() === "open" && entry.low())
      .map((entry) => entry.name() ?? "")
      .filter(Boolean);
    const ids: string[] = [];
    const wrote: Entry[] = [];
    // one change of the form: each value written once, then the owner told
    batch(() => {
      for (const entry of chosen) {
        const id = entry.id();
        if (id && entry.take()) {
          ids.push(id);
          wrote.push(entry);
        }
      }
      if (ids.length) props.onAcceptAll?.(ids);
    });
    if (!ids.length) return;
    taken = wrote;
    setSaid(t().announceAcceptedAll({ count: ids.length, unsure }));
  };
  // With nothing certain open "Alle übernehmen" hides and keeps its place, so nothing moves (on the phone it has a line
  // of its own). The focus it had goes on to the first value still open, or else to the first it took over.
  createEffect(
    on(
      () => eligible().length === 0,
      (none) => {
        const notice = live?.previousElementSibling;
        if (!none || !notice?.querySelector(".k2-notice-end")?.contains(document.activeElement)) return;
        const next = entries().find((entry) => entry.view() === "open") ?? taken.find((entry) => entries().includes(entry));
        next?.focus();
      },
      { defer: true },
    ),
  );
  const retry = () =>
    failed() && props.onRetryAll ? ([{ label: t().retryAll, icon: "refresh", onClick: props.onRetryAll }] as const) : undefined;
  // no frame of its own: the notice and the fields stand in the column as any band and section do
  return (
    <>
      <Notice
        tone="ai"
        title={props.title ?? t().groupTitle({ source: props.source })}
        actions={retry()}
        primary={{
          label: t().acceptAll({ count: eligible().length }),
          icon: "checks",
          onClick: acceptAll,
          disabled: eligible().length === 0,
        }}
      >
        {""}
      </Notice>
      <span ref={live} class="k2-hidden-text" aria-live="polite" data-none={eligible().length === 0 ? "" : undefined}>
        {said()}
      </span>
      {fields}
    </>
  );
};
