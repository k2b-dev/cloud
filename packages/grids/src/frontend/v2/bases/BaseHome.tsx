import { dates } from "@k2b/stdlib";
import { Avatar, Button, Canvas, Icon, Menu, Pane, type Person, useLocale } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import GridsV2Frame, { OVERVIEW } from "../_frame/GridsV2Frame";
import { v2Paths } from "../paths";
import { trashMessages } from "../trash/messages";
import { type BaseLink, type BaseView, basesApi } from "./api";
import CreateTableDialog from "./CreateTableDialog";
import { frameBase, tableGroups } from "./frame-base";
import { baseColor } from "./identity";
import { basesMessages } from "./messages";

export type BaseHomeProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  /** People, groups and accounts with a grant of their own: the meta line's members. */
  members: number;
  /** The moment the server rendered, so relative times read the same in the first HTML and in the browser. */
  now: string;
  /** The viewer's time zone, for "vor 12 Min." and "gestern". */
  timeZone: string;
  /** The address asks for a new table (`?new=table`, the sidebar's "Neu"): the dialog opens with the page. */
  create?: boolean;
  liveCursor?: string;
  since?: string;
};

type Doer = BaseView["activity"][number]["by"];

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
 * A base's home in Grids v2, ported from cloud-dev/w4-grids-home v3 (p-home) on the markup of
 * `styles/base-home.port.css` as on main since #4196, with the stored base of slices 4 and 5b: the tinted head with
 * the base's facts, its tables in their groups with entries, new since Monday and who changed them last, and the
 * last changes as sentences beside them. What is stuck (failed runs, records waiting) joins with Code in slice 10;
 * until then the head has no such line.
 */
