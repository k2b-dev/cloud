import { isComposingKey } from "@k2b/stdlib/browser";
import { AnchoredPopover, Button, ChoiceSliderIndicator, IconButton, NoticeCard, RichSelect, TextInput, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, Match, on, Show, Switch, untrack } from "solid-js";
import {
  AI_MODEL_CLASSES,
  type AiModelClass,
  type AiModelRequest,
  type AiModelUnavailableReason,
  type AiPeopleModels,
  aiModelClassFallbackChain,
} from "../shared/ai-models";
import { AiModelCard, AiModelCardError, type AiModelCardStop, aiModelClassLabel, aiModelClassSubtitle } from "./model-card";
import { aiModelChooserMessages } from "./model-chooser-messages";
import { AiModelIcon } from "./model-icon";

type Option = AiPeopleModels["options"][number];
export type AiModelChooserState = { status: "ready"; models: AiPeopleModels } | { status: "loading" } | { status: "error" };

/** "Budget aufgebraucht · wieder Mo., 00:00": the reason that replaces a subtitle. */
export const aiModelUnavailableText = (locale: string, reason: AiModelUnavailableReason): string => {
  const t = aiModelChooserMessages.resolve([locale]).t;
  if (reason.code === "budget_exhausted")
    return t.budget({
      time: new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(reason.resetsAt)),
    });
  if (reason.code === "key_rejected") return t.keyRejected;
  if (reason.code === "access_revoked") return t.revoked;
  return t.unavailable;
};

const optionName = (option: Option) => (option.variantLabel ? `${option.label} · ${option.variantLabel}` : option.label);

/**
 * What a request shows: the class that answers, the option behind it, the class it fell back from, and why it cannot
 * answer. A model the person may no longer use is not among the options; only its class carries the reason.
 */
export const resolveAiModelChoice = (
  models: AiPeopleModels,
  request: AiModelRequest | null,
): {
  option: Option | undefined;
  class: AiModelClass | null;
  requested: AiModelClass | null;
  fellBack: boolean;
  unavailable?: AiModelUnavailableReason;
} => {
  const chosen = request ?? models.effectiveDefault;
  if ("id" in chosen) {
    const option = models.options.find((entry) => entry.id === chosen.id);
    const modelClass = AI_MODEL_CLASSES.find(
      (entry) => option?.classes.includes(entry) && models.classes.some((stop) => stop.class === entry),
    );
    return { option, class: modelClass ?? null, requested: modelClass ?? null, fellBack: false, unavailable: option?.unavailable };
  }
  for (const modelClass of [chosen.class, ...aiModelClassFallbackChain(chosen.class)]) {
    const stop = models.classes.find((entry) => entry.class === modelClass);
    if (stop) {
      const option = models.options.find((entry) => entry.id === stop.variantId);
      return {
        option,
        class: modelClass,
        requested: chosen.class,
        fellBack: modelClass !== chosen.class,
        unavailable: stop.unavailable ?? option?.unavailable,
      };
    }
  }
  return { option: undefined, class: null, requested: chosen.class, fellBack: false };
};

/** A person's pick of one model: its class whenever it holds one, so the choice follows the administration. */
export const aiModelRequestFor = (models: AiPeopleModels, optionId: string): AiModelRequest => {
  const option = models.options.find((entry) => entry.id === optionId);
  const modelClass = AI_MODEL_CLASSES.find(
    (entry) => option?.classes.includes(entry) && models.classes.some((stop) => stop.class === entry),
  );
  return modelClass ? { class: modelClass } : { id: optionId };
};

/**
 * The model in a composer: a chip of fixed width with the model's icon and the class (or the model's short name), and
 * a card with the slider over the assigned classes. The model's name in the card opens the list of every model in the
 * same panel. A person's choice is a class whenever the model belongs to one, so it follows the administration.
 */
