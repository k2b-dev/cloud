import { formatDateTime } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { Avatar, Bar, Button, Canvas, Dialog, Digest, Empty, Facts, Icon, Lookup, Pane, Row, Section, StatusRow, Text } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createSignal, For, type JSX, Show } from "solid-js";
import { z } from "zod";
import type { CodeAdminEffective, CodeAdminPolicy, CodeAdminPolicyChange } from "../../../code/admin";
import type { CodePolicyValue } from "../../../code/policy-contracts";
import StateWord from "../_area/StateWord";
import { CODE_POLICY_ROW_GROUPS, codeAreaHref } from "./area";
import { type CodeScreenBase, type Loaded, ok } from "./data";
import { Lead, LoadFailed, Missing, useCodeText } from "./parts";
import CodePolicyEditor from "./policy-page";

export type PolicyScreenProps = CodeScreenBase & {
  section: "policy" | "groups" | "effective" | "history";
  policy: Loaded<CodeAdminPolicy>;
  effective: Loaded<CodeAdminEffective>;
  history: Loaded<{ items: CodeAdminPolicyChange[]; nextPage: number | null }>;
};

const EntitiesSchema = z.object({
  items: z.array(
    z.union([
      z.object({
        kind: z.literal("user"),
        user: z.object({ id: z.string(), displayName: z.string().nullish(), uid: z.string(), mail: z.string().nullish() }),
      }),
      z.object({ kind: z.literal("group"), group: z.object({ id: z.string(), name: z.string(), description: z.string().nullish() }) }),
      z.object({ kind: z.string() }),
    ]),
  ),
});

/** People or groups of this Cloud for the lookup, through the directory the access editors use. */
const searchEntities =
  (kind: "user" | "group") =>
  async (search: string, context: { signal: AbortSignal; limit: number }): Promise<{ items: LookupItem[] }> => {
    const url = new URL("/api/accounts/entities", window.location.origin);
    url.searchParams.set("search", search);
    url.searchParams.set("kinds", kind);
    url.searchParams.set("per_page", String(Math.min(context.limit, 10)));
    const response = await fetch(url, { signal: context.signal, credentials: "same-origin" });
    if (!response.ok) throw new Error(response.statusText);
    const parsed = EntitiesSchema.parse(await response.json());
    return {
      items: parsed.items.flatMap((entity): LookupItem[] =>
        "user" in entity
          ? [{ value: entity.user.id, label: entity.user.displayName || entity.user.uid, meta: entity.user.mail ?? entity.user.uid }]
          : "group" in entity
            ? [
                {
                  value: entity.group.id,
                  label: entity.group.name,
                  ...(entity.group.description ? { meta: entity.group.description } : {}),
                },
              ]
            : [],
      ),
    };
  };

/** Choosing a group to give its own rules, or a person to see their table; choosing opens it. */
function PickDialog(props: { kind: "group" | "person"; open: boolean; onClose: () => void }) {
  const t = useCodeText();
  return (
    <Dialog
      title={props.kind === "group" ? t().addGroup : t().choosePersonTitle}
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      foot={<Button onClick={props.onClose}>{t().cancel}</Button>}
    >
      <Text>{props.kind === "group" ? t().groupLead : t().choosePerson}</Text>
      <Lookup
        label={props.kind === "group" ? t().searchGroup : t().searchPerson}
        value={[]}
        minChars={2}
        load={searchEntities(props.kind === "group" ? "group" : "user")}
        onChange={(value) => {
          const id = value[0];
          if (id) window.location.assign(codeAreaHref({ sec: props.kind === "group" ? "groups" : "effective", id }));
        }}
      />
    </Dialog>
  );
}

/** A value of the policy as words: automatic stays quiet, the stricter ones carry their sign. */
function PolicyValue(props: { value: CodePolicyValue }) {
  const t = useCodeText();
  return (
    <Show when={props.value !== "automatic"} fallback={<StateWord>{t().value({ value: props.value })}</StateWord>}>
      <Text>
        <Icon name={props.value === "never" ? "ban" : "user-shield"} /> {t().value({ value: props.value })}
      </Text>
    </Show>
  );
}

