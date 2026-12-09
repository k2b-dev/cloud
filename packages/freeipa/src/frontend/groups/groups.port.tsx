// MOCKUP PORT: cloud-dev/freeipa-groups-v1 v8 (approved 08.12.2026, with one change: the head says beside the name
// whether the group is a POSIX group), drawn by `styles/groups.port.css` under `.fg`. This module draws only: it
// imports nothing of @k2b/ui v2, so its markup is free; the screen hands every control in as a slot and frames the
// drawing in a Canvas.
import { type Accessor, For, type JSX, Show } from "solid-js";
import type { GroupMessages } from "./messages";

export type ListedGroup = {
  externalId: string;
  handle: string;
  description: string | null;
  gidNumber: number | null;
  members: number;
  canManage: boolean;
};
export type Person = { externalId: string; handle: string; displayName: string | null };
export type Member = Person & { via: { externalId: string; handle: string } | null };
export type CountedGroup = { externalId: string; handle: string; description: string | null; gidNumber: number | null; members: number };
export type AppSign = { name: string; icon: string; color: string | null };

const COLOURS = ["#2563eb", "#7e22ce", "#c2410c", "#0f766e", "#be123c", "#4d7c0f", "#0369a1", "#a16207"];
/** A person's colour from the handle, the same on every page. */
const colourOf = (handle: string) => COLOURS[[...handle].reduce((sum, sign) => sum + sign.charCodeAt(0), 0) % COLOURS.length]!;
/** The name a person is shown by: the display name, else the handle. */
export const nameOf = (person: Person) => person.displayName || person.handle;
const initials = (person: Person) =>
  person.displayName
    ? person.displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]!.toUpperCase())
        .join("")
    : person.handle.slice(0, 2).toUpperCase();

export const Avatar = (props: { person: Person }) => (
  <span class="fg-av" style={{ "--c": colourOf(props.person.handle) }} aria-hidden="true" data-port="">
    {initials(props.person)}
  </span>
);

/** The group sign: the group symbol in the app's tone. */
export const GroupSign = (props: { color?: string; icon?: string }) => (
  <span class="fg-mk" style={props.color ? { "--c": props.color } : undefined} aria-hidden="true" data-port="">
    <i class={`ti ti-${props.icon ?? "users-group"}`} />
  </span>
);

/**
 * Whether a group is a POSIX group, in one place: a quiet badge with its GID, or the quiet words that it is none. Both
 * stand on the name's line at one height, so making a group POSIX changes the words and moves nothing.
 */
export const PosixMark = (props: { t: GroupMessages; gid: number | null; locale: string; quiet?: boolean }) => (
  <Show
    when={props.gid !== null}
    fallback={
      <span class="fg-posix none" data-port="">
        {props.t.notPosix}
      </span>
    }
  >
    <span class="fg-posix" data-port="">
      {props.t.posix({ gid: String(props.gid) })}
    </span>
  </Show>
);

// ── the list ───────────────────────────────────────────────────────────────────────────────────────────────────

export type GroupTableProps = {
  t: GroupMessages;
  locale: string;
  /** The group open beside the list: its row is tinted. */
  open: string | null;
  /** Whether a row may say "you manage" (not in "I manage", where every row is managed, and not for an administrator). */
  mine: boolean;
  href: (id: string) => string;
  /** The table's rows with its head, for `aria-rowcount`: -1 while more pages may follow. */
  rowCount: number;
  /**
   * The rows, built with @k2b/ui (`VirtualTableBody` with `GROUP_COLUMNS` and `GROUP_ROW_HEIGHT`): only the rows in and
   * near the view are in the page. The port draws each row's one `<tr>`.
   */
  body: (row: (group: Accessor<ListedGroup>) => JSX.Element) => JSX.Element;
  /** Placeholder rows of the next page, in the rows' own shape. */
  more: number;
  /** After the last row: the next page's failure, or nothing. */
  tail: JSX.Element;
};

/** The columns of the group table. */
export const GROUP_COLUMNS = 5;
/** A group's row as drawn on a wide list: 40 px and its line; the narrow list's taller rows scale the rest. */
export const GROUP_ROW_HEIGHT = 41;

const SKELETON = [
  [96, 150, 180],
  [120, 180, 220],
  [84, 130, 150],
] as const;