export function AiModelChooser(props: {
  state: AiModelChooserState;
  value: AiModelRequest | null;
  onChange: (request: AiModelRequest) => void;
  /** An answer runs: the model stays as it is. */
  locked?: boolean;
  lockedReason?: string;
  /** Loads the models again after an error; without it, "Try again" reloads the page. */
  onRetry?: () => void;
}): JSX.Element {
  const locale = useLocale();
  const t = () => aiModelChooserMessages.resolve([locale()]).t;
  const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
  const [step, setStep] = createSignal<"card" | "list">("card");
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  let chip: HTMLButtonElement | undefined;
  const sliderId = `ai-model-slider-${Math.random().toString(36).slice(2, 8)}`;

  const models = () => (props.state.status === "ready" ? props.state.models : null);
  const choice = createMemo(() => (models() ? resolveAiModelChoice(models()!, props.value) : null));
  const current = () => choice()?.option;
  const issue = () => (choice()?.unavailable ? aiModelUnavailableText(locale(), choice()!.unavailable!) : undefined);
  const stops = (): AiModelCardStop[] =>
    (models()?.classes ?? []).flatMap((stop) => {
      const option = models()!.options.find((entry) => entry.id === stop.variantId);
      if (!option) return [];
      const unavailable = stop.unavailable ?? option.unavailable;
      return [
        {
          class: stop.class,
          name: option.label,
          icon: option.icon,
          unavailable: unavailable ? aiModelUnavailableText(locale(), unavailable) : undefined,
        },
      ];
    });
  const single = () => props.state.status === "ready" && props.state.models.options.length <= 1;
  /** Classes first in their order, then every other model alphabetically; each option once. */
  const ordered = createMemo(() => {
    const all = models()?.options ?? [];
    const rank = (option: Option) => {
      const index = AI_MODEL_CLASSES.findIndex((modelClass) => option.classes.includes(modelClass));
      return index < 0 ? AI_MODEL_CLASSES.length : index;
    };
    return [...all].sort((left, right) => rank(left) - rank(right) || optionName(left).localeCompare(optionName(right), locale()));
  });
  const visible = createMemo(() => {
    const words = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return ordered();
    return ordered().filter((option) => {
      const hay = [optionName(option), option.description, ...option.classes.map((modelClass) => aiModelClassLabel(locale(), modelClass))]
        .join(" ")
        .toLowerCase();
      return words.every((word) => hay.includes(word));
    });
  });
  const subtitle = (option: Option) => {
    if (option.unavailable) return aiModelUnavailableText(locale(), option.unavailable);
    const modelClass = AI_MODEL_CLASSES.find((entry) => option.classes.includes(entry));
    return modelClass ? aiModelClassSubtitle(locale(), modelClass) : option.description;
  };

  const close = () => {
    setAnchor(null);
    setStep("card");
    setQuery("");
  };
  // A run that starts while the card is open closes it: the model stays as it is until the answer is done.
  createEffect(() => {
    if (props.locked) untrack(close);
  });
  // After "Try again" the retry button waits or goes away; the focus moves on to the slider, back to the retry button
  // when the load failed again, or to the card's first control.
  const status = createMemo(() => props.state.status);
  createEffect(
    on(
      status,
      (next) => {
        if (next === "loading" || !untrack(anchor)) return;
        queueMicrotask(() => {
          const card = document.getElementById(cardId);
          const target =
            document.getElementById(sliderId) ??
            document.getElementById(retryId) ??
            card?.querySelector<HTMLElement>("button:not(:disabled), [tabindex]:not([tabindex='-1'])") ??
            card;
          target?.focus();
        });
      },
      { defer: true },
    ),
  );
  const change = (request: AiModelRequest) => {
    if (!props.locked) props.onChange(request);
  };
  const choose = (option: Option) => {
    const current = models();
    if (option.unavailable || !current) return;
    change(aiModelRequestFor(current, option.id));
    setStep("card");
    setQuery("");
    queueMicrotask(() => document.getElementById(sliderId)?.focus());
  };
  const listId = `${sliderId}-list`;
  const retryId = `${sliderId}-retry`;
  const cardId = `${sliderId}-card`;
  /** On a phone the card is a bottom sheet: 44 px buttons and the large slider. */
  const cardSize = () => (typeof matchMedia === "function" && matchMedia("(max-width: 63.999rem)").matches ? "lg" : "md");
  /** Without a host that reloads the models, a new page load reads them again; the page owns them. */
  const retry = () => (props.onRetry ? props.onRetry() : location.reload());
  const searchId = `${sliderId}-search`;
  const focusList = () => (document.getElementById(searchId) ?? document.getElementById(listId))?.focus();
  const moveTo = (index: number) => {
    setActive(index);
    document.getElementById(`${sliderId}-o${index}`)?.scrollIntoView({ block: "nearest" });
  };
  const openList = () => {
    const index = ordered().findIndex((option) => option.id === current()?.id);
    setStep("list");
    moveTo(Math.max(0, index));
    // The name button that opened the list is gone; the search, or the list itself, takes the focus.
    queueMicrotask(focusList);
  };
  const onListKey = (event: KeyboardEvent) => {
    const list = visible();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setStep("card");
      queueMicrotask(() => document.getElementById(sliderId)?.focus());
      return;
    }
    // The back button keeps its own keys.
    if (event.target instanceof HTMLButtonElement) return;
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };
    if (event.key in moves) {
      event.preventDefault();
      moveTo(Math.max(0, Math.min(list.length - 1, active() + moves[event.key]!)));
    } else if ((event.key === "Home" || event.key === "End") && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      moveTo(event.key === "Home" ? 0 : list.length - 1);
    } else if (event.key === "Enter" && !isComposingKey(event)) {
      const option = list[active()];
      if (option) {
        event.preventDefault();
        choose(option);
      }
    }
  };

  const label = () => {
    if (!single() && choice()?.class) return aiModelClassLabel(locale(), choice()!.class!);
    return current()?.label ?? t().chipNone;
  };
  /** The stop the trigger's level indicator stands on, as in the card's slider; `null` shows the model's icon. */
  const level = (): number | null => {
    if (single() || props.state.status !== "ready") return null;
    const modelClass = cardClass();
    const index = modelClass ? stops().findIndex((stop) => stop.class === modelClass) : -1;
    return index < 0 || stops().length < 2 ? null : index;
  };
  const ariaLabel = () =>
    props.state.status === "error"
      ? t().chipNotLoaded
      : [
          t().model,
          choice()?.class ? aiModelClassLabel(locale(), choice()!.class!) : "",
          current() ? optionName(current()!) : "",
          issue() ?? "",
        ]
          .filter(Boolean)
          .join(", ");
  /**
   * A class whose model is gone still opens the card, so the person can pick another; so does a failed load, whose
   * card offers to try again.
   */
  const disabled = () =>
    props.state.status === "loading" || (props.state.status === "ready" && !current() && !choice()?.class) || props.locked;
  /**
   * No model is open to the person at all. The chip is not a control then but the reason the composer is locked, so it
   * stays legible: `aria-disabled` keeps it out of the faded disabled controls and still tells screen readers.
   */
  const noModel = () => props.state.status === "ready" && props.state.models.options.length === 0;
  /** The stop the card shows: the class that answers, or none for a model outside the classes ("Own choice"). */
  const cardClass = (): AiModelClass | null => {
    const modelClass = choice()?.class ?? null;
    return modelClass && stops().some((stop) => stop.class === modelClass) ? modelClass : null;
  };
  const note = () => {
    const resolved = choice();
    if (!resolved?.fellBack || !resolved.requested || !resolved.class) return undefined;
    return t().classMissing({
      chosen: aiModelClassLabel(locale(), resolved.requested),
      answers: aiModelClassLabel(locale(), resolved.class),
    });
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        class="ai-model-chip group inline-flex h-8 w-[148px] flex-none items-center border-0 bg-transparent p-0 outline-none"
        aria-haspopup={single() || noModel() ? undefined : "dialog"}
        aria-expanded={single() || noModel() ? undefined : anchor() !== null}
        aria-disabled={noModel() ? "true" : undefined}
        aria-label={ariaLabel() || t().chooseModel}
        aria-busy={props.state.status === "loading" ? "true" : undefined}
        title={props.locked ? props.lockedReason : current() ? optionName(current()!) : undefined}
        disabled={(disabled() || single()) && !noModel()}
        data-tone={issue() || props.state.status === "error" ? "warning" : undefined}
        data-level={level() === null ? undefined : String(level())}
        onClick={(event) => {
          if (!noModel()) setAnchor(anchor() ? null : event.currentTarget);
        }}
      >
        {/* Flush left at a fixed width: the level indicator always starts at the same x, whatever the label says. */}
        <span
          class="relative inline-flex h-8 w-full min-w-0 items-center gap-[7px] rounded-[9px] px-1.5 text-[13px] text-(--k2b-text-secondary) group-hover:bg-(--k2b-surface-muted) group-hover:text-(--k2b-text) group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-(--k2b-focus-ring) group-aria-expanded:bg-(--k2b-surface-muted) group-disabled:opacity-55 group-disabled:group-hover:bg-transparent"
          classList={{ "opacity-100!": (single() && Boolean(current())) || noModel() }}
        >
          <Switch
            fallback={
              <>
                <Show
                  when={level() !== null}
                  fallback={
                    <span class="relative inline-grid flex-none" data-ai-model-chip-lead="icon">
                      <Show when={current()} fallback={<i class="ti ti-sparkles text-sm" aria-hidden="true" />}>
                        {(option) => <AiModelIcon icon={option().icon} size="xs" />}
                      </Show>
                      <Show when={issue()}>
                        <span class="absolute -top-[3px] -right-[3px] size-[9px] rounded-full bg-(--k2b-warning-text) shadow-[0_0_0_2px_var(--k2b-surface)]" />
                      </Show>
                    </span>
                  }
                >
                  <ChoiceSliderIndicator class="ai-model-chip__level" count={stops().length} index={level()} />
                  <Show when={issue()}>
                    <span class="absolute top-1 left-3 size-[9px] rounded-full bg-(--k2b-warning-text) shadow-[0_0_0_2px_var(--k2b-surface)]" />
                  </Show>
                </Show>
                <span class="min-w-0 truncate" classList={{ "text-(--k2b-warning-text)": Boolean(issue()) }}>
                  {label()}
                </span>
                <Show when={!single()}>
                  <i class="ti ti-chevron-down text-xs" aria-hidden="true" />
                </Show>
              </>
            }
          >
            <Match when={props.state.status === "loading"}>
              <span class="h-3 w-6 flex-none animate-pulse rounded-[5px] bg-(--k2b-surface-muted)" />
              <span class="h-3 w-16 flex-none animate-pulse rounded-[5px] bg-(--k2b-surface-muted)" />
              <span class="flex-1" />
              <i class="ti ti-chevron-down text-xs" aria-hidden="true" />
            </Match>
            <Match when={props.state.status === "error"}>
              <i class="ti ti-cloud-off w-6 flex-none text-center text-(--k2b-warning-text)" aria-hidden="true" />
              <span class="min-w-0 truncate text-(--k2b-warning-text)">{t().chipNotLoadedShort}</span>
              <i class="ti ti-chevron-down text-xs" aria-hidden="true" />
            </Match>
          </Switch>
        </span>
      </button>
      <AnchoredPopover
        anchor={anchor()}
        onClose={close}
        label={t().chooseModel}
        align="end"
        plannedHeight={520}
        width="21.25rem"
        initialFocus={() => document.getElementById(sliderId) ?? document.getElementById(retryId)}
      >
        <Show
          when={step() === "card" || props.state.status !== "ready"}
          fallback={
            <div class="grid" role="group" aria-label={t().allModels} onKeyDown={onListKey}>
              <div class="flex items-center gap-1 px-2 pt-2">
                <IconButton
                  type="button"
                  variant="ghost"
                  size={cardSize() === "lg" ? "lg" : "sm"}
                  class={cardSize() === "lg" ? "size-11!" : undefined}
                  label={t().back}
                  onClick={() => {
                    setStep("card");
                    queueMicrotask(() => document.getElementById(sliderId)?.focus());
                  }}
                >
                  <i class="ti ti-chevron-left" aria-hidden="true" />
                </IconButton>
                <span class="text-sm font-semibold">{t().allModels}</span>
              </div>
              <Show when={ordered().length >= 8 || query()}>
                <div class="px-2.5 pt-2">
                  <TextInput
                    id={searchId}
                    aria-label={t().search}
                    aria-controls={listId}
                    aria-activedescendant={visible()[active()] ? `${sliderId}-o${active()}` : undefined}
                    type="search"
                    icon="ti ti-search"
                    value={query}
                    onValueChange={(value) => {
                      setQuery(value);
                      setActive(0);
                    }}
                    placeholder={t().search}
                  />
                </div>
              </Show>
              <div
                class="max-h-[356px] overflow-auto overscroll-contain px-1.5 pt-1 pb-2"
                id={listId}
                role="listbox"
                aria-label={t().chooseModel}
                tabIndex={ordered().length >= 8 || query() ? -1 : 0}
                aria-activedescendant={visible()[active()] ? `${sliderId}-o${active()}` : undefined}
              >
                <Show
                  when={visible().length}
                  fallback={
                    <div class="flex items-center justify-between gap-2 px-2 py-3 text-sm text-(--k2b-text-muted)">
                      {t().noMatch}
                      <Button type="button" variant="ghost" size="sm" onClick={() => setQuery("")}>
                        {t().clearSearch}
                      </Button>
                    </div>
                  }
                >
                  <For each={visible()}>
                    {(option, index) => (
                      <div
                        id={`${sliderId}-o${index()}`}
                        role="option"
                        aria-selected={option.id === current()?.id}
                        aria-disabled={option.unavailable ? "true" : undefined}
                        class="grid min-h-11 cursor-pointer grid-cols-[1.25rem_minmax(0,1fr)_1rem] items-center gap-2.5 rounded-lg px-2 py-1.5"
                        classList={{
                          "bg-(--k2b-surface-muted)": index() === active(),
                          "cursor-default opacity-60": Boolean(option.unavailable),
                        }}
                        onPointerMove={() => setActive(index())}
                        onClick={() => choose(option)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") choose(option);
                        }}
                      >
                        <AiModelIcon icon={option.icon} size="xs" />
                        <span class="grid min-w-0">
                          <span class="text-[13.5px] font-medium">{optionName(option)}</span>
                          <span
                            class="text-xs"
                            classList={{
                              "text-(--k2b-text-muted)": !option.unavailable,
                              "text-(--k2b-warning-text)": Boolean(option.unavailable),
                            }}
                          >
                            {subtitle(option)}
                          </span>
                        </span>
                        <Show when={option.id === current()?.id}>
                          <i class="ti ti-check text-sm text-(--k2b-action)" aria-hidden="true" />
                        </Show>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </div>
          }
        >
          <div
            id={cardId}
            tabIndex={-1}
            class="px-3.5 pt-3 pb-4 outline-none"
            role="group"
            aria-label={t().chooseModel}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                close();
                chip?.focus();
              }
            }}
          >
            <Show
              when={props.state.status === "ready"}
              fallback={<AiModelCardError retryId={retryId} busy={props.state.status === "loading"} onRetry={retry} size={cardSize()} />}
            >
              <AiModelCard
                stops={stops()}
                value={cardClass()}
                own={current() ? { name: optionName(current()!), icon: current()!.icon, description: current()!.description } : undefined}
                issue={issue()}
                note={note()}
                onChoose={(modelClass) => change({ class: modelClass })}
                onOpenList={(models()?.options.length ?? 0) > 1 ? openList : undefined}
                sliderId={sliderId}
                size={cardSize()}
              />
            </Show>
          </div>
        </Show>
      </AnchoredPopover>
    </>
  );
}

