import { swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { DateInput, Digest, Empty, Failed, Illustration, Notice, Text } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { AutomationLogItem } from "../../../contracts";
import { type HistoryState, type MailCodeHistoryData, mailCodeHistoryHref } from "../../MailCodeHistory";
import { mailCodeHistoryMessages } from "../../mail-code-history-messages";
import { historyEffects, historyOutcome, historyReason, historyStateLabel } from "../../mail-code-history-words";
import { mailCodeV2Messages } from "../../mail-code-v2-messages";
import { mailRetry } from "../mail-failure-text";
import { DayPickPort, DetailLinkPort, DetailPort, NotePort, type PortTone, SectionPort } from "./mail-code.port";

/** Good states stay neutral; colour only for a problem (look rule 7). */
const outcomeTones: Record<AutomationLogItem["outcome"], PortTone> = {
  assigned: "neutral",
  effects: "neutral",
  skipped: "neutral",
  manual_change: "neutral",
  uncertain: "warn",
  nobody: "warn",
  failed: "bad",
};
const stateTone = (state: string): PortTone =>
  state === "failed" ? "bad" : state === "needs_attention" || state === "unsupported" || state === "indeterminate" ? "warn" : "neutral";

/**
 * The retired rules' history as a tab of the mailbox's Code page on UI v2 (mockup cloud-dev/m-mail-v2 v2, "06-code"):
 * the day, what the rules did on it, and the earlier runs. Read-only and rendered on the server; every choice is an
 * address, so reload and back return to the same day, entry and run.
 */
export default function MailCodeHistoryV2(props: { data: MailCodeHistoryData }): JSX.Element {
  const locale = useLocale();
  const t = () => mailCodeHistoryMessages.resolve([locale()]).t;
  const v = () => mailCodeV2Messages.resolve([locale()]).t;
  const href = (state: HistoryState) => mailCodeHistoryHref(props.data.codeHref, state);
  // opening an entry or a run keeps the pages shown, so the opened line stays on the page it was clicked on
  const current = (): HistoryState => ({
    day: props.data.day,
    before: props.data.before,
    entry: props.data.entry,
    runAfter: props.data.runAfter,
    run: props.data.run?.id ?? null,
  });
  // Days and times in UTC, as the step says beside the day
  const heading = () => dates.formatDate(new Date(`${props.data.day}T00:00:00Z`), { locale: locale(), timeZone: "UTC" });
  const time = (iso: string) => dates.formatTime(new Date(iso), { locale: locale(), timeZone: "UTC" });
  // a run's moment without its year, as the mockup's "26. Okt., 08:41": the runs are the recent ones
  const moment = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(
      new Date(iso),
    );
  const openRun = () => {
    const run = props.data.run;
    return run && !("failed" in run) ? run : null;
  };
  const retry = (title: string) => (
    <Notice tone="bad" actions={[{ label: t().tryAgain, icon: "refresh", onClick: () => swapPage(href(current())) }]}>
      {title}
    </Notice>
  );
  return (
    <>
      <DayPickPort
        field={
          // a picked day opens at once: the step is an address, so reload and back return to it
          <DateInput
            label={v().day}
            value={props.data.dayInvalid ? undefined : props.data.day}
            onInput={(value) => {
              if (value && value !== props.data.day) swapPage(href({ day: value }));
            }}
          />
        }
        hint={v().dayHint}
        error={props.data.dayInvalid ? t().dayInvalid : undefined}
      />
      <SectionPort
        title={t().log({ day: heading() })}
        count={props.data.items.length || undefined}
        more={
          <Show when={props.data.nextCursor}>
            {(cursor) => (
              <a href={href({ day: props.data.day, before: cursor(), runAfter: props.data.runAfter, run: props.data.run?.id ?? null })}>
                {t().older}
              </a>
            )}
          </Show>
        }
      >
        <Show
          when={props.data.items.length}
          fallback={<Empty illustration={<Illustration name="calendar" />} title={t().emptyTitle} titleLevel={3} text={t().empty} />}
        >
          <Digest
            timeline
            label={t().log({ day: heading() })}
            activity={props.data.items.map((item) => {
              const open = props.data.entry === item.id;
              const target = href({ ...current(), entry: open ? null : item.id });
              const tone = outcomeTones[item.outcome];
              return {
                id: item.id,
                actor: item.by.name,
                person: item.by.kind === "person" ? { name: item.by.name } : undefined,
                icon: "code",
                text: (
                  <>
                    <strong>{item.conversation.subject}</strong>{" "}
                    <Text tone={tone === "neutral" ? undefined : tone}>{historyOutcome(t(), item.outcome)}</Text>
                  </>
                ),
                at: item.at,
                time: time(item.at),
                description: item.effects.length ? historyEffects(t(), item) : undefined,
                href: target,
                open,
                onOpenChange: () => void swapPage(target),
                detail: () => (
                  <>
                    <Show when={item.reasons.length}>
                      <DetailPort label={t().why} lines={item.reasons.map((reason) => ({ text: historyReason(t(), reason) }))} />
                    </Show>
                    <Show when={item.undo.by}>{(by) => <NotePort>{t().undone({ name: by().name })}</NotePort>}</Show>
                    <DetailLinkPort href={item.conversation.href}>{t().openConversation}</DetailLinkPort>
                  </>
                ),
              };
            })}
          />
        </Show>
      </SectionPort>
      <Show when={!props.data.runsForbidden}>
        <SectionPort
          title={t().runs}
          count={props.data.runs?.items.length || undefined}
          more={
            <Show when={props.data.runs?.nextCursor}>
              {(cursor) => <a href={href({ ...current(), entry: null, runAfter: cursor(), run: null })}>{t().moreRuns}</a>}
            </Show>
          }
        >
          <Show when={props.data.run && "failed" in props.data.run}>{retry(t().runFailed)}</Show>
          <Show
            when={props.data.runs}
            fallback={
              <Failed
                illustration={<Illustration name="error" />}
                title={t().runsFailedTitle}
                titleLevel={3}
                {...mailRetry(locale())}
                onRetry={() => void swapPage(href(current()))}
              />
            }
          >
            {(runs) => (
              <Show
                when={runs().items.length}
                fallback={<Empty illustration={<Illustration name="welcome" />} title={t().noRunsTitle} titleLevel={3} text={t().noRuns} />}
              >
                <Digest
                  timeline
                  label={t().runs}
                  activity={runs().items.map((run) => {
                    const open = openRun()?.id === run.id;
                    const target = href({ ...current(), run: open ? null : run.id });
                    const tone = stateTone(run.state);
                    return {
                      id: run.id,
                      icon: "code",
                      text: (
                        <>
                          <strong>{run.name}</strong>{" "}
                          <Text tone={tone === "neutral" ? undefined : tone}>{historyStateLabel(t(), run.state)}</Text>
                        </>
                      ),
                      at: run.createdAt,
                      time: moment(run.createdAt),
                      description: run.failure ? (
                        <Text tone="bad">{run.failure.error ? `${run.failure.key}: ${run.failure.error}` : run.failure.key}</Text>
                      ) : undefined,
                      href: target,
                      open,
                      onOpenChange: () => void swapPage(target),
                      detail: () => (
                        <Show when={open && openRun()}>
                          {(opened) => (
                            <>
                              <DetailPort
                                label={t().steps({ count: opened().stepCount })}
                                lines={opened().steps.map((step) => ({
                                  text: step.error ? `${step.key}: ${step.error}` : step.key,
                                  state: { word: historyStateLabel(t(), step.state), tone: stateTone(step.state) },
                                }))}
                              />
                              <Show when={opened().stepCount > opened().steps.length}>
                                <NotePort>{t().moreSteps({ count: opened().stepCount - opened().steps.length })}</NotePort>
                              </Show>
                            </>
                          )}
                        </Show>
                      ),
                    };
                  })}
                />
              </Show>
            )}
          </Show>
        </SectionPort>
      </Show>
    </>
  );
}
