import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Check, createDraft, Section, Select, Setting, type Settings } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import { defaultView, type PresentationMode } from "@/lib/presentation-mode";
import { TAB_KEY_PREFERENCE_EVENT } from "../detail/events";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readTabMovesFocus, setTabMovesFocus } from "./NotebookSettingsStore";
import { readErrorMessage } from "./utils";

/** Personal preferences stored in this browser; an open note applies them without a reload. */
function PersonalViewSection(props: { settings: Settings }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const draft = createDraft({ tab: readTabMovesFocus() });
  const word = (on: boolean) => (on ? t().enabled : t().disabled);
  props.settings.add({
    changes: () => (draft.dirty() ? [`${t().tabMovesFocus} · ${word(draft.stored().tab)} → ${word(draft.value().tab)}`] : []),
    discard: draft.discard,
    save: async () => {
      const sent = draft.value();
      setTabMovesFocus(sent.tab);
      window.dispatchEvent(new Event(TAB_KEY_PREFERENCE_EVENT));
      draft.saved(sent);
    },
  });
  return (
    <Section title={t().onlyForYou} summary={t().yourViewDescription}>
      <Check
        label={t().tabMovesFocus}
        description={t().tabMovesFocusDescription}
        checked={draft.value().tab}
        onChange={(value) => draft.set("tab", value)}
      />
    </Section>
  );
}

export function DefaultPresentationSection(props: {
  settings: Settings;
  notebook: Notebook;
  isAdmin: boolean;
  onNotebookChange: (notebook: Notebook) => void;
}) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const mutation = mutations.create<Notebook, PresentationMode>({
    mutation: async (next, { abortSignal }) => {
      const res = await apiClient[":id"].$patch(
        { param: { id: props.notebook.id }, json: { defaultPresentationMode: next } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().updateFailed));
      return res.json();
    },
    onSuccess: (next) => props.onNotebookChange(next),
  });
  onCleanup(mutation.abort);

  const draft = createDraft({ mode: defaultView(props.notebook.defaultPresentationMode) });
  const label = (mode: PresentationMode) => (mode === "write" ? t().writeView : t().bookView);
  props.settings.add({
    changes: () => (draft.dirty() ? [t().defaultView + " · " + label(draft.stored().mode) + " → " + label(draft.value().mode)] : []),
    discard: draft.discard,
    save: async () => {
      const sent = draft.value();
      if ((await mutation.mutate(sent.mode)) !== "success") throw mutation.error();
      draft.saved(sent);
    },
  });
  return (
    <Section title={t().defaultView} summary={t().defaultViewDescription}>
      <Setting
        compact
        name="presentation"
        label={t().defaultView}
        hint={t().defaultViewHelp}
        was={draft.dirty() ? label(draft.stored().mode) : undefined}
      >
        <Select
          label={t().defaultView}
          value={draft.value().mode}
          disabled={!props.isAdmin}
          onChange={(next) => {
            if (props.isAdmin && (next === "write" || next === "book")) draft.set("mode", next);
          }}
          options={[
            { value: "write", label: t().writeView },
            { value: "book", label: t().bookView },
          ]}
        />
      </Setting>
    </Section>
  );
}

export function FeaturesSection(props: {
  settings: Settings;
  notebook: Notebook;
  isAdmin: boolean;
  onNotebookChange: (notebook: Notebook) => void;
}) {
  return (
    <>
      <DefaultPresentationSection
        settings={props.settings}
        notebook={props.notebook}
        isAdmin={props.isAdmin}
        onNotebookChange={props.onNotebookChange}
      />
      <PersonalViewSection settings={props.settings} />
    </>
  );
}