/**
 * The note above a composer when the chosen model cannot answer, or no model is available: what is wrong and, where
 * Balanced can answer, the one switch. It never moves the composer's controls; the host gives it a fixed place.
 */
export function AiModelNote(props: {
  state: AiModelChooserState;
  value: AiModelRequest | null;
  onChange: (request: AiModelRequest) => void;
}): JSX.Element {
  const locale = useLocale();
  const t = () => aiModelChooserMessages.resolve([locale()]).t;
  const models = () => (props.state.status === "ready" ? props.state.models : null);
  const choice = () => (models() ? resolveAiModelChoice(models()!, props.value) : null);
  const balanced = () => models()?.classes.find((stop) => stop.class === "balanced" && !stop.unavailable);
  const note = (): { tone: "info" | "warning" | "danger"; icon: string; text: string; switchable: boolean } | null => {
    const current = models();
    if (!current) return null;
    if (current.options.length === 0) return { tone: "info", icon: "ti ti-info-circle", text: t().noteNoModel, switchable: false };
    const resolved = choice();
    const reason = resolved?.unavailable;
    if (!resolved || !reason) return null;
    const name = resolved.option ? optionName(resolved.option) : resolved.class ? aiModelClassLabel(locale(), resolved.class) : "";
    const switchable = Boolean(balanced()) && choice()?.class !== "balanced";
    if (reason.code === "budget_exhausted")
      return {
        tone: "warning",
        icon: "ti ti-gauge",
        text: t().noteBudget({
          name,
          time: new Intl.DateTimeFormat(locale(), { weekday: "long", hour: "2-digit", minute: "2-digit" }).format(
            new Date(reason.resetsAt),
          ),
        }),
        switchable,
      };
    if (reason.code === "access_revoked") return { tone: "danger", icon: "ti ti-lock", text: t().noteRevoked({ name }), switchable };
    return { tone: "warning", icon: "ti ti-plug-x", text: t().noteUnavailable({ name }), switchable };
  };
  return (
    <Show when={note()}>
      {(current) => (
        <NoticeCard tone={current().tone} icon={current().icon} title={current().text} role="status">
          <Show when={current().switchable}>
            <div>
              <Button type="button" variant="secondary" size="sm" onClick={() => props.onChange({ class: "balanced" })}>
                {t().switchTo({ name: aiModelClassLabel(locale(), "balanced") })}
              </Button>
            </div>
          </Show>
        </NoticeCard>
      )}
    </Show>
  );
}

