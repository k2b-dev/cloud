import type {
  PublicStatus,
  ShiftAssignment,
  ShiftTemplate,
  UpcomingShift,
  UpcomingShifts,
  UpcomingSlot,
  Venue,
  VenueDashboard,
  VenueOpenState,
  VenueSign,
  VenueTemplateSummary,
} from "../../contracts";
import type { VenueWorkspaceProps } from "../_components/venue-workspace/types";
import type { OverviewVenue } from "./VenueOverviewScreen";
import type { VenueSettingsContext } from "./VenueSettingsScreen";

/** Invented data for the v2 screens' tests and previews; the page pins its clock to `FIXTURE_NOW`. */
export const FIXTURE_NOW = "2026-11-25T09:00:00.000Z";
export const SHIFT_DAY = "2026-11-26";

export const fixtureVenue = (patch: Partial<Venue> = {}): Venue => ({
  id: "Cafe01",
  slug: "campus-cafe",
  name: "Campus-Café Nord",
  icon: "ti ti-coffee",
  description: "Studentisches Café im Erdgeschoss",
  timezone: "Europe/Berlin",
  openMode: "combined",
  signupMode: "both",
  publicEnabled: true,
  feedbackEnabled: true,
  accentColor: "#b45309",
  logoBase64: null,
  bannerBase64: null,
  permission: "admin",
  createdAt: "2026-09-01T08:00:00.000Z",
  updatedAt: "2026-11-20T08:00:00.000Z",
  ...patch,
});

export const fixtureVenues: Venue[] = [
  fixtureVenue(),
  fixtureVenue({
    id: "Bar002",
    slug: "kellerbar",
    name: "Kellerbar",
    icon: "ti ti-glass-full",
    accentColor: "#7c3aed",
    permission: "write",
    publicEnabled: false,
    description: null,
  }),
  fixtureVenue({
    id: "Lab003",
    slug: "fahrradwerkstatt",
    name: "Fahrradwerkstatt",
    icon: "ti ti-bike",
    accentColor: "#047857",
    permission: "read",
    signupMode: "free",
    description: "Offene Werkstatt, Werkzeug und Ersatzteile",
  }),
  fixtureVenue({
    id: "Lib004",
    slug: "lesesaal",
    name: "Lesesaal Ost",
    icon: "ti ti-book",
    accentColor: "#2563eb",
    permission: "write",
    description: "Aufsicht und Ausleihe am Abend",
  }),
  fixtureVenue({
    id: "Gar005",
    slug: "gemeinschaftsgarten",
    name: "Gemeinschaftsgarten",
    icon: "ti ti-plant",
    accentColor: "#15803d",
    permission: "write",
    publicEnabled: false,
    signupMode: "both",
    description: "Gießdienst, Ernte und Werkzeugschuppen",
  }),
  fixtureVenue({
    id: "Kit006",
    slug: "mensa-kueche",
    name: "Mensa-Küche",
    icon: "ti ti-tools-kitchen-2",
    accentColor: "#dc2626",
    permission: "admin",
    description: "Ausgabe, Spüle und Vorbereitung",
  }),
  fixtureVenue({
    id: "Inf007",
    slug: "infotheke",
    name: "Infotheke Foyer",
    icon: "ti ti-info-circle",
    accentColor: "#0891b2",
    permission: "read",
    publicEnabled: false,
    description: "Fragen, Fundsachen und Raumschlüssel",
  }),
];

export const fixtureTemplates: VenueTemplateSummary[] = [
  { id: "cafe", name: "Café", description: "Öffnungszeiten, Schichten und eine Karte", icon: "ti ti-coffee" },
  { id: "workshop", name: "Werkstatt", description: "Freie Zeiten statt fester Schichten", icon: "ti ti-tool" },
] as VenueTemplateSummary[];

