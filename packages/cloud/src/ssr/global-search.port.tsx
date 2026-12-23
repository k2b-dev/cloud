/* MOCKUP PORT: the global search, ported from the approved mockup cloud-dev/v2-global-search v9 (head `.q`, filters
   `.fl`, list `.list .gh .row`, seam, preview `.pv .pvh .pvb .fab`, footer `.ft`); styles/search-dialog.port.css.
   One change from the mockup: the footer has no "n Apps haben geantwortet". @k2b/ui gives the frame and behaviour
   (SearchDialog, Seam with useGrip, Button, Menu); the search itself is `createResourceSearch`. */
import { dates } from "@k2b/stdlib";
import { formatShortcut, toast } from "@k2b/ui";
import { Button, Menu, menuKeys, Seam, usePhone } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { isOwnAppPath } from "../_internal/app-path";
import { SEARCH_LIST_MIN_PX } from "../_internal/app-workspace-state";
import { SEARCH_APP_RESULT_LIMIT, type SearchItem } from "../api/search/schemas";
import { importOnDemand } from "../browser/reload";
import { localTimeZone, MAX_QUERY_LENGTH, type ResourceSearch, rowDate, validDate, zoneFor } from "../browser/resource-search-state";
import { searchDialogMessages } from "../browser/search-dialog-messages";
import { invokeCapability, reviewCapabilityAction } from "../capabilities/client";
import type { CapabilityActionReviewData, CapabilityResult } from "../contracts/capabilities";
import type { ResultActionPhase } from "./global-search-approval";

/** The list's default width beside the preview, and on a window up to 1180 px (the mockup's two frames). */
const LIST_DEFAULT_PX = 432;
const LIST_NARROW_PX = 360;
const narrowQuery = "(max-width: 1180px)";

const media = (query: string) => {
  const [matches, setMatches] = createSignal(typeof matchMedia === "function" && matchMedia(query).matches);
  onMount(() => {
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener("change", update);
    onCleanup(() => list.removeEventListener("change", update));
  });
  return matches;
};

/** The words of the query, for marking them in titles and context; providers send no match positions. */
const queryWords = (query: string) => [
  ...new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .filter((word) => word.length > 0),
  ),
];

/** `text` with the query's words in `<mark>`. */
const Marked = (props: { text: string; words: readonly string[] }) => {
  const parts = () => {
    if (!props.words.length) return [props.text];
    const escaped = props.words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return props.text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  };
  return <For each={parts()}>{(part, index) => (index() % 2 === 1 ? <mark>{part}</mark> : part)}</For>;
};

/** A tinted square with the app's or the thing's symbol (`.mk`), in the app's colour. */
const MarkSquare = (props: { icon: string; accent?: string; size?: "group" | "row" | "head" }) => (
  <span class="gs-mk" data-size={props.size ?? "group"} style={props.accent ? { "--gs-c": props.accent } : undefined} aria-hidden="true">
    <i class={props.icon} />
  </span>
);

type ResultAction = NonNullable<SearchItem["actions"]>[number];
/** An Action whose policy asks, waiting for the person's click on Cloud's approval in the preview. */
type Asking = {
  key: string;
  item: SearchItem;
  action: ResultAction;
  review: CapabilityActionReviewData;
  phase: ResultActionPhase;
  error?: string;
};
const resultKey = (item: SearchItem) => `${item.ref.type}\u0000${item.ref.id}`;
/** The Tabler name of `ti ti-name`, as the v2 buttons take it. */
const iconName = (icon: string | undefined) => icon?.replace(/^ti ti-/, "");

type Section = {
  key: string;
  appId?: string;
  title: string;
  icon?: string;
  accent?: string;
  /** Rows of this section with their place in the whole list, which the input's `aria-activedescendant` names. */
  rows: { item: SearchItem; index: number }[];
  status?: "searching" | "failed";
  /** The symbol before a section of no app, such as "Zuletzt geöffnet". */
  lead?: string;
};

export type GlobalSearchPortProps = {
  search: ResourceSearch;
  /** The list's width the person dragged (`k2b-search-layout`), which the server rendered; nothing for the default. */
  listWidth?: number;
  onListWidth: (px: number | undefined) => void;
  /** Opens the hit (Enter, a double click, "Open"), or the editor its Action answered with. False when the person stays. */
  onOpen: (item: SearchItem, editor?: string) => Promise<boolean>;
  onClose: () => void;
  /** Where Mod+Enter of the search goes: the port puts the hit's main Action there (see `GlobalSearchDialog`). */
  primary: { run: (item: SearchItem) => void };
  /** The commands are still loading (command mode). */
  commandsLoading?: boolean;
  commandsError?: boolean;
  navigationError?: string;
};

