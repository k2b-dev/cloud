import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import {
  Avatar,
  Button,
  Canvas,
  Dialog,
  Empty,
  Field,
  Illustration,
  Input,
  Nav,
  type NavGroup,
  Notice,
  Pane,
  Select,
  useLocale,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { UpcomingShift, UpcomingShifts, VenueOpenState, VenueSign, VenueTemplateSummary } from "../../contracts";
import { formatDateKey, formatVenueTime, formatVenueTimeRange } from "../../time-format";
import { readError } from "../_components/venue-workspace/utils";
import { assignmentSelectionId, scheduleHref } from "../schedule-url";
import { slugFromName, venueSlugError } from "../venue-slug";
import { useVenueWords } from "./messages";
import { VENUE_APP_ICON, venueSearchAction } from "./venue-nav";
import { type PortDay, type PortVenue, VenueOverviewPort } from "./venue-overview.port";

/** How far ahead "Deine nächsten Schichten" looks; the server reads the same window. */
const SHIFT_DAYS = 14;

/** A venue in the overview's list: its sign and how it stands now. */
export type OverviewVenue = VenueSign & { state: VenueOpenState };

export type VenueOverviewProps = {
  /** The page's clock: the server's now, so the first picture and the island tell the same day. */
  now: string;
  venues: OverviewVenue[];
  /** Another page of venues follows this one. */
  morePages: boolean;
  page: number;
  shifts: UpcomingShifts;
  templates: VenueTemplateSummary[];
  initialQuery: string;
};

/** v1 icon classes ("ti ti-building") to v2 Tabler names ("building"). */
export const iconName = (classes: string | null | undefined, fallback = "building-carousel") =>
  (classes ?? "").replace(/^ti\s+/, "").replace(/^ti-/, "") || fallback;

const sign = (venue: VenueSign) => ({ icon: iconName(venue.icon), color: venue.accentColor });
const dayOf = (iso: string, timeZone: string) => dates.formatDateKey(new Date(iso), { timeZone });
/** Whole days from one date key to another. */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** "Sa." / "Sat": the short weekday as it stands before a date (alone, German drops its dot). */
const weekdayShort = (dateKey: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", timeZone: "UTC" })
    .formatToParts(new Date(`${dateKey}T12:00:00Z`))
    .find((part) => part.type === "weekday")?.value ?? "";

/** How a venue stands now, in words: "Geöffnet bis 16:00", "Öffnet Sa. um 10:00", "Heute geschlossen". */
export const openStateWords = (
  state: VenueOpenState,
  timeZone: string,
  now: string,
  locale: string,
  words: ReturnType<ReturnType<typeof useVenueWords>["words"]>,
) => {
  if (state.kind === "open") return words.openUntil({ time: formatVenueTime(state.until, timeZone, locale) });
  if (state.kind === "staffed") return words.opensWhenStaffed;
  if (state.kind === "closed") return words.closedToday;
  const time = formatVenueTime(state.at, timeZone, locale);
  const day = dayOf(state.at, timeZone);
  const offset = daysBetween(dayOf(now, timeZone), day);
  if (offset === 0) return words.opensToday({ time });
  if (offset === 1) return words.opensTomorrow({ time });
  return words.opensOn({ day: weekdayShort(day, locale), time });
};

type Day = { key: string; offset: number; shifts: UpcomingShift[] };

/**
 * Where a person lands in Venue: what they do next across all their venues, by day, then their venues with how each
 * stands now, as the approved mockup draws it (venue-overview.port.tsx). "Neuer Standort" heads the venues; the
 * sidebar's search looks through all of them on the server.
 */
export default function VenueOverviewScreen(props: VenueOverviewProps) {
  const venueWords = useVenueWords();
  const { t, words } = venueWords;
  const toast = useToast();
  const locale = useLocale();
  const [createOpen, setCreateOpen] = createSignal(false);
  // the shifts by the day they start, each in its venue's time zone, counted from that zone's today
  const days = createMemo(() => {
    const byDay = new Map<string, Day>();
    for (const shift of props.shifts.entries) {
      const key = dayOf(shift.startsAt, shift.venue.timezone);
      const day = byDay.get(key) ?? { key, offset: daysBetween(dayOf(props.now, shift.venue.timezone), key), shifts: [] };
      day.shifts.push(shift);
      byDay.set(key, day);
    }
    return [...byDay.values()];
  });
  const dayTitle = (day: Day) =>
    day.offset === 0 ? words().today : day.offset === 1 ? words().tomorrow : formatDateKey(day.key, locale(), { weekday: "long" });
  const dayNote = (day: Day) =>
    formatDateKey(day.key, locale(), day.offset <= 1 ? { weekday: "short", day: "numeric", month: "short" } : undefined);
  const stateWords = (venue: OverviewVenue) => openStateWords(venue.state, venue.timezone, props.now, locale(), words());
  const faces = (shift: UpcomingShift) => {
    const { names, count } = shift.coworkers;
    // k2b-ui gap: Avatar.Stack counts "+n" from its people; the server sends four names and the count, so the rest
    // stand in as nameless entries that never show as faces (the stack shows three).
    const people = [...names.map((name) => ({ name })), ...Array.from({ length: Math.max(0, count - names.length) }, () => ({ name: "" }))];
    const label =
      count > names.length
        ? words().withPeopleAndMore({ names: names.join(", "), more: count - names.length })
        : words().withPeople({ names: names.join(", ") });
    return <Avatar.Stack people={people} max={3} label={label} />;
  };
  const pageHref = (page: number) => {
    const params = new URLSearchParams();
    if (props.initialQuery) params.set("q", props.initialQuery);
    params.set("page", String(page));
    return `/app/venue?${params}`;
  };
  // nothing to show yet: no venue anywhere, no shift, no search
  const firstTime = () => props.venues.length === 0 && props.shifts.total === 0 && !props.initialQuery && props.page === 1;
  // the venues stay places in the sidebar, with the overview as the current one
  const groups = (): NavGroup[] => [
    { items: [{ label: words().overview, icon: "calendar", href: "/app/venue", current: true }] },
    ...(props.venues.length
      ? [
          {
            label: t().yourVenues,
            // the page of venues the list below shows (the server sends at most 50)
            items: props.venues.map((venue) => ({
              label: venue.name,
              icon: iconName(venue.icon),
              color: venue.accentColor,
              href: `/app/venue/${venue.id}`,
            })),
          },
        ]
      : []),
  ];
  const firstVenue = () => (
    <Empty
      illustration={<Illustration name="welcome" />}
      title={t().noVenues}
      text={t().noVenuesDescription}
      inlineAction={{ label: t().firstVenue, onClick: () => setCreateOpen(true) }}
    />
  );
  // the port's day rows and venue rows: words and addresses worked out here, the markup is the mockup's
  const portDays = (): PortDay[] =>
    days().map((day) => ({
      key: day.key,
      name: dayTitle(day),
      date: dayNote(day),
      shifts: day.shifts.map((shift) => ({
        id: shift.id,
        href: scheduleHref(shift.venue.id, { date: day.key, shift: assignmentSelectionId(shift.id) }),
        time: formatVenueTimeRange(shift.startsAt, shift.endsAt, shift.venue.timezone, locale()),
        title: shift.title ?? t().freeTime,
        venue: shift.venue.name,
        sign: sign(shift.venue),
        faces: shift.coworkers.count > 0 ? faces(shift) : undefined,
      })),
    }));
  const portVenues = (): PortVenue[] =>
    props.venues.map((venue) => ({
      id: venue.id,
      href: `/app/venue/${venue.id}`,
      name: venue.name,
      sign: sign(venue),
      open: venue.state.kind === "open",
      state: stateWords(venue),
    }));
  const sub = () =>
    props.shifts.total > 0
      ? `${words().nextShiftsLead({ count: props.shifts.total, days: SHIFT_DAYS })}, ${words().at} ${props.shifts.venues} ${words().venuesAt({ count: props.shifts.venues })}`
      : undefined;
  return (
    <>
      <V2WorkspaceNavigation label={t().appName} groups={groups()} />
      <Workspace
        // the mockup has no head: the title stands in the column. The search is a symbol at the top of the sidebar
        // (head rule) and opens Cloud's search with Venue as its scope.
        sidebar={<Nav title={t().appName} icon={VENUE_APP_ICON} actions={[venueSearchAction(venueWords)]} groups={groups()} />}
        sidebarLabel={t().yourVenues}
      >
        <Pane label={words().nextShifts} scrollKey="venue-overview">
          <Show when={!firstTime()} fallback={firstVenue()}>
            <Canvas label={words().nextShifts}>
              <VenueOverviewPort
                title={words().nextShifts}
                sub={sub()}
                days={portDays()}
                noShifts={
                  <Empty
                    illustration={<Illustration name="calendar" />}
                    title={props.venues[0] ? words().noShiftsSoon({ days: SHIFT_DAYS }) : undefined}
                    text={props.venues[0] ? words().chooseShift : words().noShiftsSoon({ days: SHIFT_DAYS })}
                    inlineAction={props.venues[0] ? { label: words().toSchedule, href: scheduleHref(props.venues[0].id) } : undefined}
                  />
                }
                moreShifts={
                  props.shifts.next
                    ? {
                        label: words().moreShiftsAt({ venue: props.shifts.next.venueName }),
                        href: `/app/venue/${props.shifts.next.venueId}/my-shifts`,
                      }
                    : undefined
                }
                venuesTitle={words().venues}
                create={
                  <Button variant="ghost" icon="plus" onClick={() => setCreateOpen(true)}>
                    {t().newVenue}
                  </Button>
                }
                venues={portVenues()}
                noVenues={
                  props.initialQuery ? (
                    <Empty
                      illustration={<Illustration name="search" />}
                      title={t().noMatchingVenues}
                      text={t().noMatchingVenuesDescription}
                      inlineAction={{
                        label: t().clearSearch,
                        href: "/app/venue",
                        onNavigate: () => swapPage("/app/venue", { replace: true }),
                      }}
                    />
                  ) : (
                    firstVenue()
                  )
                }
                moreVenues={props.morePages ? { label: words().moreVenues, href: pageHref(props.page + 1) } : undefined}
              />
            </Canvas>
          </Show>
        </Pane>
        <CreateVenueDialog
          open={createOpen()}
          templates={props.templates}
          close={(id) => {
            setCreateOpen(false);
            if (!id) return;
            toast(t().venueCreated, { status: "ok" });
            void swapPage(`/app/venue/${id}`);
          }}
        />
      </Workspace>
    </>
  );
}

/** The browser's time zone for a new venue, so its times fit where it is set up; the server knows the default. */
const browserTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

/** A blank venue or one from a template; a fresh form each time it opens. */
export function CreateVenueDialog(props: { open: boolean; templates: VenueTemplateSummary[]; close: (venueId: string | null) => void }) {
  return (
    <Show when={props.open}>
      <CreateVenueForm templates={props.templates} close={props.close} />
    </Show>
  );
}

const BLANK = "blank";

/**
 * It asks for the name and, where there are templates, which one to start from; the address (slug) follows the name
 * until someone edits it. A slug the server refuses shows at its field, and every input stays.
 */
function CreateVenueForm(props: { templates: VenueTemplateSummary[]; close: (venueId: string | null) => void }) {
  const { t, words } = useVenueWords();
  const [templateId, setTemplateId] = createSignal(BLANK);
  const [name, setName] = createSignal("");
  const [ownSlug, setOwnSlug] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal(false);
  const [problem, setProblem] = createSignal<{ slug: string; message: string } | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const template = () => props.templates.find((entry) => entry.id === templateId());
  const slug = () => ownSlug() ?? slugFromName(name().trim() || template()?.name || "");
  const nameError = () => (tried() && !template() && !name().trim() ? t().nameRequired : undefined);
  const slugError = () => {
    if (!tried() && ownSlug() === null) return undefined;
    const known = problem();
    return venueSlugError(slug(), t()) ?? (known?.slug === slug() ? known.message : undefined);
  };
  const creation = mutation.create({
    mutation: async (input: { templateId?: string; name: string; slug: string; timezone?: string }, { abortSignal }) => {
      setError(null);
      try {
        const response = input.templateId
          ? await apiClient.templates[":templateId"].$post(
              { param: { templateId: input.templateId }, json: { name: input.name || undefined, slug: input.slug } },
              { init: { signal: abortSignal } },
            )
          : await apiClient.venues.$post(
              { json: { name: input.name, slug: input.slug, timezone: input.timezone } },
              { init: { signal: abortSignal } },
            );
        if (response.ok) {
          props.close((await response.json()).id);
          return;
        }
        const message = await readError(response, input.templateId ? t().createFromTemplateFailed : t().createVenueFailed);
        // The server names the field: a taken slug answers 409, a malformed one 400 with `slug: …`.
        if (response.status === 409) setProblem({ slug: input.slug, message: t().slugTaken });
        else if (message.startsWith("slug:")) setProblem({ slug: input.slug, message: t().slugInvalid });
        else setError(message);
        throw new Error(message);
      } catch (failure) {
        if (problem()?.slug !== input.slug && !error()) setError(input.templateId ? t().createFromTemplateFailed : t().createVenueFailed);
        throw failure;
      }
    },
  });
  const submit = async () => {
    setTried(true);
    if (nameError() || slugError()) return;
    await creation.mutate({ templateId: template()?.id, name: name().trim(), slug: slug(), timezone: browserTimeZone() });
  };
  return (
    <Dialog
      title={t().createVenue}
      open
      onOpenChange={(open) => {
        if (!open && !creation.loading()) props.close(null);
      }}
      foot={
        <>
          <Button disabled={creation.loading()} onClick={() => props.close(null)}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="plus" mutation={creation} failed={false} action={submit}>
            {t().create}
          </Button>
        </>
      }
    >
      <Show when={error()}>
        {(message) => (
          <Notice tone="bad" icon="alert-circle">
            {message()}
          </Notice>
        )}
      </Show>
      <Field
        name="name"
        label={t().name}
        hint={template() ? t().templateNameDescription : undefined}
        required={!template()}
        optional={template() ? words().optional : undefined}
        error={nameError()}
      >
        <Input value={name()} placeholder={template()?.name ?? t().venueNamePlaceholder} onInput={setName} />
      </Field>
      <Show when={props.templates.length > 0}>
        <Field name="template" label={words().template} hint={template()?.description ?? t().blankVenueDescription}>
          <Select
            value={templateId()}
            onChange={setTemplateId}
            options={[{ value: BLANK, label: t().blankVenue }, ...props.templates.map((entry) => ({ value: entry.id, label: entry.name }))]}
          />
        </Field>
      </Show>
      <Field name="slug" label={t().slug} hint={t().slugDescription} error={slugError()}>
        <Input value={slug()} onInput={(value) => setOwnSlug(value.trim().toLowerCase())} />
      </Field>
    </Dialog>
  );
}