const template = (patch: Partial<ShiftTemplate> & Pick<ShiftTemplate, "id" | "title">): ShiftTemplate => ({
  venueId: "Cafe01",
  weekday: 4,
  date: null,
  startTime: "11:00",
  endTime: "14:00",
  minPeople: 3,
  maxPeople: 4,
  requireTargetForOpening: true,
  active: true,
  createdAt: "2026-09-01T08:00:00.000Z",
  updatedAt: "2026-09-01T08:00:00.000Z",
  ...patch,
});

const person = (
  id: string,
  userId: string,
  name: string,
  slot: { startsAt: string; endsAt: string },
  templateId: string | null,
  title: string | null,
): ShiftAssignment => ({
  id,
  venueId: "Cafe01",
  templateId,
  templateTitle: title,
  userId,
  userDisplayName: name,
  startsAt: slot.startsAt,
  endsAt: slot.endsAt,
  note: null,
  createdAt: "2026-11-20T08:00:00.000Z",
  updatedAt: "2026-11-20T08:00:00.000Z",
});

const lunchTimes = { startsAt: `${SHIFT_DAY}T10:00:00.000Z`, endsAt: `${SHIFT_DAY}T13:00:00.000Z` };
export const lunch: UpcomingSlot = {
  date: SHIFT_DAY,
  template: template({ id: "Temp01", title: "Mittagstheke" }),
  ...lunchTimes,
  assignedCount: 2,
  minPeople: 3,
  maxPeople: 4,
  missingPeople: 1,
  full: false,
  assignments: [
    person("Asg001", "user-2", "Kim Muster", lunchTimes, "Temp01", "Mittagstheke"),
    person("Asg002", "user-3", "Sam Beispiel", lunchTimes, "Temp01", "Mittagstheke"),
  ],
};
const eveningTimes = { startsAt: `${SHIFT_DAY}T16:00:00.000Z`, endsAt: `${SHIFT_DAY}T20:00:00.000Z` };
export const evening: UpcomingSlot = {
  date: SHIFT_DAY,
  template: template({ id: "Temp02", title: "Abendschicht", startTime: "17:00", endTime: "21:00", minPeople: 2, maxPeople: 2 }),
  ...eveningTimes,
  assignedCount: 2,
  minPeople: 2,
  maxPeople: 2,
  missingPeople: 0,
  full: true,
  assignments: [
    person("Asg003", "user-1", "Robin Example", eveningTimes, "Temp02", "Abendschicht"),
    person("Asg004", "user-4", "Jo Lange", eveningTimes, "Temp02", "Abendschicht"),
  ],
};

/** What the café sells this week, as its menu section lists it. */
const MENU = [
  { name: "Käsekuchen", description: "Mit Mürbeteig, nach Hausrezept", price: "2,80 €" },
  { name: "Apfelstrudel", description: "Warm, mit Vanillesoße", price: "3,20 €" },
  { name: "Cappuccino", price: "2,10 €" },
  { name: "Chai Latte", description: "Hafermilch auf Wunsch", price: "2,60 €" },
];

