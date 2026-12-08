import { useLocale, useToast } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import type { Base, TableConfig } from "../model";
import { viewsApi } from "../views/api";
import { viewMessages } from "../views/messages";
import type { V2Display } from "../views/view-model";
import DisplayScreen, { type DisplayScreenProps } from "./DisplayScreen";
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

/**
 * The tab "Darstellung" of a real table: `DisplayScreen` with its changes saved. The display applies at once and is
 * no schema change; what a record is called is the table's own name for it and goes with a rename of the table.
 */
export default function DisplayEditor(props: DisplayEditorProps) {
  const locale = useLocale();
  const toast = useToast();
  const t = () => viewMessages.resolve([locale()]).t;
  let version = props.config.schemaVersion;
  let savedName = props.settings.recordName;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  const save = async (settings: DisplaySettings) => {
    const display: V2Display = { title: settings.title || null, facts: settings.facts, tiles: settings.tiles, calendar: settings.calendar };
    try {
      await viewsApi.display(props.base.id, props.config.id, display, t().saveFailed);
      const name = settings.recordName.trim();
      if (name && name !== savedName) {
        version = await viewsApi.recordName(
          props.base.id,
          props.config.id,
          { version, name: props.config.name, recordName: name },
          t().saveFailed,
        );
        savedName = name;
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : t().saveFailed, { status: "bad" });
    }
  };
  // one save at a time, always the newest settings: a slow older answer never lands after a newer one
  const saveLatest = latestSave(save);
  return (
    <DisplayScreen
      base={props.base}
      config={props.config}
      settings={props.settings}
      views={props.views}
      preview={props.preview}
      onChange={
        props.editable
          ? (settings) => {
              clearTimeout(timer);
              timer = setTimeout(() => void saveLatest(settings), SETTLE_MS);
            }
          : undefined
      }
    />
  );
}
