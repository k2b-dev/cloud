import { dates } from "@k2b/stdlib";
import { Avatar, Button, Canvas, Digest, Icon, Menu, type MenuEntry, Pane, type Person, useLocale, VirtualTableBody } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import { v2Paths } from "../paths";
import { recordChangeTitle } from "../record-change-title";
import { kindIcon } from "../views/view-kind";
import type { BaseView } from "./api";
import { tableGroups } from "./frame-base";
import { BASE_COLORS } from "./identity";
import { basesMessages } from "./messages";

export type BaseHomePaneProps = {
  base: BaseView;
  /** People, groups and accounts with a grant of their own: the meta line's members. */
  members: number | null;
  /** The moment the server rendered, so relative times read the same in the first HTML and in the browser. */
  now: string;
  /** The viewer's time zone, for "vor 12 Min." and "gestern". */
  timeZone: string;
  /** What "Neu" makes in the base; absent for whoever does not manage it, and for an empty base, which has its own. */
  create?: readonly MenuEntry[];
  /** The base's "…": in the head on a wide screen; the shell's bar repeats it on the phone. */
  menu: { label: string; items: readonly MenuEntry[] };
  /** The existing meta line reports the pending delete without moving the base's contents. */
  removing?: boolean;
  /** Makes the first table of an empty base. */
  onFirstTable: () => void;
};

type Doer = BaseView["activity"][number]["by"];
type Summary = BaseView["tables"][number];

/** A person's face; a Code or machine account has none and shows its sign. */
const faceOf = (doer: Doer): Person => {
  const user = doer.kind === "user" && doer.id.startsWith("account:") ? doer.id.slice("account:".length) : undefined;
  return {
    name: doer.name,
    ...(user && doer.avatarHash
      ? { image: `/api/accounts/users/${encodeURIComponent(user)}/avatar?rev=${encodeURIComponent(doer.avatarHash)}` }
      : {}),
  };
};

/**
 * The drawing of a base's home (mockup cloud-dev/grids-v2-gesamt v3, base.html), ported 1:1: the tinted head with the
 * base's sign, name and facts and what waits in it, the base's tables by group with their entries, what is new since
 * Monday and who changed them last, and beside them the last changes as sentences. Each pane owns the Canvas for its drawing.
 */
