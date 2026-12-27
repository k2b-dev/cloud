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
import { isUnanswered, readApiError } from "./api-response";
import { mailComposerMessages } from "./mail-composer-messages";

const TITLE_MAX = 200;
const LOCATION_MAX = 500;

/** The next full hour, for one hour. */
const defaultRange = (): { startsAt: Date; endsAt: Date } => {
  const start = new Date(Date.now() + 60 * 60_000);
  start.setMinutes(0, 0, 0);
  return { startsAt: start, endsAt: new Date(start.getTime() + 60 * 60_000) };
};

/** An invitation the server refused because the draft or the invitation changed: the next try needs a new key. */
class InvitationConflict extends Error {}

/**
 * Invites to an event: one that is in a Space already, or a new one, which is made in the Space and then attached to
 * the draft. A new event is made once: a try that got no answer is repeated under the same request, and once the event
 * is there, only the invitation is tried again.
 */
function MailComposerCalendarDialog(props: {
  mailboxId: string;
  draftId: string;
  recipientCount: number;
  dateConfig: DateContext;
  close: (value: MailDraft | null) => void;
}): JSX.Element {
  const locale = useLocale();
  const phone = usePhone();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const timeZone = props.dateConfig.timeZone ?? "UTC";
  /** A moment as the reader's clock shows it, "2026-11-30T14:00", and back. */
  const clockAt = (moment: Date) => dates.instantToZonedInput(moment, timeZone);
  const instantAt = (clock: string) => (clock ? dates.zonedDateTimeToInstant(clock, timeZone, { disambiguation: "compatible" }) : null);
  const defaults = defaultRange();
  const [mode, setMode] = createSignal<"existing" | "create">("existing");
  const [spaceId, setSpaceId] = createSignal("");
  const [eventId, setEventId] = createSignal("");
  /** The new event once it is in the Space: it stays as it was made, only its invitation is still to come. */
  const [created, setCreated] = createSignal<CalendarEvent>();
  const [title, setTitle] = createSignal("");
  const [location, setLocation] = createSignal("");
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
  createEffect(() => setEventId(events()[0]?.id ?? ""));

  // One request per event: the same words try the same request again, so an answer that got lost makes no second event.
  let eventRequest: { content: string; id: string } | undefined;
  // One key per invitation, for the same reason; the server gives an invitation it made already back under it.
  let invitation: { itemId: string; key: string } | undefined;
  const createEvent = async (
    json: { spaceId: string; title: string; location?: string; startsAt: string; endsAt: string },
    signal: AbortSignal,
  ) => {
    const content = JSON.stringify(json);
    if (eventRequest?.content !== content) eventRequest = { content, id: crypto.randomUUID() };
    const response = await apiClient.mailboxes[":mailboxId"]["calendar-events"]
      .$post({ param: { mailboxId: props.mailboxId }, json }, { headers: { "X-Request-Id": eventRequest.id }, init: { signal } })
      .catch(() => undefined);
    if (!response || (await isUnanswered(response))) throw new Error(t().eventCreateUnclear);
    if (!response.ok) throw new Error(await readApiError(response, t().eventCreateFailed));
    return response.json();
  };
  const attachMutation = mutation.create<MailDraft, { startsAt: string; endsAt: string } | null>({
    mutation: async (range, { abortSignal }) => {
      let itemId = eventId();
      if (range) {
        const event =
          created() ??
          (await createEvent(
            { spaceId: spaceId(), title: title().trim(), location: location().trim() || undefined, ...range },
            abortSignal,
          ));
        setCreated(event);
        itemId = event.id;
      }
      if (invitation?.itemId !== itemId) invitation = { itemId, key: crypto.randomUUID() };
      const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["calendar-invitation"]
        .$post(
          { param: { mailboxId: props.mailboxId, draftId: props.draftId }, json: { itemId, idempotencyKey: invitation.key } },
          { init: { signal: abortSignal } },
        )
        .catch(() => undefined);
      if (!response || (await isUnanswered(response))) throw new Error(t().invitationAttachUnclear);
      if (response.ok) return response.json();
      const message = await readApiError(response, t().invitationAttachFailed);
      throw response.status === 409 ? new InvitationConflict(message) : new Error(message);
    },
    onSuccess: (draft) => props.close(draft),
    onError: (cause) => {
      if (cause instanceof InvitationConflict) invitation = undefined;
      setError(cause.message);
    },
  });
  onCleanup(() => attachMutation.abort());
  const saving = attachMutation.loading;
  const locked = () => saving() || created() !== undefined;

  const ready = () =>
    Boolean(spaceId()) && !destinationQuery.loading() && (mode() === "existing" ? Boolean(eventId()) : title().trim().length > 0);
  const attach = async () => {
    if (saving() || !ready()) return;
    setError(undefined);
    setTimeError(undefined);
    if (props.recipientCount === 0) return void setError(t().addToOrCc);
    if (mode() === "existing") return void (await attachMutation.mutate(null));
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
                disabled={saving() || events().length === 0}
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
}): Promise<MailDraft | null> => openDialog<MailDraft | null>((close) => <MailComposerCalendarDialog {...params} close={close} />);
