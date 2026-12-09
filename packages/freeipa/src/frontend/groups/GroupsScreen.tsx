import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Canvas,
  Check,
  Dialog,
  Field,
  Input,
  Menu,
  Nav,
  type NavGroup,
  Pane,
  SegmentedControl,
  Tabs,
  Text,
  useLocale,
  useToast,
  VirtualList,
  VirtualTableBody,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { groupService } from "../../backend/groups";
import { byName } from "../../backend/groups/order";
import {
  AccessApps,
  type AppSign,
  Avatar,
  ContextRow,
  ContextSection,
  CountSkeleton,
  DeletedNote,
  DialogPart,
  Effective,
  ErrorLine,
  GROUP_COLUMNS,
  GROUP_ROW_HEIGHT,
  GroupColumns,
  GroupDrawing,
  GroupHead,
  GroupSign,
  GroupTable,
  ListDrawing,
  ListEmpty,
  type ListedGroup,
  LoseList,
  type Member,
  MemberError,
  MemberRow,
  MemberSkeleton,
  MembersColumn,
  nameOf,
  PageState,
  PendingNote,
  type Person,
  PickHeading,
  PickList,
  PickRow,
  Refusal,
  RefusedPeople,
  RowDeed,
  WarnLine,
} from "./groups.port";
import { type GroupMessages, groupMessages } from "./messages";

export type GroupsScope = "all" | "managed" | "member" | "direct";
/** Why the page has no groups to show. */
export type GroupsProblem = "facts_unavailable" | "not_owner" | "unavailable";
export type GroupOverview = Extract<Awaited<ReturnType<typeof groupService.overview>>, { ok: true }>["data"];
type Pending = GroupOverview["pending"];

export type GroupsScreenProps = {
  /** A Cloud administrator: creates, edits, makes POSIX, deletes and appoints managers. */
  admin: boolean;
  scope: GroupsScope;
  search: string;
  /** The first page of the list as the server read it, or why there is none. */
  list: { groups: ListedGroup[]; next: string | null } | { problem: GroupsProblem };
  /** The group open beside the list (`/groups/:id`); `overview` is null when there is no such group. */
  open: { id: string; direct: boolean; overview: GroupOverview | null } | null;
  /** A group just deleted that Cloud still applies (`?deleted=`), with the people left. */
  deleted: { id: string; name: string; people: number } | null;
  /** The apps by ID, for the access of a group: name, symbol and colour. */
  apps: Record<string, AppSign>;
};

export const GROUPS_PATH = "/app/freeipa/groups";
const ACCOUNT_PATH = "/app/freeipa/me";
/** Today's group administration in Core, for an administrator while the app does not own the directory. */
const CORE_GROUPS = "/admin/groups";
/** Cloud's delivery of a change is asked every 5 s, for at most 2 minutes. */
const POLL_MS = 5_000;
const POLL_FOR_MS = 120_000;

type Relation = { kind: "user" | "group"; externalId: string };
type Failure = { code: string; message: string; accounts?: Person[]; suggestion?: string };
type Done = {
  group: { externalId: string; handle: string; gidNumber: number | null };
  pending: Pending;
  notice: string | null;
  warning: string | null;
};
/** What went wrong at one place, and the way back from it. */
type RowError = { text: string; back: "reload" | "hide" | "details"; accounts?: Person[] };

class Refused extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const failureOf = async (response: { json(): Promise<unknown> }): Promise<Failure> => {
  const body = await response.json().catch(() => null);
  if (!isRecord(body) || typeof body.code !== "string") return { code: "unavailable", message: "" };
  return {
    code: body.code,
    message: typeof body.message === "string" ? body.message : "",
    accounts: Array.isArray(body.accounts) ? (body.accounts as Person[]) : undefined,
    suggestion: typeof body.suggestion === "string" ? body.suggestion : undefined,
  };
};
/** Runs a change and answers what it did, or throws what refused it. */
const change = async (send: () => Promise<{ ok: boolean; json(): Promise<unknown> }>): Promise<Done> => {
  const response = await send().catch(() => null);
  if (!response) throw new Refused({ code: "directory_unavailable", message: "" });
  if (!response.ok) throw new Refused(await failureOf(response));
  return (await response.json()) as Done;
};
const failed = (error: unknown): Failure => (error instanceof Refused ? error.failure : { code: "unavailable", message: "" });

/** A refusal in the person's words, with its way back; `doing` picks the sentence for "FreeIPA does not answer". */
const rowError = (t: GroupMessages, failure: Failure, doing: "add" | "remove" | "save"): RowError => {
  switch (failure.code) {
    case "remove_admin_first":
      return { text: t.adminFirst, back: "details", accounts: failure.accounts ?? [] };
    case "directory_unavailable":
    case "unavailable":
      return { text: doing === "add" ? t.noAnswerAdded : doing === "remove" ? t.noAnswerRemoved : t.noAnswerSaved, back: "reload" };
    case "facts_unavailable":
      return { text: t.rereading, back: "reload" };
    case "entry_changed":
      return { text: t.changed, back: "reload" };
    case "not_found":
      return { text: t.notFound, back: "reload" };
    case "directory_refused":
      return { text: t.refused({ reason: failure.message }), back: "hide" };
    case "directory_limit":
      return { text: t.limit, back: "hide" };
    case "forbidden":
      return { text: t.forbidden, back: "hide" };
    case "not_owner":
      return { text: t.notOwned, back: "hide" };
    case "handle_taken":
      return { text: t.taken, back: "hide" };
    default:
      return { text: t.invalid, back: "hide" };
  }
};

/** The address of the list or of a group, with the list's view and search kept. */
const addressOf = (scope: GroupsScope, search: string, id?: string, extra?: Record<string, string>) => {
  const params = new URLSearchParams();
  if (scope !== "all") params.set("scope", scope);
  if (search) params.set("search", search);
  for (const [key, value] of Object.entries(extra ?? {})) params.set(key, value);
  const path = id ? `${GROUPS_PATH}/${encodeURIComponent(id)}` : GROUPS_PATH;
  const text = params.toString();
  return text ? `${path}?${text}` : path;
};