const GroupRow = (props: { group: ListedGroup; table: GroupTableProps }) => {
  const number = (value: number) => value.toLocaleString(props.table.locale);
  return (
    <tr class="fg-grow" role="row" aria-current={props.group.externalId === props.table.open ? "page" : undefined}>
      <td class="fg-nm" role="cell">
        <GroupSign />
        <span class="fg-tx">
          <a class="fg-open" href={props.table.href(props.group.externalId)}>
            {props.group.handle}
          </a>
          <span class="fg-l2">{props.group.description ?? props.table.t.noDescription}</span>
        </span>
      </td>
      <td class={`fg-ds fg-c-ds${props.group.description ? "" : " none"}`} role="cell">
        {props.group.description ?? "–"}
      </td>
      <td class="fg-r fg-c-n fg-num" role="cell">
        {number(props.group.members)}
      </td>
      <td class="fg-c-mine" role="cell">
        <Show when={props.table.mine && props.group.canManage}>
          <span class="fg-mine">
            <i class="ti ti-user-check" aria-hidden="true" />
            {props.table.t.youManage}
          </span>
        </Show>
      </td>
      <td class="fg-c-gid" role="cell">
        <Show when={props.group.gidNumber !== null}>
          <PosixMark t={props.table.t} gid={props.group.gidNumber} locale={props.table.locale} />
        </Show>
      </td>
    </tr>
  );
};

/**
 * The groups as one dense table; with a group open (or on the phone) each row is the name over its purpose. Each row
 * is a grid of its own (the table and its parts are blocks), so the columns keep the mockup's widths whichever rows the
 * window holds; the whole row opens its group.
 */
export function GroupTable(props: GroupTableProps) {
  return (
    <>
      <table class="fg-gtable" role="table" aria-label={props.t.title} aria-rowcount={props.rowCount} data-port="">
        <thead role="rowgroup">
          <tr class="fg-grow fg-ch" role="row">
            <th role="columnheader" scope="col">
              {props.t.group}
            </th>
            <th class="fg-c-ds" role="columnheader" scope="col">
              {props.t.purpose}
            </th>
            <th class="fg-c-n" role="columnheader" scope="col">
              {props.t.members}
            </th>
            <td class="fg-c-mine" />
            <th class="fg-c-gid" role="columnheader" scope="col">
              POSIX
            </th>
          </tr>
        </thead>
        {props.body((group) => (
          <GroupRow group={group()} table={props} />
        ))}
        <Show when={props.more > 0}>
          <tbody aria-hidden="true">
            <For each={SKELETON.slice(0, props.more)}>
              {([name, line, purpose]) => (
                <tr class="fg-grow fg-skel">
                  <td class="fg-nm">
                    <span class="fg-mk" />
                    <span class="fg-tx">
                      <span class="fg-sk" style={{ width: `${name}px` }} />
                      <span class="fg-l2">
                        <span class="fg-sk thin" style={{ width: `${line}px` }} />
                      </span>
                    </span>
                  </td>
                  <td class="fg-c-ds">
                    <span class="fg-sk" style={{ width: `${purpose}px` }} />
                  </td>
                  <td class="fg-c-n">
                    <span class="fg-sk" style={{ width: "20px" }} />
                  </td>
                  <td class="fg-c-mine" />
                  <td class="fg-c-gid" />
                </tr>
              )}
            </For>
          </tbody>
        </Show>
      </table>
      {props.tail}
    </>
  );
}

/** A quiet line in place of the list's rows. */
export const ListEmpty = (props: { text: string; children?: JSX.Element }) => (
  <div class="fg-lempty" data-port="">
    <p>{props.text}</p>
    {props.children}
  </div>
);

/** A deleted group Cloud still applies (F4): one line above the list until nothing is left. */
export const DeletedNote = (props: { t: GroupMessages; name: string; people: number; locale: string }) => (
  <div class="fg-lnote" role="status" data-port="">
    <GroupSign icon="loader-2" color="var(--k2-blue)" />
    <div>
      <b>{props.t.deletedNote({ name: props.name })}</b>{" "}
      <span>· {props.t.stillApplyingFor({ count: props.people.toLocaleString(props.locale) })}</span>
    </div>
  </div>
);

// ── the group ──────────────────────────────────────────────────────────────────────────────────────────────────

export type GroupHeadProps = {
  t: GroupMessages;
  locale: string;
  handle: string;
  description: string | null;
  gid: number | null;
  members: number;
  contained: number;
  managers: { people: number; groups: number; effective: number };
  actions: JSX.Element;
};

/**
 * The tinted head: the sign, the name with its POSIX mark, the purpose, the deeds, and the facts. Where the context
 * column stands beside the members, it says what the head would say about contained groups and managers, so the head
 * keeps only the members.
 */
