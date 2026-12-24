import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Check,
  createTypedFields,
  DateTimeInput,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  List,
  Loading,
  Notice,
  Row,
  Section,
  SegmentedControl,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { ShiftAssignment, UpcomingSlot, VenueDashboard } from "../../contracts";
import { formatDateKey, formatVenueSpan } from "../../time-format";
import { slotStaffingLabel } from "../_components/venue-workspace/schedule";
import { announceTaken, cancelAssignment, createActionKeys, leaveQuestion, takeShift } from "../_components/venue-workspace/shift-actions";
import { assignmentActionKey, FOLLOWING_WEEKS, slotActionKey } from "../_components/venue-workspace/shift-detail";
import { SIGNUP_PAGE_DAYS, visibleSignupSlots } from "../_components/venue-workspace/signup-slots";
import { defaultShiftRange, groupSlotsByDay, isSlotActive, readError } from "../_components/venue-workspace/utils";
import { shiftDate } from "../dashboard-query";
import { useVenueWords } from "./messages";
import { slotChip } from "./ShiftDetailPane";

type SlotPage = { startDate: string; slots: UpcomingSlot[] };

/** A moment as the venue's clock reads it: "2026-11-30T14:00". */
const clockAt = (instant: string, timeZone: string): string =>
  `${dates.formatDateKey(new Date(instant), { timeZone })}T${new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(instant))}`;

/** The instant of a moment in the venue's clock, or `null` while its day or time is missing. */
const instantAt = (clock: string, timeZone: string): Date | null =>
  clock ? new Date(dates.zonedDateTimeToInstant(clock, timeZone, { disambiguation: "compatible" })) : null;

const spanAt = (range: { start: string | null; end: string | null }, timeZone: string) => ({
  from: range.start ? clockAt(range.start, timeZone) : "",
  until: range.end ? clockAt(range.end, timeZone) : "",
});

/** The lengths "Dauer" offers: the end that many hours after the start. */
const DURATION_HOURS = [2, 4, 8] as const;

/**
 * Signing up: a shift from the list (14 days at a time, from today in the venue's time zone) or free time with a
 * note. A Leave keeps the dialog open; closing reports whether anything changed, so the page reloads its data.
 */
export default function SignupDialog(props: {
  open: boolean;
  dashboard: VenueDashboard;
  userId: string;
  close: (changed: boolean) => void;
}) {
  return (
    <Show when={props.open}>
      <SignupForm dashboard={props.dashboard} userId={props.userId} close={props.close} />
    </Show>
  );
}

