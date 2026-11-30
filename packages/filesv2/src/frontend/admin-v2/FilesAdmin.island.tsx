import type { NavProps } from "@k2b/ui/v2";
import { Match, Switch } from "solid-js";
import type { AdminClock } from "./format";
import Storages, { type StoragesData } from "./Storages";

/** What the server read for the open view of the Files administration. */
export type FilesAdminData = { view: "storages" } & StoragesData;

export type FilesAdminProps = { nav: NavProps; clock: AdminClock; data: FilesAdminData };

/**
 * `/admin/filesv2` on @k2b/ui v2, ported from cloud-dev/files-admin-v2 v2: five views in the admin bar (Ablagen,
 * Freigaben, Aktivität, Vorlagen, Einstellungen), each one page the server renders; this island draws the open one.
 */
export default function FilesAdmin(props: FilesAdminProps) {
  return (
    <Switch>
      <Match when={props.data.view === "storages" && props.data}>
        {(data) => <Storages nav={props.nav} clock={props.clock} {...data()} />}
      </Match>
    </Switch>
  );
}
