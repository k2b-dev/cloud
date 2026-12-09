import { createMemo, createSignal, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import { isServer } from "solid-js/web";
import { Button } from "./button";
import { Notice } from "./components";
import { Icon } from "./icon";
import { useSuggestionMessages } from "./suggestion-messages";
import { type SuggestionField, type SuggestionPart, SuggestionSlot } from "./suggestion-slot";

type Entry = {
  id: () => string | undefined;
  view: SuggestionPart["view"];
  low: () => boolean;
  eligible: () => boolean;
  name: () => string | undefined;
};

type Group = { source: () => string | undefined; register: (entry: Entry) => () => void };

/** A field's suggestion: its state, the status beside its name, what assistive technology hears, and its "Übernehmen". */
const createSuggestion = (field: SuggestionField, group: Group): SuggestionPart => {
  const t = useSuggestionMessages();
  const [said, setSaid] = createSignal("");
  const ready = () => {
    const current = field.suggestion();
    return current?.state === "ready" ? current : undefined;
  };
  // A value the person entered stays: their field shows the suggestion only beside its name.
  const view = createMemo((): ReturnType<SuggestionPart["view"]> => {
    const current = field.suggestion();
    if (!current) return "none";
    if (current.state !== "ready") return current.state;
    if (current.accepted) return "accepted";
    return field.filled() ? "differs" : "open";
  });
  const low = () => ready()?.confidence === "low";
  const retry = () => {
    const current = field.suggestion();
    return current?.state === "error" ? current.onRetry : undefined;
  };
  const source = () => field.suggestion()?.source ?? group.source();
  const offered = () => view() === "open" || view() === "differs";
  const description = () => {
    const unsure = low() ? ` ${t().describeUnsure({ reason: ready()?.reason })}` : "";
    switch (view()) {
      case "loading":
        return t().describeLoading({ source: source() });
      case "error":
        return t().describeFailed;
      case "open":
        return `${t().describeOpen({ source: source(), value: ready()?.value })}${unsure}`;
      case "differs":
        return `${t().describeOffered({ source: source(), value: ready()?.value ?? "" })}${unsure}`;
      case "accepted":
        return t().describeAccepted({ source: source() });
      default:
        return "";
    }
  };
  const accept = () => {
    const current = ready();
    if (!current || field.locked()) return;
    // the owner's callback may replace the suggestion, so what was accepted is read first
    const words = t().announceAccepted({ label: field.name(), value: current.value });
    field.accept?.(current.id);
    setSaid(words);
    // "Übernehmen" goes with the open suggestion, so the focus goes on in the control
    if (!isServer) document.getElementById(field.control)?.focus();
  };
  onCleanup(
    group.register({
      id: () => field.suggestion()?.id,
      view,
      low,
      // "Alle übernehmen" never writes over a value of the person's, an unsure value, a locked or a wrong field
      eligible: () => view() === "open" && !low() && !field.locked() && !field.invalid(),
      name: field.name,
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
          <Show when={!field.locked() && retry()}>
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
            title={view() === "differs" ? ready()?.value : low() ? ready()?.reason : undefined}
          >
            <Icon name={low() ? "alert-triangle" : "sparkles"} />
            <span>
              {low() ? t().unsure : view() === "differs" ? t().offered({ source: source(), value: ready()?.value ?? "" }) : t().suggestion}
            </span>
          </span>
          <Show when={!field.locked()}>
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
  /** The line above the fields, such as "Gustav hat 8 Felder gelesen"; "Vorschläge von {source}" when not set. */
  title?: string;
  /** Who proposes the values, such as "KI"; fields without their own `source` use it. */
  source?: string;
  /**
   * Called once with every open, certain suggestion of a field that is empty, unlocked and without an error: apply
   * them as one change of the form. The group offers "Alle übernehmen" from two suggestions on.
   */
  onAcceptAll: (ids: string[]) => void;
  /** Shown while a field's suggestion failed. */
  onRetryAll?: () => void;
  /** `Field`s with a `suggestion`, in `Section`s or `Field.Row`s. */
  children: JSX.Element;
};

/**
 * Fields whose values software proposes, under one AI notice: what was read, how many are taken over, open and unsure,
 * and "Alle übernehmen" for the certain ones. A field shows its `suggestion` only inside a group, so forms without one
 * load none of this.
 */
export const SuggestionGroup = (props: SuggestionGroupProps) => {
  const t = useSuggestionMessages();
  const [entries, setEntries] = createSignal<readonly Entry[]>([]);
  const [said, setSaid] = createSignal("");
  const group: Group = {
    source: () => props.source,
    register: (entry) => {
      setEntries((list) => [...list, entry]);
      return () => setEntries((list) => list.filter((item) => item !== entry));
    },
  };
  // the fields register while they are made, so they are made before the line that counts them; server and browser agree
  const fields = <SuggestionSlot.Provider value={(field) => createSuggestion(field, group)}>{props.children}</SuggestionSlot.Provider>;
  const tally = createMemo(() => {
    let accepted = 0;
    let open = 0;
    let unsure = 0;
    let failed = false;
    for (const entry of entries()) {
      const view = entry.view();
      if (view === "accepted") accepted++;
      else if (view === "open") entry.low() ? unsure++ : open++;
      else if (view === "error") failed = true;
    }
    return { accepted, open, unsure, failed };
  });
  const eligible = () => entries().filter((entry) => entry.eligible());
  const counts = () =>
    [
      tally().accepted ? t().countAccepted({ count: tally().accepted }) : "",
      tally().open ? t().countOpen({ count: tally().open }) : "",
      tally().unsure ? t().countUnsure({ count: tally().unsure }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const acceptAll = () => {
    const ids = eligible()
      .map((entry) => entry.id())
      .filter((id): id is string => Boolean(id));
    if (!ids.length) return;
    const unsure = entries()
      .filter((entry) => entry.view() === "open" && entry.low())
      .map((entry) => entry.name() ?? "")
      .filter(Boolean);
    props.onAcceptAll(ids);
    setSaid(t().announceAcceptedAll({ count: ids.length, unsure }));
  };
  const retry = () =>
    tally().failed && props.onRetryAll ? ([{ label: t().retryAll, icon: "refresh", onClick: props.onRetryAll }] as const) : undefined;
  // no frame of its own: the notice and the fields stand in the column as any band and section do
  return (
    <>
      {/* "Alle übernehmen" always stands, so the line never moves: without an open, certain suggestion it is dimmed
          and keeps the focus with its reason */}
      <Notice
        tone="ai"
        title={props.title ?? t().groupTitle({ source: props.source })}
        meta={counts() || undefined}
        actions={retry()}
        primary={{
          label: t().acceptAll({ count: eligible().length }),
          icon: "checks",
          onClick: acceptAll,
          disabled: eligible().length === 0,
          reason: eligible().length === 0 ? t().nothingOpen : undefined,
        }}
      >
        {""}
      </Notice>
      <span class="k2-hidden-text" aria-live="polite">
        {said()}
      </span>
      {fields}
    </>
  );
};