function SignupForm(props: { dashboard: VenueDashboard; userId: string; close: (changed: boolean) => void }) {
  const { t, words } = useVenueWords();
  const locale = useLocale();
  const toast = useToast();
  const venue = () => props.dashboard.venue;
  const [mode, setMode] = createSignal<"shifts" | "free">(venue().signupMode === "free" ? "free" : "shifts");
  const [span, setSpan] = createSignal(spanAt(defaultShiftRange(), venue().timezone));
  const typed = createTypedFields();
  const [note, setNote] = createSignal("");
  const [onlyFree, setOnlyFree] = createSignal(true);
  const [followingWeeks, setFollowingWeeks] = createSignal(false);
  const [changed, setChanged] = createSignal(false);
  const [readKind, setReadKind] = createSignal<"refresh" | "retry" | "more">("refresh");
  const [error, setError] = createSignal<string | null>(null);
  const actions = createActionKeys((message) => toast(message, { status: "bad" }));
  const hasTemplates = () => props.dashboard.templates.some((template) => template.active);
  const pages = query.createInfinite<{ venueId: string; startDate: string }, SlotPage, string>({
    source: () => ({ venueId: venue().id, startDate: dates.formatDateKey(new Date(), { timeZone: venue().timezone }) }),
    isSameSource: (left, right) => left.venueId === right.venueId && left.startDate === right.startDate,
    enabled: () => mode() === "shifts" && hasTemplates(),
    loadPage: async (source, { cursor, abortSignal }) => {
      const startDate = cursor ?? source.startDate;
      const response = await apiClient.venues[":id"].dashboard.$get(
        { param: { id: source.venueId }, query: { slotStartDate: startDate, slotDays: String(SIGNUP_PAGE_DAYS) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadShiftsFailed);
      return { startDate, slots: (await response.json()).slots.filter(isSlotActive) };
    },
    getNextCursor: (page) => shiftDate(page.startDate, SIGNUP_PAGE_DAYS),
  });
  onCleanup(() => {
    pages.abort();
    actions.abortAll();
  });
  const refreshSlots = (kind: "refresh" | "retry" = "refresh") => {
    setReadKind(kind);
    return pages.refresh();
  };
  const loadMore = () => {
    setReadKind("more");
    return pages.loadMore();
  };
  // a read that failed beside rows on screen: the strip stays until a read works, also while its retry runs
  const readFailed = createMemo<boolean>((failed) => Boolean(pages.error()) || (pages.refreshing() && failed), false);
  const loaded = () => pages.pages().flatMap((page) => page.slots);
  const placeholderRows = () =>
    visibleSignupSlots(pages.pages().length ? loaded() : props.dashboard.slots.filter(isSlotActive), props.userId, onlyFree()).length;
  const morePlaceholderRows = () => Math.max(1, visibleSignupSlots(pages.pages().at(-1)?.slots ?? [], props.userId, onlyFree()).length);
  const slotPlaceholders = () =>
    placeholderRows() > 0 ? <Loading rows={placeholderRows()} lines={2} lead="mark" /> : <Text muted>{t().loadingShifts}</Text>;
  const days = () => groupSlotsByDay(visibleSignupSlots(loaded(), props.userId, onlyFree()));
  const through = () => {
    const last = pages.pages().at(-1);
    return last
      ? formatDateKey(shiftDate(last.startDate, SIGNUP_PAGE_DAYS - 1), locale(), { weekday: "short", day: "numeric", month: "short" })
      : "";
  };
  const own = (slot: UpcomingSlot): ShiftAssignment | undefined =>
    slot.assignments.find((assignment) => assignment.userId === props.userId);
  const take = (slot: UpcomingSlot) =>
    actions.run([slotActionKey(slot)], async (signal) => {
      const added = await takeShift(
        {
          venueId: venue().id,
          templateId: slot.template.id,
          date: slot.date,
          weeks: slot.template.date === null && followingWeeks() ? FOLLOWING_WEEKS + 1 : undefined,
        },
        signal,
        t(),
      );
      announceTaken(added, t(), (text, status) => toast(text, { status }));
      if (added > 0) props.close(true);
    });
  const leave = async (slot: UpcomingSlot, assignment: ShiftAssignment) => {
    if (!(await Dialog.confirm(leaveQuestion(assignment, venue().timezone, locale(), t())))) return;
    await actions.run([slotActionKey(slot), assignmentActionKey(assignment)], async (signal) => {
      await cancelAssignment({ venueId: venue().id, assignmentId: assignment.id }, signal, t().leaveShiftFailed);
      setChanged(true);
      toast(t().shiftLeft, { status: "ok" });
      await refreshSlots();
    });
  };
  /** The end a few hours after the start, in the venue's clock. */
  const endAfter = (hours: number) => {
    const start = instantAt(span().from, venue().timezone);
    if (start) setSpan({ ...span(), until: clockAt(new Date(start.getTime() + hours * 60 * 60_000).toISOString(), venue().timezone) });
  };
  /** The length "Dauer" shows as chosen: the one the span has now, if it is one of them. */
  const duration = () => {
    const start = instantAt(span().from, venue().timezone);
    const end = instantAt(span().until, venue().timezone);
    const hours = start && end ? (end.getTime() - start.getTime()) / (60 * 60_000) : 0;
    return DURATION_HOURS.find((each) => each === hours);
  };
  const freeSignup = mutation.create({
    mutation: async (json: { startsAt: string; endsAt: string; note: string | null }, { abortSignal }) => {
      const response = await apiClient.venues[":id"]["free-signup"].$post(
        { param: { id: venue().id }, json },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readError(response, t().signupFailed));
      toast(t().shiftTaken, { status: "ok" });
    },
    onError: (failure) => setError(failure.message || t().signupFailed),
  });
  const signUpFree = async () => {
    setError(null);
    // a day without its time, or a time without its day, asks for the other part at its field
    if (!typed.check()) return;
    const start = instantAt(span().from, venue().timezone);
    const end = instantAt(span().until, venue().timezone);
    if (!start || !end || end <= start) return setError(t().pickStartEnd);
    const outcome = await freeSignup.mutate({ startsAt: start.toISOString(), endsAt: end.toISOString(), note: note().trim() || null });
    if (outcome === "success") props.close(true);
  };
  return (
    <Dialog
      title={t().signUpForShift}
      open
      onOpenChange={(open) => {
        if (!open) props.close(changed());
      }}
      foot={
        <>
          <Button onClick={() => props.close(changed())}>{t().close}</Button>
          <Show when={mode() === "free"}>
            <Button variant="primary" icon="plus" mutation={freeSignup} failed={false} action={signUpFree}>
              {t().addFreeShift}
            </Button>
          </Show>
        </>
      }
    >
      <Show when={venue().signupMode === "both"}>
        <Field name="signup-kind" label={words().kind}>
          <SegmentedControl
            options={[
              { value: "shifts", label: t().shiftSlots, icon: "calendar-event" },
              { value: "free", label: t().freeTime, icon: "clock-plus" },
            ]}
            value={mode()}
            onChange={(value) => setMode(value === "free" ? "free" : "shifts")}
          />
        </Field>
      </Show>
      <Show
        when={mode() === "shifts"}
        fallback={
          <>
            <Show when={error()}>
              {(message) => (
                <Notice tone="bad" icon="alert-circle">
                  {message()}
                </Notice>
              )}
            </Show>
            {/* the span in the venue's clock: its start, how long it lasts, its end */}
            <typed.Fields>
              <Field name="from" label={t().freeFrom} required>
                <DateTimeInput value={span().from} onInput={(from) => setSpan({ ...span(), from })} timeZone={venue().timezone} />
              </Field>
              <Field name="duration" label={t().duration}>
                <SegmentedControl
                  options={DURATION_HOURS.map((hours) => ({
                    value: String(hours),
                    label: new Intl.NumberFormat(locale(), { style: "unit", unit: "hour", unitDisplay: "short" }).format(hours),
                  }))}
                  value={duration() === undefined ? undefined : String(duration())}
                  onChange={(value) => endAfter(Number(value))}
                />
              </Field>
              <Field name="until" label={t().freeUntil} required>
                <DateTimeInput value={span().until} onInput={(until) => setSpan({ ...span(), until })} timeZone={venue().timezone} />
              </Field>
            </typed.Fields>
            <Field name="note" label={t().note} optional={words().optional}>
              <Input multiline value={note()} onInput={setNote} />
            </Field>
          </>
        }
      >
        <Show
          when={hasTemplates()}
          fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noShiftsAvailableDescription} />}
        >
          <Check switch label={t().onlyFree} checked={onlyFree()} onChange={setOnlyFree} />
          <Check label={t().alsoFollowingWeeks({ count: FOLLOWING_WEEKS })} checked={followingWeeks()} onChange={setFollowingWeeks} />
          <Show when={!pages.loading()} fallback={slotPlaceholders()}>
            <Show
              when={pages.pages().length > 0}
              fallback={<Failed text={t().loadShiftsFailed} onRetry={() => void refreshSlots("retry")} />}
            >
              <For
                each={days()}
                fallback={
                  <Empty
                    illustration={<Illustration name="calendar" />}
                    text={
                      onlyFree() && loaded().length > 0
                        ? t().noFreeShiftsUntil({ date: through() })
                        : t().noShiftsUntil({ date: through() })
                    }
                  />
                }
              >
                {(day) => (
                  <Section
                    title={formatDateKey(day.date, locale(), { weekday: "long", day: "numeric", month: "long" })}
                    count={day.slots.length}
                  >
                    <List label={day.date}>
                      <For each={day.slots}>
                        {(slot) => (
                          <Row
                            mark={{ icon: "calendar-event", color: venue().accentColor }}
                            lines={[
                              slot.template.title,
                              `${formatVenueSpan(slot.startsAt, slot.endsAt, venue().timezone, locale())} · ${slotStaffingLabel(slot, t())}`,
                            ]}
                            end={own(slot) ? <Text type="meta">{t().joined}</Text> : slotChip(slot, t())}
                            action={
                              own(slot)
                                ? {
                                    label: t().leave,
                                    disabled: actions.pending(assignmentActionKey(own(slot)!)),
                                    onClick: () => void leave(slot, own(slot)!),
                                  }
                                : {
                                    label: t().join,
                                    icon: "user-plus",
                                    disabled: slot.full || actions.pending(slotActionKey(slot)),
                                    onClick: () => void take(slot),
                                  }
                            }
                          />
                        )}
                      </For>
                    </List>
                  </Section>
                )}
              </For>
              {/* the rows stay: a read that failed beside them is the compact strip, which also stays while its retry runs */}
              <Show
                when={pages.loadingMore()}
                fallback={
                  <Show when={readFailed()}>
                    <Notice
                      tone="bad"
                      actions={[
                        {
                          label: t().retry,
                          icon: "refresh",
                          onClick: () => void (readKind() === "more" ? loadMore() : refreshSlots("retry")),
                        },
                      ]}
                    >
                      {t().loadShiftsFailed}
                    </Notice>
                  </Show>
                }
              >
                <Loading rows={morePlaceholderRows()} lines={2} lead="mark" />
              </Show>
              <Bar
                start={
                  <Text type="meta" muted>
                    {t().shiftsUpTo({ count: visibleSignupSlots(loaded(), props.userId, onlyFree()).length, date: through() })}
                  </Text>
                }
                end={
                  <Button icon="chevrons-down" busy={pages.loadingMore()} onClick={() => void loadMore()}>
                    {t().loadMoreShifts}
                  </Button>
                }
              />
            </Show>
          </Show>
        </Show>
      </Show>
    </Dialog>
  );
}
