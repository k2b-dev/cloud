import { sameValue, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import type { Base, TableConfig } from "../model";
import { viewsApi } from "../views/api";
import { viewMessages } from "../views/messages";
import type { V2Display } from "../views/view-model";
import DisplayScreen, { type DisplayScreenProps } from "./DisplayScreen";
import { displayMessages } from "./display-messages";
import type { DisplaySettings } from "./display-model";
import { latestSave } from "./latest-save";

export type DisplayEditorProps = {
  base: Base;
  config: TableConfig;
  settings: DisplaySettings;
  views: number;
  preview: DisplayScreenProps["preview"];
  /** Manage: the person may change the display; without it the tab shows it and saves nothing. */
  editable: boolean;
};

/** How long the tab waits after the last change before it saves: one save for a burst of typing or picking. */
const SETTLE_MS = 400;

/** The parts of the settings a person changes one by one; an empty record name is never saved, so it changes nothing. */
const parts = (settings: DisplaySettings, stored: DisplaySettings) => [
  settings.recordName.trim() || stored.recordName,
  settings.title,
  settings.facts,
  settings.tiles.picture,
  settings.tiles.fields,
  settings.tiles.choice,
  settings.tiles.sum,
  settings.calendar.start,
  settings.calendar.end,
  settings.calendar.color,
];
/** How many parts of `settings` differ from what is stored. */
const changesOf = (settings: DisplaySettings, stored: DisplaySettings) => {
  const now = parts(settings, stored);
  return parts(stored, stored).filter((part, index) => !sameValue(part, now[index])).length;
};

/**
 * The tab "Darstellung" of a real table: `DisplayScreen` with its changes saved. The display applies at once and is
 * no schema change; what a record is called is the table's own name for it and goes with a rename of the table.
 *
 * A save that fails keeps what the tab shows, typed words included: Cloud's `UnsavedBar` marks it as not saved, and
 * "Erneut versuchen" sends the newest settings. The next save that succeeds, the bar's or a later change's, takes the
 * mark away; "Verwerfen" goes back to what is stored.
 */
export default function DisplayEditor(props: DisplayEditorProps) {
  const locale = useLocale();
  const toast = useToast();
  const t = () => viewMessages.resolve([locale()]).t;
  const words = () => displayMessages.resolve([locale()]).t;
  let version = props.config.schemaVersion;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  // what is stored as far as the tab knows: the settings it opened with and every part a save stored since
  const [stored, setStored] = createSignal(props.settings);
  // the newest settings the person gave, and what the tab shows (Verwerfen sets it back)
  const [latest, setLatest] = createSignal(props.settings);
  const [shown, setShown] = createSignal(props.settings);
  // a save failed: until one succeeds, what differs from what is stored is marked as not saved
  const [failed, setFailed] = createSignal(false);

  const save = async (settings: DisplaySettings) => {
    const display: V2Display = { title: settings.title || null, facts: settings.facts, tiles: settings.tiles, calendar: settings.calendar };
    await viewsApi.display(props.base.id, props.config.id, display, t().saveFailed);
    setStored((before) => ({
      ...before,
      title: settings.title,
      facts: settings.facts,
      tiles: settings.tiles,
      calendar: settings.calendar,
    }));
    const name = settings.recordName.trim();
    if (name && name !== stored().recordName) {
      version = await viewsApi.recordName(
        props.base.id,
        props.config.id,
        { version, name: props.config.name, recordName: name },
        t().saveFailed,
      );
      setStored((before) => ({ ...before, recordName: name }));
    }
  };
  // one save at a time, always the newest settings: a slow older answer never lands after a newer one
  const saveLatest = latestSave(save);
  /** Saves the newest settings; a success takes the mark away, a failure throws. */
  const send = async () => {
    clearTimeout(timer);
    await saveLatest(latest());
    setFailed(false);
  };
  const changes = {
    count: () => (failed() ? changesOf(latest(), stored()) : 0),
    discard: () => {
      clearTimeout(timer);
      setFailed(false);
      const back = { ...stored() };
      setLatest(back);
      setShown(back);
    },
    save: send,
  };

  return (
    <DisplayScreen
      base={props.base}
      config={props.config}
      settings={shown()}
      views={props.views}
      preview={props.preview}
      onChange={
        props.editable
          ? (settings) => {
              setLatest(settings);
              clearTimeout(timer);
              timer = setTimeout(
                () =>
                  void send().catch((error: unknown) => {
                    setFailed(true);
                    toast(error instanceof Error ? error.message : t().saveFailed, { status: "bad" });
                  }),
                SETTLE_MS,
              );
            }
          : undefined
      }
      unsaved={
        <Show when={props.editable}>
          <UnsavedBar changes={changes} saveLabel={words().retry} />
        </Show>
      }
    />
  );
}
