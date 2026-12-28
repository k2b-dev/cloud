import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Choice,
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
  Presets,
  Row,
  Text,
  usePhone,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "../../api/client";
import {
  ALREADY_SIGNED_UP,
  FREE_SIGNUP_DISABLED,
  SHIFT_ENDED,
  type ShiftAssignment,
  type UpcomingSlot,
  type VenueDashboard,
} from "../../contracts";
import { formatDateKey, formatVenueTimeRange } from "../../time-format";
import { slotStaffingLabel } from "../_components/venue-workspace/schedule";
import { cancelAssignment, createActionKeys, leaveQuestion, takeShift } from "../_components/venue-workspace/shift-actions";
import { assignmentActionKey, slotActionKey } from "../_components/venue-workspace/shift-detail";
import { SIGNUP_PAGE_DAYS, signupSlots } from "../_components/venue-workspace/signup-slots";
import { defaultShiftRange, isSlotActive, readRefusal, sendChange } from "../_components/venue-workspace/utils";
import { shiftDate } from "../dashboard-query";
import { useVenueWords } from "./messages";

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

/** A day in the list and in what stands below it: "Mon, Dec 28". */
const DAY = { weekday: "short", day: "numeric", month: "short" } as const;

/** How long a button that changed its meaning takes no press: longer than the pause in a double click. */
const SETTLE_MS = 600;

/** The most a note holds, as the server reads it. */
const NOTE_MAX = 500;

/** The lengths "Dauer" offers: the end that many hours after the start. */
const DURATION_HOURS = [2, 4, 8] as const;

