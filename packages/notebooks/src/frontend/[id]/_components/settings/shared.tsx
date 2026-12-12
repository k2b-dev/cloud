import { describeCodeSchedule } from "@k2b/cloud/code/schedule";
import { useLocale } from "@k2b/ui";
import { Disclosure, Facts, Notice, VisuallyHidden } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { notebookSettingsMessages } from "./messages";
import type { BackupStatus } from "./types";

export function SaveStatus(props: { loading: boolean; error?: string; retry: () => void }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  return (
    <div aria-live="polite">
      <Show when={props.loading}>
        <VisuallyHidden>{t().saving}</VisuallyHidden>
      </Show>
      <Show when={props.error}>
        {(error) => (
          <Notice tone="bad" actions={[{ label: t().retry, onClick: props.retry }]}>
            {error()}
          </Notice>
        )}
      </Show>
    </div>
  );
}

export function NewNoteTitlePreview(props: { title: string }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  return (
    <>
      <Facts items={[{ label: t().preview, value: props.title }]} />
      <Disclosure title={t().variables}>
        <code>notebook.id</code>, <code>notebook.name</code>, <code>note.id</code>, <code>note.depth</code>, <code>parent.exists</code>,{" "}
        <code>parent.id</code>, <code>parent.title</code>, <code>parent.path</code>, <code>date</code>, <code>time</code>,{" "}
        <code>datetime</code>, {t().and} <code>timezone</code>.
      </Disclosure>
    </>
  );
}

export function SnapshotSummary(props: { status: BackupStatus | undefined; enabled: boolean; missing: string }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const schedule = () => describeCodeSchedule(props.status?.scheduleCron ?? "", locale());
  return (
    <>
      <Facts
        items={[
          { label: t().automaticSchedule, value: schedule() },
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
