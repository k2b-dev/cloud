import { useLocale } from "@k2b/ui";
import {
  Button,
  Check,
  Chip,
  confirm,
  Dialog,
  Empty,
  Facts,
  Failed,
  Illustration,
  Input,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Row,
  Section,
  type Settings,
  SettingsContent,
  Text,
  UnsavedBar,
  usePhone,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { type AccessEntry, CODE_ACCOUNT_HANDLE_PATTERN, type Principal } from "../contracts/shared";
import type { AccessDialogProps, AccessInheritance } from "./AccessDialog";
import { type AccessMark, createAccessDialogState, isCodeAccount } from "./access-dialog-state";
import type { DraftRow } from "./access-draft";
import { removeRow, restoreRow } from "./access-draft";
import { createGroupCoverage } from "./group-coverage";
import { levelKey } from "./permission-levels";
import { principalFace } from "./principal-face";
import { principalKey } from "./principal-key";
import { principalLabel } from "./principal-label";
import { type PrincipalSearchEntry, pickedDisplay, searchPrincipals } from "./principal-search";

/** How long typing pauses before the directory is asked, as in v1's combobox. */
const SEARCH_DEBOUNCE_MS = 200;
/** Rows a section shows before "Show all": a long list stays scannable; staged rows always show. */
const SECTION_ROWS = 8;

const chip = (mark: AccessMark | null) =>
  mark &&
  (mark.tone === "ok" ? (
    <Chip status="ok">{mark.label}</Chip>
  ) : mark.tone === "bad" ? (
    <Chip status="bad">{mark.label}</Chip>
  ) : (
    <Chip status="warn">{mark.label}</Chip>
  ));

const changeIcon = { add: "plus", remove: "minus", change: "arrows-exchange", neutral: "building", warning: "world" } as const;

/** The audience a row belongs to: each has a section of its own, so a long list reads by kind. */
type Kind = "persons" | "groups" | "accounts";
const kindOf = (row: DraftRow): Kind =>
  row.principal.type === "group" ? "groups" : row.principal.type === "service_account" ? "accounts" : "persons";

/**
 * The access editor on v2: who may use one resource, by kind (people, groups, service accounts, those of Code, API keys,
 * General, inherited), one field that adds a person, group or service account by name or one of Code by its exact
 * handle with the level chosen beside it, a level menu per row that says what each level allows, and the unsaved
 * bar in the foot. The same draft, rules, questions and saving as the v1 dialog (`createAccessDialogState`); the
 * server stays the authority for every change.
 */
export function AccessDialogV2(props: AccessDialogProps & { close: (saved: boolean) => void }) {
  const locale = useLocale();
  const [open, setOpen] = createSignal(true);
  const finish = (saved: boolean) => {
    setOpen(false);
    props.close(saved);
  };
  const state = createAccessDialogState(
    props,
    locale,
    (question) =>
      confirm({
        title: question.title,
        description: question.body,
        confirm: question.confirm,
        cancel: question.cancel,
        danger: question.danger,
      }),
    finish,
  );
  const t = state.t;
  // ── Foot ──────────────────────────────────────────────────────────────
  const foot = (): JSX.Element => (
    <Show
      when={state.canEdit() && (state.changes().length > 0 || state.saving())}
      fallback={<Button onClick={() => void state.dismiss()}>{t().close}</Button>}
    >
      <UnsavedBar
        changes={{
          count: () => state.changes().length,
          discard: () => state.discardAll(),
          save: async () => {
            await state.save();
            if (state.failed()) throw new Error(state.failure() ?? t().saveFailedOpen({ count: state.changes().length }));
          },
        }}
      />
    </Show>
  );

  return (
    <Dialog
      title={t().title({ name: props.resourceName })}
      open={open()}
      // Escape, the close button and Close ask before staged changes are dropped.
      onOpenChange={(next) => {
        if (!next) void state.dismiss();
      }}
      dismissible={state.changes().length === 0}
      foot={foot()}
    >
      <AccessContent {...props} state={state} />
    </Dialog>
  );
}

/** Keep this controller with the owning form, including when a linked page unmounts its access tab. */
export function createAccessEditor(props: AccessDialogProps & { afterSave?: () => Promise<void> }, settings: Settings) {
  // The host reviews removals with every other change before the first write.
  const state = createAccessDialogState(
    props,
    useLocale(),
    async () => true,
    () => {},
  );
  settings.add({
    changes: () => state.changeItems().map((item) => item.name + item.text),
    invalid: () => state.loading() || !state.canEdit(),
    review: state.review,
    verify: state.verify,
    discard: state.discardAll,
    save: async () => {
      await state.save();
      await props.afterSave?.();
      if (state.failed() || state.changes().length)
        throw new Error(state.failure() ?? state.t().saveFailedOpen({ count: state.changes().length }));
    },
  });
  return () => (
    <SettingsContent>
      <AccessContent {...props} state={state} settings={settings} />
    </SettingsContent>
  );
}

export function AccessEditor(props: AccessDialogProps & { settings: Settings; afterSave?: () => Promise<void> }) {
  const Content = createAccessEditor(props, props.settings);
  return <Content />;
}

function AccessContent(props: AccessDialogProps & { state: ReturnType<typeof createAccessDialogState>; settings?: Settings }) {
  const state = props.state;
  const locale = useLocale();
  const t = state.t;
  const access = state.access;
  const editable = () =>
    state.canEdit() && !state.saving() && !props.settings?.busy() && !props.settings?.locked() && !props.settings?.question();
  const [summaryOpen, setSummaryOpen] = createSignal(true);
  /** The row a search result pointed at: tinted until the next change, so the person finds it in a long list. */
  const [revealed, setRevealed] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const expand = (section: string, value: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (value) next.add(section);
      else next.delete(section);
      return next;
    });

  // ── The level a new entry gets ────────────────────────────────────────
  // Chosen beside the field before adding, as most people add several at the same level. A level the principal may
  // not have (Manage for Code) falls back to its first one.
  const someone: Principal = { type: "user", userId: "" };
  const addLevels = () => state.levels(someone);
  const [addLevel, setAddLevel] = createSignal<string>();
  const chosenAddLevel = () => {
    const chosen = addLevel();
    if (chosen && addLevels().some((option) => option.key === chosen)) return chosen;
    const first = state.firstLevel(someone);
    return levelKey(first.permission, first.scope);
  };
  const addLevelLabel = () => addLevels().find((option) => option.key === chosenAddLevel())?.label ?? "";

  // ── Search ────────────────────────────────────────────────────────────
  // While the field holds a search, its results take the place of the list: nothing below moves, and Escape or
  // adding brings the list back with the new row in it.
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<PrincipalSearchEntry[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [searchFailed, setSearchFailed] = createSignal(false);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchAbort: AbortController | undefined;
  onCleanup(() => {
    clearTimeout(searchTimer);
    searchAbort?.abort();
  });
  const canFindHandle = () => state.canAddObjectAccounts();
  // On the v2 phone the field beside the level holds only the short words; a window that crosses the phone's width
  // while the dialog is open changes them with the dialog's own presentation.
  const phone = usePhone();
  const searchable = (value: string) => value.trim().length >= 2 || (canFindHandle() && CODE_ACCOUNT_HANDLE_PATTERN.test(value.trim()));
  const searchMode = () => searchable(query());
  const listed = () => state.rows().filter((row) => row.next);
  const search = (value: string) => {
    setQuery(value);
    clearTimeout(searchTimer);
    searchAbort?.abort();
    setSearchFailed(false);
    if (!searchable(value)) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimer = setTimeout(() => {
      const controller = new AbortController();
      searchAbort = controller;
      void searchPrincipals(
        value,
        {
          existing: listed().map((row) => row.principal),
          target: props.target,
          allowAuthenticated: false,
          allowPublic: false,
          allowServiceAccounts: props.allowAgents !== false,
          serviceAccountKinds: ["agent", "standalone"],
          serviceAccountStatus: "active",
          takenReason: () => "",
          findServiceAccount:
            state.findServiceAccount() &&
            (async (handle, signal) => {
              const account = await state.findServiceAccount()!(handle, signal);
              if (account?.description && account.principal.type === "service_account")
                state.foundDescriptions.set(account.principal.serviceAccountId, account.description);
              return account;
            }),
        },
        controller.signal,
        locale(),
      )
        .then((entries) => {
          if (!controller.signal.aborted) setResults(entries);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearchFailed(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
  };
  const listedRow = (principal: Principal) => listed().find((row) => principalKey(row.principal) === principalKey(principal));
  const sectionOf = (row: DraftRow) => (isCodeAccount(row.display.serviceAccountKind) ? "code" : kindOf(row));
  const pick = (entry: PrincipalSearchEntry) => {
    const already = listedRow(entry.principal);
    if (already) {
      expand(sectionOf(already), true);
      setRevealed(already.key);
    } else {
      state.addSelected(entry.principal, pickedDisplay(entry), chosenAddLevel());
      setRevealed(undefined);
    }
    search("");
  };

  /** What a plain level allows, where the app gives no words of its own. */
  const levelMeaning = (level: "read" | "write" | "admin") =>
    level === "read" ? t().levelReadDescription : level === "write" ? t().levelWriteDescription : t().levelAdminDescription;

  // ── Rows ──────────────────────────────────────────────────────────────
  const levelMenu = (row: DraftRow): MenuEntry[] => {
    const alone = state.lastManagers().has(row.key);
    const current = row.next ? levelKey(row.next.permission, row.next.scope) : "";
    const meaning = new Map(state.rowLevels(row).map((option) => [option.key, option.description ?? levelMeaning(option.level)]));
    return [
      {
        title: "",
        choice: current,
        onChoose: (key: string) => {
          setRevealed(undefined);
          state.chooseLevel(row, key);
        },
        items: state.levelOptions(row).map((option) => ({
          value: option.key,
          label: option.label,
          disabled: option.disabled,
          // why a level is locked stands once, at Remove; a locked level needs no meaning
          description: option.disabled ? undefined : meaning.get(option.key),
        })),
      },
      {
        label: t().removeEntry,
        icon: "x",
        danger: true,
        disabled: alone,
        description: alone ? t().lastManagerNote({ name: state.nameOf(row), level: state.manageLabel(row.principal) }) : undefined,
        onClick: () => {
          setRevealed(undefined);
          state.edit((draft) => removeRow(draft, row));
        },
      },
    ];
  };
  const AccessRow = (rowProps: { row: DraftRow; grouped: boolean }): JSX.Element => {
    const row = () => rowProps.row;
    const [members, setMembers] = createSignal(false);
    const group = () => {
      const p = row().principal;
      return p.type === "group" ? p.groupId : undefined;
    };
    const alone = () => state.canEdit() && Boolean(row().next) && state.lastManagers().has(row().key);
    // The wide settings window has room for a name and a short detail on one line. Keep the warning in view
    // even when a long name leaves little space for the address.
    const grouped = () => !!props.settings && rowProps.grouped;
    // The sentence of a paused entry needs a line of its own.
    const inline = () => grouped() && !phone() && !row().entry?.atRest;
    const description = () => {
      if (!row().entry?.atRest && isCodeAccount(row().display.serviceAccountKind) && state.canEdit() && row().next)
        return row().display.serviceAccountDescription ?? t().serviceAccount;
      return state.kindLine(row(), { grouped: grouped() });
    };
    const you = () => (state.isViewer(row()) ? t().you : undefined);
    const detail = () => [you(), description()].filter(Boolean).join(" · ");
    const memberButton = () => (
      <Button variant="text" onClick={() => setMembers(!members())}>
        {access().groupMembers}
      </Button>
    );
    const warning = () => (
      <Chip status="warn" quiet>
        {t().managesAlone}
      </Chip>
    );
    return (
      <>
        <Row
          {...principalFace(row().principal, state.nameOf(row()), row().display)}
          lines={
            inline() || (grouped() && !description() && !alone() && !state.mark(row()) && !group())
              ? [state.nameOf(row())]
              : [
                  state.nameOf(row()),
                  <>
                    {alone() ? warning() : phone() && chip(state.mark(row()))}
                    {(alone() || (phone() && state.mark(row()))) && description() && (phone() ? " " : " · ")}
                    {description()}
                    {grouped() && group() && memberButton()}
                  </>,
                ]
          }
          current={revealed() === row().key}
          meta={
            inline() ? (
              <>
                {detail() && <Text title={detail()}>{detail()}</Text>}
                {group() && memberButton()}
                {alone() && warning()}
              </>
            ) : (
              you()
            )
          }
          href={row().display.serviceAccountHref}
          end={
            <>
              {group() && !grouped() && memberButton()}
              {(!phone() || alone()) && chip(state.mark(row()))}
              <Show
                when={row().next && state.canEdit()}
                fallback={
                  <Show
                    when={!row().next && state.canEdit()}
                    fallback={
                      <Show when={!isCodeAccount(row().display.serviceAccountKind)}>
                        <Text type="meta">{state.levelLabel(row().principal, row().next)}</Text>
                      </Show>
                    }
                  >
                    {/* Undo takes the place of the level, so the row keeps its size. */}
                    <Button
                      variant="text"
                      disabled={!editable() || !state.canRestore(row())}
                      onClick={() => state.edit((draft) => restoreRow(draft, row()))}
                    >
                      {t().undo}
                    </Button>
                  </Show>
                }
              >
                {/* A stored denial is shown, never offered: it can only be removed. */}
                <Show
                  when={row().next?.permission !== "none"}
                  fallback={<Text type="meta">{state.levelLabel(row().principal, row().next)}</Text>}
                >
                  <Menu label={t().levelFor({ name: state.nameOf(row()) })} variant="ghost" disabled={!editable()} items={levelMenu(row())}>
                    {state.levelLabel(row().principal, row().next)}
                  </Menu>
                </Show>
              </Show>
            </>
          }
        />
        <Show when={members() && group()}>
          {(id) => {
            const { members: list } = createGroupCoverage(id());
            const first = () => list.pages()[0];
            return (
              <>
                <Show when={!first() && list.error()}>
                  <Failed text={access().groupMembersFailed} onRetry={() => void list.refresh()} />
                </Show>
                <Show when={!list.loading()} fallback={<Loading rows={2} />}>
                  <Show when={first()}>
                    {(page) => {
                      const start = page();
                      return start.visible ? <Text muted>{access().groupMemberCount({ count: start.total })}</Text> : null;
                    }}
                  </Show>
                  <Show when={first()?.visible === false}>
                    <Text muted>{access().groupMembersHidden}</Text>
                  </Show>
                  <Show when={first()?.directoryGroup}>
                    <Text muted>{access().directoryGroupHint}</Text>
                  </Show>
                  <Show when={first()?.visible}>
                    <VirtualList
                      label={access().groupMembersOf({ name: state.nameOf(row()) })}
                      paging={list}
                      marked
                      items={list.pages().flatMap((page) => (page.visible ? page.members : []))}
                      rowKey={(member) =>
                        member.kind === "service_account" ? "service:" + member.serviceAccount.id : "user:" + member.user.id
                      }
                    >
                      {(member) =>
                        member.kind === "service_account" ? (
                          <Row icon="robot" lines={[member.serviceAccount.name]} />
                        ) : (
                          <Row icon="user" lines={[member.user.displayName || member.user.mail || member.user.uid]} />
                        )
                      }
                    </VirtualList>
                  </Show>
                </Show>
              </>
            );
          }}
        </Show>
      </>
    );
  };
  /**
   * Rows keyed by principal, so a staged change keeps the row, its controls and the focus. A long section shows its
   * first rows and every staged one; "Show all" opens the rest in place.
   */
  const Rows = (rowsProps: { id: string; rows: readonly DraftRow[] }) => {
    const shown = createMemo(() =>
      expanded().has(rowsProps.id) || rowsProps.rows.length <= SECTION_ROWS + 1
        ? rowsProps.rows
        : rowsProps.rows.filter((row, index) => index < SECTION_ROWS || state.mark(row) !== null || revealed() === row.key),
    );
    return (
      <List>
        <For each={shown().map((row) => row.key)}>
          {(key) => (
            <Show when={state.rows().find((row) => row.key === key)}>
              {(row) => <AccessRow row={row()} grouped={rowsProps.id !== "keys" && rowsProps.id !== "code"} />}
            </Show>
          )}
        </For>
      </List>
    );
  };
  const more = (id: string, rows: readonly DraftRow[]) =>
    rows.length <= SECTION_ROWS + 1
      ? undefined
      : expanded().has(id)
        ? { label: t().showFewer, icon: "chevron-up", onClick: () => expand(id, false) }
        : { label: t().showAll({ count: rows.length }), onClick: () => expand(id, true) };

  const byKind = (kind: Kind) => state.peopleRows().filter((row) => kindOf(row) === kind);
  const count = (rows: readonly DraftRow[]) => rows.filter((row) => row.next).length;
  const nothingListed = () =>
    state.peopleRows().length === 0 &&
    state.objectAccountRows().length === 0 &&
    state.apiKeyRows().length === 0 &&
    !state.generalOn("authenticated") &&
    !state.generalOn("public");

  // ── General ───────────────────────────────────────────────────────────
  const generalRow = (type: "authenticated" | "public") => {
    const label = type === "public" ? t().publicLabel : t().signedInLabel;
    const row = () => state.generalRow(type);
    return (
      <Row
        {...principalFace({ type }, label, {})}
        lines={[
          label,
          state.loading() ? " " : type === "public" && state.generalOn("public") ? t().publicOnShort : state.generalDescription(type),
        ]}
        end={
          <>
            {chip(state.generalMark(type))}
            <Show when={state.generalOn(type) && type === "authenticated" && state.canEdit() && row()}>
              {(current) => (
                <Menu label={t().levelFor({ name: label })} variant="ghost" disabled={!editable()} items={levelMenu(current()).slice(0, 1)}>
                  {state.levelLabel(current().principal, current().next)}
                </Menu>
              )}
            </Show>
            <Show when={state.canEdit()}>
              {/* k2b-ui gap: Setting (#4223): a switch at a row's end has no name of its own; the row already shows it. */}
              <Check
                switch
                label={label}
                labelHidden
                checked={state.generalOn(type)}
                disabled={!editable() || state.loading() || Boolean(row() && state.lastManagers().has(row()!.key))}
                onChange={(value) => state.toggleGeneral(type, value)}
              />
            </Show>
          </>
        }
      />
    );
  };

  // ── Inherited ─────────────────────────────────────────────────────────
  const InheritedSection = (sectionProps: { source: AccessInheritance }) => {
    const entries = () => sectionProps.source.entries.filter((entry) => entry.permission !== "none");
    const label = (entry: AccessEntry) =>
      principalLabel(
        {
          principal: entry.principal,
          displayName: entry.displayName,
          groupLabel: entry.groupLabel,
        },
        locale(),
      );
    const inheritedLine = (entry: AccessEntry) =>
      props.entryDetail?.(entry) ??
      (entry.principal.type === "user"
        ? (state.mails().get(entry.principal.userId) ?? t().person)
        : entry.principal.type === "group"
          ? t().group
          : t().serviceAccount);
    return (
      <Section
        title={t().inheritedTitle({ from: sectionProps.source.from })}
        count={entries().length}
        summary={t().inheritedSummary({ from: sectionProps.source.from })}
        more={
          sectionProps.source.href
            ? { label: t().inheritedOpen({ from: sectionProps.source.from }), href: sectionProps.source.href }
            : undefined
        }
      >
        <For each={entries()}>
          {(entry) => (
            <Row
              {...principalFace(entry.principal, label(entry), entry)}
              lines={[label(entry), inheritedLine(entry)]}
              end={
                <Text type="meta">
                  {t().inheritedLevel({
                    level: state.levelLabel(entry.principal, {
                      permission: entry.permission,
                      ...(entry.scope ? { scope: entry.scope } : {}),
                    }),
                  })}
                </Text>
              }
            />
          )}
        </For>
      </Section>
    );
  };

  const levelChooser = () => (
    <Menu
      label={t().newLevel}
      variant="ghost"
      disabled={!editable()}
      items={[
        {
          title: t().newLevel,
          choice: chosenAddLevel(),
          onChoose: setAddLevel,
          items: addLevels().map((option) => ({
            value: option.key,
            label: option.label,
            description: option.description ?? levelMeaning(option.level),
          })),
        },
      ]}
    >
      {t().addAs({ level: addLevelLabel() })}
    </Menu>
  );

  return (
    <>
      <Show when={props.subtitle}>{(subtitle) => <Text muted>{subtitle()}</Text>}</Show>
      <Show when={!state.canEdit() && !state.loading()}>
        <Text muted>{state.readOnlyLine()}</Text>
      </Show>

      <Show when={state.canEdit() && state.loadState() !== "failed"}>
        <Input
          type="search"
          icon="user-plus"
          label={canFindHandle() ? t().searchWithHandle : t().search}
          placeholder={phone() ? t().addPlaceholderShort : t().search}
          value={query()}
          disabled={!editable() || state.loading()}
          onInput={search}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query()) {
              event.preventDefault();
              search("");
            }
          }}
          // one level offered (such as Use of a template) needs no choice beside the field
          end={addLevels().length > 1 ? levelChooser() : undefined}
        />
      </Show>

      {/* The results stand above the list while the field holds a search; the list stays below them. */}
      <Show when={searchMode()}>
        <Section title={t().resultsFor({ query: query().trim() })}>
          <Show when={!searchFailed()} fallback={<Failed text={t().searchFailed} onRetry={() => search(query())} />}>
            <Show when={!searching()} fallback={<Loading rows={3} lines={2} />}>
              <Show
                when={results().length > 0}
                fallback={
                  <Empty
                    quiet
                    text={`${t().nobodyNamed({ query: query().trim() })} ${canFindHandle() ? t().handleHint : t().searchHint}`}
                  />
                }
              >
                <List label={t().resultsFor({ query: query().trim() })}>
                  <For each={results()}>
                    {(entry) => {
                      const already = () => listedRow(entry.principal);
                      // what the pick really gives: an account that cannot have the chosen level gets its first one
                      const gets = () =>
                        state.levelLabel(entry.principal, state.startLevel(entry.principal, pickedDisplay(entry), chosenAddLevel()));
                      return (
                        <Row
                          {...principalFace(entry.principal, entry.label, entry)}
                          lines={entry.description ? [entry.label, entry.description] : [entry.label]}
                          // the second line says what it is; a listed one says its level, a new one the level it gets
                          meta={already() ? t().alreadyHas({ level: state.levelLabel(already()!.principal, already()!.next) }) : undefined}
                          onOpen={() => pick(entry)}
                          end={already() ? undefined : <Text type="meta">{`+ ${t().addAs({ level: gets() })}`}</Text>}
                        />
                      );
                    }}
                  </For>
                </List>
              </Show>
            </Show>
          </Show>
        </Section>
      </Show>
      <Show
        when={state.loadState() === "ready"}
        fallback={
          <Show when={state.loadState() === "failed"} fallback={<Loading rows={4} lines={2} />}>
            <Failed text={t().loadFailed} onRetry={() => void state.load()} />
          </Show>
        }
      >
        <Show when={!nothingListed() || (props.inherited?.length ?? 0) > 0}>
          <For each={["persons", "groups", "accounts"] as const}>
            {(kind) => (
              <Show when={byKind(kind).length > 0}>
                <Section
                  title={kind === "persons" ? t().persons : kind === "groups" ? t().groups : t().serviceAccounts}
                  count={props.settings && byKind(kind).length <= SECTION_ROWS + 1 ? undefined : count(byKind(kind))}
                  more={more(kind, byKind(kind))}
                >
                  <Rows id={kind} rows={byKind(kind)} />
                </Section>
              </Show>
            )}
          </For>
          <Show when={state.objectAccountRows().length > 0}>
            <Section
              title={t().codeAccounts}
              count={count(state.objectAccountRows())}
              summary={t().serviceAccountNoteShort}
              more={more("code", state.objectAccountRows())}
            >
              <Rows id="code" rows={state.objectAccountRows()} />
            </Section>
          </Show>
          <Show when={state.apiKeyRows().length > 0}>
            <Section title={t().apiKeys} count={count(state.apiKeyRows())}>
              <Rows id="keys" rows={state.apiKeyRows()} />
            </Section>
          </Show>
        </Show>
        <Show when={nothingListed() && !(props.inherited?.length ?? 0)}>
          <Empty illustration={<Illustration name="welcome" />} text={t().nobodyYet} />
        </Show>
        <Show when={state.showGeneral() && (state.canEdit() || state.generalOn("authenticated") || state.generalOn("public"))}>
          <Section title={t().general}>
            <Show when={props.allowAuthenticated !== false || state.generalRow("authenticated")}>{generalRow("authenticated")}</Show>
            <Show when={props.allowPublic === true || state.generalRow("public")}>
              {generalRow("public")}
              <Show when={state.generalOn("public")}>
                <Notice tone="warn">{props.publicWarning ?? t().publicWarningShort}</Notice>
                <Show when={props.publicLink}>
                  {(link) => <Facts items={[{ label: t().link, value: link(), mono: true, copy: link() }]} />}
                </Show>
              </Show>
            </Show>
          </Section>
        </Show>
        <For each={props.inherited ?? []}>{(source) => <InheritedSection source={source} />}</For>
      </Show>

      {/* The app's further sections, such as its `ResourceApiKeys` from `@k2b/cloud/access/v2`. */}
      {props.extraSections}

      <Show when={!props.settings && state.changes().length > 0}>
        <Section
          title={t().whatChanges}
          count={state.changes().length}
          actions={[{ label: summaryOpen() ? t().hideChanges : t().showChanges, onClick: () => setSummaryOpen((value) => !value) }]}
        >
          <For each={summaryOpen() ? state.changeItems() : []}>
            {(item) => (
              <Row
                icon={changeIcon[item.tone]}
                lines={item.detail ? [`${item.name}${item.text}`, item.detail] : [`${item.name}${item.text}`]}
              />
            )}
          </For>
        </Section>
      </Show>
    </>
  );
}