/**
 * Asks Cloud's delivery of a group's change every 5 s while people are left, for at most 2 minutes; `again` asks
 * once more and starts the 2 minutes anew.
 */
const usePending = (id: () => string | null, initial: Pending | null) => {
  const [delivery, setDelivery] = createSignal<Pending | null>(initial);
  const [gaveUp, setGaveUp] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let until = 0;
  const ask = async () => {
    const group = id();
    if (!group) return;
    const response = await apiClient.groups[":id"].pending.$get({ param: { id: group } }).catch(() => null);
    if (response?.ok) setDelivery((await response.json()) as Pending);
    schedule();
  };
  const schedule = () => {
    clearTimeout(timer);
    const now = delivery();
    if (!now || now.changes === 0 || now.failures.length > 0) return;
    if (Date.now() > until) return void setGaveUp(true);
    timer = setTimeout(() => void ask(), POLL_MS);
  };
  const start = (next?: Pending) => {
    if (next) setDelivery(next);
    setGaveUp(false);
    until = Date.now() + POLL_FOR_MS;
    schedule();
  };
  // client-only: follows the delivery of changes the server's first picture already counts
  onMount(() => start());
  onCleanup(() => clearTimeout(timer));
  return {
    pending: delivery,
    gaveUp,
    start,
    again: () => {
      until = Date.now() + POLL_FOR_MS;
      setGaveUp(false);
      void ask();
    },
  };
};

/** The search in the list's head: a symbol that opens a field on itself or on "/", which searches on Enter. */
function ListSearch(props: { t: GroupMessages; search: string; go: (search: string) => void }) {
  const [open, setOpen] = createSignal(props.search !== "");
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  onMount(() => {
    const slash = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable], [role=dialog]")) return;
      event.preventDefault();
      setOpen(true);
      queueMicrotask(() => field?.focus());
    };
    document.addEventListener("keydown", slash);
    onCleanup(() => document.removeEventListener("keydown", slash));
  });
  return (
    <Show
      when={open()}
      fallback={
        <Button
          variant="ghost"
          icon="search"
          label={`${props.t.searchGroups} (/)`}
          onClick={() => {
            setOpen(true);
            queueMicrotask(() => field?.focus());
          }}
        />
      }
    >
      <Input
        type="search"
        icon="search"
        label={props.t.searchGroups}
        placeholder={props.t.searchGroups}
        value={props.search}
        ref={(element) => {
          field = element;
        }}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          const input = event.currentTarget as HTMLInputElement;
          if (event.key === "Enter") props.go(input.value.trim());
          if (event.key === "Escape") {
            if (props.search) props.go("");
            else setOpen(false);
          }
        }}
      />
    </Show>
  );
}

