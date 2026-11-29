import { useLocale } from "@k2b/ui";
import { Button, Facts, Icon, Loading, Row, Section } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { documentFileIcon, documentFormatLabel } from "../documents/document-workspace-utils";
import type { PublicDocument } from "../documents/public-document-types";
import { kindMark } from "../frame/kind-marks";
import type { PublicWorkflowRun, PublicWorkflowStepRun, PublicWorkspaceWorkflowRunDetail } from "../workspace/workspace-public-state-model";
import { financialExportMessages } from "./financial-export-messages";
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
    <Section title={t().technicalDetails}>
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
    </Section>
  );
}

/** The run's inputs, label-left; a record it read opens from its name. A run without inputs has no inputs section. */
export function WorkflowRunInputsSection(props: { inputs: WorkflowRunInputRow[] }) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  return (
    <Show when={props.inputs.length > 0}>
      <section class="gf-dsec" aria-labelledby="gf-inputs">
        <h2 id="gf-inputs">{t().input}</h2>
        <dl class="gf-fl">
          <For each={props.inputs}>
            {(input) => (
              <>
                <dt>{input.label}</dt>
                <dd>
                  <Show when={input.href} fallback={input.display}>
                    {(href) => (
                      <a class="gf-lnk" href={href()}>
                        {input.display}
                      </a>
                    )}
                  </Show>
                </dd>
              </>
            )}
          </For>
        </dl>
      </section>
    </Show>
  );
}

/** A step's sign on the way: ✓ done, ✕ failed, ! for a person, – not run, ⏳ waiting, ▶ running; its word names it. */
const stepSign = (step: PublicWorkflowStepRun, locale: string): { icon: string; tone: string; label: string } => {
  const t = workflowMessages.resolve([locale]).t;
  const tone = workflowStepStatusTone(step.status);
  if (step.status === "needs_attention" || workflowStepIssueReason(step.outcome) !== null)
    return { icon: "alert-triangle", tone: "warn", label: workflowStepStatusLabel(step.status, locale) };
  if (tone === "error") return { icon: "x", tone: "bad", label: t.stepFailedState };
  if (step.status === "planned" || step.status === "indeterminate") return { icon: "minus", tone: "skip", label: t.stepSkipped };
  if (tone === "ok") return { icon: "check", tone: "ok", label: t.stepDone };
  if (step.status === "waiting") return { icon: "hourglass", tone: "warn", label: t.stepWaiting };
  return { icon: "player-play", tone: "run", label: t.stepRunning };
};

/** How long a step ran; a step that did not run (planned, undetermined) has no duration. */
const stepMs = (step: PublicWorkflowStepRun) =>
  step.status !== "planned" && step.status !== "indeterminate" && step.startedAt && step.finishedAt
    ? Math.max(0, new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime())
    : null;

/** Done steps of all, such as "2 von 4". */
const stepsCount = (steps: PublicWorkflowStepRun[], locale: string) => {
  const done = steps.filter((step) => workflowStepStatusTone(step.status) === "ok" && step.status !== "planned").length;
  return workflowMessages.resolve([locale]).t.stepsDoneOf({ done, total: steps.length });
};

/** The run's way as a timeline: each step's sign, what it did or what went wrong, then how long and where. */
export function WorkflowRunStepsSection(props: {
  steps: PublicWorkflowStepRun[];
  truncated: boolean;
  loading: boolean;
  onInspectExport?: (receiptId: string) => void;
}) {
  const locale = useLocale();
  const t = () => workflowMessages.resolve([locale()]).t;
  return (
    // a run without step details has no steps section
    <Show when={props.steps.length > 0 || props.loading}>
      <section class="gf-dsec" aria-labelledby="gf-steps">
        <h2 id="gf-steps">
          {t().steps}
          <Show when={props.steps.length > 0}>
            <em>{stepsCount(props.steps, locale())}</em>
          </Show>
        </h2>
        <Show when={props.truncated}>
          <p class="gf-note">{t().stepsTruncated}</p>
        </Show>
        <Show when={props.steps.length > 0} fallback={<Loading rows={3} lines={2} />}>
          <ol class="gf-tl">
            <For each={props.steps}>
              {(step) => {
                const error = () => workflowStepErrorMessage(step.outcome, locale());
                const summary = () => workflowStepOutcomeSummary(step.outcome, locale());
                const effects = () =>
                  (step.action ? workflowStepPlannedEffects(step.outcome, locale()) : [])
                    .map((effect) => (effect.detail ? `${effect.title} · ${effect.detail}` : effect.title))
                    .join(" · ");
                const name = () => (step.sourcePath.length > 0 ? step.sourcePath.join(".") : step.key);
                const sign = () => stepSign(step, locale());
                const skipped = () => sign().tone === "skip";
                // how long it ran and where; a step that did not run has neither
                const where = () =>
                  skipped()
                    ? ""
                    : [durationText(stepMs(step), locale()), ...(error() || summary() || effects() ? [name()] : [])]
                        .filter((part) => part !== "–")
                        .join(" · ");
                return (
                  <li class="gf-tli">
                    <span class="gf-sys" data-tone={sign().tone} role="img" aria-label={sign().label}>
                      <Icon name={sign().icon} />
                    </span>
                    <div>
                      {/* a failed step names itself and what went wrong; a done one what it did */}
                      <p classList={{ "gf-off": skipped() }}>
                        <Show when={error()} fallback={summary() || effects() || name()}>
                          {(message) => (
                            <>
                              <b>{name()}</b>: {message()}
                            </>
                          )}
                        </Show>
                      </p>
                      <Show when={where()}>
                        <small>{where()}</small>
                      </Show>
                      <Show when={step.documentConfirmation && props.onInspectExport}>
                        <span class="gf-stepact">
                          <Button
                            icon="file-check"
                            onClick={() => {
                              if (step.documentConfirmation) props.onInspectExport?.(step.documentConfirmation.receiptId);
                            }}
                          >
                            {financialExportMessages.resolve([locale()]).t.title}
                          </Button>
                        </span>
                      </Show>
                    </div>
                  </li>
                );
              }}
            </For>
          </ol>
        </Show>
      </section>
    </Show>
  );
}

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