export function GroupHead(props: GroupHeadProps) {
  const t = () => props.t;
  const number = (value: number) => value.toLocaleString(props.locale);
  const count = (fn: GroupMessages["groupsCount"], value: number) => fn({ count: number(value), one: value === 1 });
  return (
    <header class="fg-ohead" data-port="">
      <div class="fg-otop">
        <span class="fg-mk big" aria-hidden="true">
          <i class="ti ti-users-group" />
        </span>
        <div class="fg-oname">
          <div class="fg-oline">
            <h1>{props.handle}</h1>
            <PosixMark t={t()} gid={props.gid} locale={props.locale} />
          </div>
          <p class="fg-meta">{props.description ?? t().noDescription}</p>
        </div>
      </div>
      <div class="fg-acts">{props.actions}</div>
      <dl class="fg-facts">
        <div>
          <dt>{t().members}</dt>
          <dd>{number(props.members)}</dd>
        </div>
        <div class="fg-ctxfact">
          <dt>{t().contains}</dt>
          <dd>{count(t().groupsCount, props.contained)}</dd>
        </div>
        <div class="fg-ctxfact">
          <dt>{t().managers}</dt>
          <dd>{count(t().peopleCount, props.managers.effective)}</dd>
        </div>
      </dl>
    </header>
  );
}

/** Cloud still applies the change: a quiet line under the head; stuck, the same line in the waiting tone. */
export const PendingNote = (props: {
  t: GroupMessages;
  locale: string;
  people: number;
  failures: readonly string[];
  action?: JSX.Element;
}) => {
  const stuck = () => props.failures.length > 0;
  const reason = (code: string) => {
    const key = `failure_${code}` as const;
    return key === "failure_handle_taken" || key === "failure_remove_admin_first" ? props.t[key] : props.t.failure_other;
  };
  return (
    <div class={`fg-pnote${stuck() ? " warn" : ""}`} role="status" data-port="">
      <span class="fg-dot" />
      <div>
        <Show
          when={stuck()}
          fallback={
            <>
              <b>{props.t.applying}</b>{" "}
              <span class="fg-q">
                · {props.t.peopleCount({ count: props.people.toLocaleString(props.locale), one: props.people === 1 })}
              </span>
            </>
          }
        >
          <b>{props.t.stuck({ count: props.people.toLocaleString(props.locale), one: props.people === 1 })}</b>{" "}
          <span class="fg-q">· {props.t.keepsTrying}</span>
          <ul>
            <For each={[...new Set(props.failures.map(reason))]}>{(text) => <li>{text}</li>}</For>
          </ul>
        </Show>
      </div>
      <Show when={props.action}>
        <span class="fg-end">{props.action}</span>
      </Show>
    </div>
  );
};

/**
 * An error at the place of the action: the warning sign and one short sentence that never wraps (cut with "…"), then
 * the way back as one unit, beside it or as a second line.
 */
export const ErrorLine = (props: { text: string; back: JSX.Element }) => (
  <span class="fg-rline" role="alert" data-port="">
    <span class="fg-msg">
      <i class="ti ti-alert-circle" aria-hidden="true" />
      <span>{props.text}</span>
    </span>
    <span class="fg-back">{props.back}</span>
  </span>
);

/** A member: the face, the name and how the person is in the group; the remove deed at the end. */
export const MemberRow = (props: { t: GroupMessages; member: Member; refused?: boolean; remove: JSX.Element }) => (
  <div class={`fg-mrow${props.refused ? " refused" : ""}`} data-port="">
    <Avatar person={props.member} />
    <span class="fg-t">
      {nameOf(props.member)} <span>· {props.member.via ? props.t.via({ name: props.member.via.handle }) : props.t.direct}</span>
    </span>
    {props.remove}
  </div>
);

/** A placeholder member in the row's own shape. */
export const MemberSkeleton = (props: { index: number }) => (
  <div class="fg-mrow fg-skel" aria-hidden="true" data-port="">
    <span class="fg-av" />
    <span class="fg-t">
      <span class="fg-sk" style={{ width: `${[150, 120, 170, 135][props.index % 4]}px` }} />
    </span>
    <span />
  </div>
);

