import { type DateContext, dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Choice,
  createTypedFields,
  DateTimeInput,
  Dialog,
  Facts,
  Field,
  Input,
  openDialog,
  Select,
  Text,
  useLocale,
  usePhone,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { CalendarEvent } from "../../app-integration-contracts";
import type { MailDraft } from "../../contracts";
import { endedBy, isUnanswered, LOST_ANSWER_READ_MS, NEVER_SENT, readApiError, readApiFailure } from "./api-response";
import { mailComposerMessages } from "./mail-composer-messages";

const TITLE_MAX = 200;
const LOCATION_MAX = 500;

/** The next full hour, for one hour. */
const defaultRange = (): { startsAt: Date; endsAt: Date } => {
  const start = new Date(Date.now() + 60 * 60_000);
  start.setMinutes(0, 0, 0);
  return { startsAt: start, endsAt: new Date(start.getTime() + 60 * 60_000) };
};

type NewEvent = { spaceId: string; title: string; location?: string; startsAt: string; endsAt: string };
const sameWords = (one: NewEvent, other: NewEvent) => JSON.stringify(one) === JSON.stringify(other);
const sameEvent = (event: CalendarEvent, sent: NewEvent | CalendarEvent) =>
  event.spaceId === sent.spaceId &&
  event.title === sent.title &&
  (event.location ?? "") === (sent.location ?? "") &&
  Date.parse(event.startsAt) === Date.parse(sent.startsAt) &&
  Date.parse(event.endsAt) === Date.parse(sent.endsAt);

/**
 * What the tries for a draft may have left on the server. The composer keeps it as long as the draft is open, so a dialog
 * that is opened again goes on with the same event and the same invitation instead of making a second one.
 */
export type CalendarInvitationTries = {
  /** The ID of the new event, whatever its words: the server makes one event under it, never a second. */
  eventRequest: string;
  /** What went out under that ID and was made, or may have been: the event with other words than those on the screen, perhaps. */
  sent: NewEvent[];
  /** Whether the event is certainly there: other words are another event then. */
  made: boolean;
  /** The key of each invitation, by event: the server gives an invitation it made already back under it. */
  invitations: Map<string, { event: CalendarEvent; key: string; maybeAttached: boolean }>;
  /** An invitation may be in the draft without the composer showing it. */
  unread: boolean;
};
const newEventRequest = () => ({ eventRequest: crypto.randomUUID(), sent: [], made: false });
export const newCalendarInvitationTries = (): CalendarInvitationTries => ({ ...newEventRequest(), invitations: new Map(), unread: false });

/** What a request that did not work leaves behind: its reason, and whether the server may have done it all the same. */
const readOutcome = async (response: { status: number; clone: () => Pick<Response, "json"> } | undefined, fallback: string) => {
  const { message, code } = response ? await readApiFailure(response.clone(), fallback) : { message: fallback, code: null };
  const unanswered = !response || code === "IDEMPOTENCY_IN_PROGRESS" || (await isUnanswered(response));
  return { message, code, unanswered, maybeDone: unanswered || (response.status >= 500 && !NEVER_SENT.includes(code)) };
};

/**
 * Invites to an event: one that is in a Space already, or a new one, which is made in the Space and then attached to
 * the draft. Both happen once: a try that got no answer is repeated under the same request, also with corrected words,
 * and once the event is there, only the invitation is tried again.
 */
function MailComposerCalendarDialog(props: {
  mailboxId: string;
  draftId: string;
  recipientCount: number;
  dateConfig: DateContext;
  tries: CalendarInvitationTries;
  close: (value: MailDraft | null) => void;
}): JSX.Element {
  const locale = useLocale();
  const phone = usePhone();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const timeZone = props.dateConfig.timeZone ?? "UTC";
  /** A moment as the reader's clock shows it, "2026-11-30T14:00", and back. */
  const clockAt = (moment: Date) => dates.instantToZonedInput(moment, timeZone);
  const instantAt = (clock: string) => (clock ? dates.zonedDateTimeToInstant(clock, timeZone, { disambiguation: "compatible" }) : null);
  // the words of an event that may be there already, so opening the dialog again asks for the same one
  const before = props.tries.sent.at(-1);
  const defaults = before ? { startsAt: new Date(before.startsAt), endsAt: new Date(before.endsAt) } : defaultRange();
  const [mode, setMode] = createSignal<"existing" | "create">("existing");
  const [spaceId, setSpaceId] = createSignal(before?.spaceId ?? "");
  const [eventId, setEventId] = createSignal("");
  /** The new event once it is in the Space: it stays as it was made, only its invitation is still to come. */
  const [created, setCreated] = createSignal<CalendarEvent>();
  const [title, setTitle] = createSignal(before?.title ?? "");
  const [location, setLocation] = createSignal(before?.location ?? "");
  const [startsAt, setStartsAt] = createSignal(clockAt(defaults.startsAt));
  const [endsAt, setEndsAt] = createSignal(clockAt(defaults.endsAt));
  const typed = createTypedFields();
  const [timeError, setTimeError] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const destinationQuery = query.create({
    source: () => props.mailboxId,
    // the dialog mounts when the person opens it: nothing of it is in the page's first picture
    enabled: () => true,
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["calendar-destinations"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().spacesLoadFailed));
      return response.json();
    },
  });
  const spaces = () => destinationQuery.data()?.items ?? [];
  createEffect(() => {
    const value = destinationQuery.data();
    if (value && !spaceId()) setSpaceId(value.selectedSpaceId ?? value.items[0]?.id ?? "");
  });
  const eventQuery = query.create({
    source: spaceId,
    enabled: () => Boolean(spaceId()),
    load: async (nextSpaceId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["calendar-events"].$get(
        { param: { mailboxId: props.mailboxId }, query: { spaceId: nextSpaceId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().eventsLoadFailed));
      return response.json();
    },
  });
  // nothing of the last Space while the next one's events load
  const events = createMemo(() => (eventQuery.loading() || eventQuery.error() ? [] : (eventQuery.data() ?? [])));
  // the event whose invitation is still open comes first
  createEffect(() => setEventId((events().find((event) => props.tries.invitations.has(event.id)) ?? events()[0])?.id ?? ""));

  const found = (event: CalendarEvent, as: NewEvent) => {
    Object.assign(props.tries, { sent: [as], made: true });
    return { event, as };
  };
  /** Makes the event, or finds the one an earlier try made; `as` is what was sent for it. */
  const createEvent = async (wanted: NewEvent, signal: AbortSignal, again = true): Promise<{ event: CalendarEvent; as: NewEvent }> => {
    const { tries } = props;
    if (tries.made && !tries.sent.some((version) => sameWords(version, wanted))) Object.assign(tries, newEventRequest());
    const versions = [wanted, ...tries.sent.filter((version) => !sameWords(version, wanted))];
    for (const version of versions) {
      const response = await apiClient.mailboxes[":mailboxId"]["calendar-events"]
        .$post(
          { param: { mailboxId: props.mailboxId }, json: version },
          { headers: { "X-Request-Id": tries.eventRequest }, init: { signal } },
        )
        .catch(() => undefined);
      if (response?.ok) return found(await response.json(), version);
      const failure = await readOutcome(response, t().eventCreateFailed);
      if (failure.maybeDone) tries.sent = [...tries.sent.filter((other) => !sameWords(other, version)), version];
      if (failure.unanswered) throw new Error(t().eventCreateUnclear);
      // an earlier version was sent under this ID, so the next round asks for that one
      if (failure.code === "IDEMPOTENCY_CONFLICT") continue;
      if (failure.code === "IDEMPOTENCY_UNCERTAIN") break;
      throw new Error(failure.message);
    }
    // the server gives no answer under this ID any more, so the calendar says whether the event is there
    for (const version of versions) {
      const limit = AbortSignal.any([signal, AbortSignal.timeout(LOST_ANSWER_READ_MS)]);
      const read = apiClient.mailboxes[":mailboxId"]["calendar-events"]
        .$get({ param: { mailboxId: props.mailboxId }, query: { spaceId: version.spaceId } }, { init: { signal: limit } })
        .then(async (response) => (response.ok ? await response.json() : undefined));
      const events = await endedBy(limit, read).catch(() => undefined);
      if (!events) throw new Error(t().eventCreateUnclear);
      const event = events.find((candidate) => sameEvent(candidate, version));
      if (event) return found(event, version);
    }
    if (!again) throw new Error(t().eventCreateUnclear);
    Object.assign(tries, newEventRequest());
    return createEvent(wanted, signal, false);
  };

  const madeHere = (event: CalendarEvent) => props.tries.sent.some((version) => sameEvent(event, version));
  /** An invitation that may be attached already: until that is certain, nothing else can be chosen, only the same again. */
  const [maybeAttached, setMaybeAttached] = createSignal(false);
  const attachInvitation = async (event: CalendarEvent, signal: AbortSignal, again = true): Promise<MailDraft> => {
    const { tries } = props;
    /** The key is of no use any more. Where an invitation may be attached under it, the person decides about another one. */
    const drop = (maybeAttached: boolean | undefined) => {
      tries.invitations.delete(event.id);
      setMaybeAttached(false);
      if (maybeAttached) throw new Error(t().invitationChanged);
    };
    const earlier = tries.invitations.get(event.id);
    // under its key the server would give back the invitation to the event as it was then
    if (earlier && !sameEvent(event, earlier.event)) drop(earlier.maybeAttached);
    const invitation = tries.invitations.get(event.id) ?? { event, key: crypto.randomUUID(), maybeAttached: false };
    tries.invitations.set(event.id, invitation);
    const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["calendar-invitation"]
      .$post(
        { param: { mailboxId: props.mailboxId, draftId: props.draftId }, json: { itemId: event.id, idempotencyKey: invitation.key } },
        { init: { signal } },
      )
      .catch(() => undefined);
    if (response?.ok) {
      tries.invitations.delete(event.id);
      tries.unread = false;
      // the next new event is another one, also with the same words
      if (madeHere(event)) Object.assign(tries, newEventRequest());
      return response.json();
    }
    const failure = await readOutcome(response, t().invitationAttachFailed);
    // Only these two need a new key; under any other answer, such as a draft that changed, the old one finds the
    // invitation that is there. "Uncertain" is a key under which none was ever handed out, so none is attached.
    const used = failure.code === "IDEMPOTENCY_CONFLICT";
    if (used || failure.code === "IDEMPOTENCY_UNCERTAIN") {
      drop(used && invitation.maybeAttached);
      if (again) return attachInvitation(event, signal, false);
    }
    // an event that was deleted does not come back under its ID
    if (response?.status === 404 && madeHere(event)) Object.assign(tries, newEventRequest());
    if (failure.maybeDone) {
      invitation.maybeAttached = true;
      tries.unread = true;
      setMaybeAttached(true);
    }
    const reason = failure.unanswered ? t().invitationAttachUnclear : failure.message;
    throw new Error(maybeAttached() ? `${reason.replace(/[^.!?]$/, "$&.")} ${t().invitationOnlyOne}` : reason);
  };
  const attachMutation = mutation.create<MailDraft, CalendarEvent | { startsAt: string; endsAt: string }>({
    mutation: async (input, { abortSignal }) => {
      if ("id" in input) return attachInvitation(input, abortSignal);
      let event = created();
      if (!event) {
        const wanted = { spaceId: spaceId(), title: title().trim(), location: location().trim() || undefined, ...input };
        const made = await createEvent(wanted, abortSignal);
        event = made.event;
        setCreated(event);
        // the person decides about the invitation once they know what the event is like
        if (made.as !== wanted) {
          setSpaceId(event.spaceId);
          throw new Error(t().eventMadeAsFirstSent);
        }
      }
      return attachInvitation(event, abortSignal);
    },
    onSuccess: (draft) => props.close(draft),
    onError: (cause) => setError(cause.message),
  });
  onCleanup(() => attachMutation.abort());
  const saving = attachMutation.loading;
  const locked = () => saving() || created() !== undefined || maybeAttached();

  const ready = () =>
    Boolean(spaceId()) && !destinationQuery.loading() && (mode() === "existing" ? Boolean(eventId()) : title().trim().length > 0);
  const attach = async () => {
    if (saving() || !ready()) return;
    setError(undefined);
    setTimeError(undefined);
    if (props.recipientCount === 0) return void setError(t().addToOrCc);
    if (mode() === "existing") {
      const event = picked();
      if (event) await attachMutation.mutate(event);
      return;
    }
    // a day without its time, or a time without its day, asks for the other part at its field
    if (!typed.check()) return;
    const start = instantAt(startsAt());
    const end = instantAt(endsAt());
    if (!start || !end) return void setTimeError(t().chooseEventTimes);
    if (new Date(end) <= new Date(start)) return void setTimeError(t().endAfterStart);
    await attachMutation.mutate({ startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() });
  };
  const change = (set: (value: string) => void) => (value: string) => {
    setTimeError(undefined);
    set(value);
  };

  const startsField = () => (
    <Field name="starts" label={t().starts} required hint={t().eventTimeZone({ timeZone })}>
      <DateTimeInput value={startsAt()} onInput={change(setStartsAt)} timeZone={timeZone} />
    </Field>
  );
  const endsField = () => (
    <Field name="ends" label={t().ends} required hint={t().endsHint} error={timeError()}>
      <DateTimeInput value={endsAt()} onInput={change(setEndsAt)} timeZone={timeZone} />
    </Field>
  );
  const when = (event: CalendarEvent) =>
    [dates.formatDateTime(event.startsAt, props.dateConfig), event.location].filter(Boolean).join(" · ");
  const picked = () => events().find((event) => event.id === eventId());

  return (
    <Dialog
      title={t().addCalendarInvitation}
      meta={t().attendeesDescription}
      wide
      open
      // as before, only its buttons close it: nothing typed goes with a stray key or press
      dismissible="buttons"
      busy={saving()}
      onOpenChange={(open) => {
        if (!open) props.close(null);
      }}
      status={error() ? <Text tone="bad">{error()}</Text> : undefined}
      foot={
        <>
          <Button disabled={saving()} onClick={() => props.close(null)}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="paperclip" busy={saving()} disabled={!ready()} onClick={() => void attach()}>
            {t().attachInvitation}
          </Button>
        </>
      }
    >
      <Choice
        name="calendar-source"
        label={t().calendarSource}
        cards
        disabled={locked()}
        value={mode()}
        onChange={(value) => {
          setMode(value === "create" ? "create" : "existing");
          setError(undefined);
          setTimeError(undefined);
        }}
        options={[
          { value: "existing", label: t().existingEvent, meta: t().existingEventHint, mark: { icon: "calendar" } },
          { value: "create", label: t().newEvent, meta: t().newEventHint, mark: { icon: "calendar-plus" } },
        ]}
      />
      <Field
        name="space"
        label={t().space}
        hint={t().writableSpacesOnly}
        error={
          destinationQuery.error()
            ? t().spacesLoadFailed
            : !destinationQuery.loading() && spaces().length === 0
              ? t().noWritableSpaces
              : undefined
        }
        action={
          destinationQuery.error() ? { label: t().retry, icon: "refresh", onClick: () => void destinationQuery.refresh() } : undefined
        }
      >
        <Select
          placeholder={destinationQuery.loading() ? t().loadingWritableSpaces : t().chooseSpace}
          value={spaceId()}
          onChange={(value) => {
            setSpaceId(value);
            setError(undefined);
          }}
          options={spaces().map((space) => ({ value: space.id, label: space.name, color: space.color }))}
          disabled={locked() || spaces().length === 0}
        />
      </Field>
      <Field.Swap
        shown={mode() === "create" && created() ? "created" : mode()}
        versions={{
          existing: (
            <Field
              name="event"
              label={t().event}
              error={eventQuery.error() ? t().eventsLoadFailed : undefined}
              hint={picked() ? when(picked()!) : spaceId() && !eventQuery.loading() ? t().noEvents : undefined}
              action={eventQuery.error() ? { label: t().retry, icon: "refresh", onClick: () => void eventQuery.refresh() } : undefined}
            >
              <Select
                placeholder={eventQuery.loading() ? t().loadingEvents : t().chooseEvent}
                value={eventId()}
                onChange={setEventId}
                options={events().map((event) => ({
                  value: event.id,
                  label: event.title,
                  description: when(event),
                }))}
                disabled={locked() || events().length === 0}
              />
            </Field>
          ),
          create: (
            <>
              <Field.Row>
                <Field name="title" label={t().title} required hint={t().newEventVisible}>
                  <Input value={title()} onInput={setTitle} maxLength={TITLE_MAX} disabled={saving()} />
                </Field>
                <Field name="location" label={t().location} optional={t().optional}>
                  <Input value={location()} onInput={setLocation} maxLength={LOCATION_MAX} disabled={saving()} />
                </Field>
              </Field.Row>
              <typed.Fields>
                {/* on the phone below each other: a day and its time need the whole line */}
                <Show
                  when={phone()}
                  fallback={
                    <Field.Row>
                      {startsField()}
                      {endsField()}
                    </Field.Row>
                  }
                >
                  {startsField()}
                  {endsField()}
                </Show>
              </typed.Fields>
            </>
          ),
          created: (
            <>
              <Text>{t().eventCreatedRetry}</Text>
              <Facts
                items={[
                  { label: t().event, value: created()?.title },
                  { label: t().starts, value: created() && dates.formatDateTime(created()!.startsAt, props.dateConfig) },
                  { label: t().ends, value: created() && dates.formatDateTime(created()!.endsAt, props.dateConfig) },
                  ...(created()?.location ? [{ label: t().location, value: created()!.location! }] : []),
                ]}
              />
            </>
          ),
        }}
      />
    </Dialog>
  );
}

export const openMailComposerCalendarDialog = (params: {
  mailboxId: string;
  draftId: string;
  recipientCount: number;
  dateConfig: DateContext;
  tries: CalendarInvitationTries;
}): Promise<MailDraft | null> => openDialog<MailDraft | null>((close) => <MailComposerCalendarDialog {...params} close={close} />);
