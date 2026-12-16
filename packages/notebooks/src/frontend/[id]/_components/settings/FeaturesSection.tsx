import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale, watchAppHostWidth } from "@k2b/ui";
import { Check, Pane, Section, Select, Setting } from "@k2b/ui/v2";
import { createSignal, onCleanup } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import { isPresentationMode, type PresentationMode } from "@/lib/presentation-mode";
import { TAB_KEY_PREFERENCE_EVENT } from "../detail/events";
import { changeFullWidth, createFullWidth } from "../full-width";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readFullWidth, readTabMovesFocus, setTabMovesFocus } from "./NotebookSettingsStore";
import { SaveStatus } from "./shared";
import { readErrorMessage } from "./utils";

/**
 * Personal preferences stored in this browser; an open note applies them without a reload. `host` returns an element
 * inside the app: the dialog mounts outside the app's host, so CSS here cannot query it. Below a 64 rem host "Full width"
 * changes nothing yet (app.css): the switch stays, as the View menu's entry and the command do, and says when it applies.
 */
function PersonalViewSection(props: { host: () => Element }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const fullWidth = createFullWidth(readFullWidth());
  const [wide, setWide] = createSignal(false);
  // Measures before the first render, so the dialog opens in its final layout.
  if (!isServer) onCleanup(watchAppHostWidth(props.host(), 64, setWide));
  const [tabMovesFocus, setTabMovesFocusValue] = createSignal(readTabMovesFocus());

  const change = (next: boolean) => {
    setTabMovesFocusValue(next);
    setTabMovesFocus(next);
    window.dispatchEvent(new Event(TAB_KEY_PREFERENCE_EVENT));
  };

  return (
    <Section level={3} title={t().onlyForYou} summary={t().yourViewDescription}>
      <Check
        switch
        label={t().fullWidth}
        description={wide() ? t().fullWidthDescription : t().fullWidthNarrowDescription}
        checked={fullWidth()}
        onChange={changeFullWidth}
      />
      <Check switch label={t().tabMovesFocus} description={t().tabMovesFocusDescription} checked={tabMovesFocus()} onChange={change} />
    </Section>
  );
}

export function DefaultPresentationSection(props: {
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

  return (
    <>
      <Setting label={t().defaultView} hint={t().defaultViewHelp}>
        <Select
          value={props.notebook.defaultPresentationMode}
          onChange={(next) => {
            if (props.isAdmin && !mutation.loading() && isPresentationMode(next) && next !== props.notebook.defaultPresentationMode) {
              void mutation.mutate(next);
            }
          }}
          options={[
            { value: "write", label: t().writeView },
            { value: "book", label: t().bookView },
            { value: "readonly", label: t().readonlyView },
          ]}
          disabled={!props.isAdmin || mutation.loading()}
        />
      </Setting>
      <SaveStatus loading={mutation.loading()} error={mutation.error()?.message} retry={() => void mutation.retry()} />
    </>
  );
}

export function FeaturesSection(props: {
  notebook: Notebook;
  isAdmin: boolean;
  onNotebookChange: (notebook: Notebook) => void;
  host: () => Element;
}) {
  return (
    <div>
      <Pane>
        <DefaultPresentationSection notebook={props.notebook} isAdmin={props.isAdmin} onNotebookChange={props.onNotebookChange} />
        <PersonalViewSection host={props.host} />
      </Pane>
    </div>
  );
}