/** A shift of this week from its template, with the people who took it; open places follow from min and max. */
const slotOf = (
  date: string,
  shift: ShiftTemplate,
  times: { startsAt: string; endsAt: string },
  people: [id: string, userId: string, name: string][],
): UpcomingSlot => ({
  date,
  template: shift,
  ...times,
  assignedCount: people.length,
  minPeople: shift.minPeople,
  maxPeople: shift.maxPeople,
  missingPeople: Math.max(0, shift.minPeople - people.length),
  full: shift.maxPeople !== null && people.length >= shift.maxPeople,
  assignments: people.map(([id, userId, name]) => person(id, userId, name, times, shift.id, shift.title)),
});
const stocktaking = slotOf(
  "2026-11-25",
  template({ id: "Temp03", title: "Inventur", weekday: 3, startTime: "14:00", endTime: "17:00", minPeople: 2, maxPeople: 3 }),
  { startsAt: "2026-11-25T13:00:00.000Z", endsAt: "2026-11-25T16:00:00.000Z" },
  [
    ["Asg005", "user-5", "Alex Probe"],
    ["Asg006", "user-1", "Robin Example"],
  ],
);
const breakfast = slotOf(
  "2026-11-27",
  template({ id: "Temp04", title: "Frühstück", weekday: 5, startTime: "08:00", endTime: "11:00", minPeople: 2, maxPeople: 3 }),
  { startsAt: "2026-11-27T07:00:00.000Z", endsAt: "2026-11-27T10:00:00.000Z" },
  [["Asg007", "user-6", "Lea Sommer"]],
);
const brunch = slotOf(
  "2026-11-28",
  template({ id: "Temp05", title: "Brunch", weekday: 6, startTime: "09:00", endTime: "13:00", minPeople: 3, maxPeople: 5 }),
  { startsAt: "2026-11-28T08:00:00.000Z", endsAt: "2026-11-28T12:00:00.000Z" },
  [
    ["Asg008", "user-2", "Kim Muster"],
    ["Asg009", "user-7", "Ole Brandt"],
    ["Asg010", "user-1", "Robin Example"],
  ],
);

/** Two shifts next week, beyond the calendar's week, that the viewer took: the lunch still lacks one, breakfast is covered. */
const nextLunch = slotOf("2026-12-01", lunch.template, { startsAt: "2026-12-01T10:00:00.000Z", endsAt: "2026-12-01T13:00:00.000Z" }, [
  ["Asg011", "user-1", "Robin Example"],
  ["Asg013", "user-3", "Sam Beispiel"],
]);
const nextBreakfast = slotOf(
  "2026-12-04",
  breakfast.template,
  { startsAt: "2026-12-04T07:00:00.000Z", endsAt: "2026-12-04T10:00:00.000Z" },
  [
    ["Asg012", "user-1", "Robin Example"],
    ["Asg014", "user-6", "Lea Sommer"],
  ],
);
const nextWeek = [nextLunch.assignments[0]!, nextBreakfast.assignments[0]!];

/** The opening hours: Monday to Thursday 8–16, Friday 8–14, Saturday 9–13. */
const HOURS: Record<number, [string, string]> = {
  1: ["08:00", "16:00"],
  2: ["08:00", "16:00"],
  3: ["07:30", "16:00"],
  4: ["08:00", "18:00"],
  5: ["08:00", "14:00"],
  6: ["09:00", "13:00"],
};
const openingRules = [1, 2, 3, 4, 5, 6].map((weekday) => ({
  id: `Open0${weekday}`,
  venueId: "Cafe01",
  weekday,
  startTime: HOURS[weekday]![0],
  endTime: HOURS[weekday]![1],
  note: null,
  position: weekday - 1,
  createdAt: "2026-09-01T08:00:00.000Z",
  updatedAt: "2026-09-01T08:00:00.000Z",
}));

/** Seven ratings of the last days, three with words, as the counts above them say. */
const feedbackEntries = [
  { rating: 5, comment: "Bester Kuchen auf dem Campus!", createdAt: "2026-11-25T08:30:00.000Z" },
  { rating: 4, comment: "Freundlich, aber die Schlange war lang.", createdAt: "2026-11-25T07:50:00.000Z" },
  { rating: 5, comment: null, createdAt: "2026-11-25T07:10:00.000Z" },
  { rating: 2, comment: null, createdAt: "2026-11-24T14:10:00.000Z" },
  { rating: 4, comment: "Mehr vegane Brötchen wären schön.", createdAt: "2026-11-24T10:05:00.000Z" },
  { rating: 4, comment: null, createdAt: "2026-11-23T15:40:00.000Z" },
  { rating: 4, comment: null, createdAt: "2026-11-23T09:20:00.000Z" },
].map((entry) => ({ venueId: "Cafe01", ...entry }));