/**
 * The Code policy on v2: the default for everyone, the groups with their own rules beside their list, the effective
 * table of one person, and the history of who changed what. Every change names what it pauses before it saves.
 */
export default function PolicyScreen(props: PolicyScreenProps) {
  const t = useCodeText();
  const policy = ok(props.policy) ? props.policy : null;
  const pausedHref = codeAreaHref({ sec: "code", status: "paused" });
  const when = (iso: string) => formatDateTime(iso, props.dateConfig);
  const [picking, setPicking] = createSignal(false);

  /** Who changed which row from what to what, newest first (mockup `.ctx` "Zuletzt geändert"). */
  const recentChanges = (): JSX.Element => {
    const presetLabel = (preset: string) =>
      ({ off: t().presetOff, admin: t().presetAdmin, open: t().presetOpen, custom: t().presetCustom })[preset] ?? preset;
    const value = (cell: CodePolicyValue | null) => (cell ? t().value({ value: cell }) : t().unset);
    const entries = ok(props.history) ? props.history.items : [];
    return (
      <For each={entries} fallback={<p class="cpo-muted">{t().historyEmptySub}</p>}>
        {(entry) => {
          // one change reads "Ins Internet (Werkstatt)" with "Automatisch → Nie"; more name the first two and count
          const steps = [
            ...(entry.preset
              ? [{ what: t().presets, how: `${presetLabel(entry.preset.before)} → ${presetLabel(entry.preset.after)}` }]
              : []),
            ...entry.changes.map((change) => ({
              what: t().historyRow({ row: t().rowLabel({ row: change.row }), group: change.group }),
              how: `${value(change.before)} → ${value(change.after)}`,
            })),
          ];
          const what = `${steps
            .slice(0, 2)
            .map((step) => step.what)
            .join(", ")}${steps.length > 2 ? ` ${t().confirmMore({ n: steps.length - 2 })}` : ""}`;
          const how = steps.length === 1 ? (steps[0]?.how ?? "") : t().changes({ n: steps.length });
          return (
            <div class="cpo-hist">
              <Avatar name={entry.by ?? t().unknownAuthor} decorative />
              <div class="cpo-b">
                <div>{what}</div>
                <div class="cpo-w">{`${entry.by ?? t().unknownAuthor} · ${how}`}</div>
              </div>
              <span class="cpo-w">
                {
                  // a day of this year, short, as the mockup has it ("29.11.")
                  new Intl.DateTimeFormat(props.dateConfig.locale, {
                    day: "2-digit",
                    month: "2-digit",
                    timeZone: props.dateConfig.timeZone,
                  }).format(new Date(entry.at))
                }
              </span>
            </div>
          );
        }}
      </For>
    );
  };

  const policyPane = (): JSX.Element => (
    <Pane label={t().sectionLabel({ s: "policy" })}>
      <Show when={policy} fallback={<LoadFailed />}>
        {(current) => (
          <Canvas label={t().sectionLabel({ s: "policy" })} height="fill">
            <div class="cpo">
              <div class="cpo-main">
                <CodePolicyEditor
                  revision={current().policy.revision}
                  definition={current().policy.definition}
                  groupId={null}
                  usage={current().usage}
                  groups={current().groups}
                  pausedHref={pausedHref}
                  lead={
                    <section class="cpo-sec">
                      <p class="cpo-lead">{t().policyLead}</p>
                    </section>
                  }
                />
              </div>
              <aside class="cpo-ctx" aria-labelledby="code-policy-recent">
                <section class="cpo-sec">
                  <h2 id="code-policy-recent">
                    <i class="ti ti-history" aria-hidden="true" />
                    {t().recentChanges}
                  </h2>
                  {recentChanges()}
                  <p class="cpo-note">
                    <a class="cpo-link" href={codeAreaHref({ sec: "history" })}>
                      {t().history}
                    </a>
                  </p>
                </section>
              </aside>
            </div>
          </Canvas>
        )}
      </Show>
    </Pane>
  );

  const groupsPanes = (): JSX.Element => {
    const open = props.query.id;
    const group = policy?.groups.find((entry) => entry.id === open);
    const list = () => (
      <Pane label={t().groups} width={open ? { min: 320, default: 380 } : undefined}>
        <Show when={policy} fallback={<LoadFailed />}>
          {(current) => (
            <Canvas label={t().groups} height="fill">
              <div class="cpo">
                <div class="cpo-list">
                  <div class="cpo-bar">
                    <span class="cpo-stmt">{t().groupsSub({ n: current().groups.length })}</span>
                    <button type="button" class="cpo-btn" data-quiet="" aria-label={t().addGroup} onClick={() => setPicking(true)}>
                      <i class="ti ti-plus" aria-hidden="true" />
                    </button>
                  </div>
                  <For
                    each={current().groups}
                    fallback={
                      <div class="cpo-empty">
                        <p>{t().noGroupsSub}</p>
                        <button type="button" class="cpo-btn" onClick={() => setPicking(true)}>
                          <i class="ti ti-plus" aria-hidden="true" />
                          {t().addGroup}
                        </button>
                      </div>
                    }
                  >
                    {(entry) => (
                      <a
                        class="cpo-lrow"
                        href={codeAreaHref({ sec: "groups", id: entry.id })}
                        aria-current={entry.id === open ? "page" : undefined}
                      >
                        <span class="cpo-body">
                          <span class="cpo-t1" style={{ display: "block" }}>
                            {entry.name}
                          </span>
                          <span class="cpo-t2" style={{ display: "block" }}>
                            {[
                              t().groupRules({ rules: entry.rules, members: entry.members }),
                              ...(entry.parents.length ? [t().subgroupOf({ p: entry.parents.join(", ") })] : []),
                            ].join(" · ")}
                          </span>
                        </span>
                      </a>
                    )}
                  </For>
                </div>
              </div>
            </Canvas>
          )}
        </Show>
      </Pane>
    );
    if (!open || !policy) return list();
    const name = group?.name ?? t().groupNew;
    return (
      <Pane.Split>
        {list()}
        <Pane detail label={name} back={{ label: t().groups, href: codeAreaHref({ sec: "groups" }) }} ownHead>
          <Canvas label={name} height="fill">
            <div class="cpo">
              <div class="cpo-main">
                <CodePolicyEditor
                  revision={policy.policy.revision}
                  definition={policy.policy.definition}
                  groupId={open}
                  usage={policy.usage}
                  groups={policy.groups}
                  pausedHref={pausedHref}
                  lead={
                    <section class="cpo-sec">
                      <h2>{name}</h2>
                      <p class="cpo-lead">{t().groupLead}</p>
                    </section>
                  }
                />
              </div>
            </div>
          </Canvas>
        </Pane>
      </Pane.Split>
    );
  };

  const effectivePane = (): JSX.Element => {
    const effective = props.effective;
    return (
      <Pane
        label={t().sectionLabel({ s: "effective" })}
        scrollKey="admin-code-effective"
        status={
          ok(effective) ? (
            <StatusRow
              lead={effective.person.name}
              facts={[{ value: effective.groups.length, after: t().groupsWord({ n: effective.groups.length }) }]}
              // another person, at the end of the status row of the one shown; without one the empty state offers it
              filters={
                <Button variant="text" icon="search" onClick={() => setPicking(true)}>
                  {t().choosePersonTitle}
                </Button>
              }
            />
          ) : undefined
        }
      >
        <Show
          when={ok(effective) ? effective : null}
          fallback={
            effective === null ? (
              <Empty
                icon="user-search"
                text={t().choosePerson}
                action={{ label: t().choosePersonTitle, icon: "search", onClick: () => setPicking(true) }}
              />
            ) : effective === "missing" ? (
              <Missing text={t().personMissing} back={{ sec: "effective" }} />
            ) : (
              <LoadFailed />
            )
          }
        >
          {(current) => {
            const byRow = new Map(current().rows.map((row) => [row.row, row]));
            return (
              <>
                <Lead>{t().effectiveLead}</Lead>
                <Section icon="users-group" title={t().memberOf}>
                  <Facts
                    items={[
                      {
                        label: t().groups,
                        value: current().groups.length
                          ? current()
                              .groups.map((group) =>
                                group.parents.length ? `${group.name} (${t().subgroupOf({ p: group.parents.join(", ") })})` : group.name,
                              )
                              .join(", ")
                          : t().none,
                      },
                    ]}
                  />
                </Section>
                <For each={CODE_POLICY_ROW_GROUPS}>
                  {(group) => (
                    <Section title={group.key === "grpRead" ? t().grpReadSection : t()[group.key]}>
                      <For each={group.rows}>
                        {(rowId) => {
                          const row = byRow.get(rowId);
                          if (!row) return null;
                          const groups = row.groups.join(", ");
                          const source =
                            row.source === "veto"
                              ? t().sourceVeto({ groups })
                              : row.source === "group"
                                ? t().sourceGroup({ groups })
                                : t().sourceDefault;
                          return (
                            <Row
                              icon={row.source === "default" ? "world" : "users"}
                              lines={[
                                t().rowLabel({ row: row.row }),
                                `${source}${row.source === "default" && current().groups.length ? ` · ${t().noGroupRule}` : ""}`,
                              ]}
                              end={<PolicyValue value={row.value} />}
                            />
                          );
                        }}
                      </For>
                    </Section>
                  )}
                </For>
              </>
            );
          }}
        </Show>
      </Pane>
    );
  };

  const historyPane = (): JSX.Element => {
    const loaded = props.history;
    const value = (cell: CodePolicyValue | null) => (cell ? t().value({ value: cell }) : t().unset);
    const presetLabel = (preset: string) =>
      ({ off: t().presetOff, admin: t().presetAdmin, open: t().presetOpen, custom: t().presetCustom })[preset] ?? preset;
    const sentence = (entry: CodeAdminPolicyChange): JSX.Element => (
      <>
        <Text weight="strong">{entry.by ?? t().unknownAuthor}</Text>{" "}
        {[
          ...(entry.preset
            ? [t().historyPresetChange({ before: presetLabel(entry.preset.before), after: presetLabel(entry.preset.after) })]
            : []),
          ...entry.changes.map((change) =>
            t().historyChange({
              row: t().historyRow({ row: t().rowLabel({ row: change.row }), group: change.group }),
              before: value(change.before),
              after: value(change.after),
            }),
          ),
        ].join("; ")}
      </>
    );
    return (
      <Pane label={t().history} scrollKey="admin-code-history">
        <Show when={ok(loaded) ? loaded : null} fallback={<LoadFailed text={t().historyFailedSub} />}>
          {(page) => (
            <Show when={page().items.length} fallback={<Empty icon="history-off" text={t().historyEmptySub} />}>
              <Section icon="history" title={t().historyChanges} count={page().items.length}>
                {/* slot for #4208/#4223 (DP): Digest activity, one entry per change (who, the sentence, when) */}
                <Digest label={t().historyChangesLabel}>
                  <For each={page().items}>
                    {(entry) => <Row avatar={{ name: entry.by ?? t().unknownAuthor }} lines={[sentence(entry), when(entry.at)]} />}
                  </For>
                </Digest>
              </Section>
              <Show when={page().nextPage}>
                {(next) => (
                  <Bar
                    end={
                      <Button icon="chevron-down" href={codeAreaHref({ sec: "history", after: String(next()) })}>
                        {t().olderChanges}
                      </Button>
                    }
                  />
                )}
              </Show>
            </Show>
          )}
        </Show>
      </Pane>
    );
  };

  const pick: "group" | "person" | null = props.section === "groups" ? "group" : props.section === "effective" ? "person" : null;
  return (
    <AdminWorkspace
      nav={props.nav}
      detail={props.section === "groups" && props.query.id ? 520 : undefined}
      detailEmpty={{ icon: "users-group", text: t().chooseGroup }}
      // head rule (mockup cloud-dev/code-admin v13): no section here has a head that would only name its place. The
      // policy's way to the history stands under its recent changes, a group is added from the list's own bar, and
      // effective rights offer another person at the end of their status row.
    >
      {props.section === "policy"
        ? policyPane()
        : props.section === "groups"
          ? groupsPanes()
          : props.section === "effective"
            ? effectivePane()
            : historyPane()}
      <Show when={pick}>{(kind) => <PickDialog kind={kind()} open={picking()} onClose={() => setPicking(false)} />}</Show>
    </AdminWorkspace>
  );
}