/**
 * Signing up: a free place of a shift from the plan (14 days at a time, from today in the venue's time zone) or a time
 * of one's own with a note. Taking and leaving a shift keep the dialog open; closing reports whether anything changed,
 * so the page reloads its data.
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
  const phone = usePhone();
  const venue = () => props.dashboard.venue;
  const [mode, setMode] = createSignal<"shifts" | "free">(venue().signupMode === "free" ? "free" : "shifts");
  const [span, setSpan] = createSignal(spanAt(defaultShiftRange(), venue().timezone));
  const typed = createTypedFields();
  const [note, setNote] = createSignal("");
  const [changed, setChanged] = createSignal(false);
  const [readKind, setReadKind] = createSignal<"refresh" | "more">("refresh");
  // what went wrong with a shift of the plan and with a time of one's own; each stands only beside its own part
  const [planError, setPlanError] = createSignal<string>();
  const [freeError, setFreeError] = createSignal<string>();
  const [spanError, setSpanError] = createSignal<string>();
  const actions = createActionKeys(setPlanError);
  const hasTemplates = () => props.dashboard.templates.some((template) => template.active);
  const pages = query.createInfinite<{ venueId: string; startDate: string }, SlotPage, string>({
    source: () => ({ venueId: venue().id, startDate: dates.formatDateKey(new Date(), { timeZone: venue().timezone }) }),
    isSameSource: (left, right) => left.venueId === right.venueId && left.startDate === right.startDate,
    enabled: () => venue().signupMode !== "free" && hasTemplates(),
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
  // A row takes and leaves a shift with the same button, and the question before leaving closes over the rows. So a press
  // that began for the one never does the other: the row stays busy for a moment once its button says something else,
  // no row acts right after the question closed, the second click of a double click does nothing, and a key that is held
  // presses a button once.
  let doubled = false;
  let askedAt = Number.NEGATIVE_INFINITY;
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MS));
  const leftover = () => doubled || performance.now() - askedAt < SETTLE_MS;
  onMount(() => {
    // the browser marks the repeats of a held key itself, and would click the button again for each
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.repeat && event.target instanceof Element && event.target.closest("button"))
        event.preventDefault();
    };
    // before the row's own handler, which gets no event
    const click = (event: MouseEvent) => {
      doubled = event.detail > 1;
    };
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", keyDown, true);
    onCleanup(() => {
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", keyDown, true);
    });
  });
  onCleanup(() => {
    pages.abort();
    actions.abortAll();
  });
  const refreshSlots = () => {
    setReadKind("refresh");
    return pages.refresh();
  };
  const loadMore = () => {
    setReadKind("more");
    return pages.loadMore();
  };
  // a read that failed beside rows on screen: its words stay until a read works, also while its retry runs
  const readFailed = createMemo<boolean>((failed) => Boolean(pages.error()) || (pages.refreshing() && failed), false);
  // Every shift that was free once while the dialog is open keeps its row: one taken here offers its way out, and one
  // that someone else took meanwhile says so, instead of moving the rows below it under the pointer.
  const offered = new Set<string>();
  const slots = createMemo(() => {
    const loaded = pages.pages().flatMap((page) => page.slots);
    for (const slot of signupSlots(loaded, props.userId)) offered.add(slotActionKey(slot));
    return new Map(loaded.map((slot) => [slotActionKey(slot), slot] as const).filter(([key]) => offered.has(key)));
  });
  // rows by their key, so a read that brings the same shifts again keeps each row and the focus in it
  const slotKeys = createMemo(() => [...slots().keys()]);
  // taken here, while the read that brings the new sign-up is on its way
  const [taken, setTaken] = createSignal<ReadonlySet<string>>(new Set());
  const placeholderRows = () => Math.max(1, signupSlots(props.dashboard.slots.filter(isSlotActive), props.userId).length);
  const day = (date: string) => formatDateKey(date, locale(), DAY);
  const through = () => {
    const last = pages.pages().at(-1);
    return last ? day(shiftDate(last.startDate, SIGNUP_PAGE_DAYS - 1)) : "";
  };
  const own = (slot: UpcomingSlot): ShiftAssignment | undefined =>
    slot.assignments.find((assignment) => assignment.userId === props.userId);
  /** The change of a shift that failed last: the person wanted to have it (`joined`) or not to have it. */
  const [failedChange, setFailedChange] = createSignal<{ key: string; joined: boolean }>();
  // What went wrong stands until a read shows the shift the way the person wanted it: a change whose answer got lost can
  // still have been made, and so can one that is refused because an earlier try made it.
  createEffect(() => {
    const change = failedChange();
    if (!change) return;
    const slot = slots().get(change.key);
    if ((slot !== undefined && own(slot) !== undefined) !== change.joined) return;
    setFailedChange(undefined);
    setPlanError(undefined);
  });
  const joined = (slot: UpcomingSlot) => own(slot) !== undefined || taken().has(slotActionKey(slot));
  /** Refused, or nobody knows whether it happened: read again who has which shift, here and on the page. */
  const readAfterFailure = () => {
    setChanged(true);
    return refreshSlots();
  };
  const take = async (slot: UpcomingSlot) => {
    if (leftover()) return;
    const key = slotActionKey(slot);
    setPlanError(undefined);
    const done = await actions.run([key], async (signal) => {
      await takeShift({ venueId: venue().id, templateId: slot.template.id, date: slot.date, title: slot.template.title }, signal, t());
      setChanged(true);
      setTaken((current) => new Set([...current, key]));
      toast(t().shiftTaken, { status: "ok" });
      await refreshSlots();
      if (!pages.error()) setTaken((current) => new Set([...current].filter((entry) => entry !== key)));
      await settle();
    });
    if (done || planError() === undefined) return;
    setFailedChange({ key, joined: true });
    await readAfterFailure();
  };
  const leave = async (slot: UpcomingSlot, assignment: ShiftAssignment) => {
    if (leftover()) return;
    const agreed = await Dialog.confirm(leaveQuestion(assignment, venue().timezone, locale(), t()));
    askedAt = performance.now();
    if (!agreed) return;
    setPlanError(undefined);
    const done = await actions.run([slotActionKey(slot), assignmentActionKey(assignment)], async (signal) => {
      await cancelAssignment({ venueId: venue().id, assignmentId: assignment.id }, signal, t().leaveShiftFailed, t().changeUnclear);
      setChanged(true);
      toast(t().shiftLeft, { status: "ok" });
      await refreshSlots();
      await settle();
    });
    if (done || planError() === undefined) return;
    setFailedChange({ key: slotActionKey(slot), joined: false });
    await readAfterFailure();
  };
  /** What a row says about its places: how many are free, that the person has one, or that none is left. */
  const places = (slot: UpcomingSlot) => {
    if (joined(slot)) return t().joined;
    if (slot.full) return t().fullMeanwhile;
    return slot.maxPeople === null ? slotStaffingLabel(slot, t()) : t().freePlaces({ count: slot.maxPeople - slot.assignedCount });
  };
  const deed = (slot: UpcomingSlot) => {
    const assignment = own(slot);
    if (assignment)
      return {
        label: t().leave,
        busy: actions.pending(slotActionKey(slot)) || actions.pending(assignmentActionKey(assignment)),
        onClick: () => void leave(slot, assignment),
      };
    if (joined(slot)) return { label: t().leave, busy: true, onClick: () => {} };
    if (slot.full) return undefined;
    return { label: t().take, busy: actions.pending(slotActionKey(slot)), onClick: () => void take(slot) };
  };
  /** The end a few hours after the start, in the venue's clock. */
  const endAfter = (hours: number) => {
    const start = instantAt(span().from, venue().timezone);
    if (start) changeSpan({ ...span(), until: clockAt(new Date(start.getTime() + hours * 60 * 60_000).toISOString(), venue().timezone) });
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
      const response = await sendChange(
        apiClient.venues[":id"]["free-signup"].$post({ param: { id: venue().id }, json }, { init: { signal: abortSignal } }),
        abortSignal,
        t().changeUnclear,
      );
      if (response.ok) return toast(t().ownTimeEntered, { status: "ok" });
      const refusal = await readRefusal(response, t().signupFailed);
      // what is wrong with the time itself stands at its field; every reason without a code keeps the server's words
      if (refusal.code === SHIFT_ENDED) return void setSpanError(t().freeTimeOver);
      if (refusal.code === ALREADY_SIGNED_UP) return void setSpanError(t().freeTimeTaken);
      throw new Error(refusal.code === FREE_SIGNUP_DISABLED ? t().ownTimeDisabled : refusal.message);
    },
    onError: (failure) => {
      // without an answer it may have been entered, so the page reads again once the dialog closes
      setChanged(true);
      setFreeError(failure.message || t().signupFailed);
    },
  });
  const signUpFree = async () => {
    setFreeError(undefined);
    setSpanError(undefined);
    // a day without its time, or a time without its day, asks for the other part at its field
    if (!typed.check()) return;
    const start = instantAt(span().from, venue().timezone);
    const end = instantAt(span().until, venue().timezone);
    if (!start || !end || end <= start) return void setSpanError(t().pickStartEnd);
    const outcome = await freeSignup.mutate({ startsAt: start.toISOString(), endsAt: end.toISOString(), note: note().trim() || null });
    if (outcome === "success" && spanError() === undefined) props.close(true);
  };
  const changeSpan = (next: { from: string; until: string }) => {
    setSpanError(undefined);
    setSpan(next);
  };
  const plan = () => (
    <Show
      when={hasTemplates()}
      fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noShiftsAvailableDescription} />}
    >
      <Show when={!pages.loading()} fallback={<Loading rows={placeholderRows()} lines={2} />}>
        <Show when={pages.pages().length > 0} fallback={<Failed text={t().loadShiftsFailed} onRetry={() => void refreshSlots()} />}>
          <Show
            when={slotKeys().length > 0}
            fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noFreeShiftsUntil({ date: through() })} />}
          >
            <List label={t().freeShifts}>
              <For each={slotKeys()}>
                {(key) => (
                  <Show when={slots().get(key)}>
                    {(slot) => (
                      <Row
                        lines={[
                          `${day(slot().date)} · ${slot().template.title}`,
                          `${formatVenueTimeRange(slot().startsAt, slot().endsAt, venue().timezone, locale())} · ${places(slot())}`,
                        ]}
                        action={deed(slot())}
                        actionBeside
                      />
                    )}
                  </Show>
                )}
              </For>
            </List>
          </Show>
          {/* a read that failed says so in this line, whose button then tries it again: the rows above stay where they are */}
          <Bar
            start={
              <Show
                when={readFailed()}
                fallback={
                  <Text type="meta" muted>
                    {t().shiftsUpTo({ count: signupSlots([...slots().values()], props.userId).length, date: through() })}
                  </Text>
                }
              >
                <Text type="meta" tone="bad" icon="alert-circle">
                  {t().loadMoreFailed}
                </Text>
              </Show>
            }
            end={
              <Button
                icon={readFailed() ? "refresh" : "chevrons-down"}
                busy={pages.loadingMore() || (readFailed() && pages.refreshing())}
                onClick={() => void (readFailed() && readKind() === "refresh" ? refreshSlots() : loadMore())}
              >
                {readFailed() ? t().retry : t().loadMoreShifts}
              </Button>
            }
          />
        </Show>
      </Show>
    </Show>
  );
  // the span in the venue's clock: its start and its end, which a usual length sets too
  const fromField = () => (
    <Field name="from" label={t().freeFrom} required hint={t().venueClock({ timezone: venue().timezone })}>
      <DateTimeInput value={span().from} onInput={(from) => changeSpan({ ...span(), from })} timeZone={venue().timezone} />
    </Field>
  );
  const untilField = () => (
    <Field name="until" label={t().freeUntil} required hint={t().untilHint} error={spanError()}>
      <Presets
        label={t().duration}
        options={DURATION_HOURS.map((hours) => ({
          value: String(hours),
          label: new Intl.NumberFormat(locale(), { style: "unit", unit: "hour", unitDisplay: "short" }).format(hours),
        }))}
        value={duration() === undefined ? undefined : String(duration())}
        onPick={(value) => endAfter(Number(value))}
      >
        <DateTimeInput value={span().until} onInput={(until) => changeSpan({ ...span(), until })} timeZone={venue().timezone} />
      </Presets>
    </Field>
  );
  const ownTime = () => (
    <>
      <typed.Fields>
        {/* on the phone below each other: a day and its time need the whole line */}
        <Show
          when={phone()}
          fallback={
            <Field.Row>
              {fromField()}
              {untilField()}
            </Field.Row>
          }
        >
          {fromField()}
          {untilField()}
        </Show>
      </typed.Fields>
      <Field.Row
        end={
          <Button variant="primary" icon="plus" mutation={freeSignup} failed={false} action={signUpFree}>
            {t().addFreeShift}
          </Button>
        }
      >
        <Field name="note" label={t().ownTimeNote} optional={words().optional}>
          <Input value={note()} onInput={setNote} maxLength={NOTE_MAX} />
        </Field>
      </Field.Row>
    </>
  );
  const problem = () => (mode() === "shifts" ? planError() : freeError());
  return (
    <Dialog
      title={t().signUpForShift}
      wide
      open
      onOpenChange={(open) => {
        if (!open) props.close(changed());
      }}
      status={problem() === undefined ? undefined : <Text tone="bad">{problem()}</Text>}
      foot={<Button onClick={() => props.close(changed())}>{t().close}</Button>}
    >
      <Show when={venue().signupMode === "both"} fallback={mode() === "shifts" ? plan() : ownTime()}>
        <Choice
          name="signup-kind"
          label={t().signupQuestion}
          cards
          options={[
            { value: "shifts", label: t().shiftSlots, meta: t().shiftSlotsHint, mark: { icon: "calendar-event" } },
            { value: "free", label: t().ownTime, meta: t().ownTimeHint, mark: { icon: "clock-plus" } },
          ]}
          value={mode()}
          onChange={(value) => setMode(value === "free" ? "free" : "shifts")}
        />
        <Field.Swap shown={mode()} versions={{ shifts: plan(), free: ownTime() }} />
      </Show>
    </Dialog>
  );
}