export default function GlobalSearchPort(props: GlobalSearchPortProps) {
  const s = props.search;
  const tt = () => searchDialogMessages.resolve([s.locale()]).t;
  const t = s.t;
  // the v2 phone: the dialog fills the screen and the preview is a second step
  const phone = usePhone();
  const narrow = media(narrowQuery);
  const words = createMemo(() => queryWords(s.textQuery()));
  const [width, setWidth] = createSignal(props.listWidth);
  const listDefault = () => (narrow() ? LIST_NARROW_PX : LIST_DEFAULT_PX);
  const resize = (px: number | undefined) => {
    const next = px === undefined || px === listDefault() ? undefined : px;
    setWidth(next);
    props.onListWidth(next);
  };

  const appOf = (appId: string) => s.catalogApps()?.find((app) => app.id === appId);
  const accentOf = (item: SearchItem) => item.appAccent ?? appOf(item.appId)?.accent;

  // ── filters ──
  const queryEmpty = () => !s.textQuery() && !s.commandMode();
  const browsing = () => !s.scope() && queryEmpty() && s.tags().length === 0;
  const countWhere = (match: (item: SearchItem) => boolean) => s.allResults().filter(match).length;
  const appChips = createMemo(() =>
    (s.catalogApps() ?? []).filter((app) => s.run().providers.includes(app.id) || s.run().status[app.id] !== undefined),
  );
  const tagChips = createMemo(() => (s.scope()?.tag ? [] : s.catalog()));

  // ── list ──
  const sections = createMemo<Section[]>(() => {
    const list: Section[] = [];
    const recent = new Set(s.recent());
    s.items().forEach((item, index) => {
      const command = item.ref.type === "cloud.command";
      if (recent.has(item)) {
        const last = list.at(-1);
        if (last?.key === "recent") last.rows.push({ item, index });
        else list.push({ key: "recent", title: tt().recentlyOpened, rows: [{ item, index }], lead: "ti ti-history" });
        return;
      }
      const key = command ? `command:${item.group ?? ""}` : `app:${item.appId}`;
      const last = list.at(-1);
      if (last?.key === key) last.rows.push({ item, index });
      else
        list.push({
          key,
          appId: command ? undefined : item.appId,
          title: command ? (item.group ?? tt().commands) : item.appName,
          icon: command ? undefined : item.appIcon,
          accent: command ? undefined : accentOf(item),
          rows: [{ item, index }],
        });
    });
    if (s.canSearch() && !s.commandMode() && !s.choosingTag()) {
      for (const appId of s.pendingApps())
        if (!list.some((section) => section.appId === appId))
          list.push({
            key: `app:${appId}`,
            appId,
            title: s.appName(appId),
            icon: appOf(appId)?.icon,
            accent: appOf(appId)?.accent,
            rows: [],
            status: "searching",
          });
      for (const failure of s.failedApps())
        if (!list.some((section) => section.appId === failure.appId))
          list.push({
            key: `app:${failure.appId}`,
            appId: failure.appId,
            title: s.appName(failure.appId),
            icon: appOf(failure.appId)?.icon,
            accent: appOf(failure.appId)?.accent,
            rows: [],
            status: "failed",
          });
    }
    return list;
  });
  /** An app's head counts its rows; recently opened and actions are no results and go without a count. */
  const groupCount = (section: Section) =>
    !section.appId ? "" : s.run().more[section.appId] ? `${s.shownCount(section.appId)}+` : section.rows.length || "";
  const listboxIds = () => sections().map((section) => `${s.id}-lb-${section.key}`);
  const failureOf = (appId: string) => s.failedApps().find((failure) => failure.appId === appId);

  // the frame focuses the input and selects its text; the caret goes to the end of a query that comes along instead
  onMount(() => {
    const frame = requestAnimationFrame(() => s.focusInput());
    onCleanup(() => cancelAnimationFrame(frame));
  });
  let back: HTMLButtonElement | undefined;
  const choose = (item: SearchItem, index: number) => {
    // an action and a page of the navigation have nothing to preview: a click runs or opens them
    if (item.ref.type === "cloud.command") return s.chooseItem(item);
    if (item.ref.type === "cloud.navigation") {
      if (s.selectable(item)) props.onOpen(item);
      return;
    }
    s.selectIndex(index);
    // the keys go on from the input, also after a click on the preview's actions
    if (!phone()) return s.focusInput();
    s.setMobileDetails(true);
    // the input leaves with the list: the focus goes to the way back, so Escape and the keys stay in the dialog
    // quietly, as a tap gives it: no ring until the next key
    const quiet: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: false };
    queueMicrotask(() => back?.focus(quiet));
  };
  const activate = (item: SearchItem, event: MouseEvent) => {
    if (!s.selectable(item)) return;
    if (event.metaKey || event.ctrlKey) s.openNewTab(item);
    else if (item.ref.type === "cloud.command") s.chooseItem(item);
    else props.onOpen(item);
  };

  // ── preview ──
  const shown = () => (s.showResults() ? s.previewItem() : undefined);
  const previewIsHit = () => {
    const item = shown();
    return item && item.ref.type !== "cloud.command" ? item : undefined;
  };
  /** A day as "2026-11-12" in a time zone, to compare days. */
  const dayIn = (at: Date, timeZone: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  /** A row's date as the mockup shows it: today's time, "Gestern", then "12.11." (with the year before this one). */
  const dateOf = (item: SearchItem) => {
    const entry = rowDate(item);
    if (!entry) return undefined;
    const timeZone = entry.format === "date" ? zoneFor(entry) : localTimeZone();
    const at = new Date(entry.value);
    const now = new Date();
    if (entry.format !== "date" && dayIn(at, timeZone) === dayIn(now, timeZone))
      return new Intl.DateTimeFormat(s.locale(), { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
    if (entry.format !== "date" && dayIn(at, timeZone) === dayIn(new Date(now.getTime() - 86_400_000), timeZone)) {
      const yesterday = new Intl.RelativeTimeFormat(s.locale(), { numeric: "auto" }).format(-1, "day");
      return `${yesterday.charAt(0).toLocaleUpperCase(s.locale())}${yesterday.slice(1)}`;
    }
    const year = (value: Date) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(value);
    return year(at) === year(now)
      ? new Intl.DateTimeFormat(s.locale(), { day: "2-digit", month: "2-digit", timeZone }).format(at)
      : dates.formatDate(entry.value, { locale: s.locale(), timeZone, style: "numeric" });
  };

  // ── the hit's Actions: run as the person through the normal Action pipeline; a policy that asks shows Cloud's
  // approval in the preview first, answered only by a click ──
  const [running, setRunning] = createSignal<string>();
  const [asking, setAsking] = createSignal<Asking>();
  const [Approval, setApproval] = createSignal<typeof import("./global-search-approval").default>();
  let previewBody: HTMLDivElement | undefined;
  // The approval scrolls into view at the end of the preview, above the footer. Keep
  // it visible as fonts load and lines wrap, until the person scrolls.
  createEffect(
    on(
      () => asking()?.phase === "open" && Approval() && asking()?.key,
      (open) => {
        const body = previewBody;
        if (!open || !body) return;
        const reveal = () => body.scrollTo({ top: body.scrollHeight });
        const sizes = new ResizeObserver(reveal);
        for (const child of body.children) sizes.observe(child);
        const stop = () => sizes.disconnect();
        const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
        for (const event of events) body.addEventListener(event, stop, { once: true, passive: true });
        onCleanup(() => {
          stop();
          for (const event of events) body.removeEventListener(event, stop);
        });
      },
      { defer: true },
    ),
  );
  // Pressing an Action again is the same request until the search answers anew: after a lost answer, or while the app
  // still works on it, nothing happens twice. A refusal is final, so the next press asks again.
  const requests = new WeakMap<ResultAction, string>();
  const invoke = async (item: SearchItem, action: ResultAction) => {
    const idempotencyKey = requests.get(action) ?? crypto.randomUUID();
    requests.set(action, idempotencyKey);
    const result = await invokeCapability({
      appId: item.appId,
      capabilityId: action.action,
      kind: "action",
      input: action.input,
      target: item.ref,
      idempotencyKey,
    });
    if (!result.ok && result.error.status >= 400 && result.error.status < 500) requests.delete(action);
    return result;
  };
  // An Action can hand the person a new resource to edit. It is not the selected result.
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  const openEditor = async (item: SearchItem, result: CapabilityResult<unknown>) => {
    const href = result.links?.find((link) => link.rel === "edit")?.href;
    const hit = previewIsHit();
    if (
      !mounted ||
      !hit ||
      resultKey(hit) !== resultKey(item) ||
      (phone() && !s.mobileDetails()) ||
      !href ||
      !isOwnAppPath(href, [`/app/${item.appId}`])
    )
      return false;
    // An entry the person has not sent can keep them here; the search then says what the Action did.
    return props.onOpen(item, href);
  };
  const runAction = async (item: SearchItem, action: ResultAction) => {
    if (running() || !s.selectable(item)) return;
    setRunning(action.action);
    try {
      if (action.ask) {
        const [review, module] = await Promise.all([
          reviewCapabilityAction({ appId: item.appId, capabilityId: action.action, input: action.input, target: item.ref }),
          importOnDemand(() => import("./global-search-approval")),
        ]);
        if (!module) return;
        if (!review.ok) return void toast.error(review.error.message, { title: tt().notRunTitle });
        setApproval(() => module.default);
        setAsking({ key: resultKey(item), item, action, review: review.data, phase: "open" });
        return;
      }
      const result = await invoke(item, action);
      if (!result.ok) return void toast.error(result.error.message, { title: tt().notRunTitle });
      if (await openEditor(item, result.data)) return;
      // The app's own words say what happened, such as a move that is only on its way.
      toast.success(result.data.summary ?? action.label, { title: tt().doneTitle });
      s.preview.reload(item.ref);
      if (!phone()) s.focusInput();
    } finally {
      setRunning(undefined);
    }
  };
  const confirmAsked = async () => {
    const current = asking();
    if (!current || current.phase === "running" || current.phase === "done") return;
    setAsking({ ...current, phase: "running", error: undefined });
    const result = await invoke(current.item, current.action);
    if (asking()?.key !== current.key) return;
    if (!result.ok) return setAsking({ ...current, phase: "failed", error: result.error.message });
    setAsking({ ...current, phase: "done" });
    if (!(await openEditor(current.item, result.data))) s.preview.reload(current.item.ref);
  };
  const declineAsked = () => {
    setAsking(undefined);
    toast(tt().nothingChanged, { title: tt().declinedTitle });
    s.focusInput();
  };
  const primaryOf = (item: SearchItem) => item.actions?.find((action) => action.primary);
  /** The approval of this hit is open: its answers are the one way on. */
  const waitingOn = (item: SearchItem) => asking()?.key === resultKey(item) && asking()?.phase !== "done";
  // Mod+Enter: the hit's main Action, else opening it; an approval waits for a click, never for a key
  props.primary.run = (item) => {
    if (asking()?.key === resultKey(item)) return;
    const action = primaryOf(item);
    if (action) void runAction(item, action);
    else props.onOpen(item);
  };
  /** The preview's head line: "Grids · Datensatz in Rechnungen 2026 · 12.11.2026". */
  /** A point in time in the preview head: "Heute, 09:14", else "28.11.2026, 18:42" (the mockup's two forms). */
  const headTime = (value: string) => {
    const timeZone = localTimeZone();
    const day = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
    const time = new Intl.DateTimeFormat(s.locale(), { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
      new Date(value),
    );
    if (day(new Date(value)) !== day(new Date()))
      return `${dates.formatDate(value, { locale: s.locale(), timeZone, style: "numeric" })}, ${time}`;
    const today = new Intl.RelativeTimeFormat(s.locale(), { numeric: "auto" }).format(0, "day");
    return `${today.charAt(0).toLocaleUpperCase(s.locale())}${today.slice(1)}, ${time}`;
  };
  const placeOf = (item: SearchItem) =>
    item.location
      ? tt()
          .kindIn({ kind: item.typeName ?? "", location: item.location })
          .trim()
      : item.typeName;
  const headLine = (item: SearchItem) => {
    const entry = rowDate(item);
    const date =
      entry &&
      (entry.format === "date"
        ? dates.formatDate(entry.value, { locale: s.locale(), timeZone: zoneFor(entry), style: "numeric" })
        : headTime(entry.value));
    return [item.appName, placeOf(item), date].filter(Boolean).join(" · ");
  };
  // Give the first action a visible button even without a designated primary. Only the app can assign the shortcut.
  const featured = (item: SearchItem) => primaryOf(item) ?? item.actions?.[0];
  const offered = (item: SearchItem) => (asking()?.key === resultKey(item) ? undefined : featured(item));
  const moreActions = (item: SearchItem) => [
    ...(item.actions ?? [])
      .filter((action) => action !== featured(item) || (phone() && offered(item) === action))
      .map((action) => ({
        label: action.label,
        icon: iconName(action.icon),
        disabled: !!running() || !s.selectable(item) || waitingOn(item),
        onClick: () => void runAction(item, action),
      })),
    {
      label: tt().keyNewTab,
      icon: "external-link",
      keys: menuKeys("shift+mod+enter"),
      disabled: !s.selectable(item),
      onClick: () => s.openNewTab(item),
    },
  ];

  // ── keys ──
  const shortcut = (keys: string) => formatShortcut(keys, { locale: s.locale() }).label;
  const spinning = () =>
    s.commandMode() ? props.commandsLoading : s.canSearch() && !s.choosingTag() && (s.waiting() || s.pendingApps().length > 0);
  const onRootKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.target === s.refs.input) return;
    if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) s.handleKeyDown(event);
  };

  const Row = (row: { item: SearchItem; index: number }) => {
    const item = row.item;
    const date = () => dateOf(item);
    const second = (): JSX.Element => {
      if (s.isApp(item)) return t().app;
      if (item.ref.type === "cloud.command") return item.preview ?? item.context ?? "";
      if (s.recent().includes(item)) return item.location ? placeOf(item) : (item.context ?? item.typeName ?? item.appName);
      const context = item.context;
      const preview = item.preview;
      if (!context && !preview) return item.appName;
      return (
        <>
          <Show when={context}>
            <span class="gs-cx">
              <Marked text={context!} words={words()} />
            </span>
          </Show>
          <Show when={context && preview}>{" · "}</Show>
          <Show when={preview}>
            <Marked text={preview!} words={words()} />
          </Show>
        </>
      );
    };
    return (
      <button
        type="button"
        tabIndex={-1}
        role="option"
        id={`${s.id}-result-${row.index}`}
        data-result-index={row.index}
        aria-selected={s.activeIndex() === row.index}
        aria-disabled={!s.selectable(item)}
        class="gs-row"
        classList={{ "is-selected": s.activeIndex() === row.index }}
        onMouseDown={(event) => {
          // the input keeps the focus, so the keys go on from where the click selected
          event.preventDefault();
        }}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey) activate(item, event);
          else choose(item, row.index);
        }}
        onDblClick={(event) => activate(item, event)}
      >
        <MarkSquare icon={item.icon ?? item.appIcon} accent={accentOf(item)} size="row" />
        <span class="gs-tx">
          <span class="gs-t1">
            <span class="gs-tt">
              <Marked text={item.title} words={words()} />
            </span>
            <Show when={date()}>{(text) => <span class="gs-dt">{text()}</span>}</Show>
            <Show
              when={s.commandFor(item)?.shortcut}
              fallback={<Show when={s.commandFor(item)?.appName}>{(app) => <span class="gs-dt">{app()}</span>}</Show>}
            >
              {(keys) => <kbd class="gs-key">{shortcut(keys())}</kbd>}
            </Show>
          </span>
          <span class="gs-t2">{second()}</span>
        </span>
      </button>
    );
  };

  return (
    <div
      data-port="global-search"
      class="gs"
      classList={{ "is-step2": s.mobileDetails() && s.showResults() }}
      style={width() ? { "--gs-list-w": `${width()}px` } : undefined}
      // native listeners: the frame takes Escape at its own element, before a delegated handler would see it
      on:keydown={onRootKey}
    >
      <div class="gs-q">
        <i class="ti ti-search gs-q-icon" aria-hidden="true" />
        <Show when={s.scope()}>
          {(scope) => (
            <span class="gs-scope" title={tt().scopeHint}>
              <span class="gs-in">{tt().scopeIn}</span>
              <Show when={scope().icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>
              <span class="gs-scope-label">{s.scopeLabel() ?? scope().label}</span>
              <button
                type="button"
                aria-label={t().removeScope({ app: s.scopeLabel() ?? scope().label })}
                onClick={() => {
                  s.setScope(undefined);
                  s.setTags([]);
                  s.focusInput();
                }}
              >
                <i class="ti ti-x" aria-hidden="true" />
              </button>
            </span>
          )}
        </Show>
        <For each={s.tags()}>
          {(tag) => (
            <span class="gs-scope" classList={{ "is-unknown": s.unknownTags().includes(tag) }}>
              <span class="gs-scope-label">#{tag}</span>
              <button
                type="button"
                aria-label={t().removeTag({ tag })}
                onClick={() => {
                  s.setTags((previous) => previous.filter((value) => value !== tag));
                  s.focusInput();
                }}
              >
                <i class="ti ti-x" aria-hidden="true" />
              </button>
            </span>
          )}
        </For>
        <input
          ref={(element) => (s.refs.input = element)}
          id={`${s.id}-input`}
          class="gs-input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-label={tt().query}
          aria-controls={s.choosingTag() ? `${s.id}-options` : listboxIds().join(" ") || undefined}
          aria-expanded={s.choosingTag() ? s.suggestions().length > 0 : s.showList()}
          aria-activedescendant={
            s.choosingTag()
              ? s.suggestions().length
                ? `${s.id}-tag-${s.tagIndex()}`
                : undefined
              : s.showList() && s.activeIndex() >= 0
                ? `${s.id}-result-${s.activeIndex()}`
                : undefined
          }
          value={s.input()}
          onInput={s.onInput}
          onClick={s.updateCaret}
          onSelect={s.updateCaret}
          onKeyUp={s.updateCaret}
          on:keydown={s.handleKeyDown}
          placeholder={
            s.commandMode()
              ? t().commandPlaceholder
              : s.tags().length
                ? ""
                : s.scope()
                  ? tt().scopedPlaceholder({ scope: s.scopeLabel() ?? s.scope()!.label })
                  : tt().placeholder
          }
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          maxLength={MAX_QUERY_LENGTH}
        />
        <span
          class="gs-spin"
          classList={{ "is-on": Boolean(spinning()) }}
          role="status"
          aria-label={spinning() ? t().loading : undefined}
        />
        <kbd class="gs-esc">Esc</kbd>
        <button type="button" class="gs-cancel" onClick={props.onClose}>
          {tt().cancel}
        </button>
      </div>

      <div class="gs-fl" role="group" aria-label={tt().filters}>
        <Switch>
          <Match when={browsing()}>
            <span class="gs-lab">{tt().searchIn}</span>
            <Show
              when={s.catalogApps()}
              fallback={<For each={[0, 1, 2, 3]}>{() => <span class="gs-chip gs-chip-skeleton" aria-hidden="true" />}</For>}
            >
              <For each={s.catalogApps()}>
                {(app) => (
                  <button
                    type="button"
                    class="gs-chip"
                    onClick={() => {
                      s.setScope({ appId: app.id, label: app.name, icon: app.icon });
                      s.focusInput();
                    }}
                  >
                    <i class={app.icon} aria-hidden="true" />
                    {/* the kind of thing the app finds ("Chats", "Aufgaben"), as the type chips name it */}
                    {app.tags?.[0]?.title ?? app.name}
                  </button>
                )}
              </For>
            </Show>
          </Match>
          <Match when={s.scope()?.filters?.length && !s.commandMode()}>
            {/* the scope's places as filters of the rows on screen, by where each row lives (`location`) */}
            <span class="gs-lab">{s.scope()?.filtersLabel ?? tt().place}</span>
            <button type="button" class="gs-chip" aria-pressed={!s.facet()} onClick={() => s.setFacet(undefined)}>
              {tt().all} <em>{s.allResults().length}</em>
            </button>
            <For each={s.scope()?.filters}>
              {(filter) => {
                const value = `loc:${filter.label}`;
                const count = () => countWhere((item) => item.location === filter.label);
                return (
                  <button
                    type="button"
                    class="gs-chip"
                    aria-pressed={s.facet() === value}
                    disabled={count() === 0 && s.facet() !== value}
                    onClick={() => s.setFacet(s.facet() === value ? undefined : value)}
                  >
                    {filter.label} <em>{count()}</em>
                  </button>
                );
              }}
            </For>
          </Match>
          <Match when={s.scope() && !s.commandMode()}>
            <span class="gs-lab">{tt().type}</span>
            <button type="button" class="gs-chip" aria-pressed={!s.facet()} onClick={() => s.setFacet(undefined)}>
              {tt().all} <em>{s.allResults().length}</em>
            </button>
            <Show when={tagChips().length > 1}>
              <For each={tagChips()}>
                {(tag) => {
                  const count = () => countWhere((item) => item.tag === tag.tag);
                  return (
                    <button
                      type="button"
                      class="gs-chip"
                      aria-pressed={s.facet() === `tag:${tag.tag}`}
                      disabled={count() === 0 && s.facet() !== `tag:${tag.tag}`}
                      onClick={() => s.setFacet(s.facet() === `tag:${tag.tag}` ? undefined : `tag:${tag.tag}`)}
                    >
                      {tag.title} <em>{count()}</em>
                    </button>
                  );
                }}
              </For>
            </Show>
          </Match>
          <Match when={!s.commandMode()}>
            <button type="button" class="gs-chip" aria-pressed={!s.facet()} onClick={() => s.setFacet(undefined)}>
              {tt().all}
            </button>
            <For each={appChips()}>
              {(app) => {
                const count = () => countWhere((item) => item.appId === app.id);
                const searching = () => s.run().status[app.id] === "searching" || s.run().status[app.id] === undefined;
                return (
                  <button
                    type="button"
                    class="gs-chip"
                    aria-pressed={s.facet() === `app:${app.id}`}
                    disabled={count() === 0 && !searching() && s.facet() !== `app:${app.id}`}
                    onClick={() => s.setFacet(s.facet() === `app:${app.id}` ? undefined : `app:${app.id}`)}
                  >
                    <i class={app.icon} aria-hidden="true" />
                    {/* the app's kind of thing, as its search names it ("Chats", "Aufgaben"); its name without one */}
                    {app.tags?.[0]?.title ?? app.name} <em>{searching() && count() === 0 ? "…" : count()}</em>
                  </button>
                );
              }}
            </For>
          </Match>
        </Switch>
      </div>

      <div class="gs-body">
        <div
          ref={(element) => (s.refs.body = element)}
          class="gs-list"
          aria-busy={s.canSearch() && !s.choosingTag() && (s.waiting() || s.pendingApps().length > 0)}
        >
          <Show
            when={!s.choosingTag()}
            fallback={
              <>
                <div class="gs-gh">
                  {t().tagSuggestions}
                  <button type="button" class="gs-gh-end gs-link" onClick={s.leaveTags}>
                    {t().backToSearch}
                  </button>
                </div>
                <Show
                  when={s.suggestions().length > 0}
                  fallback={<p class="gs-hint">{s.run().failed ? t().searchFailed : s.catalogApps() ? t().noTags : t().loadingTags}</p>}
                >
                  <div role="listbox" id={`${s.id}-options`} aria-label={t().tagSuggestions}>
                    <For each={s.suggestions()}>
                      {(tag, index) => (
                        <button
                          type="button"
                          tabIndex={-1}
                          role="option"
                          id={`${s.id}-tag-${index()}`}
                          data-tag-index={index()}
                          aria-selected={s.tagIndex() === index()}
                          class="gs-row"
                          classList={{ "is-selected": s.tagIndex() === index() }}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => s.setTagIndex(index())}
                          onClick={() => s.addTag(tag.tag)}
                        >
                          <MarkSquare icon={tag.appIcon} size="row" />
                          <span class="gs-tx">
                            <span class="gs-t1">
                              <span class="gs-tt">{tag.title}</span>
                              <span class="gs-dt">#{tag.tag}</span>
                            </span>
                            <span class="gs-t2">{tag.description}</span>
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </>
            }
          >
            <Show when={props.navigationError}>
              {(message) => (
                <p role="alert" class="gs-hint">
                  {message()}
                </p>
              )}
            </Show>
            <Show when={s.commandMode()}>
              <p class="gs-hint">{props.commandsError ? t().commandFailed : t().commandHint}</p>
            </Show>
            <Show when={browsing() && !s.showList()}>
              <p class="gs-hint">{t().startHint}</p>
            </Show>
            <For each={sections()}>
              {(section) => (
                <section class="gs-group" aria-labelledby={`${s.id}-gh-${section.key}`}>
                  <div class="gs-gh" id={`${s.id}-gh-${section.key}`}>
                    <Show when={section.icon} fallback={<i class={`${section.lead ?? "ti ti-bolt"} gs-gh-icon`} aria-hidden="true" />}>
                      {(icon) => <MarkSquare icon={icon()} accent={section.accent} />}
                    </Show>
                    {section.title}
                    <span class="gs-cnt">{groupCount(section)}</span>
                    <Show when={section.status === "searching"}>
                      <span class="gs-st">
                        <span class="gs-spin is-on" aria-hidden="true" />
                        {tt().searching}
                      </span>
                    </Show>
                  </div>
                  <Show when={section.rows.length > 0}>
                    <div role="listbox" id={`${s.id}-lb-${section.key}`} aria-labelledby={`${s.id}-gh-${section.key}`}>
                      <For each={section.rows}>{(row) => <Row item={row.item} index={row.index} />}</For>
                    </div>
                  </Show>
                  <Show when={section.status === "searching"}>
                    <For each={[0, 1]}>
                      {() => (
                        <div class="gs-sk" aria-hidden="true">
                          <i class="gs-sk-a" />
                          <span class="gs-sk-b">
                            <i />
                            <i />
                          </span>
                        </div>
                      )}
                    </For>
                  </Show>
                  <Show when={section.status === "failed" && section.appId ? failureOf(section.appId) : undefined}>
                    {(failure) => (
                      <div class="gs-err" role="status">
                        <i class="ti ti-alert-triangle" aria-hidden="true" />
                        <span class="gs-err-x">
                          {failure().status === "timeout"
                            ? tt().appTimedOut({ app: section.title })
                            : tt().appFailed({ app: section.title })}
                          <small>{tt().othersComplete}</small>
                        </span>
                        <button type="button" class="gs-btn" onClick={() => s.retryApp(failure().appId)}>
                          {t().retry}
                        </button>
                      </div>
                    )}
                  </Show>
                  <Show when={section.appId && s.canSearch() && !s.commandMode() && s.moreApps().includes(section.appId)}>
                    <Show
                      when={s.shownCount(section.appId!) < SEARCH_APP_RESULT_LIMIT}
                      fallback={<p class="gs-hint">{t().refineForMore({ app: section.title, count: s.shownCount(section.appId!) })}</p>}
                    >
                      <button type="button" class="gs-more" onClick={() => s.loadMore(section.appId!)}>
                        <i class="ti ti-chevron-down" aria-hidden="true" />
                        {t().loadMore({ app: section.title })}
                      </button>
                    </Show>
                  </Show>
                </section>
              )}
            </For>
            <Show when={s.current() && s.run().failed}>
              <div class="gs-hint" role="status">
                {t().searchFailed}{" "}
                <button type="button" class="gs-link" onClick={() => s.startRun(s.searchUrl())}>
                  {t().retry}
                </button>
              </div>
            </Show>
            <Show when={s.noMatches()}>
              <div class="gs-empty" role="status">
                <i class="ti ti-search-off" aria-hidden="true" />
                <h3>
                  {s.commandMode()
                    ? tt().noActions
                    : s.unknownTags().length
                      ? t().unsupportedTags
                      : tt().noMatchesFor({ query: s.textQuery() })}
                </h3>
                <Show when={!s.unknownTags().length && !s.commandMode()}>
                  <p>{s.scope() ? tt().scopeFoundNothing({ scope: s.scopeLabel() ?? s.scope()!.label }) : tt().tryAnother}</p>
                </Show>
                <Show when={s.scope()}>
                  {(scope) => (
                    <button
                      type="button"
                      class="gs-btn"
                      onClick={() => {
                        s.setScope(undefined);
                        s.focusInput();
                      }}
                    >
                      <i class="ti ti-world-search" aria-hidden="true" />
                      {tt().searchBeyond({ scope: s.scopeLabel() ?? scope().label })}
                    </button>
                  )}
                </Show>
              </div>
            </Show>
          </Show>
        </div>

        {/* the seam stands between the two columns of the grid; the phone has one column and no seam */}
        <Show when={!phone()}>
          <Seam
            label={tt().listWidth}
            value={width() ?? listDefault()}
            onChange={resize}
            min={SEARCH_LIST_MIN_PX}
            reset={listDefault()}
            max={(row) => Math.floor(row.getBoundingClientRect().width * 0.55)}
          />
        </Show>

        <section class="gs-pv" aria-label={tt().preview}>
          <Show
            when={previewIsHit()}
            fallback={
              <div class="gs-pvb">
                <div class="gs-empty gs-empty-pv">
                  <i class={`ti ${s.pendingApps().length > 0 ? "ti-loader-2" : "ti-layout-sidebar-right"}`} aria-hidden="true" />
                  <p>
                    {s.canSearch() && !s.commandMode()
                      ? s.pendingApps().length > 0 || s.waiting()
                        ? tt().previewSoon
                        : tt().previewNone
                      : tt().previewPick}
                  </p>
                </div>
              </div>
            }
          >
            {(item) => (
              <>
                <div class="gs-pvh">
                  <button
                    ref={back}
                    type="button"
                    class="gs-back"
                    onClick={() => {
                      s.setMobileDetails(false);
                      s.focusInput();
                    }}
                  >
                    <i class="ti ti-chevron-left" aria-hidden="true" />
                    {tt().back}
                  </button>
                  <MarkSquare icon={item().icon ?? item().appIcon} accent={accentOf(item())} size="head" />
                  <div class="gs-hx">
                    <div class="gs-k">{headLine(item())}</div>
                    {/* h3: the reader views' panels head with h4 */}
                    <h3>
                      <Marked text={item().title} words={words()} />
                    </h3>
                  </div>
                </div>
                <div class="gs-pvb" ref={previewBody}>
                  <Switch>
                    <Match when={s.preview().state === "loading" || (s.previewView() && !s.blockTree())}>
                      <div class="gs-pskel" aria-busy="true">
                        <i style={{ height: "132px" }} />
                        <i style={{ height: "18px", width: "80%" }} />
                        <i style={{ height: "18px", width: "64%" }} />
                        <i style={{ height: "18px", width: "72%" }} />
                      </div>
                    </Match>
                    <Match when={s.previewView() && s.blockTree()}>
                      {(tree) => (
                        <>
                          <Show when={s.previewNote()}>
                            {(note) => (
                              <p class="cloud-blocks__form-note" role="status">
                                <i class="ti ti-circle-check" aria-hidden="true" />
                                {note()}
                              </p>
                            )}
                          </Show>
                          <Dynamic
                            component={tree()}
                            blocks={s.previewView()!.blocks}
                            host="preview"
                            locale={s.locale()}
                            timeZone={localTimeZone()}
                            form={s.previewForm()}
                          />
                        </>
                      )}
                    </Match>
                    <Match when={true}>
                      <Show when={item().previewUrl?.startsWith("/") && !s.previewFailed()}>
                        <img class="gs-image" src={item().previewUrl} alt="" onError={() => s.setPreviewFailed(true)} />
                      </Show>
                      <Show when={s.previewMetadata().length > 0}>
                        <dl class="gs-det">
                          <For each={s.previewMetadata()}>
                            {(entry) => (
                              <div>
                                <dt>{entry.label}</dt>
                                <dd>
                                  {entry.format && validDate(entry.value)
                                    ? entry.format === "date-time"
                                      ? dates.formatDateTime(entry.value, { locale: s.locale(), timeZone: zoneFor(entry) })
                                      : dates.formatDate(entry.value, { locale: s.locale(), timeZone: zoneFor(entry) })
                                    : entry.value}
                                </dd>
                              </div>
                            )}
                          </For>
                        </dl>
                      </Show>
                    </Match>
                  </Switch>
                  {/* the approval stands after the thing it changes, above the bar (mockup scenario 7) */}
                  <Show when={asking()?.key === resultKey(item()) && Approval() ? asking() : undefined}>
                    {(current) => (
                      <Dynamic
                        component={Approval()!}
                        item={current().item}
                        label={current().action.label}
                        review={current().review}
                        locale={s.locale()}
                        timeZone={localTimeZone()}
                        phase={current().phase}
                        error={current().error}
                        onConfirm={() => void confirmAsked()}
                        onDecline={declineAsked}
                      />
                    )}
                  </Show>
                </div>
              </>
            )}
          </Show>
        </section>
      </div>

      <div class="gs-ft">
        <Show when={!phone()}>
          <Button variant="ghost" onClick={props.onClose}>
            <kbd aria-hidden="true">Esc</kbd> {tt().keyClose}
          </Button>
          <Show when={s.scope()}>
            <span class="gs-hint-key" aria-hidden="true">
              <kbd>⌫</kbd>
              {tt().keyRemoveScope}
            </span>
          </Show>
        </Show>
        <Show when={previewIsHit()}>
          {(item) => (
            <div class="gs-actions" role="group" aria-label={tt().actionsFor({ title: item().title })}>
              <Show when={!phone() && offered(item())}>
                {(action) => (
                  <Button
                    variant="ghost"
                    icon={iconName(action().icon)}
                    busy={running() === action().action}
                    disabled={!s.selectable(item()) || !!running()}
                    onClick={() => void runAction(item(), action())}
                  >
                    {action().label}
                    <Show when={action().primary}>
                      <kbd aria-hidden="true">{shortcut("mod+enter")}</kbd>
                    </Show>
                  </Button>
                )}
              </Show>
              <Menu icon="dots" label={tt().more} items={moreActions(item())} />
              <Button
                variant="primary"
                icon="arrow-up-right"
                label={tt().openInApp({ app: item().appName })}
                disabled={!s.selectable(item())}
                onClick={(event) => (event.metaKey || event.ctrlKey ? s.openNewTab(item()) : props.onOpen(item()))}
              >
                {phone() ? tt().open : tt().openInApp({ app: item().appName })}
                <Show when={!phone()}>
                  <kbd aria-hidden="true">↵</kbd>
                </Show>
              </Button>
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}