export default function BaseHome(props: BaseHomeProps) {
  const [base, setBase] = createSignal(props.base);
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [creating, setCreating] = createSignal(props.create === true && base().permission === "admin");
  const number = (value: number) => value.toLocaleString(locale());
  const relative = (at: string) =>
    dates.formatDateTimeRelative(at, { locale: locale(), timeZone: props.timeZone, base: props.now, style: "short" });
  const inLine = (words: string) => words.charAt(0).toLocaleLowerCase(locale()) + words.slice(1);
  const labelOf = (name: string) => base().tables.find((table) => table.name === name)?.label ?? name;
  const manages = () => base().permission === "admin";

  const shortName = (doer: Doer) => (doer.kind === "user" ? (doer.name.split(/\s+/)[0] ?? doer.name) : doer.name);
  const signLabel = (doer: Doer) => (doer.kind === "code" ? t().codeAccount : t().machine);
  const signIcon = (doer: Doer) => (doer.kind === "code" ? "code" : "robot");
  // the base's "…": in its head on a wide screen, beside the search of the shell's bar on the phone
  const baseMenu = () => ({
    label: t().moreActions,
    items: [
      { label: t().settings, icon: "settings", href: v2Paths.settings(base().id) },
      { label: t().access, icon: "lock-access", href: v2Paths.settings(base().id, "zugriff") },
      { label: trashMessages.resolve([locale()]).t.trash, icon: "trash", href: v2Paths.trash(base().id) },
    ],
  });

  return (
    <GridsV2Frame
      base={frameBase(base(), t().tables)}
      bases={props.bases}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              refresh: async (signal) => {
                setBase(
                  await basesApi.read(base().id, { failed: t().baseChanged, needsManage: t().needsManage }, { since: props.since, signal }),
                );
              },
            }
      }
      current={OVERVIEW}
      menu={baseMenu()}
      // on the phone the way to a new table floats, as the mockup's "Neu"; on a wide screen it is the sidebar's "Neu".
      // An empty base has its own "Tabelle" in the middle, the page's one main action.
      primary={manages() && base().tables.length > 0 ? { label: t().newAction, icon: "plus", onClick: () => setCreating(true) } : undefined}
    >
      <Pane label={base().name} scrollKey={`grids-v2-home-${base().id}`}>
        <Canvas label={base().name} height="fill">
          <div class="gp-home">
            <div class="gp-ohead">
              <div class="gp-orow">
                {/* the base's own sign: its icon on a tint of its colour */}
                <span class="gp-mark gp-m40" style={{ "--c": baseColor(base().color) }}>
                  <Icon name={base().icon} />
                </span>
                <div class="gp-oname">
                  <h1>{base().name}</h1>
                  <p class="gp-ometa">{t().homeMeta({ tables: base().tables.length, members: props.members })}</p>
                </div>
                <div class="gp-acts2">
                  {/* "Neu" as the mockup's head has it: what can be made in the base; an empty base has its own "Tabelle" */}
                  <Show when={manages() && base().tables.length > 0}>
                    {/* on the phone "Neu" floats instead (the Workspace's primary), so the head keeps only its menu */}
                    <span class="gv-head-new">
                      <Menu variant="primary" icon="plus" items={[{ label: t().table, icon: "table", onClick: () => setCreating(true) }]}>
                        {t().newAction}
                      </Menu>
                    </span>
                  </Show>
                  <Menu hosted label={baseMenu().label} items={baseMenu().items} />
                </div>
              </div>
            </div>
            <div class="gp-body" classList={{ "gp-solo": base().activity.length === 0 }}>
              <div class="gp-main">
                <Show
                  when={base().tables.length > 0}
                  fallback={
                    // a new base: what a table is for, and the one way to make it (templates come with slice 11)
                    <div class="gp-empty">
                      <span class="gp-mark gp-m40">
                        <Icon name="table-plus" />
                      </span>
                      <h2>{t().noTableYet}</h2>
                      <p>{t().noTableText}</p>
                      <Show when={manages()}>
                        <div class="gp-ea">
                          <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                            {t().table}
                          </Button>
                        </div>
                      </Show>
                    </div>
                  }
                >
                  <table class="gp-tbl" aria-label={t().tables}>
                    <thead>
                      <tr>
                        <th scope="col">{t().place}</th>
                        <th scope="col" class="gp-num">
                          {t().entries}
                        </th>
                        <th scope="col" class="gp-num">
                          {t().newSinceMonday}
                        </th>
                        <th scope="col">{t().lastChanged}</th>
                      </tr>
                    </thead>
                    <For each={tableGroups(base(), t().tables)}>
                      {(group) => (
                        <tbody>
                          <tr class="gp-grp">
                            <th scope="rowgroup" colSpan={4}>
                              <b>{group.label}</b>
                              {number(group.tables.length)}
                            </th>
                          </tr>
                          <For each={group.tables}>
                            {(table) => (
                              <tr>
                                <td class="gp-place">
                                  <span class="gp-mark">
                                    <Icon name="table" />
                                  </span>
                                  <a class="gp-open" href={v2Paths.table(base().id, table.name)}>
                                    {table.label}
                                  </a>
                                </td>
                                <td class="gp-num">{number(table.records)}</td>
                                <td class="gp-num" classList={{ "gp-none": table.createdSince === undefined }}>
                                  <Show when={table.createdSince !== undefined} fallback="–">
                                    <span class="gp-new" classList={{ "gp-zero": table.createdSince === 0 }}>
                                      <span class="gp-plus" aria-hidden="true">
                                        +
                                      </span>
                                      {number(table.createdSince ?? 0)}
                                    </span>
                                  </Show>
                                </td>
                                {/* who changed it last, short: a face (or the sign of Code) and a time */}
                                <td class="gp-last" classList={{ "gp-none": !table.changedAt }}>
                                  <Show when={table.changedAt}>
                                    {(at) => (
                                      <span class="gp-lst">
                                        <Show when={table.changedBy}>
                                          {(doer) => (
                                            <>
                                              {/* a face, or the sign of a Code or machine account */}
                                              <Show
                                                when={doer().kind === "user"}
                                                fallback={
                                                  <span class="gp-sys gp-s18" role="img" aria-label={signLabel(doer())}>
                                                    <Icon name={signIcon(doer())} />
                                                  </span>
                                                }
                                              >
                                                <span class="gp-av18">
                                                  <Avatar {...faceOf(doer())} decorative />
                                                </span>
                                              </Show>
                                            </>
                                          )}
                                        </Show>
                                        {/* "Jonas · vor 12 Min.": a person by the first name, an account by its name */}
                                        <span>
                                          {table.changedBy ? `${shortName(table.changedBy)} · ${inLine(relative(at()))}` : relative(at())}
                                        </span>
                                      </span>
                                    )}
                                  </Show>
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      )}
                    </For>
                  </table>
                </Show>
              </div>
              {/* the last changes as sentences: who, what, where and when */}
              <Show when={base().activity.length > 0}>
                <div class="gp-side">
                  <section class="gp-sec" aria-labelledby="gv-recent">
                    <h2 id="gv-recent">{t().recentlyChanged}</h2>
                    <ol class="gp-tl">
                      <For each={base().activity}>
                        {(change) => (
                          <li class="gp-tli">
                            <Show
                              when={change.by.kind === "user"}
                              fallback={
                                <span class="gp-sys" role="img" aria-label={signLabel(change.by)}>
                                  <Icon name={signIcon(change.by)} />
                                </span>
                              }
                            >
                              <Avatar {...faceOf(change.by)} decorative />
                            </Show>
                            <div>
                              <p>
                                <b>{shortName(change.by)}</b> {t().beforeRecord({ op: change.op })}{" "}
                                <Show when={change.op !== "delete"} fallback={change.title ?? t().recordNo({ record: change.record })}>
                                  <a href={v2Paths.record(base().id, change.table, String(change.record))}>
                                    {change.title ?? t().recordNo({ record: change.record })}
                                  </a>
                                </Show>
                                <Show when={t().afterRecord({ op: change.op })}>{(after) => ` ${after()}`}</Show>
                              </p>
                              <small>
                                {/* mid-line, the time starts small: "Aufträge · vor 12 Min." */}
                                {labelOf(change.table)} · {inLine(relative(change.at))}
                              </small>
                            </div>
                          </li>
                        )}
                      </For>
                    </ol>
                  </section>
                </div>
              </Show>
            </div>
          </div>
        </Canvas>
      </Pane>
      <CreateTableDialog base={base()} open={creating()} onOpenChange={setCreating} />
    </GridsV2Frame>
  );
}