/** Adding members, nested groups or managers: one search over people and groups; each hit adds with one press. */
function AddDialog(props: {
  t: GroupMessages;
  group: GroupOverview;
  kind: "member" | "group" | "manager";
  close: (changed: boolean) => void;
}) {
  const t = () => props.t;
  const [term, setTerm] = createSignal("");
  const [added, setAdded] = createSignal<Set<string>>(new Set());
  const [refusal, setRefusal] = createSignal<RowError | null>(null);
  const kinds = (): ("user" | "group")[] => (props.kind === "group" ? ["group"] : ["user", "group"]);
  const id = () => props.group.group.externalId;
  // who is in it directly already: the managers come with the group, the direct members are asked once
  const [inside, setInside] = createSignal<Set<string> | null>(null);
  // client-only: the dialog mounts on a click; who is in the group directly waits for that
  onMount(async () => {
    if (props.kind === "manager") {
      const managers = props.group.managers;
      return setInside(new Set([...managers.users, ...managers.groups].map((entry) => entry.externalId)));
    }
    const response = await apiClient.groups[":id"].members.$get({ param: { id: id() }, query: { direct: "true" } }).catch(() => null);
    const body: unknown = response?.ok ? await response.json() : null;
    if (isRecord(body) && Array.isArray(body.users) && Array.isArray(body.groups))
      setInside(new Set<string>([...body.users, ...body.groups].filter(isRecord).map((entry) => String(entry.externalId))));
    else setInside(new Set<string>());
  });
  type Hits = { term: string; user: Person[]; group: { externalId: string; handle: string; description: string | null }[] };
  const [hits, setHits] = createSignal<Hits | null>(null);
  const [searchFailed, setSearchFailed] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking: AbortController | undefined;
  const find = (wanted: string) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      asking?.abort();
      const own = new AbortController();
      asking = own;
      try {
        const [user, group] = await Promise.all(
          (["user", "group"] as const).map(async (kind) => {
            if (!kinds().includes(kind)) return [];
            const response = await apiClient.groups.candidates.$get(
              { query: { kind, ...(wanted ? { search: wanted } : {}) } },
              { init: { signal: own.signal } },
            );
            if (!response.ok) throw new Error("search");
            const body: unknown = await response.json();
            return isRecord(body) && Array.isArray(body.items) ? body.items : [];
          }),
        );
        setSearchFailed(false);
        setHits({ term: wanted, user: (user as Person[]).slice(0, 30), group: (group as Hits["group"]).slice(0, 30) });
      } catch {
        if (!own.signal.aborted) setSearchFailed(true);
      }
    }, 200);
  };
  // client-only: the dialog mounts on a click; its first hits wait for that
  onMount(() => find(""));
  onCleanup(() => {
    clearTimeout(timer);
    asking?.abort();
  });
  const adding = mutation.create({
    mutation: async (relation: Relation, { abortSignal }) => {
      const target = props.kind === "manager" ? apiClient.groups[":id"].managers : apiClient.groups[":id"].members;
      return change(() => target.$post({ param: { id: id() }, json: relation }, { init: { signal: abortSignal } }));
    },
  });
  onCleanup(adding.abort);
  const add = async (relation: Relation) => {
    setRefusal(null);
    if ((await adding.mutate(relation)) === "success") return setAdded((now) => new Set(now).add(relation.externalId));
    const error = adding.error();
    if (error) setRefusal(rowError(t(), failed(error), "add"));
  };
  // the results of an older term do not match the field any more: placeholders in their place, headings stay
  const stale = () => hits()?.term !== term().trim();
  const title = () =>
    props.kind === "member"
      ? t().memberTo({ name: props.group.group.handle })
      : props.kind === "group"
        ? t().groupTo({ name: props.group.group.handle })
        : t().managerTo({ name: props.group.group.handle });
  const state = (entry: string): "in" | "done" | "open" =>
    added().has(entry) ? "done" : inside()?.has(entry) || entry === id() ? "in" : "open";
  const end = (relation: Relation, name: string) => {
    const now = state(relation.externalId);
    if (now === "in") return <>{t().alreadyIn}</>;
    if (now === "done") return <>{t().added}</>;
    return (
      <Button
        variant="ghost"
        icon="plus"
        label={`${name} ${props.kind === "manager" ? t().addManager : t().addMember}`}
        mutation={adding}
        failed={false}
        action={() => void add(relation)}
      />
    );
  };
  return (
    <Dialog
      title={title()}
      open
      onOpenChange={(open) => !open && props.close(added().size > 0)}
      foot={
        <Button variant="primary" onClick={() => props.close(added().size > 0)}>
          {t().done}
        </Button>
      }
    >
      <Input
        type="search"
        icon="search"
        label={t().searchPeopleGroups}
        placeholder={t().searchPeopleGroups}
        value={term()}
        autofocus
        onInput={(value) => {
          setTerm(value);
          find(value.trim());
        }}
      />
      <Canvas label={title()}>
        <DialogPart>
          <PickList busy={stale() || inside() === null}>
            <Show when={refusal()}>
              {(error) => (
                <ErrorLine
                  text={error().text}
                  back={
                    <button type="button" onClick={() => setRefusal(null)}>
                      {t().hide}
                    </button>
                  }
                />
              )}
            </Show>
            <Show when={searchFailed()}>
              <ErrorLine
                text={t().searchFailed}
                back={
                  <button type="button" onClick={() => find(term().trim())}>
                    {t().retry}
                  </button>
                }
              />
            </Show>
            <For each={kinds()}>
              {(kind) => (
                <>
                  <PickHeading text={kind === "user" ? t().people : t().groups} />
                  <Show
                    when={!stale() && inside() !== null}
                    fallback={<For each={kind === "user" ? [0, 1, 2] : [0]}>{(index) => <MemberSkeleton index={index} />}</For>}
                  >
                    <Show
                      when={(kind === "user" ? hits()?.user : hits()?.group)?.length}
                      fallback={<PickHeading text={t().nothingFound} />}
                    >
                      <Show
                        when={kind === "user"}
                        fallback={
                          <For each={hits()?.group ?? []}>
                            {(group) => (
                              <PickRow
                                sign={<GroupSign />}
                                name={group.handle}
                                line={group.description ?? undefined}
                                state={state(group.externalId)}
                                end={end({ kind: "group", externalId: group.externalId }, group.handle)}
                              />
                            )}
                          </For>
                        }
                      >
                        <For each={hits()?.user ?? []}>
                          {(person) => (
                            <PickRow
                              sign={<Avatar person={person} />}
                              name={nameOf(person)}
                              line={person.displayName ? person.handle : undefined}
                              state={state(person.externalId)}
                              end={end({ kind: "user", externalId: person.externalId }, nameOf(person))}
                            />
                          )}
                        </For>
                      </Show>
                    </Show>
                  </Show>
                </>
              )}
            </For>
          </PickList>
        </DialogPart>
      </Canvas>
    </Dialog>
  );
}

/** A new group (administrators): name, description and whether FreeIPA gives it a GID; a taken name offers another. */
function NewGroupDialog(props: { t: GroupMessages; close: () => void; created: (done: Done) => void }) {
  const t = () => props.t;
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [posix, setPosix] = createSignal(true);
  const [missing, setMissing] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Failure | null>(null);
  const creating = mutation.create({
    mutation: async (json: { handle: string; description: string; posix: boolean }, { abortSignal }) =>
      change(() => apiClient.groups.$post({ json }, { init: { signal: abortSignal } })),
  });
  onCleanup(creating.abort);
  const create = async () => {
    setRefusal(null);
    const handle = name().trim();
    if (!handle) return setMissing(true);
    if ((await creating.mutate({ handle, description: description().trim(), posix: posix() })) === "success") {
      const done = creating.data();
      if (done) props.created(done);
      return;
    }
    const error = creating.error();
    if (error) setRefusal(failed(error));
  };
  const nameError = () =>
    missing()
      ? t().required
      : refusal()?.code === "handle_taken"
        ? t().taken
        : refusal()?.code === "invalid_input"
          ? t().invalid
          : undefined;
  const other = () => {
    const error = refusal();
    return error && error.code !== "handle_taken" && error.code !== "invalid_input" ? rowError(t(), error, "save") : null;
  };
  return (
    <Dialog
      title={t().newTitle}
      open
      busy={creating.loading()}
      onOpenChange={(open) => !open && props.close()}
      foot={
        <>
          <Button disabled={creating.loading()} onClick={props.close}>
            {t().cancel}
          </Button>
          <Button variant="primary" mutation={creating} failed={false} action={() => void create()}>
            {t().create}
          </Button>
        </>
      }
    >
      <Show when={other()}>
        {(error) => (
          <Canvas label={t().newTitle}>
            <DialogPart>
              <ErrorLine
                text={error().text}
                back={
                  <button type="button" onClick={() => setRefusal(null)}>
                    {t().hide}
                  </button>
                }
              />
            </DialogPart>
          </Canvas>
        )}
      </Show>
      <Field name="handle" label={t().name} error={nameError()}>
        <Input
          value={name()}
          maxLength={255}
          autocomplete="off"
          spellcheck={false}
          autocapitalize="off"
          onInput={(value) => {
            setName(value);
            setMissing(false);
            setRefusal(null);
          }}
        />
      </Field>
      <Show when={refusal()?.code === "handle_taken" && refusal()?.suggestion}>
        {(suggestion) => (
          <Button
            variant="text"
            onClick={() => {
              setName(suggestion());
              setRefusal(null);
            }}
          >
            {t().take({ name: suggestion() })}
          </Button>
        )}
      </Show>
      <Field name="description" label={`${t().description} (${t().optional})`}>
        <Input multiline rows={3} value={description()} maxLength={2000} onInput={setDescription} />
      </Field>
      <Check switch label={t().posixGroup} description={t().posixHint} checked={posix()} onChange={setPosix} />
    </Dialog>
  );
}