export const fixtureDashboard = (patch: Partial<VenueDashboard> = {}): VenueDashboard => ({
  venue: fixtureVenue(),
  openingRules,
  overrides: [],
  templates: [lunch.template, evening.template, stocktaking.template, breakfast.template, brunch.template],
  slots: [stocktaking, lunch, evening, breakfast, brunch, nextLunch, nextBreakfast],
  otherAssignments: [],
  outlook: {
    startDate: "2026-11-25",
    endDate: "2026-12-01",
    // Thursday's lunch and Friday's breakfast each miss one person
    missingPeople: 2,
    nextGap: { templateId: "Temp01", date: SHIFT_DAY, title: "Mittagstheke", ...lunchTimes, missingPeople: 1 },
  },
  assignments: [...stocktaking.assignments, ...lunch.assignments, ...evening.assignments, ...breakfast.assignments, ...brunch.assignments],
  // the viewer (user-1) works today's stocktaking, Thursday evening, Saturday's brunch and two shifts next week
  myUpcomingShifts: [stocktaking.assignments[1]!, evening.assignments[0]!, brunch.assignments[2]!, ...nextWeek],
  myShiftCount: 5,
  sections: [
    {
      id: "Sec001",
      venueId: "Cafe01",
      kind: "menu",
      title: "Kuchen und Getränke",
      content: { items: MENU },
      enabled: true,
      position: 1,
      createdAt: "2026-10-01T08:00:00.000Z",
      updatedAt: "2026-10-01T08:00:00.000Z",
    },
    {
      id: "Sec002",
      venueId: "Cafe01",
      kind: "notice",
      title: "Heute Lesung",
      content: { body: "Ab 19 Uhr" },
      enabled: false,
      position: 2,
      createdAt: "2026-10-01T08:00:00.000Z",
      updatedAt: "2026-10-01T08:00:00.000Z",
    },
  ],
  feedback: {
    count: 7,
    averageRating: 4,
    commentCount: 3,
    // the 2-star rating of Tuesday afternoon
    lowCount: 1,
    buckets: [
      { date: "2026-11-23", count: 2, averageRating: 4 },
      { date: "2026-11-24", count: 2, averageRating: 3 },
      { date: "2026-11-25", count: 3, averageRating: 4.7 },
    ],
  },
  feedbackEntries,
  feedbackEntriesPage: { page: 1, pageSize: 50, total: feedbackEntries.length },
  ...patch,
});

/** The page props of one venue, as the server builds them. */
export const venueProps = (patch: Partial<VenueWorkspaceProps> = {}): VenueWorkspaceProps => ({
  dashboard: fixtureDashboard(),
  dashboardSource: { venueId: "Cafe01", query: {} },
  userId: "user-1",
  calendarUrl: "https://cloud.example.test/api/venue/calendar/calendar-token.ics",
  accessEntries: [],
  initialView: "shifts",
  initialPublicPreview: fixturePreview(),
  initialCalendarView: "week",
  initialCalendarViewSource: "url",
  initialCalendarDate: SHIFT_DAY,
  initialFeedbackDays: 30,
  initialFeedbackSearch: "",
  ...patch,
});