/** Whether the chosen model holds a draft back: no model at all, a used-up budget, or a model no longer allowed. */
export const aiModelBlocksSending = (state: AiModelChooserState, value: AiModelRequest | null): boolean => {
  if (state.status !== "ready") return false;
  if (state.models.options.length === 0) return true;
  const reason = resolveAiModelChoice(state.models, value).unavailable;
  return reason?.code === "budget_exhausted" || reason?.code === "access_revoked";
};

const NONE = "__none";

/** One choice of a model setting: its value in the list, its words, and the subtitle or the reason it is unavailable. */
export type AiModelFieldItem = { value: string; label: string; description?: string; section: "none" | "classes" | "models" };

/** The list value of a saved model request: the empty choice, a class, or one model. */
export const aiModelFieldValue = (request: AiModelRequest | null): string =>
  request ? ("class" in request ? `class:${request.class}` : `id:${request.id}`) : NONE;

/** The model request a list value stands for. */
export const aiModelFieldRequest = (value: string | null): AiModelRequest | null => {
  if (!value || value === NONE) return null;
  const modelClass = AI_MODEL_CLASSES.find((entry) => `class:${entry}` === value);
  return modelClass ? { class: modelClass } : { id: value.slice(3) };
};

/**
 * The choices of a model setting: no default, the assigned classes, then the models outside them. A saved default
 * stays in the list as it is, also a model inside a class or a class that is not set up right now.
 */