/** A section's head: its name, a quiet count and its deeds at the end. */
export const SectionHead = (props: { title: string; count?: JSX.Element; end?: JSX.Element; level?: 2 | 3 }) => (
  <div class="fg-sh" data-port="">
    <h2>
      {props.title}
      <Show when={props.count !== undefined}>
        <em>{props.count}</em>
      </Show>
    </h2>
    <Show when={props.end}>
      <span class="fg-end">{props.end}</span>
    </Show>
  </div>
);

/** A row of the context column: a sign, a name over a quiet line, a deed; an error line under it. */
export const ContextRow = (props: {
  sign: JSX.Element;
  name: string;
  line?: string;
  deed?: JSX.Element;
  error?: JSX.Element;
  refused?: boolean;
}) => (
  <div class={`fg-mrow${props.line ? " two" : ""}${props.refused ? " refused" : ""}`} data-port="">
    {props.sign}
    <span class="fg-t">
      <b>{props.name}</b>
      <Show when={props.line}>
        <span>{props.line}</span>
      </Show>
    </span>
    {props.deed ?? <span />}
    {props.error}
  </div>
);

/** The apps that read the group and the shares deleting it removes, for an administrator. */
export const AccessApps = (props: {
  t: GroupMessages;
  locale: string;
  access: { grants: number; apps: readonly { id: string; manages: boolean }[] } | null | "unavailable";
  apps: Record<string, AppSign>;
  list?: boolean;
}) => (
  <Show
    when={props.access !== "unavailable" && props.access}
    fallback={<p class="fg-noneline">{props.access === "unavailable" ? props.t.accessUnknown : props.t.noGrants}</p>}
  >
    {(access) => (
      <Show
        when={props.list}
        fallback={
          <>
            <div class="fg-apps">
              <For each={access().apps}>
                {(app) => (
                  <span class="fg-app">
                    <GroupSign icon={props.apps[app.id]?.icon ?? "apps"} color={props.apps[app.id]?.color ?? undefined} />
                    {props.apps[app.id]?.name ?? app.id}
                    <Show when={app.manages}>
                      <em>{props.t.managesApp}</em>
                    </Show>
                  </span>
                )}
              </For>
            </div>
            <p class="fg-grants">{props.t.grants({ count: access().grants.toLocaleString(props.locale), one: access().grants === 1 })}</p>
          </>
        }
      >
        <ul class="fg-lose">
          <li class="fg-k">{props.t.loses}</li>
          <For each={access().apps}>
            {(app) => (
              <li>
                <GroupSign icon={props.apps[app.id]?.icon ?? "apps"} color={props.apps[app.id]?.color ?? undefined} />
                {props.apps[app.id]?.name ?? app.id}
                <Show when={app.manages}>
                  <em>· {props.t.managesApp}</em>
                </Show>
              </li>
            )}
          </For>
          <li>
            <GroupSign icon="share" color="var(--k2-n400)" />
            {props.t.grants({ count: access().grants.toLocaleString(props.locale), one: access().grants === 1 })}
          </li>
        </ul>
      </Show>
    )}
  </Show>
);

// ── frames of the drawing ──────────────────────────────────────────────────────────────────────────────────────

/** The list's drawing: the deleted note, then the table or its quiet line. */
export const ListDrawing = (props: { children: JSX.Element }) => (
  <div class="fg" data-port="">
    {props.children}
  </div>
);

/** The open group's drawing: the head, its notes, then the members beside (or above) the context column. */
export const GroupDrawing = (props: { label: string; children: JSX.Element }) => (
  <section class="fg fg-group" data-port="" aria-label={props.label}>
    {props.children}
  </section>
);

/** The members as the main column, the context column beside them where the group is wide enough. */
export const GroupColumns = (props: { members: JSX.Element; context: JSX.Element }) => (
  <div class="fg-dbody" data-port="">
    {props.members}
    <div class="fg-ctx">{props.context}</div>
  </div>
);

/** The members' column: its head with the count and the choice of all or direct members, then the list. */
export const MembersColumn = (props: { title: string; count: JSX.Element; choice: JSX.Element; busy: boolean; children: JSX.Element }) => (
  <section class="fg-mcol" aria-busy={props.busy} aria-label={props.title} data-port="">
    <SectionHead title={props.title} count={props.count} end={props.choice} />
    <div class="fg-mlist">{props.children}</div>
  </section>
);

/** A section of the context column. */
export const ContextSection = (props: { title: string; count?: JSX.Element; end?: JSX.Element; children: JSX.Element }) => (
  <section class="fg-csec" aria-label={props.title} data-port="">
    <SectionHead title={props.title} count={props.count} end={props.end} />
    {props.children}
  </section>
);