/** The settings of the venue as the server reads them for the settings page. */
export const fixtureSettings = (): VenueSettingsContext => ({
  venue: fixtureVenue(),
  openingRules,
  overrides: [
    {
      id: "Exc001",
      venueId: "Cafe01",
      date: "2026-12-24",
      kind: "closed",
      startTime: null,
      endTime: null,
      note: "Heiligabend",
      createdAt: "2026-11-01T08:00:00.000Z",
      updatedAt: "2026-11-01T08:00:00.000Z",
    },
  ],
  templates: [lunch.template, evening.template, stocktaking.template, breakfast.template, brunch.template],
  accessEntries: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      principal: { type: "user", userId: "00000000-0000-4000-9000-000000000001" },
      permission: "admin",
      createdAt: "2026-09-01T08:00:00.000Z",
      displayName: "Kim Muster",
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      principal: { type: "user", userId: "00000000-0000-4000-9000-000000000002" },
      permission: "write",
      createdAt: "2026-09-02T08:00:00.000Z",
      displayName: "Sam Beispiel",
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      principal: { type: "user", userId: "00000000-0000-4000-9000-000000000003" },
      permission: "write",
      createdAt: "2026-09-03T08:00:00.000Z",
      displayName: "Alex Probe",
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      principal: { type: "group", groupId: "00000000-0000-4000-9000-000000000004" },
      permission: "read",
      createdAt: "2026-09-04T08:00:00.000Z",
      displayName: "Café-Team",
    },
    {
      id: "00000000-0000-4000-8000-000000000005",
      principal: { type: "service_account", serviceAccountId: "00000000-0000-4000-9000-000000000005" },
      permission: "write",
      createdAt: "2026-09-05T08:00:00.000Z",
      displayName: "Schichtplan-Agent",
      serviceAccountKind: "agent",
    },
    {
      id: "00000000-0000-4000-8000-000000000006",
      principal: { type: "authenticated" },
      permission: "read",
      createdAt: "2026-09-06T08:00:00.000Z",
    },
    // a second, weaker entry of the same person
    {
      id: "00000000-0000-4000-8000-000000000007",
      principal: { type: "user", userId: "00000000-0000-4000-9000-000000000002" },
      permission: "read",
      createdAt: "2026-09-07T08:00:00.000Z",
      displayName: "Sam Beispiel",
    },
    // the account of a person who does not manage the venue any more
    {
      id: "00000000-0000-4000-8000-000000000008",
      principal: { type: "service_account", serviceAccountId: "00000000-0000-4000-9000-000000000008" },
      permission: "read",
      atRest: true,
      createdAt: "2026-09-08T08:00:00.000Z",
      displayName: "Wandanzeige",
    },
  ],
});

/** The service accounts of the venue, as the routes that Cloud adds to Venue list them. */
export const fixtureServiceAccounts = () => ({
  items: [
    { name: "Kasse", level: "write", lastUsedAt: "2026-11-25T08:40:00.000Z", expiresAt: "2027-02-20T10:00:00.000Z" },
    { name: "Anzeige im Eingang", level: "read", lastUsedAt: "2026-11-24T15:02:00.000Z", expiresAt: null },
    { name: "Sicherung", level: "admin", lastUsedAt: null, expiresAt: "2027-02-20T10:00:00.000Z" },
  ].map(({ name, level, ...key }, index) => ({
    id: `00000000-0000-4000-a000-00000000000${index + 1}`,
    name,
    avatarHash: null,
    level,
    status: "active",
    key: { id: `00000000-0000-4000-b000-00000000000${index + 1}`, state: "active", createdAt: "2026-11-01T08:00:00.000Z", ...key },
    managedBy: null,
    createdAt: "2026-11-01T08:00:00.000Z",
  })),
  pagination: { page: 1, per_page: 20, total: 3, total_pages: 1, has_next: false },
});

/** The public page as visitors see it now: open until 16:00, the menu, and the next openings. */
export const fixturePreview = (): PublicStatus => {
  const dashboard = fixtureDashboard();
  return {
    venue: dashboard.venue,
    open: true,
    spontaneousOpen: false,
    statusLabel: "Geöffnet",
    todayLabel: "Heute 08:00–16:00",
    nextOpeningLabel: null,
    activeWindowLabel: "bis 16:00",
    upcomingOpenings: [
      { kind: "regular", title: "Geöffnet", startsAt: "2026-11-26T07:00:00.000Z", endsAt: "2026-11-26T15:00:00.000Z" },
      { kind: "regular", title: "Geöffnet", startsAt: "2026-11-27T07:00:00.000Z", endsAt: "2026-11-27T15:00:00.000Z" },
    ],
    upcomingExceptions: [],
    // today, Wednesday 25 Nov, 08:00–16:00 in Berlin, and tomorrow the same
    now: {
      date: "2026-11-25",
      state: "open",
      until: "2026-11-25T15:00:00.000Z",
      today: [{ startsAt: "2026-11-25T07:00:00.000Z", endsAt: "2026-11-25T15:00:00.000Z" }],
      tomorrow: [{ startsAt: "2026-11-26T07:00:00.000Z", endsAt: "2026-11-26T15:00:00.000Z" }],
      next: { startsAt: "2026-11-26T07:00:00.000Z", endsAt: "2026-11-26T15:00:00.000Z" },
      exception: null,
      regular: [{ startsAt: "2026-11-25T07:00:00.000Z", endsAt: "2026-11-25T15:00:00.000Z" }],
    },
    openingRules: dashboard.openingRules,
    sections: dashboard.sections.filter((section) => section.enabled),
  };
};

