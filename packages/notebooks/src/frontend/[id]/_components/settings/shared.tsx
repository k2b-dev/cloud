import { describeCodeSchedule } from "@k2b/cloud/code/schedule";
import { Facts, Notice, useLocale } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { notebookSettingsMessages } from "./messages";
import type { BackupStatus } from "./types";

/** When the snapshots run and where they go, in words. */
export function SnapshotSummary(props: { status: BackupStatus | undefined; enabled: boolean; missing: string }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  return (
    <>
      <Facts
        items={[
          { label: t().automaticSchedule, value: describeCodeSchedule(props.status?.scheduleCron ?? "", locale()) },
          ...(props.enabled ? [{ label: t().target, value: props.status?.target ?? t().notConfigured }] : []),
        ]}
      />
      <Show when={props.enabled && props.missing !== "none"}>
        <Notice tone="warn">
          {t().missing}: {props.missing}
        </Notice>
      </Show>
    </>
  );
}
