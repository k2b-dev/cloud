import { protectUnsavedInput } from "@k2b/ssr/nav";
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
  useSettingsDialog,
  useToast,
  VirtualList,
} from "@k2b/ui/v2";
import {
  children,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createUniqueId,
  For,
  getOwner,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { isServer } from "solid-js/web";
import { insideMobileApp } from "../browser/app-session";
import { type AccessEntry, CODE_ACCOUNT_HANDLE_PATTERN, type Principal } from "../contracts/shared";
import type { AccessDialogProps, AccessInheritance } from "./AccessDialog";
import { type AccessDialogState, type AccessMark, type AccessQuestion, createAccessDialogState } from "./access-dialog-state";
import type { DraftRow } from "./access-draft";
import { removeRow, restoreRow } from "./access-draft";
import { createGroupCoverage } from "./group-coverage";
import { createOwnAccountChoice, type OwnAccount } from "./own-accounts";
import { levelKey } from "./permission-levels";
import { principalFace } from "./principal-face";
import { principalKey } from "./principal-key";
import { principalLabel } from "./principal-label";
import { type PrincipalSearchEntry, searchPrincipals } from "./principal-search";
import { isCodeEntry } from "./service-account-kind";
import type { NewOwnAccountProps } from "./service-accounts/NewOwnAccount";
import type { ServiceAccountForm } from "./service-accounts/ServiceAccountDialog";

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
 * The access editor on v2: who may use one resource, by kind (people, groups, service accounts, those of Code,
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
  const ask = (question: AccessQuestion) =>
    confirm({
      title: question.title,
      description: question.body,
      confirm: question.confirm,
      cancel: question.cancel,
      danger: question.danger,
    });
  const state = createAccessDialogState(props, locale, ask, finish);
  const t = state.t;
  let field: HTMLElement | undefined;

  // ── New service account ───────────────────────────────────────────────
  // Its form takes the place of the list in this window. The list waits with everything in it.
  const owner = getOwner();
  const [form, setForm] = createSignal<ServiceAccountForm>();
  let endForm: (() => void) | undefined;
  onCleanup(() => endForm?.());
  const phone = usePhone();
  const showForm = (make: (close: () => void) => ServiceAccountForm) => {
    createRoot((dispose) => {
      endForm = dispose;
      setForm(
        make(() => {
          setForm(undefined);
          dispose();
        }),
      );
    }, owner);
    // The row that was pressed is gone. On a phone the keyboard would cover the sheet.
    queueMicrotask(() => {
      const button = document.querySelector<HTMLElement>('[data-k2-part="Dialog"] [data-slot="foot"] button');
      (phone() ? button : form()?.firstFocus?.())?.focus();
    });
  };
  // The bar in the foot protects the open changes. While the form has its place, the dialog does, unless the form already
  // asks for something of its own: then that one question stands for everything in the window.
  protectUnsavedInput({
    dirty: () => {
      const shown = form();
      return shown !== undefined && state.changes().length > 0 && !shown.losing();
    },
    confirm: () => ask(state.discardQuestion()),
  });
  // The list is made inside the dialog, which gives its headings their level, and once, so that it waits behind the form.
  const ListOrForm = () => {
    const list = children(() => <AccessContent {...props} state={state} onField={(element) => (field = element)} onForm={showForm} />);
    return (
      <Show when={form()} fallback={list()}>
        {(shown) => shown().children}
      </Show>
    );
  };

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
            if (state.failed()) throw new Error(saveFailure(state));
          },
        }}
      />
    </Show>
  );

  return (
    <Dialog
      title={form()?.title ?? t().title({ name: props.resourceName })}
      meta={form()?.meta}
      wide={form()?.wide}
      busy={form()?.busy}
      open={open()}
      // Escape, the close button and Close ask before staged changes are dropped. From the form they lead back to the list.
      onOpenChange={(next) => {
        const shown = form();
        if (shown) shown.onOpenChange(next);
        else if (!next) void state.dismiss();
      }}
      dismissible={!form() && state.changes().length === 0}
      // The field offers the person's own service accounts as soon as it has the focus. The dialog opens with the list.
      firstFocus={
        props.ownAccounts
          ? () => field?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-slot="foot"] button') ?? undefined
          : undefined
      }
      status={form()?.status}
      footStart={form()?.footStart}
      foot={form() ? form()!.foot : foot()}
    >
      <ListOrForm />
    </Dialog>
  );
}