/** The count placeholder while the list fetches another kind of members. */
export const CountSkeleton = () => <span class="fg-sk thin" style={{ width: "14px" }} data-port="" />;

/** A note under the head in the waiting tone, such as administrator rights that changed during a change. */
export const WarnLine = (props: { text: string; action: JSX.Element }) => (
  <div class="fg-pnote warn" role="status" data-port="">
    <span class="fg-dot" />
    <div>
      <b>{props.text}</b>
    </div>
    <span class="fg-end">{props.action}</span>
  </div>
);

/** The error line of a member, a row of its own in the list directly under the member. */
export const MemberError = (props: { children: JSX.Element }) => (
  <div class="fg-mrow fg-errrow" data-port="">
    {props.children}
  </div>
);

/** A deed that shows on hover and focus (always on the phone and while its row has an error). */
export const RowDeed = (props: { label: string; onClick: () => void }) => (
  <button type="button" class="fg-x" aria-label={props.label} title={props.label} onClick={() => props.onClick()} data-port="">
    <i class="ti ti-x" aria-hidden="true" />
  </button>
);

/** Who manages the group in total: a disclosure of the people. */
export const Effective = (props: { summary: string; people: readonly Person[] }) => (
  <details class="fg-eff" data-port="">
    <summary>
      <i class="ti ti-chevron-right" aria-hidden="true" />
      {props.summary}
    </summary>
    <ul>
      <For each={props.people}>
        {(person) => (
          <li>
            <Avatar person={person} />
            {nameOf(person)}
          </li>
        )}
      </For>
    </ul>
  </details>
);

/** The search results of the add dialog: people and groups, each under its heading. */
/** What a dialog draws of the port: it stands at the dialog's edge, as the dialog's own fields do. */
export const DialogPart = (props: { children: JSX.Element }) => (
  <div class="fg-dpart" data-port="">
    {props.children}
  </div>
);
export const PickList = (props: { busy: boolean; children: JSX.Element }) => (
  <div class="fg fg-pick" aria-busy={props.busy} data-port="">
    {props.children}
  </div>
);
export const PickHeading = (props: { text: string }) => (
  <p class="fg-pick-grp" data-port="">
    {props.text}
  </p>
);
/** A result: who or what, and its state at the end ("schon drin", "Hinzugefügt") or the deed that adds it. */
export const PickRow = (props: { sign: JSX.Element; name: string; line?: string; state: "in" | "done" | "open"; end: JSX.Element }) => (
  <div class={`fg-mrow${props.state === "in" ? " in-it" : props.state === "done" ? " done" : ""}`} data-port="">
    {props.sign}
    <span class="fg-t">
      {props.name}
      <Show when={props.line}>
        <span> · {props.line}</span>
      </Show>
    </span>
    <span class="fg-r">{props.end}</span>
  </div>
);

/** A refusal in a dialog: its sentence in the bad tone, what it is about below. */
export const Refusal = (props: { title?: string; text?: string; children?: JSX.Element }) => (
  <div class="fg fg-refuse" data-port="">
    <Show when={props.title}>
      <b>
        <i class="ti ti-alert-circle" aria-hidden="true" />
        {props.title}
      </b>
    </Show>
    <Show when={props.text}>
      <p>{props.text}</p>
    </Show>
    {props.children}
  </div>
);

/** What deleting the group takes away, in a dialog. */
export const LoseList = (props: { children: JSX.Element }) => (
  <div class="fg" data-port="">
    {props.children}
  </div>
);

/** The whole page in one state: a sign, a sentence, and its way on. */
export const PageState = (props: { icon: string; title: string; text?: string; children?: JSX.Element }) => (
  <div class="fg-empty" data-port="">
    <div>
      <span class="fg-mk big" aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <h1>{props.title}</h1>
      <Show when={props.text}>
        <p>{props.text}</p>
      </Show>
      {props.children}
    </div>
  </div>
);

/** The names a refusal is about, with their faces; administrators reach each person's page. */
export const RefusedPeople = (props: { people: readonly Person[]; href?: (person: Person) => string }) => (
  <ul class="fg-refuse-list" data-port="">
    <For each={props.people}>
      {(person) => (
        <li>
          <Avatar person={person} />
          <Show when={props.href} fallback={nameOf(person)}>
            {(href) => (
              <a class="fg-nmlink" href={href()(person)}>
                {nameOf(person)}
              </a>
            )}
          </Show>
        </li>
      )}
    </For>
  </ul>
);
