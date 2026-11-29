import { useLocale } from "@k2b/ui";
import { Button, Disclosure, Facts, Row, Section } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { documentFileIcon, documentFormatLabel } from "../documents/document-workspace-utils";
import type { PublicDocument } from "../documents/public-document-types";
import { kindMark } from "../frame/kind-marks";
import type { PublicWorkflowRun, PublicWorkflowStepRun, PublicWorkspaceWorkflowRunDetail } from "../workspace/workspace-public-state-model";
import { workflowMessages } from "./messages";
import {
  formatWorkflowRunDate as formatDate,
  workflowChannelLabel,
  workflowStepErrorMessage,
  workflowStepIssueReason,
  workflowStepOutcomeSummary,
  workflowStepPlannedEffects,
  workflowStepStatusLabel,
  workflowStepStatusTone,
} from "./workflow-display";
import { type WorkflowRunDocumentsState, workflowRunDownloadFormat } from "./workflow-run-documents";
import { durationText } from "./workflow-run-face";

export type WorkflowRunInputRow = {
  name: string;
  label: string;
  display: string;
  /** The record an input names, where its table is known: its name opens it. */
  href?: string;
};

/** Who or what started the run, in words. */
export const runStartedBy = (
  run: PublicWorkflowRun,
  provenance: PublicWorkspaceWorkflowRunDetail["provenance"] | null,
  locale: string,
): string => {
  const { t } = workflowMessages.resolve([locale]);
  return (
    provenance?.actorLabel ??
    provenance?.serviceAccountLabel ??
    (run.actorUserId ? t.user : run.serviceAccountId ? t.serviceAccount : t.system)
  );
};

/**
 * What support and audits ask for, at the end of the run: how it was started and when it last moved, what it waits
 * for, then ID (to copy), channel, mode and revision. Who started it, how long it took and what went wrong stand at
 * its top.
 */
export function WorkflowRunTechnicalSection(props: {
  run: PublicWorkflowRun;
  provenance: PublicWorkspaceWorkflowRunDetail["provenance"] | null;
  latestProgressAt: string | null;
  waitingFor: string | null;
  canInspectRevision: boolean;
  onInspectRevision: () => void;
}) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  return (
    // what support and audits ask for stays reachable, closed at the end of the run: not part of reading the run
    <Disclosure title={t().technicalDetails}>
      <Facts
        items={[
          { label: t().runOption, value: props.provenance?.launcherName ?? t().directRun },
          { label: t().lastProgress, value: formatDate(props.latestProgressAt, locale()) },
          ...(props.waitingFor ? [{ label: t().waitingFor, value: props.waitingFor.replace(/^(Waiting for|Wartet auf)\s*/i, "") }] : []),
          { label: t().runId, value: props.run.id, mono: true, copy: props.run.id },
          { label: t().channel, value: workflowChannelLabel(props.run.channel, locale()) },
          { label: t().mode, value: props.run.mode === "dryRun" ? t().dryRun : t().execute },
          {
            label: t().revision,
            value: (
              <Show when={props.canInspectRevision} fallback={String(props.run.workflowRevision)}>
                <Button variant="text" onClick={props.onInspectRevision}>
                  {t().revisionNumber({ revision: props.run.workflowRevision })}
                </Button>
              </Show>
            ),
          },
        ]}
      />
    </Disclosure>
  );
}

/** How a step reads on the run's way: its sign (✓ done, ✕ failed, ! for a person, – not run, ⏳ waiting, ▶ running),
 * what it did or what went wrong, and how long it ran and where; a step that did not run has no duration. */
export type WorkflowStepFace = {
  icon: string;
  tone: "ok" | "bad" | "warn" | "skip" | "run";
  /** The sign's word, for assistive technology. */
  label: string;
  /** The step's name, bold before what went wrong. */
  name: string;
  /** What went wrong; null for a step that did not fail. */
  error: string | null;
  /** What a step that did not fail did, or its name. */
  text: string;
  /** How long it ran and where; empty for a step that did not run. */
  where: string;
};

/** How long a step ran; a step that did not run (planned, undetermined) has no duration. */
const stepMs = (step: PublicWorkflowStepRun) =>
  step.status !== "planned" && step.status !== "indeterminate" && step.startedAt && step.finishedAt
    ? Math.max(0, new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime())
    : null;