/**
 * FreeIPA's groups on v2, ported from the approved mockup cloud-dev/freeipa-groups-v1 v8 (`groups.port.tsx`,
 * `styles/groups.port.css`): the groups in one dense table under the views "Alle · Verwalte ich · Bin Mitglied"; a
 * group opens beside it with a tinted head that says whether it is a POSIX group, its members, and what contains,
 * manages and reads it. Everything a person sees first comes with the first HTML; the address holds the view, the
 * search, the open group and its member choice. A person sees only the deeds they may take.
 */
export default function GroupsScreen(props: GroupsScreenProps) {
  const locale = useLocale();
  const t = createMemo(() => groupMessages.resolve([locale()]).t);
  const toast = useToast();
  const number = (value: number) => value.toLocaleString(locale());
  const listHref = (change: { scope?: GroupsScope; search?: string } = {}) =>
    addressOf(change.scope ?? props.scope, change.search ?? props.search);
  const groupHref = (id: string) => addressOf(props.scope, props.search, id);
  const go = (href: string) => window.location.assign(href);

  // ── the list: the server's first page, the next ones at its end
  const first = "groups" in props.list ? props.list : null;
  type Page = { groups: ListedGroup[]; next: string | null };
  const list = query.createInfinite<string, Page, string>({
    source: () => `${props.scope}:${props.search}`,
    initial: { source: `${props.scope}:${props.search}`, pages: first ? [first] : [] },
    enabled: () => first !== null,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.groups.$get(
        { query: { scope: props.scope, ...(props.search ? { search: props.search } : {}), ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().moreFailed);
      return (await response.json()) as Page;
    },
    getNextCursor: (page) => page.next,
  });
  const groups = createMemo(() => {
    const seen = new Set<string>();
    return list
      .pages()
      .flatMap((page) => page.groups)
      .filter((group) => !seen.has(group.externalId) && seen.add(group.externalId));
  });

  const deleted = usePending(
    () => props.deleted?.id ?? null,
    props.deleted ? { people: props.deleted.people, changes: props.deleted.people, failures: [], message: null } : null,
  );

  // ── the open group
  const [overview, setOverview] = createSignal<GroupOverview | null>(props.open?.overview ?? null);
  const groupId = () => props.open?.id ?? null;
  const mayWrite = () => overview()?.canManage === true;
  const [direct, setDirect] = createSignal(props.open?.direct ?? false);
  const [warning, setWarning] = createSignal(false);
  const [errors, setErrors] = createSignal<Record<string, RowError>>({});
  const setError = (key: string, error: RowError | null) =>
    setErrors((now) => {
      const next = { ...now };
      if (error) next[key] = error;
      else delete next[key];
      return next;
    });
  const pending = usePending(groupId, props.open?.overview?.pending ?? null);

  type MembersPage = { users: Member[]; next: "rest" | null; direct: boolean };
  const firstMembers = props.open?.overview;
  const members = query.createInfinite<boolean, MembersPage, "rest">({
    source: direct,
    initial: {
      source: props.open?.direct ?? false,
      pages: firstMembers
        ? [
            {
              users: firstMembers.members.first,
              next:
                (props.open?.direct ? firstMembers.members.direct : firstMembers.members.all) > firstMembers.members.first.length
                  ? "rest"
                  : null,
              direct: props.open?.direct ?? false,
            },
          ]
        : [],
    },
    enabled: () => firstMembers !== null && firstMembers !== undefined,
    // the API answers the whole list of a kind; the first page came with the HTML, the rest follows at its end
    loadPage: async (wanted, { abortSignal }) => {
      const id = groupId();
      if (!id) return { users: [], next: null, direct: wanted };
      const response = await apiClient.groups[":id"].members.$get(
        { param: { id }, query: { direct: String(wanted) as "true" | "false" } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().moreFailed);
      const body = (await response.json()) as { users: Member[] };
      return { users: [...body.users].sort(byName), next: null, direct: wanted };
    },
    getNextCursor: (page) => page.next,
  });
  const current = () => members.pages()[0]?.direct === direct();
  type Entry = { member: Member } | { error: RowError; member: Member };
  const entries = createMemo((): Entry[] => {
    if (!current()) return [];
    const seen = new Set<string>();
    const failures = errors();
    return members
      .pages()
      .flatMap((page) => page.users)
      .filter((member) => !seen.has(member.externalId) && seen.add(member.externalId))
      .flatMap((member) => {
        const error = failures[`member:${member.externalId}`];
        return error ? [{ member }, { error, member }] : [{ member }];
      });
  });
  const memberCount = () => {
    const now = overview();
    if (!now || !current()) return null;
    return direct() ? now.members.direct : now.members.all;
  };
  const choose = (value: string) => {
    const next = value === "direct";
    setDirect(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("members", "direct");
    else url.searchParams.delete("members");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  };

  /** Reads the group again after a change: head, context and the members of the chosen kind. */
  const reread = async () => {
    const id = groupId();
    if (!id) return;
    const response = await apiClient.groups[":id"].overview
      .$get({ param: { id }, query: { direct: String(direct()) as "true" | "false" } })
      .catch(() => null);
    if (response?.ok) setOverview((await response.json()) as GroupOverview);
    void members.refresh();
  };
  const settle = (done: Done, message: string) => {
    if (done.warning) setWarning(true);
    pending.start(done.pending);
    void reread();
    toast(message, { status: "ok" });
    if (done.notice) toast(done.notice);
  };

  // ── row deeds: remove a member, a nested group or a manager; a refusal stands at the row
  const removeRelation = async (key: string, kind: "members" | "managers", relation: Relation, name: string, undo: boolean) => {
    const id = groupId();
    if (!id) return;
    setError(key, null);
    try {
      const target = kind === "members" ? apiClient.groups[":id"].members : apiClient.groups[":id"].managers;
      const done = await change(() => target.$delete({ param: { id }, json: relation }));
      if (done.warning) setWarning(true);
      pending.start(done.pending);
      void reread();
      toast(t().removed({ name }), {
        status: "ok",
        ...(undo
          ? {
              undo: async () => {
                try {
                  settle(await change(() => target.$post({ param: { id }, json: relation })), t().added);
                } catch (error) {
                  setError(key, rowError(t(), failed(error), "add"));
                }
              },
            }
          : {}),
      });
      if (done.notice) toast(done.notice);
    } catch (error) {
      setError(key, rowError(t(), failed(error), "remove"));
    }
  };
  const [details, setDetails] = createSignal<{ member: string; accounts: Person[] } | null>(null);
  const backOf = (key: string, error: RowError, member: string) => (
    <Show
      when={error.back === "reload"}
      fallback={
        <>
          <Show when={error.back === "details"}>
            <button type="button" onClick={() => setDetails({ member, accounts: error.accounts ?? [] })}>
              {t().details}
            </button>
          </Show>
          <button type="button" onClick={() => setError(key, null)}>
            {t().hide}
          </button>
        </>
      }
    >
      <button type="button" onClick={() => window.location.reload()}>
        {t().reload}
      </button>
    </Show>
  );
  const removeDeed = (key: string, kind: "members" | "managers", relation: Relation, name: string, undo: boolean) => (
    <RowDeed label={t().remove({ name })} onClick={() => void removeRelation(key, kind, relation, name, undo)} />
  );

  // ── dialogs
  const [adding, setAdding] = createSignal<"member" | "group" | "manager" | null>(null);
  const [newOpen, setNewOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  const [posixing, setPosixing] = createSignal(false);
  const [deleteOpen, setDeleteOpen] = createSignal(false);
  const [dialogError, setDialogError] = createSignal<RowError | null>(null);
  const [deleteRefusal, setDeleteRefusal] = createSignal<Failure | null>(null);
  const saving = mutation.create({
    mutation: async (description: string, { abortSignal }) =>
      change(() =>
        apiClient.groups[":id"].$patch({ param: { id: groupId() ?? "" }, json: { description } }, { init: { signal: abortSignal } }),
      ),
  });
  const makingPosix = mutation.create({
    mutation: async (_: undefined, { abortSignal }) =>
      change(() => apiClient.groups[":id"].posix.$put({ param: { id: groupId() ?? "" } }, { init: { signal: abortSignal } })),
  });
  const removing = mutation.create({
    mutation: async (_: undefined, { abortSignal }) =>
      change(() => apiClient.groups[":id"].$delete({ param: { id: groupId() ?? "" } }, { init: { signal: abortSignal } })),
  });
  onCleanup(() => {
    saving.abort();
    makingPosix.abort();
    removing.abort();
  });
  const closeDialog = (set: (value: never) => void, value: unknown) => {
    setDialogError(null);
    (set as (value: unknown) => void)(value);
  };
  const save = async () => {
    setDialogError(null);
    if ((await saving.mutate(editing()?.trim() ?? "")) === "success") {
      setEditing(null);
      const done = saving.data();
      if (done) settle(done, t().saved);
      return;
    }
    const error = saving.error();
    if (error) setDialogError(rowError(t(), failed(error), "save"));
  };
  const makePosix = async () => {
    setDialogError(null);
    if ((await makingPosix.mutate(undefined)) === "success") {
      setPosixing(false);
      const done = makingPosix.data();
      if (!done) return;
      // the mark beside the name changes in place, before the group is read again
      setOverview((now) => now && { ...now, group: { ...now.group, gidNumber: done.group.gidNumber } });
      settle(done, t().posixDone({ name: done.group.handle, gid: String(done.group.gidNumber ?? "") }));
      return;
    }
    const error = makingPosix.error();
    if (error) setDialogError(rowError(t(), failed(error), "save"));
  };
  const remove = async () => {
    setDialogError(null);
    setDeleteRefusal(null);
    if ((await removing.mutate(undefined)) === "success") {
      const done = removing.data();
      if (!done) return;
      return go(
        done.pending.changes > 0
          ? addressOf(props.scope, props.search, undefined, { deleted: done.group.externalId, name: done.group.handle })
          : listHref(),
      );
    }
    const error = removing.error();
    if (!error) return;
    const failure = failed(error);
    if (failure.code === "remove_admin_first") setDeleteRefusal(failure);
    else setDialogError(rowError(t(), failure, "remove"));
  };

  const navGroups = (): NavGroup[] => [
    {
      items: [
        { label: t().myAccount, icon: "user-circle", href: ACCOUNT_PATH },
        { label: t().title, icon: "users-group", href: listHref({ scope: "all", search: "" }), current: true },
      ],
    },
  ];
  const newGroup = () => setNewOpen(true);
  const primary = () => {
    if (props.open) return mayWrite() ? { label: t().addMember, icon: "plus", onClick: () => setAdding("member") } : undefined;
    return props.admin && first ? { label: t().newGroup, icon: "plus", onClick: newGroup } : undefined;
  };

  // ── the list's column
  const emptyText = () => {
    if (props.search) return t().noMatch({ search: props.search });
    return { all: t().noneAll, managed: t().noneManaged, member: t().noneMember, direct: t().noneDirect }[props.scope];
  };
  const listColumn = () => (
    <Pane
      label={t().title}
      scrollKey="freeipa-groups"
      width={props.open ? { min: 300, default: 380 } : undefined}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                { label: t().all, href: listHref({ scope: "all" }), current: props.scope === "all" },
                { label: t().managed, href: listHref({ scope: "managed" }), current: props.scope === "managed" },
                { label: t().member, href: listHref({ scope: "member" }), current: props.scope === "member" || props.scope === "direct" },
              ]}
            />
          }
          end={
            <>
              <Show when={props.scope === "direct"}>
                <Button variant="ghost" icon="x" label={t().removeOnlyDirect} href={listHref({ scope: "member" })}>
                  {t().onlyDirect}
                </Button>
              </Show>
              <Show when={props.scope === "member"}>
                <Menu
                  variant="ghost"
                  icon="plus"
                  label={t().addFilter}
                  items={[{ label: t().onlyDirect, href: listHref({ scope: "direct" }) }]}
                >
                  {t().addFilter}
                </Menu>
              </Show>
              <ListSearch t={t()} search={props.search} go={(search) => go(listHref({ search }))} />
            </>
          }
        />
      }
    >
      <Canvas label={t().title}>
        <ListDrawing>
          <Show when={props.deleted && (deleted.pending()?.changes ?? 0) > 0 && props.deleted}>
            {(gone) => <DeletedNote t={t()} name={gone().name} people={deleted.pending()?.people ?? 0} locale={locale()} />}
          </Show>
          <Show
            when={first}
            fallback={
              <Show
                when={"problem" in props.list && props.list.problem === "facts_unavailable"}
                fallback={
                  <Show
                    when={"problem" in props.list && props.list.problem === "not_owner"}
                    fallback={
                      <PageState icon="plug-connected-x" title={t().unavailableTitle} text={t().unavailableText}>
                        <Button icon="refresh" onClick={() => window.location.reload()}>
                          {t().reload}
                        </Button>
                      </PageState>
                    }
                  >
                    <PageState icon="users-group" title={t().notYetTitle}>
                      <Show when={props.admin}>
                        <Button href={CORE_GROUPS}>{t().todayAdmin}</Button>
                      </Show>
                    </PageState>
                  </Show>
                }
              >
                <PageState icon="refresh" title={t().rereadingTitle} text={t().rereadingText}>
                  <Button icon="refresh" onClick={() => window.location.reload()}>
                    {t().reload}
                  </Button>
                </PageState>
              </Show>
            }
          >
            <Show
              when={groups().length > 0}
              fallback={
                <ListEmpty text={emptyText()}>
                  <Show when={props.search}>
                    <Button href={listHref({ search: "" })}>{t().resetSearch}</Button>
                  </Show>
                </ListEmpty>
              }
            >
              <GroupTable
                t={t()}
                locale={locale()}
                open={groupId()}
                mine={props.scope === "all" && !props.admin}
                href={groupHref}
                rowCount={list.hasMore() ? -1 : groups().length + 1}
                // only the rows in and near the view are in the page; the next page loads before the list's end
                body={(row) => (
                  <VirtualTableBody
                    items={groups()}
                    rowKey={(group) => group.externalId}
                    row={(group) => row(group)}
                    columns={GROUP_COLUMNS}
                    estimate={() => GROUP_ROW_HEIGHT}
                    restoreKey={`freeipa-groups:${props.scope}:${props.search}`}
                    paging={list}
                  />
                )}
                more={list.loadingMore() ? 3 : 0}
                tail={
                  // a reload reads the pages up to this place again (`restoreKey`), as the other failures here do
                  <Show when={list.error() && !list.loadingMore()} fallback={<ListEmpty text="" />}>
                    <ListEmpty text={t().moreFailed}>
                      <Button icon="refresh" onClick={() => window.location.reload()}>
                        {t().reload}
                      </Button>
                    </ListEmpty>
                  </Show>
                }
              />
            </Show>
          </Show>
        </ListDrawing>
      </Canvas>
    </Pane>
  );

  // ── the group's column
  const groupColumn = (now: GroupOverview) => {
    const handle = () => now.group.handle;
    const id = () => now.group.externalId;
    // an administrator's deeds: in the head on a wide screen, at the way back's end on the phone (`backActions`)
    const adminDeeds = () => (
      <>
        <Button icon="pencil" onClick={() => setEditing(overview()?.group.description ?? "")}>
          {t().edit}
        </Button>
        <Menu
          variant="ghost"
          label={t().moreActions({ name: handle() })}
          items={[
            ...(overview()?.group.gidNumber === null
              ? [{ label: t().makePosix, icon: "terminal-2", onClick: () => setPosixing(true) }]
              : []),
            { label: t().delete, icon: "trash", danger: true, onClick: () => setDeleteOpen(true) },
          ]}
        />
      </>
    );
    const actions = (
      <>
        <Show when={mayWrite()}>
          <Button variant="primary" icon="plus" floats label={t().addMemberTo({ name: handle() })} onClick={() => setAdding("member")}>
            {t().addMember}
          </Button>
        </Show>
        <Show when={props.admin}>{adminDeeds()}</Show>
        <Button variant="ghost" icon="x" label={t().close} href={listHref()} closes />
      </>
    );
    const context = () => {
      const o = overview() ?? now;
      const groupLine = (count: number) => t().membersCount({ count: number(count), one: count === 1 });
      return (
        <>
          <ContextSection
            title={t().contains}
            count={number(o.contained.length)}
            end={
              <Show when={mayWrite()}>
                <Button
                  variant="text"
                  icon="plus"
                  label={`${t().addGroup}: ${t().groupTo({ name: handle() })}`}
                  onClick={() => setAdding("group")}
                >
                  {t().addGroup}
                </Button>
              </Show>
            }
          >
            <For each={o.contained}>
              {(group) => {
                const key = `group:${group.externalId}`;
                const error = () => errors()[key];
                return (
                  <ContextRow
                    sign={<GroupSign />}
                    name={group.handle}
                    line={groupLine(group.members)}
                    refused={Boolean(error())}
                    deed={
                      mayWrite()
                        ? removeDeed(key, "members", { kind: "group", externalId: group.externalId }, group.handle, true)
                        : undefined
                    }
                    error={<Show when={error()}>{(e) => <ErrorLine text={e().text} back={backOf(key, e(), group.handle)} />}</Show>}
                  />
                );
              }}
            </For>
          </ContextSection>
          <ContextSection
            title={t().managers}
            count={number(o.managers.users.length + o.managers.groups.length)}
            end={
              <Show when={props.admin}>
                <Button variant="text" icon="plus" label={t().managerTo({ name: handle() })} onClick={() => setAdding("manager")}>
                  {t().addManager}
                </Button>
              </Show>
            }
          >
            <For each={o.managers.users}>
              {(person) => {
                const key = `manager:${person.externalId}`;
                const error = () => errors()[key];
                return (
                  <ContextRow
                    sign={<Avatar person={person} />}
                    name={nameOf(person)}
                    line={t().person}
                    refused={Boolean(error())}
                    deed={
                      props.admin
                        ? removeDeed(key, "managers", { kind: "user", externalId: person.externalId }, nameOf(person), false)
                        : undefined
                    }
                    error={<Show when={error()}>{(e) => <ErrorLine text={e().text} back={backOf(key, e(), nameOf(person))} />}</Show>}
                  />
                );
              }}
            </For>
            <For each={o.managers.groups}>
              {(group) => {
                const key = `manager:${group.externalId}`;
                const error = () => errors()[key];
                return (
                  <ContextRow
                    sign={<GroupSign />}
                    name={group.handle}
                    line={`${t().groupKind} · ${t().peopleCount({ count: number(group.members), one: group.members === 1 })}`}
                    refused={Boolean(error())}
                    deed={
                      props.admin
                        ? removeDeed(key, "managers", { kind: "group", externalId: group.externalId }, group.handle, false)
                        : undefined
                    }
                    error={<Show when={error()}>{(e) => <ErrorLine text={e().text} back={backOf(key, e(), group.handle)} />}</Show>}
                  />
                );
              }}
            </For>
            <Show when={o.managers.effective.length > 0}>
              <Effective
                summary={t().effectiveTotal({ count: number(o.managers.effective.length), one: o.managers.effective.length === 1 })}
                people={o.managers.effective}
              />
            </Show>
          </ContextSection>
          <Show when={o.parents.length > 0}>
            <ContextSection title={t().parents} count={number(o.parents.length)}>
              <For each={o.parents}>{(group) => <ContextRow sign={<GroupSign />} name={group.handle} />}</For>
            </ContextSection>
          </Show>
          <Show when={props.admin && o.access !== undefined}>
            <ContextSection title={t().access}>
              <AccessApps t={t()} locale={locale()} access={o.access ?? null} apps={props.apps} />
            </ContextSection>
          </Show>
        </>
      );
    };
    return (
      <Pane
        detail
        ownHead
        label={handle()}
        back={{ label: t().title, href: listHref() }}
        backActions={props.admin ? adminDeeds() : undefined}
      >
        <Canvas label={handle()}>
          <GroupDrawing label={handle()}>
            <GroupHead
              t={t()}
              locale={locale()}
              handle={handle()}
              description={(overview() ?? now).group.description}
              gid={(overview() ?? now).group.gidNumber}
              members={(overview() ?? now).members.all}
              contained={(overview() ?? now).contained.length}
              managers={{
                people: (overview() ?? now).managers.users.length,
                groups: (overview() ?? now).managers.groups.length,
                effective: (overview() ?? now).managers.effective.length,
              }}
              actions={actions}
            />
            <Show when={warning()}>
              <WarnLine
                text={t().raceWarning}
                action={
                  <Button icon="refresh" onClick={() => window.location.reload()}>
                    {t().reload}
                  </Button>
                }
              />
            </Show>
            <Show when={pending.pending() && (pending.pending()?.changes ?? 0) > 0 && pending.pending()}>
              {(state) => (
                <PendingNote
                  t={t()}
                  locale={locale()}
                  people={state().people}
                  failures={state().failures}
                  action={
                    state().failures.length > 0 ? (
                      <Button onClick={pending.again}>{t().checkAgain}</Button>
                    ) : pending.gaveUp() ? (
                      <Button icon="refresh" onClick={() => window.location.reload()}>
                        {t().reload}
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </Show>
            <GroupColumns
              members={
                <MembersColumn
                  title={t().members}
                  count={memberCount() === null ? <CountSkeleton /> : number(memberCount() ?? 0)}
                  busy={!current()}
                  choice={
                    <SegmentedControl
                      label={t().members}
                      value={direct() ? "direct" : "all"}
                      onChange={choose}
                      options={[
                        { value: "all", label: t().allMembers },
                        { value: "direct", label: t().directMembers },
                      ]}
                    />
                  }
                >
                  <Show when={current()} fallback={<For each={[0, 1, 2, 3, 4, 5, 6]}>{(index) => <MemberSkeleton index={index} />}</For>}>
                    <VirtualList
                      label={t().members}
                      items={entries()}
                      rowKey={(entry) => ("error" in entry ? `error:${entry.member.externalId}` : entry.member.externalId)}
                      restoreKey={`freeipa-group-members:${id()}:${direct() ? "direct" : "all"}`}
                      lines={1}
                      paging={members}
                      row={(entry) => {
                        const key = () => `member:${entry().member.externalId}`;
                        return (
                          <Show
                            when={"error" in entry() && (entry() as { error: RowError }).error}
                            fallback={
                              <MemberRow
                                t={t()}
                                member={entry().member}
                                refused={Boolean(errors()[key()])}
                                remove={
                                  mayWrite() && !entry().member.via ? (
                                    removeDeed(
                                      key(),
                                      "members",
                                      { kind: "user", externalId: entry().member.externalId },
                                      nameOf(entry().member),
                                      true,
                                    )
                                  ) : (
                                    <span />
                                  )
                                }
                              />
                            }
                          >
                            {(error) => (
                              <MemberError>
                                <ErrorLine text={error().text} back={backOf(key(), error(), nameOf(entry().member))} />
                              </MemberError>
                            )}
                          </Show>
                        );
                      }}
                    />
                  </Show>
                </MembersColumn>
              }
              context={context()}
            />
          </GroupDrawing>
        </Canvas>
      </Pane>
    );
  };

  const missingGroup = () => (
    <Pane detail ownHead label={t().notFound} back={{ label: t().title, href: listHref() }}>
      <Canvas label={t().notFound}>
        <PageState icon="users-group" title={t().notFound}>
          <Button href={listHref()}>{t().toGroups}</Button>
        </PageState>
      </Canvas>
    </Pane>
  );

  /** Why a dialog's change failed, and the way back: reload, or hide the line. */
  const dialogLine = (error: RowError) => (
    <ErrorLine
      text={error.text}
      back={
        error.back === "reload" ? (
          <button type="button" onClick={() => window.location.reload()}>
            {t().reload}
          </button>
        ) : (
          <button type="button" onClick={() => setDialogError(null)}>
            {t().hide}
          </button>
        )
      }
    />
  );

  return (
    <>
      <V2WorkspaceNavigation label={t().title} groups={navGroups()} />
      <Workspace
        sidebar={
          <Nav
            title="FreeIPA"
            icon="server"
            groups={navGroups()}
            primary={props.admin ? { label: t().newGroup, icon: "plus", onClick: newGroup } : undefined}
          />
        }
        sidebarLabel={t().title}
        detail={props.open ? 360 : undefined}
        primary={primary()}
      >
        <Pane.Split>
          {listColumn()}
          <Show when={props.open}>
            <Show when={overview()} fallback={missingGroup()}>
              {(now) => groupColumn(now())}
            </Show>
          </Show>
        </Pane.Split>
      </Workspace>
      <Show when={adding() && overview()}>
        {(group) => (
          <AddDialog
            t={t()}
            group={group()}
            kind={adding() ?? "member"}
            close={(changed) => {
              setAdding(null);
              if (changed) void reread();
            }}
          />
        )}
      </Show>
      <Show when={newOpen()}>
        <NewGroupDialog
          t={t()}
          close={() => setNewOpen(false)}
          created={(done) => {
            setNewOpen(false);
            toast(t().created({ name: done.group.handle }), { status: "ok" });
            go(groupHref(done.group.externalId));
          }}
        />
      </Show>
      <Show when={editing() !== null && overview()}>
        {(group) => (
          <Dialog
            title={t().editTitle({ name: group().group.handle })}
            open
            busy={saving.loading()}
            onOpenChange={(open) => !open && closeDialog(setEditing, null)}
            foot={
              <>
                <Button disabled={saving.loading()} onClick={() => closeDialog(setEditing, null)}>
                  {t().cancel}
                </Button>
                <Button variant="primary" mutation={saving} failed={false} action={() => void save()}>
                  {t().save}
                </Button>
              </>
            }
          >
            <Show when={dialogError()}>
              {(error) => (
                <Canvas label={t().editTitle({ name: group().group.handle })}>
                  <DialogPart>{dialogLine(error())}</DialogPart>
                </Canvas>
              )}
            </Show>
            <Field name="description" label={t().description}>
              <Input multiline rows={3} autofocus value={editing() ?? ""} maxLength={2000} onInput={setEditing} />
            </Field>
          </Dialog>
        )}
      </Show>
      <Show when={posixing() && overview()}>
        {(group) => (
          <Dialog
            title={t().posixTitle({ name: group().group.handle })}
            open
            busy={makingPosix.loading()}
            onOpenChange={(open) => !open && closeDialog(setPosixing, false)}
            foot={
              <>
                <Button disabled={makingPosix.loading()} onClick={() => closeDialog(setPosixing, false)}>
                  {t().cancel}
                </Button>
                <Button variant="primary" mutation={makingPosix} failed={false} action={() => void makePosix()}>
                  {t().posixConfirm}
                </Button>
              </>
            }
          >
            <Show when={dialogError()}>
              {(error) => (
                <Canvas label={t().posixTitle({ name: group().group.handle })}>
                  <DialogPart>{dialogLine(error())}</DialogPart>
                </Canvas>
              )}
            </Show>
            <Text>{t().posixText}</Text>
          </Dialog>
        )}
      </Show>
      <Show when={deleteOpen() && overview()}>
        {(group) => (
          <Dialog
            title={t().deleteTitle({ name: group().group.handle })}
            open
            busy={removing.loading()}
            onOpenChange={(open) => {
              if (open) return;
              setDeleteRefusal(null);
              closeDialog(setDeleteOpen, false);
            }}
            foot={
              <Show
                when={!deleteRefusal()}
                fallback={
                  <Button
                    onClick={() => {
                      setDeleteRefusal(null);
                      closeDialog(setDeleteOpen, false);
                    }}
                  >
                    {t().close}
                  </Button>
                }
              >
                <Button disabled={removing.loading()} onClick={() => closeDialog(setDeleteOpen, false)}>
                  {t().cancel}
                </Button>
                <Button variant="primary" danger mutation={removing} failed={false} action={() => void remove()}>
                  {t().delete}
                </Button>
              </Show>
            }
          >
            <Show when={dialogError()}>
              {(error) => (
                <Canvas label={t().deleteTitle({ name: group().group.handle })}>
                  <DialogPart>{dialogLine(error())}</DialogPart>
                </Canvas>
              )}
            </Show>
            <Canvas label={t().deleteTitle({ name: group().group.handle })}>
              <DialogPart>
                <Show
                  when={deleteRefusal()}
                  fallback={
                    <LoseList>
                      <AccessApps t={t()} locale={locale()} access={group().access ?? null} apps={props.apps} list />
                    </LoseList>
                  }
                >
                  {(refusal) => (
                    <Refusal title={t().adminFirstTitle}>
                      <RefusedPeople people={refusal().accounts ?? []} />
                    </Refusal>
                  )}
                </Show>
              </DialogPart>
            </Canvas>
          </Dialog>
        )}
      </Show>
      <Show when={details() && overview()}>
        {(group) => (
          <Dialog
            title={t().adminFirstTitle}
            open
            onOpenChange={(open) => !open && setDetails(null)}
            foot={<Button onClick={() => setDetails(null)}>{t().close}</Button>}
          >
            <Canvas label={t().adminFirstTitle}>
              <DialogPart>
                <Refusal
                  text={t().adminFirstText({
                    member: details()?.member ?? "",
                    group: group().group.handle,
                    one: (details()?.accounts.length ?? 0) === 1,
                  })}
                >
                  <RefusedPeople people={details()?.accounts ?? []} />
                </Refusal>
              </DialogPart>
            </Canvas>
          </Dialog>
        )}
      </Show>
    </>
  );
}
