import type { NavProps } from "@k2b/ui/v2";
import { Match, Switch } from "solid-js";
import Activity, { type ActivityData } from "./Activity";
import type { AdminClock } from "./format";
import SettingsView, { type SettingsData } from "./SettingsView";
import Shares, { type SharesData } from "./Shares";
import Storages, { type StoragesData } from "./Storages";
import Templates, { type TemplatesData } from "./Templates";

/** What the server read for the open view of the Files administration. */
export type FilesAdminData =
  | ({ view: "storages" } & StoragesData)
  | ({ view: "shares" } & SharesData)
  | ({ view: "templates" } & TemplatesData)
  | ({ view: "settings" } & SettingsData)
  | ({ view: "activity" } & ActivityData);

export type FilesAdminProps = { nav: NavProps; clock: AdminClock; data: FilesAdminData };

/**
 * `/admin/filesv2` on @k2b/ui v2, ported from cloud-dev/files-admin-v2 v2: five views in the admin bar (Ablagen,
 * Freigaben, Aktivität, Vorlagen, Einstellungen), each one page the server renders; this island draws the open one.
 */
export default function FilesAdmin(props: FilesAdminProps) {
  const storages = () => (props.data.view === "storages" ? props.data : undefined);
  const shares = () => (props.data.view === "shares" ? props.data : undefined);
  const templates = () => (props.data.view === "templates" ? props.data : undefined);
  const settings = () => (props.data.view === "settings" ? props.data : undefined);
  const activity = () => (props.data.view === "activity" ? props.data : undefined);
  return (
    <Switch>
      <Match when={storages()}>
        {(data) => <Storages nav={props.nav} clock={props.clock} {...data()} />}
      </Match>
      <Match when={shares()}>
        {(data) => <Shares nav={props.nav} clock={props.clock} {...data()} />}
      </Match>
      <Match when={templates()}>
        {(data) => <Templates nav={props.nav} clock={props.clock} {...data()} />}
      </Match>
      <Match when={settings()}>
        {(data) => <SettingsView nav={props.nav} {...data()} />}
      </Match>
      <Match when={activity()}>
        {(data) => <Activity nav={props.nav} {...data()} />}
      </Match>
    </Switch>
  );
}
