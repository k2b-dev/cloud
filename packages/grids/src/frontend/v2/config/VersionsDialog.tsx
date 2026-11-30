import { Avatar, Button, Canvas, Dialog, useLocale } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { v2Messages } from "../messages";
import type { SchemaVersion } from "../model";

/**
 * The versions of a table's schema, newest first, ported from cloud-dev/grids-v2-neu v19 (part 6, "Versionen"): the
 * version, who made it, what changed with the field or rule it is about, when, and for a version with a backup the
 * way to bring the backup back.
 */
export default function VersionsDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: string;
  versions: SchemaVersion[];
  /** Brings a backup back; without it (read only) the versions are only listed. */
  onRestore?: (version: number) => void;
}) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  return (
    <Dialog
      title={t().versionsOf({ table: props.table })}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={<Button onClick={() => props.onOpenChange(false)}>{t().close}</Button>}
    >
      <Canvas label={t().versionsOf({ table: props.table })}>
        <ul class="gv-vers">
          <For each={props.versions}>
            {(version) => (
              <li>
                <span class="gv-ver">v{version.version}</span>
                <Avatar name={version.by.name} color={version.by.color} decorative />
                <span class="gv-vers-what">
                  {version.words[0]}
                  <b>{version.words[1]}</b>
                  {version.words[2]}
                </span>
                <span class="gv-vers-end">
                  <span class="gv-tiny">{version.at}</span>
                  <Show when={version.backup && props.onRestore}>
                    {(restore) => <Button onClick={() => restore()(version.version)}>{t().restoreBackup}</Button>}
                  </Show>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Canvas>
    </Dialog>
  );
}
