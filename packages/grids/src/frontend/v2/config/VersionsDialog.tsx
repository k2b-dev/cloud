import { Button, Dialog, Digest, useLocale } from "@k2b/ui/v2";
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
  onRestore: (version: number) => void;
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
      <Digest
        timeline
        label={t().versionsOf({ table: props.table })}
        activity={props.versions.map((version) => ({
          id: String(version.version),
          actor: version.by.name,
          person: version.by,
          text: (
            <>
              <strong>v{version.version}</strong> {version.words[0]}
              <strong>{version.words[1]}</strong>
              {version.words[2]}
            </>
          ),
          time: version.at,
          end: version.backup ? <Button onClick={() => props.onRestore(version.version)}>{t().restoreBackup}</Button> : undefined,
        }))}
      />
    </Dialog>
  );
}
