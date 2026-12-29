import { Button, useLocale } from "@k2b/ui";
import { type JSX, Show } from "solid-js";
import { assistantMessages } from "./messages";
import { placeMessages } from "./place-messages";

/** The empty chat at a place: its name in the heading and up to three suggestions from the place's app. */
export type AssistantEmptyPlace = {
  title: string;
  appName: string;
  starters: readonly { label: string; prompt: string }[];
  onStarter: (starter: { label: string; prompt: string }) => void;
};

export type AssistantStarterAction = {
  label: string;
  prompt: string;
  icon: string;
  skill?: string;
  /** The small line above the title: where the suggestion leads. */
  area?: string;
  /** The bold title; `label` follows below it. */
  title?: string;
};

export const assistantStarterActions: readonly AssistantStarterAction[] = (() => {
  const t = assistantMessages.resolve(["en"]).t;
  return [
    { label: t.analyzeFiles, prompt: t.analyzeFilesPrompt, icon: "ti ti-file-analytics", skill: "assistant-code-mode" },
    { label: t.buildApp, prompt: t.buildAppPrompt, icon: "ti ti-app-window", skill: "assistant-code-mode" },
    { label: t.discover, prompt: t.discoverPrompt, icon: "ti ti-sparkles" },
    { label: t.followMail, prompt: t.followMailPrompt, icon: "ti ti-mail-forward" },
  ];
})();

export default function AssistantEmptyChat(props: {
  composer: JSX.Element;
  notices?: JSX.Element;
  /** A note about the chosen model; it takes the heading's place, so the composer stays where it is. */
  modelNote?: JSX.Element;
  /** Without it, no suggestions show: the side panel keeps only the composer and its quiet control. */
  onStarter?: (starter: AssistantStarterAction) => void;
  /** Quiet control under the composer, at its end, such as the panel's "All chats". */
  rowEnd?: JSX.Element;
  place?: AssistantEmptyPlace | null;
}) {
  const locale = useLocale();
  const t = () => assistantMessages.resolve([locale()]).t;
  const placeT = () => placeMessages.resolve([locale()]).t;
  const starters = (): readonly AssistantStarterAction[] => [
    {
      label: t().analyzeFiles,
      prompt: t().analyzeFilesPrompt,
      icon: "ti ti-folder",
      skill: "assistant-code-mode",
      area: t().starterFilesArea,
      title: t().starterFilesTitle,
    },
    {
      label: t().buildApp,
      prompt: t().buildAppPrompt,
      icon: "ti ti-code",
      skill: "assistant-code-mode",
      area: t().starterCodeArea,
      title: t().starterCodeTitle,
    },
    { label: t().discover, prompt: t().discoverPrompt, icon: "ti ti-sparkles", area: t().starterStartArea, title: t().starterStartTitle },
    { label: t().followMail, prompt: t().followMailPrompt, icon: "ti ti-mail", area: t().starterMailArea, title: t().starterMailTitle },
  ];

  return (
    <section class="flex min-h-full items-center justify-center px-[var(--ui-space-section)] py-10" aria-labelledby="assistant-empty-title">
      <div class="w-full max-w-3xl -translate-y-[3vh] sm:-translate-y-[9vh]">
        {/* A fixed height: a long note grows upward into the free space and never moves the composer. */}
        <div class="relative mb-8 h-28 sm:mb-12 sm:h-20">
          <div class="absolute inset-x-0 bottom-0 flex flex-col justify-end">
            <h1
              id="assistant-empty-title"
              class="text-start text-2xl font-semibold tracking-tight text-[var(--k2b-text)]"
              classList={{ "sr-only": Boolean(props.modelNote) }}
            >
              {props.place ? placeT().emptyTitle({ title: props.place.title }) : t().workOn}
            </h1>
            {props.place && !props.modelNote ? (
              <p class="mt-1 text-center text-sm text-[var(--k2b-text-secondary)]">{placeT().emptyText}</p>
            ) : null}
            {props.modelNote}
          </div>
        </div>

        {props.notices ? <div class="mb-2">{props.notices}</div> : null}
        {props.composer}
        <Show when={props.rowEnd}>
          <div class="assistant-start-row">{props.rowEnd}</div>
        </Show>

        <Show when={props.place?.starters.length ? props.place : null} keyed>
          {(place) => (
            <div class="assistant-place-starters" role="group" aria-labelledby="assistant-place-starters-title">
              <h2 id="assistant-place-starters-title" class="assistant-place-starters__heading">
                {placeT().startersFrom({ app: place.appName })}
              </h2>
              {place.starters.map((starter) => (
                <Button variant="ghost" size="sm" class="assistant-place-starter" onClick={() => place.onStarter(starter)}>
                  <i class="ti ti-sparkles" aria-hidden="true" />
                  <span>{starter.label}</span>
                </Button>
              ))}
            </div>
          )}
        </Show>
        {props.onStarter && !props.place ? (
          <div class="assistant-starters" role="group" aria-label={t().starters}>
            {starters().map((starter) => (
              <Button variant="subtle" class="assistant-starter" onClick={() => props.onStarter?.(starter)}>
                <span class="k2b-icon-tile assistant-starter__tile" aria-hidden="true">
                  <i class={starter.icon} />
                </span>
                <span class="assistant-starter__text">
                  {starter.area ? <small class="assistant-starter__area">{starter.area}</small> : null}
                  {starter.title ? <strong class="assistant-starter__title">{starter.title}</strong> : null}
                  <span class="assistant-starter__hint">{starter.label}</span>
                </span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
