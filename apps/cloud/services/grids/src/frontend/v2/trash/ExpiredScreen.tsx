import { query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Check,
  Chip,
  Dialog,
  Empty,
  Failed,
  Illustration,
  List,
  Loading,
  Notice,
  Pane,
  Prose,
  Row,
  SelectionBar,
  Tabs,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { ExpiredRecord } from "../../../v2/retention-contracts";
import GridsV2Frame, { TRASH } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { GRIDS_ACCENT, v2Paths } from "../paths";
import { TrashError } from "./api";
import { DESTROY_AT_ONCE, destroyExpired, draftKey, type ExpiredView, type Outcome, readExpired } from "./expired-api";
import { trashMessages } from "./messages";

export type ExpiredScreenProps = {
  base: BaseView;
  bases: BaseLink[];
  /** The page the server read; `null` while the review could not be read, with why (`failure`). */
  page: ExpiredView | null;
  failure?: { status: number; code: string };
  after?: string;
  /** The moment the server rendered and the viewer's time zone: a day of this year leaves its year out. */
  now: string;
  timeZone: string;
  /** The base's Code for the sidebar (`startBaseCode`); absent when the person does not see it. */
  code?: BaseCode;
};

/**
 * The trash's tab "Frist erreicht" (mockup cloud-dev/grids-frist-pruefen v1): the drafts of a base past their table's
 * period, rows as in the trash. Those who manage the base choose up to 20 and destroy them after a question; each row then
 * says what became of it. A reader sees the list alone. The address owns the page (`after`); the choice and the outcomes
 * belong to this page of the review and its generation.
 */
export default function ExpiredScreen(props: ExpiredScreenProps) {
  const locale = useLocale();
  const t = () => trashMessages.resolve([locale()]).t;
  const toast = useToast();
  const manages = () => props.base.permission === "admin";
  const [enabled, setEnabled] = createSignal(props.page !== null);
  const source = () => `${props.base.id}/${props.after ?? ""}`;
  const review = query.create({
    source,
    initial: { source: source(), data: props.page },
    enabled,
    load: (_source, { abortSignal }) => readExpired(props.base.id, props.after, abortSignal),
  });
  const [chosen, setChosen] = createSignal<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = createSignal<string>();
  const [outcomes, setOutcomes] = createSignal<ReadonlyMap<string, Outcome>>(new Map());
  const [sending, setSending] = createSignal(false);
  const [reloadFailed, setReloadFailed] = createSignal(false);
  const entries = () => review.data()?.entries ?? [];
  /** Why the review could not be read: the last read's answer, else the server's. */
  const failure = () => {
    const error = review.error();
    return error instanceof TrashError ? { status: error.status, code: error.code } : error ? undefined : props.failure;
  };
  // a page of an earlier review (the base changed since its cursor): only the first page reads again
  const moved = () => !!props.after && failure()?.status === 409 && failure()?.code !== "BASE_RESTORING";

  const yearOf = (at: string) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: props.timeZone }).format(new Date(at));
  // a day of this year as the mockup writes it ("02.12."), any other with its year
  const day = (at: string) =>
    new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      year: yearOf(at) === yearOf(props.now) ? undefined : "numeric",
      timeZone: props.timeZone,
    }).format(new Date(at));

  const outcomeOf = (entry: ExpiredRecord) => outcomes().get(draftKey(entry));
  const stopped = (outcome: Outcome | undefined) => outcome !== undefined && !outcome.ok && outcome.status === 503;
  /** Why a draft cannot be chosen now, or nothing: a hold keeps it, or this review already sent it (a stopped one goes again). */
  const unavailable = (entry: ExpiredRecord) => {
    const outcome = outcomeOf(entry);
    if (outcome && !stopped(outcome)) return outcome.ok ? t().expiredGone({ table: entry.tableLabel }) : said(outcome).word;
    if (entry.held) return t().heldUnavailable;
    if (chosen().size >= DESTROY_AT_ONCE && !chosen().has(draftKey(entry))) return t().atMost({ count: DESTROY_AT_ONCE });
    return undefined;
  };
  const free = createMemo(() =>
    entries().filter((entry) => {
      const outcome = outcomeOf(entry);
      return !entry.held && (!outcome || stopped(outcome));
    }),
  );

  const choose = (key: string, selected: boolean, range: boolean) => {
    const next = new Set(chosen());
    const keys = free().map(draftKey);
    const from = anchor();
    const span =
      range && from !== undefined && keys.includes(from) && keys.includes(key)
        ? keys.slice(Math.min(keys.indexOf(from), keys.indexOf(key)), Math.max(keys.indexOf(from), keys.indexOf(key)) + 1)
        : [key];
    for (const each of span) {
      if (!selected) next.delete(each);
      else if (next.size < DESTROY_AT_ONCE) next.add(each);
    }
    if (!range) setAnchor(key);
    setChosen(next);
  };
  const firstFree = () => free().slice(0, DESTROY_AT_ONCE).map(draftKey);
  const allChosen = () => chosen().size > 0 && chosen().size === Math.min(DESTROY_AT_ONCE, free().length);

  const send = async (keys: readonly string[]) => {
    const page = review.data();
    if (!page || sending() || !keys.length) return;
    const items = page.entries
      .filter((entry) => keys.includes(draftKey(entry)))
      .map(({ table, tableId, recordId, revision, deletionId }) => ({ table, tableId, recordId, revision, deletionId }));
    setSending(true);
    try {
      const answered = await destroyExpired(props.base.id, page.generation, items);
      setOutcomes((before) => new Map([...before, ...answered]));
      setChosen(new Set<string>());
    } catch (error) {
      const changed = error instanceof TrashError && error.status === 409;
      // one sentence; the toast's action reloads the list
      toast(error instanceof TrashError && error.busy ? t().busy : changed ? t().reviewChanged : t().destroyFailed, {
        status: "bad",
        action: { label: t().reloadList, onClick: () => void reload() },
      });
    } finally {
      setSending(false);
    }
  };
  const destroy = async () => {
    const keys = [...chosen()];
    const yes = await Dialog.confirm({
      title: t().destroyQuestion({ count: keys.length }),
      description: t().destroyDetail,
      confirm: t().destroy,
      cancel: t().cancel,
      danger: true,
    });
    if (yes) await send(keys);
  };
  // The outcomes stay until the list is read again: a reload that fails keeps the destroyed rows unchoosable and says so.
  const reload = async () => {
    setReloadFailed(false);
    setEnabled(true);
    await review.refresh();
    if (review.error()) return setReloadFailed(true);
    setOutcomes(new Map());
    setChosen(new Set<string>());
  };

  /** What became of a draft that stayed, in a word and what to do next where there is something. */
  const said = (outcome: Outcome): { word: string; more?: string } =>
    outcome.ok
      ? { word: "" }
      : outcome.code === "PURGE_HELD"
        ? { word: t().outHeld, more: t().outHeldMore }
        : outcome.code === "RECORD_CHANGED" || outcome.status === 404
          ? { word: t().outChanged, more: t().outChangedMore }
          : { word: outcome.status === 503 ? t().outStopped : t().outRefused };
  const chip = (entry: ExpiredRecord): JSX.Element => {
    const outcome = outcomeOf(entry);
    if (outcome && !outcome.ok) {
      // the word alone, so the title keeps its line on the phone; what to do next stands in the row's line
      return <Chip status={outcome.status === 503 ? "bad" : "warn"}>{said(outcome).word}</Chip>;
    }
    if (!outcome && entry.held) return <Chip icon="lock">{t().heldChip}</Chip>;
    return undefined;
  };
  const tally = () => {
    const all = [...outcomes().values()];
    const stoppedOnes = all.filter(stopped).length;
    return {
      done: all.filter((outcome) => outcome.ok).length,
      refused: all.filter((outcome) => !outcome.ok && !stopped(outcome)).length,
      stopped: stoppedOnes,
    };
  };
  const stoppedKeys = () =>
    entries()
      .filter((entry) => stopped(outcomeOf(entry)))
      .map(draftKey);

  const tabs = () => [
    { label: t().drafts, href: v2Paths.trash(props.base.id) },
    {
      label: t().expired,
      href: v2Paths.expired(props.base.id),
      current: true,
      count: review.data()?.records ? t().expiredTabCount({ count: review.data()?.records ?? 0 }) : undefined,
    },
    { label: t().bases, href: v2Paths.trashBases(undefined, props.base.id) },
  ];

  return (
    <GridsV2Frame base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables, props.code)} bases={props.bases} current={TRASH}>
      <Pane
        label={t().expired}
        print
        head={<Bar start={<Tabs label={t().trash} items={tabs()} />} />}
        status={
          <Show when={review.data()?.entries.length && !moved()}>
            <Bar
              start={
                <Show when={manages() && free().length}>
                  <Check
                    label={t().selectFirst({ count: Math.min(DESTROY_AT_ONCE, free().length) })}
                    checked={allChosen() ? true : chosen().size ? "mixed" : false}
                    onChange={(checked) => setChosen(new Set(checked ? firstFree() : []))}
                  />
                </Show>
              }
              end={<Text type="meta">{t().expiredCount({ records: review.data()?.records ?? 0, held: review.data()?.held ?? 0 })}</Text>}
            />
          </Show>
        }
      >
        {/* a page of an earlier review, at its first read or a later one: what it showed no longer counts, and reading it
            again would only repeat its cursor, so only the first page is offered */}
        <Show
          when={!moved()}
          fallback={
            <Notice tone="warn" actions={[{ label: t().fromStart, href: v2Paths.expired(props.base.id) }]}>
              {t().reviewMoved}
            </Notice>
          }
        >
          <Show
            when={review.data()}
            fallback={
              review.loading() || review.refreshing() ? (
                <Loading rows={3} lines={2} lead="mark" />
              ) : (
                <Failed
                  illustration={<Illustration name="error" />}
                  text={t().expiredFailed}
                  onRetry={() => {
                    setEnabled(true);
                    void review.refresh();
                  }}
                />
              )
            }
          >
            {(page) => (
              <>
                <Show
                  when={page().entries.length}
                  fallback={
                    // a later page can empty while its reader is on it; that says nothing about the others
                    <Empty
                      illustration={<Illustration name="done" />}
                      text={props.after ? t().emptyPage : t().expiredEmpty}
                      inlineAction={props.after ? undefined : { label: t().toRetention, href: v2Paths.settings(props.base.id) }}
                    />
                  }
                >
                  <Show when={reloadFailed()}>
                    <Notice tone="bad" actions={[{ label: t().reloadAgain, onClick: () => void reload() }]}>
                      {t().reloadFailed}
                    </Notice>
                  </Show>
                  <Show
                    when={outcomes().size}
                    fallback={
                      <Prose>
                        <Text type="meta">{manages() ? t().expiredHint : t().expiredHintRead}</Text>
                      </Prose>
                    }
                  >
                    <Notice
                      tone={tally().refused || tally().stopped ? "warn" : "neutral"}
                      title={t().outcome(tally())}
                      actions={
                        tally().stopped
                          ? [
                              { label: t().reloadList, onClick: () => void reload() },
                              // at most 20 at a time, the first in the list; the rest stay stopped for the next attempt
                              {
                                label: t().retryStopped({ count: Math.min(tally().stopped, DESTROY_AT_ONCE) }),
                                onClick: () => void send(stoppedKeys().slice(0, DESTROY_AT_ONCE)),
                              },
                            ]
                          : [{ label: t().reloadList, onClick: () => void reload() }]
                      }
                    >
                      {[tally().refused ? t().outcomeRefused : "", tally().stopped ? t().outcomeStopped : ""].filter(Boolean).join(" ")}
                    </Notice>
                  </Show>
                  <List label={t().expired}>
                    <For each={page().entries}>
                      {(entry) => {
                        const key = draftKey(entry);
                        const gone = () => outcomeOf(entry)?.ok === true;
                        const next = () => {
                          const outcome = outcomeOf(entry);
                          return outcome ? said(outcome).more : undefined;
                        };
                        return (
                          <Row
                            // a destroyed draft steps back: its title muted, in the row's weight, struck through
                            strong={!gone()}
                            value={key}
                            mark={{ icon: gone() ? "check" : "file-text", color: GRIDS_ACCENT }}
                            lines={[
                              gone() ? (
                                <Text muted>
                                  <s>{entry.title}</s>
                                </Text>
                              ) : (
                                entry.title
                              ),
                              gone()
                                ? t().expiredGone({ table: entry.tableLabel })
                                : next()
                                  ? t().expiredNext({ table: entry.tableLabel, next: next() ?? "" })
                                  : t().expiredLine({
                                      table: entry.tableLabel,
                                      deleted: day(entry.deletedAt),
                                      eligible: day(entry.eligibleAt),
                                    }),
                            ]}
                            select={
                              manages()
                                ? {
                                    selected: chosen().has(key),
                                    active: chosen().size > 0,
                                    unavailable: unavailable(entry),
                                    onChange: (selected, how) => choose(key, selected, how.range),
                                  }
                                : undefined
                            }
                            end={chip(entry)}
                          />
                        );
                      }}
                    </For>
                  </List>
                </Show>
                <Show when={props.after || page().next}>
                  <Bar
                    start={
                      props.after ? (
                        <Button variant="text" href={v2Paths.expired(props.base.id)}>
                          {t().first}
                        </Button>
                      ) : undefined
                    }
                    end={
                      page().next ? (
                        <Button variant="text" href={v2Paths.expired(props.base.id, page().next ?? undefined)}>
                          {t().next}
                        </Button>
                      ) : undefined
                    }
                  />
                </Show>
              </>
            )}
          </Show>
        </Show>
        <Show when={manages() && !moved()}>
          <SelectionBar
            count={chosen().size}
            actions={[{ label: t().destroy, icon: "trash-x", danger: true, onClick: () => void destroy(), busy: sending() }]}
            onClear={() => setChosen(new Set<string>())}
          />
        </Show>
      </Pane>
    </GridsV2Frame>
  );
}