/** What the bar says after a save: the reason of the one change that was refused, else that each row says why. */
const saveFailure = (state: AccessDialogState) =>
  (state.refused() > 1 ? state.t().refused({ count: state.refused() }) : state.failure()) ??
  state.t().saveFailedOpen({ count: state.changes().length });

/** Keep this controller with the owning form, including when a linked page unmounts its access tab. */
export function createAccessEditor(props: AccessDialogProps & { afterSave?: () => Promise<void> }, settings: Settings) {
  // The host reviews removals with every other change before the first write.
  const state = createAccessDialogState(
    props,
    useLocale(),
    async () => true,
    () => {},
  );
  // The host asks before it drops changes, and cannot know that a new account stays one of the person's own.
  const toast = useToast();
  onCleanup(() => {
    for (const sentence of state.createdNotSaved()) toast(sentence);
  });
  settings.add({
    changes: () => state.changeItems().map((item) => item.name + item.text),
    invalid: () => state.loading() || !state.canEdit(),
    review: state.review,
    verify: state.verify,
    discard: state.discardAll,
    save: async () => {
      await state.save();
      await props.afterSave?.();
      if (state.failed() || state.changes().length) throw new Error(saveFailure(state));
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

function AccessContent(
  props: AccessDialogProps & {
    state: AccessDialogState;
    settings?: Settings;
    onField?: (field: HTMLElement) => void;
    /** Shows the form of a new service account in the window that this content stands in. */
    onForm?: (make: (close: () => void) => ServiceAccountForm) => void;
  },
) {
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
    setChoosing(offersOwn() && !searchable(value) && document.activeElement === field);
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
          target: canFindHandle() ? props.target : undefined,
          allowAuthenticated: false,
          allowPublic: false,
          allowServiceAccounts: props.allowAgents !== false,
          serviceAccountOwner: "organization",
          ownAccounts: props.ownAccounts,
          serviceAccountStatus: "active",
          takenReason: () => "",
          findServiceAccount:
            (canFindHandle() || undefined) &&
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
  const sectionOf = (row: DraftRow) => (isCodeEntry(row.display) ? "code" : kindOf(row));
  const pick = (entry: PrincipalSearchEntry) => {
    const already = listedRow(entry.principal);
    const own = ownOf(entry);
    if (own && !counts(own.id)) state.addOwn(own, chosenAddLevel());
    else if (already) {
      expand(sectionOf(already), true);
      setRevealed(already.key);
    } else {
      state.addSelected(
        entry.principal,
        {
          displayName: entry.label,
          groupLabel: entry.groupLabel,
          avatarHash: entry.avatarHash,
          serviceAccountOwner: entry.serviceAccountOwner,
          serviceAccountAccess: entry.serviceAccountAccess,
        },
        chosenAddLevel(),
      );
      setRevealed(undefined);
    }
    search("");
  };

  // ── Own service accounts ──────────────────────────────────────────────
  // While the field has the focus and is empty, the person's own service accounts stand in the place of the list. The
  // space keeps its height, so the foot stays where it is when the list goes and comes back.
  const offersOwn = () => Boolean(props.ownAccounts && state.canEdit());
  const onlyOwn = () => props.ownAccounts === "only";
  /** Nothing to choose: an account is in the list or not, so its row and its offer name no level. */
  const inOrOut = () => onlyOwn() && addLevels().length === 1;
  const [choosing, setChoosing] = createSignal(false);
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const ownOf = (entry: PrincipalSearchEntry): OwnAccount | undefined =>
    entry.own && entry.principal.type === "service_account" ? { id: entry.principal.serviceAccountId, name: entry.label } : undefined;
  /** Whether the account has an entry here that will give it access. One at rest can be added again. */
  const counts = (id: string) =>
    listed().some(
      (row) => row.principal.type === "service_account" && row.principal.serviceAccountId === id && (!row.entry?.atRest || row.renewed),
    );
  const ownChoice = createOwnAccountChoice({
    limit: SECTION_ROWS,
    without: () =>
      listed().flatMap((row) =>
        row.principal.type === "service_account" && state.isYours(row) && counts(row.principal.serviceAccountId)
          ? [row.principal.serviceAccountId]
          : [],
      ),
  });
  const offered = () => ownChoice.found()?.accounts.filter((account) => !counts(account.id)) ?? [];
  const moreOwn = () => Math.max(0, (ownChoice.found()?.total ?? 0) - (ownChoice.found()?.accounts.length ?? 0));
  const place = () => field?.parentElement?.parentElement ?? undefined;
  const openChoice = () => {
    if (!offersOwn() || choosing() || searchMode() || !editable()) return;
    holdHeight();
    setChoosing(true);
    void ownChoice.read();
  };
  /** The pressed button goes with the failure. The focus returns to the field first, because without it the choice would end. */
  const retryOwn = () => {
    field?.focus();
    void ownChoice.read();
  };
  // Focus that the program gives the field does not open the choice: the person is still at the list. A press in the field,
  // the arrow key and the way there with Tab open it.
  let focusGiven = false;
  /**
   * "Retry" goes with the failure. If it has the focus, `Failed` gives it to what comes back first and is not disabled. The
   * field is disabled while the list loads, so this is the level button beside it, or the field later if there is none.
   */
  const retryList = async () => {
    focusGiven = Boolean(document.activeElement?.closest('[data-k2-part="Failed"]'));
    await state.load();
    // `Failed` gives the focus once the page has changed, just after this.
    setTimeout(() => (focusGiven = false));
  };
  const focusField = () => {
    focusGiven = true;
    field?.focus();
    focusGiven = false;
  };
  const closeChoice = () => {
    if (!choosing()) return;
    holdHeight();
    setChoosing(false);
  };
  // The focus may go on to the level beside the field, to its menu and to the accounts; anywhere else ends the choice. It
  // ends only after a press is over, so that the press still meets what the person aimed at.
  const belongs = (element: Element | null) =>
    !!element && (element !== place() && place()?.contains(element) ? true : element.closest('[role="menu"]') !== null);
  let pressed = false;
  const settle = () => {
    if (!pressed && choosing() && document.hasFocus() && !belongs(document.activeElement)) closeChoice();
  };
  createEffect(() => {
    if (!choosing()) return;
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    const later = () => setTimeout(settle);
    const down = () => {
      pressed = true;
    };
    const up = () => {
      pressed = false;
      later();
    };
    document.addEventListener("pointerdown", down, options);
    document.addEventListener("pointerup", up, options);
    document.addEventListener("pointercancel", up, options);
    document.addEventListener("focusin", later, options);
    document.addEventListener("focusout", later, options);
    onCleanup(() => {
      events.abort();
      pressed = false;
    });
  });
  const holdHeight = () => {
    const element = place();
    if (element) element.style.minHeight = `${element.getBoundingClientRect().height}px`;
  };
  const releaseHeight = () => place()?.style.removeProperty("min-height");
  if (!isServer) {
    window.addEventListener("resize", releaseHeight);
    onCleanup(() => window.removeEventListener("resize", releaseHeight));
  }
  /** The id of the title of each row that stands in the list, by the key of the row. */
  const rowTitles = new Map<string, string>();
  const buttonOfRow = (key: string | undefined) =>
    document
      .getElementById(rowTitles.get(key ?? "") ?? "")
      ?.closest('[data-k2-part="Row"]')
      ?.querySelector<HTMLElement>("button:not(:disabled)");
  /** The pressed button went with the change: the focus goes to the first one that the row has now. */
  const focusRowOf = (key: () => string | undefined) => queueMicrotask(() => buttonOfRow(key())?.focus());
  /** An account that was added and not saved goes at once when it is removed: the focus goes to the next row, or to the field. */
  const removeAndFocus = (row: DraftRow) => {
    // a stored row that will be removed still stands there, with "Undo"
    const keys = state.rows().map(({ key }) => key);
    const at = keys.indexOf(row.key);
    remove(row);
    queueMicrotask(() => {
      const button = [row.key, ...keys.slice(at + 1), ...keys.slice(0, at).reverse()].map(buttonOfRow).find(Boolean);
      if (button) button.focus();
      else focusField();
    });
  };
  const focusRow = (account: OwnAccount) => focusRowOf(() => listedRow({ type: "service_account", serviceAccountId: account.id })?.key);
  const pickOwn = (account: OwnAccount) => {
    state.addOwn(account, chosenAddLevel());
    setRevealed(undefined);
    closeChoice();
    focusRow(account);
  };

  // ── New service account ───────────────────────────────────────────────
  // Only “Save” gives the new account access. Its form stays in the window of the editor: in place of the list, as a detail
  // of a settings dialog, or in a window of its own where the editor stands in a page.
  const toast = useToast();
  const settingsDialog = useSettingsDialog();
  const ownerLevel = () => {
    const account: Principal = { type: "service_account", serviceAccountId: "" };
    return state.levelLabel(account, state.startLevel(account, state.ownDisplay({ id: "", name: "" }), chosenAddLevel()));
  };
  const [ownWindow, setOwnWindow] = createSignal<() => JSX.Element>();
  const [openingForm, setOpeningForm] = createSignal(false);
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  const newAccount = async () => {
    if (openingForm()) return;
    setOpeningForm(true);
    try {
      // The form loads with the first press; no page needs it before.
      const { createNewOwnAccount, NewOwnAccountDetail, NewOwnAccountDialog } = await import("./service-accounts/NewOwnAccount");
      if (gone || !editable()) return;
      let made: OwnAccount | undefined;
      const form = (close: () => void): NewOwnAccountProps => ({
        level: ownerLevel,
        onCreated: (account) => {
          made = account;
          state.addCreated(account, chosenAddLevel());
        },
        close: () => {
          close();
          if (made) focusRow(made);
        },
      });
      closeChoice();
      releaseHeight();
      if (props.onForm) props.onForm((close) => createNewOwnAccount(form(close)));
      else if (props.settings && settingsDialog) void props.settings.openDetail((close) => <NewOwnAccountDetail {...form(close)} />);
      else setOwnWindow(() => () => <NewOwnAccountDialog {...form(() => setOwnWindow(undefined))} />);
    } catch {
      if (!gone) toast(t().newOwnAccountFailed, { status: "bad" });
    } finally {
      setOpeningForm(false);
    }
  };
  /** The level a new entry gets, said before it is chosen: an account that never manages gets Edit instead. */
  const levelOnAdd = (principal: Principal, display: Parameters<AccessDialogState["startLevel"]>[1]) =>
    inOrOut() ? t().add : `+ ${t().addAs({ level: state.levelLabel(principal, state.startLevel(principal, display, chosenAddLevel())) })}`;
  /** Those words at the end of a row that adds somebody. The button of the row covers it, so a screen reader hears them there. */
  const LevelOnAdd = (wordsProps: { children: string }) => {
    const id = createUniqueId();
    let words: HTMLSpanElement | undefined;
    onMount(() => {
      const button = words?.closest('[data-k2-part="Row"]')?.querySelector('[data-k2-slot="open"]');
      button?.setAttribute("aria-describedby", id);
      onCleanup(() => button?.removeAttribute("aria-describedby"));
    });
    return (
      <span id={id} ref={words} style={{ display: "contents" }}>
        <Text type="meta">{wordsProps.children}</Text>
      </span>
    );
  };
  const ownRow = (account: OwnAccount) => {
    const principal: Principal = { type: "service_account", serviceAccountId: account.id };
    return (
      <Row
        {...principalFace(principal, account.name, {})}
        lines={[account.name]}
        onOpen={() => pickOwn(account)}
        end={<LevelOnAdd>{levelOnAdd(principal, state.ownDisplay(account))}</LevelOnAdd>}
      />
    );
  };
  const ownSection = () => (
    <Section title={t().ownAccounts}>
      <Show when={!ownChoice.failed()} fallback={<Failed text={t().ownAccountsFailed} onRetry={retryOwn} />}>
        <Show when={ownChoice.found()} fallback={<Loading rows={3} />}>
          <Show when={offered().length > 0} fallback={<Empty quiet text={t().noOwnAccounts} />}>
            <List label={t().ownAccounts}>
              <For each={offered()}>{ownRow}</For>
            </List>
          </Show>
          <Show when={moreOwn() > 0}>
            <Text muted>{t().moreOwnAccounts({ count: moreOwn() })}</Text>
          </Show>
        </Show>
      </Show>
      {/* The mobile app makes neither accounts nor keys. */}
      <Show when={!insideMobileApp()}>
        <Row mark={{ icon: "plus" }} lines={[t().newOwnAccount]} onOpen={() => void newAccount()} />
      </Show>
    </Section>
  );

  /** What a plain level allows, where the app gives no words of its own. */
  const levelMeaning = (level: "read" | "write" | "admin") =>
    level === "read" ? t().levelReadDescription : level === "write" ? t().levelWriteDescription : t().levelAdminDescription;

  // ── Rows ──────────────────────────────────────────────────────────────
  const remove = (row: DraftRow) => {
    setRevealed(undefined);
    state.edit((draft) => removeRow(draft, row));
  };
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
        onClick: () => remove(row),
      },
    ];
  };
  const AccessRow = (rowProps: { row: DraftRow; grouped: boolean }): JSX.Element => {
    const row = () => rowProps.row;
    const titleId = createUniqueId();
    const { key } = rowProps.row;
    rowTitles.set(key, titleId);
    onCleanup(() => rowTitles.delete(key));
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
    const resting = () => row().entry?.atRest && !row().renewed;
    const refused = () => state.refusal(row());
    const inline = () => grouped() && !phone() && !resting() && !refused() && !onlyOwn();
    const description = () => {
      if (refused()) return <Text tone="bad">{refused()}</Text>;
      if (!resting() && isCodeEntry(row().display) && state.canEdit() && row().next)
        return row().display.serviceAccountDescription ?? t().serviceAccount;
      return state.kindLine(row(), { grouped: grouped() });
    };
    const you = () => (!onlyOwn() && (state.isViewer(row()) || state.isYours(row())) ? t().you : undefined);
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
          titleId={titleId}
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
              <Show when={state.canRenew(row())}>
                <Button variant="text" disabled={!editable()} onClick={() => state.renew(row())}>
                  {t().addAgain}
                </Button>
              </Show>
              <Show when={row().next && (row().renewed || refused())}>
                <Button variant="text" disabled={!editable()} onClick={() => state.edit((draft) => restoreRow(draft, row()))}>
                  {t().undo}
                </Button>
              </Show>
              <Show
                when={row().next && state.canEdit()}
                fallback={
                  <Show
                    when={!row().next && state.canEdit()}
                    fallback={
                      <Show when={!isCodeEntry(row().display)}>
                        <Text type="meta">{state.levelLabel(row().principal, row().next)}</Text>
                      </Show>
                    }
                  >
                    {/* Undo takes the place of the level, so the row keeps its size. */}
                    <Button
                      variant="text"
                      disabled={!editable() || !state.canRestore(row())}
                      onClick={() => {
                        state.edit((draft) => restoreRow(draft, row()));
                        if (inOrOut()) focusRowOf(() => key);
                      }}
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
                  <Show
                    when={inOrOut()}
                    fallback={
                      <Menu
                        label={t().levelFor({ name: state.nameOf(row()) })}
                        variant="ghost"
                        disabled={!editable()}
                        items={levelMenu(row())}
                      >
                        {state.levelLabel(row().principal, row().next)}
                      </Menu>
                    }
                  >
                    <Button
                      variant="ghost"
                      icon="x"
                      label={t().remove({ name: state.nameOf(row()) })}
                      danger={false /* nothing is removed before Save; until then a stored entry offers "Undo" */}
                      disabled={!editable()}
                      onClick={() => removeAndFocus(row())}
                    />
                  </Show>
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
              {(row) => <AccessRow row={row()} grouped={rowsProps.id !== "code"} />}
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
          state.loading() ? (
            " "
          ) : row() && state.refusal(row()!) ? (
            <Text tone="bad">{state.refusal(row()!)}</Text>
          ) : type === "public" && state.generalOn("public") ? (
            t().publicOnShort
          ) : (
            state.generalDescription(type)
          ),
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

  // Made once, so that open members and the forms of the app are still there when the list comes back.
  const list = children(() => (
    <>
      <Show
        when={state.loadState() === "ready"}
        fallback={
          <Show when={state.loadState() === "failed"} fallback={<Loading rows={4} lines={2} />}>
            <Failed text={t().loadFailed} onRetry={() => void retryList()} />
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
        </Show>
        <Show when={nothingListed() && !(props.inherited?.length ?? 0)}>
          <Empty illustration={<Illustration name="welcome" />} text={onlyOwn() ? t().serviceAccountsEmpty : t().nobodyYet} />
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
  ));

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
          label={onlyOwn() ? t().searchOwn : canFindHandle() ? t().searchWithHandle : t().search}
          placeholder={phone() ? t().addPlaceholderShort : onlyOwn() ? t().searchOwn : t().search}
          ref={(element) => {
            field = element;
            props.onField?.(element);
            element.addEventListener("focus", () => !focusGiven && openChoice());
            element.addEventListener("click", openChoice);
          }}
          value={query()}
          disabled={!editable() || state.loading()}
          onInput={search}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") openChoice();
            if (event.key !== "Escape" || !(query() || choosing())) return;
            event.preventDefault();
            search("");
            closeChoice();
          }}
          // one level offered (such as Use of a template) needs no choice beside the field
          end={addLevels().length > 1 ? levelChooser() : undefined}
        />
      </Show>

      <For each={state.createdLeftOut()}>{(sentence) => <Notice tone="note">{sentence}</Notice>}</For>
      <Show when={choosing()}>{ownSection()}</Show>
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
                    text={
                      onlyOwn()
                        ? t().noOwnNamed({ query: query().trim() })
                        : `${t().nobodyNamed({ query: query().trim() })} ${canFindHandle() ? t().handleHint : t().searchHint}`
                    }
                  />
                }
              >
                <List label={t().resultsFor({ query: query().trim() })}>
                  <For each={results()}>
                    {(entry) => {
                      const own = ownOf(entry);
                      // an own account whose entry gives no access now can be added again, so it is not taken
                      const already = () => (own && !counts(own.id) ? undefined : listedRow(entry.principal));
                      return (
                        <Row
                          {...principalFace(entry.principal, entry.label, entry)}
                          lines={entry.description ? [entry.label, entry.description] : [entry.label]}
                          // the second line says what it is; a listed one says its level, a new one the level it gets
                          meta={already() ? t().alreadyHas({ level: state.levelLabel(already()!.principal, already()!.next) }) : undefined}
                          onOpen={() => pick(entry)}
                          end={
                            already() ? undefined : (
                              <LevelOnAdd>{levelOnAdd(entry.principal, own ? state.ownDisplay(own) : entry)}</LevelOnAdd>
                            )
                          }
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
      <Show when={!choosing()}>{list()}</Show>
      <Show when={ownWindow()}>{(window) => window()()}</Show>
    </>
  );
}