/** Worst-case data for the schedule and an open shift: an endless title, many people with long and non-Latin names. */
/** A venue that was just created: no shifts, no sign-ups, no feedback yet. */
export const emptyDashboard = (): VenueDashboard =>
  fixtureDashboard({
    templates: [],
    slots: [],
    otherAssignments: [],
    myUpcomingShifts: [],
    myShiftCount: 0,
    feedback: { count: 0, averageRating: null, commentCount: 0, lowCount: 0, buckets: [] },
    feedbackEntries: [],
    feedbackEntriesPage: null,
  });

export const worstDashboard = (): VenueDashboard => {
  const dashboard = fixtureDashboard();
  const names = [
    "Maximiliane Theodora von Hohenstein-Liebenfels",
    "李小龍",
    "Ö",
    "Jean-Baptiste Emmanuel Zorg-Montgomery-Wellington",
    "Ada 🧁 Lovelace",
    "Bartholomäus Aloysius Wenzeslaus Prinz",
  ];
  const title = "Mittagstheke mit Kaffeeausschank, Kuchenverkauf, Pfandrücknahme und Fundsachen im Erdgeschoss Nordflügel";
  const crowded: UpcomingSlot = {
    ...lunch,
    template: { ...lunch.template, title, maxPeople: 12, minPeople: 10 },
    minPeople: 10,
    maxPeople: 12,
    assignedCount: names.length,
    missingPeople: 10 - names.length,
    assignments: names.map((name, index) => person(`Wst${index}`, `user-w${index}`, name, lunchTimes, "Temp01", title)),
  };
  return { ...dashboard, slots: dashboard.slots.map((slot) => (slot.template.id === "Temp01" ? crowded : slot)) };
};

const signOf = (venue: Venue): VenueSign => ({
  id: venue.id,
  name: venue.name,
  icon: venue.icon,
  accentColor: venue.accentColor,
  timezone: venue.timezone,
});

/** How each venue stands on Wednesday 25 Nov at 10:00 in Berlin (`FIXTURE_NOW`). */
const fixtureStates: Record<string, VenueOpenState> = {
  Cafe01: { kind: "open", until: "2026-11-25T15:00:00.000Z" },
  Bar002: { kind: "opens", at: "2026-11-25T19:00:00.000Z" },
  Lab003: { kind: "open", until: "2026-11-25T17:00:00.000Z" },
  Lib004: { kind: "open", until: "2026-11-25T21:00:00.000Z" },
  Gar005: { kind: "opens", at: "2026-11-28T09:00:00.000Z" },
  Kit006: { kind: "closed" },
  Inf007: { kind: "open", until: "2026-11-25T14:00:00.000Z" },
};

/** A venue as the overview lists it: its sign and how it stands. */
export const overviewVenue = (venue: Venue, state: VenueOpenState = fixtureStates[venue.id] ?? { kind: "closed" }): OverviewVenue => ({
  ...signOf(venue),
  state,
});

export const fixtureOverviewVenues: OverviewVenue[] = fixtureVenues.map((venue) => overviewVenue(venue));

const venueById = (id: string) => fixtureVenues.find((venue) => venue.id === id) ?? fixtureVenues[0]!;
const upcoming = (
  id: string,
  venueId: string,
  startsAt: string,
  endsAt: string,
  title: string | null,
  names: string[],
  count = names.length,
): UpcomingShift => ({ id, venue: signOf(venueById(venueId)), startsAt, endsAt, title, coworkers: { names, count } });