export default function BaseHomePane(props: BaseHomePaneProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const number = (value: number) => value.toLocaleString(locale());
  const relative = (at: string) =>
    dates.formatDateTimeRelative(at, { locale: locale(), timeZone: props.timeZone, base: props.now, style: "short" });
  // "Fr., 27.11.": the day a draft waits since, in the viewer's time zone
  const day = (at: string) =>
    new Intl.DateTimeFormat(locale(), { weekday: "short", day: "2-digit", month: "2-digit", timeZone: props.timeZone }).format(
      new Date(at),
    );
  const inLine = (words: string) => words.charAt(0).toLocaleLowerCase(locale()) + words.slice(1);
  const labelOf = (name: string) => props.base.tables.find((table) => table.name === name)?.label ?? name;
  const commonTable = createMemo(() => {
    const table = props.base.activity[0]?.table;
    return table && props.base.activity.every((change) => change.table === table) ? labelOf(table) : undefined;
  });
  const shortName = (doer: Doer) => (doer.kind === "user" ? (doer.name.split(/\s+/)[0] ?? doer.name) : doer.name);
  const signLabel = (doer: Doer) => (doer.kind === "code" ? t().codeAccount : t().machine);
  const signIcon = (doer: Doer) => (doer.kind === "code" ? "code" : "robot");
  // the base's colour as a class of the palette, so the port writes no style; a colour it does not know keeps Grids'
  const tone = () => (BASE_COLORS.find((color) => color === props.base.color) ? `bh-c-${props.base.color}` : "");
  // what waits: every table that finalises with drafts, the one waiting longest first
  const waiting = () =>
    props.base.tables
      .flatMap((table) => (table.unfinalised ? [{ table, ...table.unfinalised }] : []))
      .sort((a, b) => a.since.localeCompare(b.since));
  const words = (table: Summary, records: number) => ({ records, table: table.label, noun: table.recordName ?? "" });

  const lastChange = (by: Doer | null, at: string) => (by ? `${shortName(by)} · ${inLine(relative(at))}` : relative(at));
  // One window across the whole base, including the group headings. A table belongs to at most one group.
  const rows = createMemo(() =>
    tableGroups(props.base, t().tables).flatMap((group) => [
      { group, table: undefined },
      ...group.tables.map((table) => ({ group, table })),
    ]),
  );

  /** A face, or the sign of a Code or machine account, before a name. */
  const Who = (person: { doer: Doer }) => (
    <span class="bh-face">
      <Show
        when={person.doer.kind === "user"}
        fallback={
          <span class="bh-sys" role="img" aria-label={signLabel(person.doer)}>
            <Icon name={signIcon(person.doer)} />
          </span>
        }
      >
        <Avatar {...faceOf(person.doer)} decorative />
      </Show>
    </span>
  );

  return (
    <Pane label={props.base.name} scrollKey={`grids-v2-home-${props.base.id}`}>
      <Canvas label={props.base.name}>
        <div class="bh-home" data-port="">
          <div class="bh-head">
            <div class="bh-orow">
              {/* the base's own sign: its icon on a tint of its colour */}
              <span class={`bh-mark bh-m40 ${tone()}`}>
                <Icon name={props.base.icon} />
              </span>
              <div class="bh-oname">
                <h1>{props.base.name}</h1>
                <p class="bh-ometa" role="status">
                  {props.removing
                    ? t().deleting
                    : props.members === null
                      ? t().baseMeta({ tables: props.base.tables.length })
                      : t().homeMeta({ tables: props.base.tables.length, members: props.members })}
                </p>
              </div>
              <span class="bh-end">
                <Show when={props.create}>
                  {(entries) => (
                    // on the phone "Neu" floats instead (the Workspace's primary), so the head keeps only its "…"
                    <span class="bh-new">
                      <Menu variant="primary" icon="plus" items={entries()}>
                        {t().newAction}
                      </Menu>
                    </span>
                  )}
                </Show>
                <Menu hosted label={props.menu.label} items={props.menu.items} />
              </span>
            </div>
            {/* what waits in the base, with the way to it; the phone says it in its first words */}
            <Show when={waiting().length > 0}>
              <ul class="bh-hang">
                <For each={waiting()}>
                  {(wait) => (
                    <li class="bh-warn">
                      <Icon name="clock" />
                      <span>
                        <span class="bh-wide">{t().unfinalised({ ...words(wait.table, wait.records), since: day(wait.since) })}</span>
                        <span class="bh-narrow">{t().unfinalisedShort(words(wait.table, wait.records))}</span>{" "}
                        <a class="bh-lnk" href={v2Paths.drafts(props.base.id, wait.table.name)}>
                          {t().look}
                        </a>
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </div>
      </Canvas>
      <Pane.Split>
        <Pane label={t().tables}>
          <Canvas label={t().tables}>
            <div class="bh-home" data-port="">
              <div class="bh-list">
                <Show
                  when={props.base.tables.length > 0}
                  fallback={
                    // a new base: what a table is for, and the one way to make it
                    <div class="bh-empty">
                      <span class="bh-mark bh-m40">
                        <Icon name="table-plus" />
                      </span>
                      <h2>{t().noTableYet}</h2>
                      <p>{t().noTableText}</p>
                      <Show when={props.base.permission === "admin"}>
                        <Button variant="primary" icon="plus" onClick={props.onFirstTable}>
                          {t().table}
                        </Button>
                      </Show>
                    </div>
                  }
                >
                  <table role="table" aria-label={t().tables} aria-rowcount={rows().length + 1}>
                    <thead>
                      <tr>
                        <th scope="col">{t().place}</th>
                        <th scope="col" class="num">
                          {t().entries}
                        </th>
                        <th scope="col" class="num">
                          {t().newSinceMonday}
                        </th>
                        <th scope="col">{t().lastChanged}</th>
                      </tr>
                    </thead>
                    <VirtualTableBody
                      items={rows()}
                      columns={4}
                      rowKey={({ group, table }) => (table ? table.name : `group:${group.tables[0]!.name}`)}
                      estimate={({ table }) => (table ? 36 : 40)}
                      row={(entry) => {
                        if (!entry().table)
                          return (
                            <tr role="row" class="g">
                              <th scope="row" colSpan={4}>
                                {entry().group.label}
                                <em>{number(entry().group.tables.length)}</em>
                              </th>
                            </tr>
                          );
                        const table = () => entry().table!;
                        return (
                          <tr role="row" class="bh-line">
                            <td role="cell" class="bh-place">
                              <span class="bh-mark">
                                <Icon name={kindIcon[table().view ?? "table"]} />
                              </span>
                              <a class="bh-open" aria-description={entry().group.label} href={v2Paths.table(props.base.id, table().name)}>
                                {table().label}
                              </a>
                            </td>
                            <td role="cell" class="num bh-count">
                              {number(table().records)}
                            </td>
                            <td role="cell" class="num" classList={{ muted: !table().createdSince }}>
                              <Show when={table().createdSince !== undefined} fallback="–">
                                <Show when={table().createdSince} fallback={number(0)}>
                                  {(count) => <b>{number(count())}</b>}
                                </Show>
                              </Show>
                            </td>
                            {/* who changed it last, short: a face (or the sign of Code) and a time */}
                            <td role="cell" class="bh-last">
                              <Show when={table().changedAt}>
                                {(at) => (
                                  <span class="bh-who">
                                    <Show when={table().changedBy}>{(doer) => <Who doer={doer()} />}</Show>
                                    {/* "Jonas · vor 12 Min.": a person by the first name, an account by its name */}
                                    <span>{lastChange(table().changedBy, at())}</span>
                                  </span>
                                )}
                              </Show>
                            </td>
                          </tr>
                        );
                      }}
                    />
                  </table>
                </Show>
              </div>
            </div>
          </Canvas>
        </Pane>
        {/* A shared table name belongs in the heading. A mixed history keeps the table with each change. */}
        <Show when={props.base.activity.length > 0}>
          <Pane label={t().recentlyChanged} width={{ min: 260, default: 300 }} side={{ from: 881 }}>
            <Canvas label={t().recentlyChanged}>
              <div class="bh-feed">
                <header>
                  <h2>{t().recentlyChanged}</h2>
                  <Show when={commonTable()}>{(name) => <span>{name()}</span>}</Show>
                </header>
                <Digest
                  label={t().recentlyChanged}
                  timeline
                  activity={props.base.activity.map((change) => {
                    const { by, op } = change;
                    const title = change.title ?? t().recordNo({ record: change.record });
                    return {
                      ...(by.kind === "user" ? { person: faceOf(by) } : { icon: signIcon(by), iconLabel: by.name }),
                      actor: by.kind === "code" ? null : shortName(by),
                      text: recordChangeTitle(locale(), op, title),
                      href: op === "delete" ? undefined : v2Paths.record(props.base.id, change.table, String(change.record)),
                      place: commonTable() ? undefined : labelOf(change.table),
                      at: change.at,
                      time: inLine(relative(change.at)),
                    };
                  })}
                />
              </div>
            </Canvas>
          </Pane>
        </Show>
      </Pane.Split>
    </Pane>
  );
}