export const aiModelFieldItems = (
  locale: string,
  models: AiPeopleModels,
  saved: AiModelRequest | null,
  noneLabel: string,
): AiModelFieldItem[] => {
  const t = aiModelChooserMessages.resolve([locale]).t;
  const classes = models.classes.map((stop): AiModelFieldItem => {
    const option = models.options.find((entry) => entry.id === stop.variantId);
    const reason = stop.unavailable ?? option?.unavailable;
    return {
      value: `class:${stop.class}`,
      label: aiModelClassLabel(locale, stop.class),
      description: reason ? aiModelUnavailableText(locale, reason) : aiModelClassSubtitle(locale, stop.class),
      section: "classes",
    };
  });
  const others = models.options
    .filter((option) => !option.classes.some((modelClass) => models.classes.some((stop) => stop.class === modelClass)))
    .map(
      (option): AiModelFieldItem => ({
        value: `id:${option.id}`,
        label: optionName(option),
        description: option.unavailable ? aiModelUnavailableText(locale, option.unavailable) : option.description,
        section: "models",
      }),
    );
  const listed: AiModelFieldItem[] = [{ value: NONE, label: noneLabel, section: "none" }, ...classes, ...others];
  const value = aiModelFieldValue(saved);
  if (!saved || listed.some((item) => item.value === value)) return listed;
  if ("class" in saved) {
    const answers = resolveAiModelChoice(models, saved).class;
    return [
      ...listed,
      {
        value,
        label: aiModelClassLabel(locale, saved.class),
        description: answers
          ? t.classMissing({ chosen: aiModelClassLabel(locale, saved.class), answers: aiModelClassLabel(locale, answers) })
          : t.unavailable,
        section: "classes",
      },
    ];
  }
  const option = models.options.find((entry) => entry.id === saved.id);
  return [
    ...listed,
    {
      value,
      label: option ? optionName(option) : saved.id,
      description: option ? (option.unavailable ? aiModelUnavailableText(locale, option.unavailable) : option.description) : t.unavailable,
      section: "models",
    },
  ];
};

/**
 * A model setting outside the composer, such as a Project's default: no default, one of the assigned classes, or a
 * model outside them, in the same words as the card. A class follows the administration's assignment.
 */
export function AiModelField(props: {
  label: string;
  description?: string;
  noneLabel: string;
  state: AiModelChooserState;
  value: AiModelRequest | null;
  onChange: (request: AiModelRequest | null) => void;
  onRetry?: () => void;
  disabled?: boolean;
}): JSX.Element {
  const locale = useLocale();
  const t = () => aiModelChooserMessages.resolve([locale()]).t;
  const items = () => (props.state.status === "ready" ? aiModelFieldItems(locale(), props.state.models, props.value, props.noneLabel) : []);
  return (
    <RichSelect
      label={props.label}
      description={props.description}
      items={items()}
      sections={[
        { id: "none", label: props.noneLabel },
        { id: "classes", label: t().classes },
        { id: "models", label: t().allModels },
      ]}
      status={props.state.status === "loading" ? "loading" : props.state.status === "error" ? "error" : "ready"}
      onRetry={props.onRetry}
      value={() => aiModelFieldValue(props.value)}
      disabled={props.disabled}
      onValueChange={(next) => props.onChange(aiModelFieldRequest(next))}
    />
  );
}