export const workflowStepFace = (step: PublicWorkflowStepRun, locale: string): WorkflowStepFace => {
  const t = workflowMessages.resolve([locale]).t;
  const tone = workflowStepStatusTone(step.status);
  const sign: Pick<WorkflowStepFace, "icon" | "tone" | "label"> =
    step.status === "needs_attention" || workflowStepIssueReason(step.outcome) !== null
      ? { icon: "alert-triangle", tone: "warn", label: workflowStepStatusLabel(step.status, locale) }
      : tone === "error"
        ? { icon: "x", tone: "bad", label: t.stepFailedState }
        : step.status === "planned" || step.status === "indeterminate"
          ? { icon: "minus", tone: "skip", label: t.stepSkipped }
          : tone === "ok"
            ? { icon: "check", tone: "ok", label: t.stepDone }
            : step.status === "waiting"
              ? { icon: "hourglass", tone: "warn", label: t.stepWaiting }
              : { icon: "player-play", tone: "run", label: t.stepRunning };
  const error = workflowStepErrorMessage(step.outcome, locale) || null;
  const summary = workflowStepOutcomeSummary(step.outcome, locale);
  const effects = (step.action ? workflowStepPlannedEffects(step.outcome, locale) : [])
    .map((effect) => (effect.detail ? `${effect.title} · ${effect.detail}` : effect.title))
    .join(" · ");
  // a step has no name of its own in the definition: its action names it, else its place in the definition
  const name =
    (step.action ? t.stepAction({ action: step.action }) : "") || (step.sourcePath.length > 0 ? step.sourcePath.join(".") : step.key);
  // how long it ran; a step that did not run has no duration
  const duration = sign.tone === "skip" ? "–" : durationText(stepMs(step), locale);
  const where = duration === "–" ? "" : duration;
  return { ...sign, name, error, text: summary || effects || name, where };
};

/** Done steps of all, such as "2 von 4". */
export const stepsCount = (steps: PublicWorkflowStepRun[], locale: string) => {
  const done = steps.filter((step) => workflowStepStatusTone(step.status) === "ok" && step.status !== "planned").length;
  return workflowMessages.resolve([locale]).t.stepsDoneOf({ done, total: steps.length });
};

export function WorkflowRunDocumentsSection(props: {
  documents: WorkflowRunDocumentsState;
  downloadingDocumentId: string | null;
  downloadingAll: boolean;
  loadingMore: boolean;
  loadMoreError?: string;
  onDownload: (document: PublicDocument) => void;
  onDownloadAll: () => void;
  onLoadMore: (offset: number) => void;
}) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  const downloadAll = () => {
    const format = workflowRunDownloadFormat(props.documents);
    return format === "pdf" ? t().downloadAllPdf : format === "zip" ? t().downloadAllZip : t().downloadAll;
  };
  const formatOf = (document: PublicDocument) =>
    documentFormatLabel(document.artifacts.find((artifact) => artifact.key === document.primaryArtifactKey)?.mimeType);
  const next = () => (props.documents.hasMore && props.documents.nextOffset !== null ? props.documents.nextOffset : null);
  return (
    // a run that made no documents has no documents section
    <Show when={props.documents.total > 0 || props.loadMoreError}>
      <Section
        title={t().generatedDocuments}
        count={props.documents.total || undefined}
        actions={
          props.documents.total > 0
            ? [{ label: downloadAll(), icon: "download", disabled: props.downloadingAll, onClick: props.onDownloadAll }]
            : undefined
        }
        summary={props.loadMoreError}
        more={
          next() !== null
            ? { label: t().loadMoreDocuments, disabled: props.loadingMore, onClick: () => props.onLoadMore(next()!) }
            : undefined
        }
      >
        <Show when={props.documents.items.length > 0}>
          <For each={props.documents.items}>
            {(document) => (
              <Row
                mark={{ ...kindMark("documentTemplate", documentFileIcon(document)), kind: formatOf(document) }}
                lines={[document.filename, `${formatOf(document)} · ${document.number}`]}
                onOpen={() => {
                  if (props.downloadingDocumentId !== document.id) props.onDownload(document);
                }}
                end={
                  <Button
                    icon="download"
                    variant="ghost"
                    label={t().downloadNamed({ name: document.filename })}
                    busy={props.downloadingDocumentId === document.id}
                    onClick={() => props.onDownload(document)}
                  />
                }
              />
            )}
          </For>
        </Show>
      </Section>
    </Show>
  );
}