/**
 * The viewer's next shifts at four venues, as the mockup shows them: the bar tonight, lunch at the café tomorrow (the
 * schedule's Temp01), the inventory next Wednesday, free time in the garden and the reading room's evening on Saturday.
 */
export const fixtureUpcomingShifts = (): UpcomingShifts => ({
  entries: [
    upcoming("Mine10", "Bar002", "2026-11-25T19:00:00.000Z", "2026-11-25T23:00:00.000Z", "Theke", ["Nora Weiß"]),
    upcoming("Mine11", "Cafe01", lunchTimes.startsAt, lunchTimes.endsAt, "Mittagstheke", ["Lena Hofmann", "Tom Berger"]),
    upcoming("Mine12", "Cafe01", "2026-12-02T13:00:00.000Z", "2026-12-02T16:00:00.000Z", "Inventur", ["Lena Hofmann", "Tom Berger"]),
    upcoming("Mine13", "Gar005", "2026-12-05T09:00:00.000Z", "2026-12-05T11:00:00.000Z", null, ["Jonas Kern", "Mia Sommer", "Rita Ernst"]),
    upcoming(
      "Mine14",
      "Lib004",
      "2026-12-05T17:00:00.000Z",
      "2026-12-05T21:00:00.000Z",
      "Abendaufsicht",
      ["Anna Roth", "Ben Ito", "Clara Weber", "Deniz Aydın"],
      6,
    ),
  ],
  total: 5,
  venues: 4,
  next: null,
});

/**
 * The worst case for the overview (break-ui): endless shift and venue names, emoji and non-Latin text, a shift without a
 * title, a crowd working along, a venue that opens only while staffed, and more shifts than the list shows.
 */
export const worstUpcomingShifts = (venues: OverviewVenue[]): UpcomingShifts => {
  const long = venues[0]!;
  const kana = venues[1]!;
  const one = venues[2]!;
  const crowd = ["Maximiliane Theodora von Hohenstein-Liebenfels", "李小龍", "Ö", "Ada 🧁 Lovelace"];
  const at = (
    venue: OverviewVenue,
    id: string,
    startsAt: string,
    endsAt: string,
    title: string | null,
    names: string[],
    count = names.length,
  ) => ({
    id,
    venue: { id: venue.id, name: venue.name, icon: venue.icon, accentColor: venue.accentColor, timezone: venue.timezone },
    startsAt,
    endsAt,
    title,
    coworkers: { names, count },
  });
  return {
    entries: [
      at(
        long,
        "Wrst01",
        "2026-11-25T08:00:00.000Z",
        "2026-11-25T16:00:00.000Z",
        "Mittagstheke mit Kaffeeausschank, Kuchenverkauf, Pfandrücknahme und Fundsachen im Erdgeschoss Nordflügel",
        crowd,
        48,
      ),
      at(kana, "Wrst02", "2026-11-25T19:00:00.000Z", "2026-11-25T23:00:00.000Z", "夜のシフト 🌙", ["李小龍"]),
      at(one, "Wrst03", "2026-11-26T08:00:00.000Z", "2026-11-26T09:00:00.000Z", "X", []),
      at(long, "Wrst04", "2026-11-27T10:00:00.000Z", "2026-11-27T12:00:00.000Z", null, crowd, 4),
      ...Array.from({ length: 8 }, (_, index) =>
        at(
          one,
          `Wrst${String(index + 10)}`,
          `2026-12-0${(index % 8) + 1}T09:00:00.000Z`,
          `2026-12-0${(index % 8) + 1}T11:00:00.000Z`,
          `Schicht ${index + 1}`,
          [],
        ),
      ),
    ],
    total: 87,
    venues: 3,
    next: { venueId: long.id, venueName: long.name },
  };
};
