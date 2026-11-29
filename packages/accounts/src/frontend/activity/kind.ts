/**
 * The kinds of the activity page: one list, and the kind decides which entries it shows and which filters it has. The
 * kinds are the tabs of the page's head (`ActivityTabs`); each kind declares its own list query (in its directory),
 * and the kind lives beside it in the address as the page parameter `kind=…` (left out for the default kind).
 */
export const ACTIVITY_PATH = "/app/accounts/activity";
/** A notification batch's own record. */
export const BATCH_PATH = `${ACTIVITY_PATH}/notifications`;

export const ACTIVITY_KINDS = ["audit", "notifications", "reminders", "deleted"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
/** The kind the page shows when the address names none. */
export const DEFAULT_KIND: ActivityKind = "audit";

/** The page parameter that names the kind; every kind's declaration lists it beside its own parameters. */
export const KIND_PARAM = "kind";

/** The kind an address names; an unknown kind falls back to the default (`unknownKind` reports the value). */
export const activityKindOf = (params: URLSearchParams): ActivityKind => {
  const kind = params.get(KIND_PARAM);
  return (ACTIVITY_KINDS as readonly string[]).includes(kind ?? "") ? (kind as ActivityKind) : DEFAULT_KIND;
};

/** A `kind` the address names that is none of the kinds, for the notice of what did not apply; else undefined. */
export const unknownKind = (params: URLSearchParams): string | undefined => {
  const kind = params.get(KIND_PARAM);
  return kind !== null && !(ACTIVITY_KINDS as readonly string[]).includes(kind) ? kind : undefined;
};

/** A kind's list parameters with the kind in front (the default kind needs none), as every address of the page has them. */
export const withKind = (kind: ActivityKind, params: URLSearchParams): URLSearchParams => {
  const next = new URLSearchParams();
  if (kind !== DEFAULT_KIND) next.set(KIND_PARAM, kind);
  for (const [name, value] of params) if (name !== KIND_PARAM) next.append(name, value);
  return next;
};

/** The address of a kind with nothing else set: where switching the kind leads, so no filter of another kind stays. */
export const kindHref = (kind: ActivityKind): string => (kind === DEFAULT_KIND ? ACTIVITY_PATH : `${ACTIVITY_PATH}?kind=${kind}`);

/** The address of a list on the activity page: its query parameters, and the page parameters beside them. */
export const activityHref = (params: URLSearchParams): string => {
  const text = params.toString();
  return text ? `${ACTIVITY_PATH}?${text}` : ACTIVITY_PATH;
};

// As the lists' own addresses (`serialize`): `,` `:` `/` and `@` stay readable, every other sign stays encoded.
const readable = (params: URLSearchParams) => params.toString().replace(/%(?:2C|3A|2F|40)/gi, (escape) => decodeURIComponent(escape));

/**
 * The activity address for an address of one of the pages it replaced (`/audit`, `/notifications`, `/reminders`,
 * `/deleted-accounts`): the kind first, then every parameter carried over; only the search moved from `search` to `q`,
 * and a `q` that is already there wins.
 */
export const legacyListHref = (kind: ActivityKind, params: URLSearchParams): string => {
  const next = new URLSearchParams();
  if (kind !== DEFAULT_KIND) next.set("kind", kind);
  for (const [name, value] of params) if (name !== "search" && name !== "kind") next.append(name, value);
  const search = params.get("search")?.trim();
  if (search && !params.has("q")) next.set("q", search);
  const text = readable(next);
  return text ? `${ACTIVITY_PATH}?${text}` : ACTIVITY_PATH;
};
