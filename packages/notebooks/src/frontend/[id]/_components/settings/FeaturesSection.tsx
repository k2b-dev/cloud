import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale, watchAppHostWidth } from "@k2b/ui";
import { Check, createDraft, Section, Select, Setting, type Settings } from "@k2b/ui/v2";
import { createSignal, onCleanup } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import { isPresentationMode, type PresentationMode } from "@/lib/presentation-mode";
import { TAB_KEY_PREFERENCE_EVENT } from "../detail/events";
import { changeFullWidth } from "../full-width";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readFullWidth, readTabMovesFocus, setTabMovesFocus } from "./NotebookSettingsStore";
import { readErrorMessage } from "./utils";

/**
 * Personal preferences stored in this browser; an open note applies them without a reload. `host` returns an element
 * inside the app: the dialog mounts outside the app's host, so CSS here cannot query it. Below a 64 rem host "Full width"
 * changes nothing yet (app.css): the option stays, as the View menu's entry and the command do, and says when it applies.
 */
function PersonalViewSection(props: { settings: Settings; host: () => Element }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const draft = createDraft({ width: readFullWidth(), tab: readTabMovesFocus() });
  const [wide, setWide] = createSignal(false);
  // Measures before the first render, so the dialog opens in its final layout.
  if (!isServer) onCleanup(watchAppHostWidth(props.host(), 64, setWide));
  const describe = (key: "width" | "tab", label: string) =>
    draft.changed(key)
      ? [label + " · " + (draft.stored()[key] ? t().enabled : t().disabled) + " → " + (draft.value()[key] ? t().enabled : t().disabled)]
      : [];
  props.settings.add({
    changes: () => [...describe("width", t().fullWidth), ...describe("tab", t().tabMovesFocus)],
    discard: draft.discard,
    save: async () => {
      const sent = draft.value();
      if (draft.changed("width")) changeFullWidth(sent.width);
      if (draft.changed("tab")) {
        setTabMovesFocus(sent.tab);
        window.dispatchEvent(new Event(TAB_KEY_PREFERENCE_EVENT));
      }
      draft.saved(sent);
    },
  });
  return (
    <Section title={t().onlyForYou} summary={t().yourViewDescription}>
      <Check
        label={t().fullWidth}
        description={wide() ? t().fullWidthDescription : t().fullWidthNarrowDescription}
        checked={draft.value().width}
        onChange={(value) => draft.set("width", value)}
      />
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

  const draft = createDraft({ mode: props.notebook.defaultPresentationMode });
  const label = (mode: PresentationMode) => (mode === "book" ? t().bookView : mode === "write" ? t().writeView : t().readonlyView);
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
            if (props.isAdmin && isPresentationMode(next)) draft.set("mode", next);
          }}
          options={[
            { value: "write", label: t().writeView },
            { value: "book", label: t().bookView },
            { value: "readonly", label: t().readonlyView },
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
  host: () => Element;
}) {
  return (
    <>
      <DefaultPresentationSection
        settings={props.settings}
        notebook={props.notebook}
        isAdmin={props.isAdmin}
        onNotebookChange={props.onNotebookChange}
      />
      <PersonalViewSection settings={props.settings} host={props.host} />
    </>
  );
}
