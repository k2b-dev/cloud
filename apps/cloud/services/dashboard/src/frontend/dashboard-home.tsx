import { type IssuedForm, issuedFormHost, type ViewFormHost } from "@k2b/cloud/blocks/ui";
import type { WidgetAnswer, WidgetAnswerResponse } from "@k2b/cloud/browser/widgets";
import type { DashboardWidgetSize } from "@k2b/cloud/contracts";
import { mutation } from "@k2b/stdlib/solid";
import {
  Avatar,
  announce,
  Band,
  Bar,
  Board,
  type BoardSize,
  Button,
  Canvas,
  Dialog,
  Illustration,
  Inline,
  Pane,
  Text,
  useLocale,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "../api/client";
import {
  DASHBOARD_MAX_ITEMS,
  DASHBOARD_MAX_SHORTCUTS,
  DASHBOARD_MAX_TITLE_LENGTH,
  type DashboardAppSummary,
  type DashboardBoardEntry,
  type DashboardCatalogWidget,
  type DashboardEntrySettings,
  type DashboardKeptEntry,
  type DashboardLegalLink,
  type DashboardShortcut,
  defaultDashboardBoard,
  hasWidgetSettings,
  newDashboardEntryId,
  restoreKeptDashboardEntries,
  sameEntrySettings,
  widgetRequestSettings,
} from "../shared";
import { DashboardGallery, type DashboardGalleryChoice } from "./dashboard-gallery";
import { resolveShortcuts, ShortcutDialog } from "./dashboard-shortcuts";
import { WidgetSettingsDialog } from "./dashboard-widget-settings";
import { dashboardMessages } from "./messages";
import { AgendaRows, FigureTile, ShiftRows, ShortcutLine } from "./start-port";
import { type DashboardTileState, type DashboardTiles, initialTiles, loadDashboardWidgets, pendingEntries } from "./widget-board";
import { iconName, WidgetBody, type WidgetDrawings } from "./widget-body";

export type DashboardHomeProps = {
  /** "Guten Morgen, Ada": the greeting for the time of day in the person's time zone, written by the server. */
  greeting: string;
  /** Reader's request-scoped time zone, also used by widget views on the first render. */
  timeZone: string;
  /** Today's date in the person's locale and time zone, written by the server. */
  today: string;
  apps: DashboardAppSummary[];
  legalLinks: DashboardLegalLink[];
  shortcuts: DashboardShortcut[];
  /** Every widget the person may use. */
  catalog: DashboardCatalogWidget[];
  /** The widgets the page shows, in reading order and in sizes they offer. */
  board: DashboardBoardEntry[];
  /** Saved widgets the page cannot show now; saving the board keeps them at their places. */
  kept: DashboardKeptEntry[];
  /** The person has not arranged their own board and sees the default one. */
  followsDefault: boolean;
  /**
   * The widgets the server render already has, by entry id, as Core's widget stream sent them. Their tiles show at
   * once; the others load after hydration.
   */
  answered?: Record<string, WidgetAnswer>;
};

/** The device-scoped hint cookie of the board before every widget kept its own frame; it no longer means anything. */
const RETIRED_HINT_COOKIE = "dashboard_widgets=; path=/app/dashboard; max-age=0; samesite=lax";

type Snapshot = { board: DashboardBoardEntry[]; shortcuts: DashboardShortcut[]; followsDefault: boolean };

/**
 * The start page on v2: the greeting with today's date, the person's shortcuts in one line, and the board of widgets
 * (`Board`). "Anpassen" or a long press on a widget arranges the board: widgets move, change size, take their
 * settings, leave, and come from the gallery; "Fertig" saves the board without reloading the page.
 */
export default function DashboardHome(props: DashboardHomeProps) {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const toast = useToast();
  const catalogByKey = new Map(props.catalog.map((widget) => [widget.key, widget]));
  const [board, setBoard] = createSignal<DashboardBoardEntry[]>(props.board);
  const [shortcuts, setShortcuts] = createSignal<DashboardShortcut[]>(props.shortcuts);
  const [followsDefault, setFollowsDefault] = createSignal(props.followsDefault);
  const [kept, setKept] = createSignal<DashboardKeptEntry[]>(props.kept);
  const [editing, setEditing] = createSignal(false);
  const saving = () => save.loading();
  const [galleryOpen, setGalleryOpen] = createSignal(false);
  const [shortcutOpen, setShortcutOpen] = createSignal(false);
  const [settingsOf, setSettingsOf] = createSignal<string>();
  /** The board can change only while it is arranged and not while Done saves it, so what is saved is what is shown. */
  const editable = () => editing() && !saving();
  const answered = props.answered ?? {};
  const [tiles, setTiles] = createSignal<DashboardTiles>(initialTiles(props.board, answered));
  let snapshot: Snapshot | undefined;

  /** Widgets the page cannot show count too: saving keeps them. */
  const boardIsFull = () => board().length + kept().length >= DASHBOARD_MAX_ITEMS;
  /**
   * The widget's title and, for an entry with settings, the first resource, option, or text the person chose, so two
   * entries of one widget have different names in every label and announcement.
   */
  const titleOf = (id: string) => {
    const entry = board().find((entry) => entry.id === id);
    const widget = catalogByKey.get(entry?.key ?? "");
    if (!entry || !widget) return id;
    for (const [name, field] of Object.entries(widget.settings ?? {})) {
      const value = entry.settings?.[name];
      const detail =
        field.kind === "resource" && typeof value === "object" && value.type === field.type
          ? value.title
          : field.kind === "choice"
            ? field.options.find((option) => option.value === value)?.label
            : field.kind === "text" && typeof value === "string"
              ? value.trim()
              : undefined;
      if (detail) return t().entryName({ title: widget.title, detail: detail.slice(0, DASHBOARD_MAX_TITLE_LENGTH) });
    }
    return widget.title;
  };

  // ── Loading ───────────────────────────────────────────────────────────
  // The newest request owns the tile; a changed size or settings asks the entry again.
  const generation = new Map<string, number>();
  const asked = new Map<string, DashboardBoardEntry>();
  /** What an entry's answer is about: its widget and its settings. Another size shows the same thing. */
  const sameSubject = (a: DashboardBoardEntry, b: DashboardBoardEntry) =>
    a.key === b.key && JSON.stringify(widgetRequestSettings(a.settings)) === JSON.stringify(widgetRequestSettings(b.settings));
  // what the server render answered counts as asked in its size and settings
  for (const entry of props.board) if (answered[entry.id]) asked.set(entry.id, entry);
  const requests = new Set<AbortController>();
  /**
   * A widget whose form is in use (focused, changed, sending, asking for approval or with an unclear outcome) keeps its
   * view: a newer answer waits here, also one that was already on its way, and shows once the form is left.
   */
  const formsInUse = new Set<string>();
  const held = new Map<string, DashboardTileState>();
  /** The form Cloud issued with a widget's answer, kept for as long as the tile shows that answer. */
  const issuedForms = new WeakMap<WidgetAnswerResponse, IssuedForm>();
  const formOf = (state: DashboardTileState | undefined): IssuedForm | undefined => {
    const widget = state?.status === "ok" ? state.widget : undefined;
    if (!widget?.view || !widget.formId) return undefined;
    const form = issuedForms.get(widget) ?? { id: widget.formId };
    issuedForms.set(widget, form);
    return form;
  };
  /**
   * A form belongs to what its widget was asked about. Once other settings ask about something else, the old view goes
   * at once with its form, so an entry never reaches what the widget showed before.
   */
  const dropForm = (entry: DashboardBoardEntry): boolean => {
    const last = asked.get(entry.id);
    if (!last || sameSubject(last, entry) || !formOf(tiles()[entry.id])) return false;
    formsInUse.delete(entry.id);
    held.delete(entry.id);
    return true;
  };
  /** Asks before the entries in these widgets' forms go; an entry whose outcome is unclear is read, not lost. */
  const mayDropForms = async (ids: readonly string[]) =>
    !ids.some((id) => formsInUse.has(id) && formOf(tiles()[id])?.sent?.reply?.status !== "unknown") ||
    (await Dialog.confirm({ title: t().entryDiscardTitle, description: t().entryDiscardText, confirm: t().entryDiscard, danger: true }));
  const load = (entries: readonly DashboardBoardEntry[], options: { quiet?: boolean } = {}) => {
    if (entries.length === 0) return;
    const controller = new AbortController();
    requests.add(controller);
    const owned = new Map<string, number>();
    const dropped = new Set(entries.filter(dropForm).map((entry) => entry.id));
    for (const entry of entries) {
      const next = (generation.get(entry.id) ?? 0) + 1;
      generation.set(entry.id, next);
      owned.set(entry.id, next);
      asked.set(entry.id, entry);
    }
    // A quiet reload keeps the widget's content until the new answer replaces it.
    setTiles((current) => ({
      ...current,
      ...Object.fromEntries(
        entries
          .filter((entry) => dropped.has(entry.id) || !((options.quiet || formsInUse.has(entry.id)) && current[entry.id]?.status === "ok"))
          .map((entry) => [entry.id, { status: "loading" }]),
      ),
    }));
    void loadDashboardWidgets({
      widgets: entries,
      signal: controller.signal,
      locale: locale(),
      onTile: (id, state) => {
        if (generation.get(id) !== owned.get(id)) return;
        if (formsInUse.has(id)) held.set(id, state);
        else setTiles((current) => ({ ...current, [id]: state }));
      },
    }).finally(() => requests.delete(controller));
  };
  /** The form of a widget's view, answered by its issued id; its answer replaces the view, newer than any reload. */
  const formHost = (id: string): ViewFormHost | undefined => {
    const state = tiles()[id];
    const form = formOf(state);
    const widget = state?.status === "ok" ? state.widget : undefined;
    if (!form || !widget?.view) return undefined;
    const { formId: _answered, ...shown } = widget;
    /** The tile moved on, such as to other settings, or left: a late answer of this form is news, never the tile's content. */
    const gone = () => tiles()[id] !== state || !board().some((entry) => entry.id === id);
    const askAgain = () => {
      const entry = board().find((candidate) => candidate.id === id);
      if (entry) load([entry], { quiet: true });
    };
    const host = issuedFormHost(form, {
      locale,
      onEditing: (editing) => {
        if (editing) return void formsInUse.add(id);
        formsInUse.delete(id);
        const next = held.get(id);
        held.delete(id);
        if (next) setTiles((current) => ({ ...current, [id]: next }));
      },
      reload: () => {
        formsInUse.delete(id);
        held.delete(id);
        askAgain();
      },
      onDone: (reply, confirmation) => {
        if (gone()) return void toast(confirmation, { status: "ok" });
        generation.set(id, (generation.get(id) ?? 0) + 1);
        held.delete(id);
        const view = reply.view;
        if (view)
          setTiles((current) => ({
            ...current,
            [id]: { status: "ok", widget: { ...shown, view, ...(reply.formId ? { formId: reply.formId } : {}) } },
          }));
        else {
          // An answer without a view: the widget asks its app again once the form is left.
          askAgain();
        }
      },
    });
    return {
      ...host,
      submit: async (values, confirmation) => {
        // Other settings can give the tile another name while the entry is on its way.
        const name = titleOf(id);
        const reply = await host.submit(values, confirmation);
        if (reply.status === "unknown" && gone()) toast(t().entryUnclear({ name }), { status: "bad" });
        return reply;
      },
    };
  };
  /** Asks every widget on the board that has not answered in its size and settings yet. */
  const loadMissing = () =>
    load(
      board().filter((entry) => {
        const last = asked.get(entry.id);
        return !last || last.size !== entry.size || !sameSubject(last, entry);
      }),
      { quiet: true },
    );
  const retry = (id: string) => {
    const entry = board().find((entry) => entry.id === id);
    if (entry) load([entry]);
  };

  onMount(() => {
    document.cookie = RETIRED_HINT_COOKIE;
    // only what the server render did not have; the rest already shows its answer
    load(pendingEntries(board(), answered));
  });
  onCleanup(() => {
    for (const controller of requests) controller.abort();
  });

  // ── Arranging ─────────────────────────────────────────────────────────
  const change = (next: DashboardBoardEntry[]) => {
    setBoard(next);
    setFollowsDefault(false);
  };
  const startEdit = () => {
    if (editing()) return;
    snapshot = { board: board(), shortcuts: shortcuts(), followsDefault: followsDefault() };
    setEditing(true);
    announce(t().editing);
  };
  const leaveEdit = () => {
    snapshot = undefined;
    setEditing(false);
  };
  const cancel = () => {
    if (snapshot) {
      const previous = snapshot;
      setBoard(previous.board);
      setShortcuts(previous.shortcuts);
      setFollowsDefault(previous.followsDefault);
      loadMissing();
    }
    leaveEdit();
    announce(t().discarded);
  };
  const save = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      if (!editing()) return;
      const previous = snapshot;
      const unchanged =
        previous &&
        previous.followsDefault === followsDefault() &&
        JSON.stringify([previous.board, previous.shortcuts]) === JSON.stringify([board(), shortcuts()]);
      if (!unchanged) {
        const response = await apiClient.settings.$put(
          { json: { shortcuts: shortcuts(), board: followsDefault() ? null : restoreKeptDashboardEntries(board(), kept()) } },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(t().saveFailed);
        // The default board keeps no widgets of its own, so a later board starts without them too.
        if (followsDefault()) setKept([]);
      }
      leaveEdit();
      announce(t().saved);
    },
  });
  const done = () => save.mutate();
  const resetToDefault = async () => {
    if (!editable()) return;
    const next = defaultDashboardBoard(props.catalog);
    const leaving = board().filter((entry) => !next.some((other) => other.id === entry.id && sameSubject(other, entry)));
    if (!(await mayDropForms(leaving.map((entry) => entry.id))) || !editable()) return;
    setBoard(next);
    setFollowsDefault(true);
    loadMissing();
    announce(t().wasReset);
  };
  const reorder = (order: string[]) => {
    if (!editable()) return;
    const byId = new Map(board().map((entry) => [entry.id, entry]));
    change(order.flatMap((id) => byId.get(id) ?? []));
  };
  const remove = (id: string) => {
    if (!editable()) return;
    const name = titleOf(id);
    change(board().filter((entry) => entry.id !== id));
    announce(t().removed({ name }));
  };
  const resize = (id: string, size: DashboardWidgetSize) => {
    if (!editable()) return;
    change(board().map((entry) => (entry.id === id ? { ...entry, size } : entry)));
    loadMissing();
    announce(t().resized({ name: titleOf(id), size: t()[size] }));
  };
  const refuseWhenFull = () => {
    if (!boardIsFull()) return false;
    toast(t().boardFull({ max: DASHBOARD_MAX_ITEMS }));
    return true;
  };
  const openGallery = () => {
    if (saving() || refuseWhenFull()) return;
    setGalleryOpen(true);
  };
  const add = (choice: DashboardGalleryChoice) => {
    if (saving() || refuseWhenFull()) return;
    if (board().some((entry) => entry.key === choice.key) && !hasWidgetSettings(catalogByKey.get(choice.key) ?? {})) return;
    setGalleryOpen(false);
    const id = newDashboardEntryId(choice.key, new Set([...board(), ...kept()].map((entry) => entry.id)));
    const entry = { id, ...choice };
    startEdit();
    change([...board(), entry]);
    load([entry]);
    announce(t().added({ name: titleOf(id), position: board().length, total: board().length }));
  };
  const applySettings = async (next: DashboardEntrySettings) => {
    const id = settingsOf();
    const current = board().find((entry) => entry.id === id);
    // Apply without a change leaves the board as it was, also a default board the person follows.
    if (!id || !editable() || !current || sameEntrySettings(next, current.settings)) return setSettingsOf(undefined);
    // The question stands over the settings, so keeping the entry leaves them as they were chosen.
    if (!sameSubject(current, { ...current, settings: next }) && !(await mayDropForms([id]))) return;
    setSettingsOf(undefined);
    if (!editable()) return;
    change(
      board().map((entry) => {
        if (entry.id !== id) return entry;
        const { settings: _previous, ...rest } = entry;
        return Object.keys(next).length ? { ...rest, settings: next } : rest;
      }),
    );
    loadMissing();
    announce(t().customized({ name: titleOf(id) }));
  };
  const openSettings = () => {
    const id = settingsOf();
    const entry = board().find((entry) => entry.id === id);
    const widget = entry && catalogByKey.get(entry.key);
    return entry && widget && id ? { widget, name: titleOf(id), settings: entry.settings } : undefined;
  };
  const addShortcut = () => {
    if (!editable() && editing()) return;
    // The settings accept no more, so one more would make the whole board unsavable.
    if (shortcuts().length >= DASHBOARD_MAX_SHORTCUTS) {
      toast(t().shortcutsFull({ max: DASHBOARD_MAX_SHORTCUTS }));
      return;
    }
    startEdit();
    setShortcutOpen(true);
  };

  /**
   * What matters today, from the widgets that answered, in board order: "4 Termine heute, im Spätdienst fehlt eine
   * Person". The server render has the answers it read, so its line is the first client render's.
   */
  const headlines = () =>
    board()
      .flatMap((entry) => {
        const state = tiles()[entry.id];
        return state?.status === "ok" && state.widget.headline ? [state.widget.headline] : [];
      })
      .join(", ");

  // ── View ──────────────────────────────────────────────────────────────
  /**
   * One object per tile while it is on the board, whose changing parts follow the board and the tile's answer. The
   * board draws a tile's content once per object, so a widget's content, such as a form someone is filling in, is not
   * drawn anew when another tile answers or this one changes its size.
   */
  const tileViews = new Map<string, ReturnType<typeof tileView>>();
  const tileView = (id: string, widget: DashboardCatalogWidget, firstSize: BoardSize) => {
    const answer = () => {
      const state = tiles()[id];
      return state?.status === "ok" ? state.widget : undefined;
    };
    return {
      id,
      get size(): BoardSize {
        return board().find((entry) => entry.id === id)?.size ?? firstSize;
      },
      get title() {
        // a Query's answer may name the tile itself; a handler's title never did
        const current = answer();
        return current?.view && current.title !== widget.title ? current.title : titleOf(id);
      },
      source: widget.appName,
      get icon() {
        return iconName(answer()?.icon ?? widget.appIcon) ?? "layout-dashboard";
      },
      color: widget.appAccent,
      get href() {
        return answer()?.href ?? widget.appHref;
      },
      sizes: widget.sizes,
      onSettings: hasWidgetSettings(widget) ? () => setSettingsOf(id) : undefined,
      widget,
    };
  };
  const tilesOf = () => {
    const shown = board().flatMap((entry) => {
      const widget = catalogByKey.get(entry.key);
      if (!widget) return [];
      const known = tileViews.get(entry.id);
      if (known?.widget === widget) return [known];
      const view = tileView(entry.id, widget, entry.size);
      tileViews.set(entry.id, view);
      return [view];
    });
    for (const id of tileViews.keys()) if (!shown.some((view) => view.id === id)) tileViews.delete(id);
    return shown;
  };

  return (
    // no card around the start page: its widgets are the cards, on the page's background (maintainer, 29.11.)
    <Workspace plain primary={editing() ? { label: t().done, icon: "check", onClick: () => void done() } : undefined}>
      <Pane
        label={t().title}
        head={
          <Bar
            start={<Text type="lead">{props.greeting}</Text>}
            end={
              // reading, the head holds the greeting alone; "Dashboard anpassen" stands quietly in the foot line
              <Show when={editing()}>
                <Button
                  variant="ghost"
                  icon="arrow-back-up"
                  label={t().resetToDefaultLabel}
                  disabled={saving()}
                  onClick={() => void resetToDefault()}
                >
                  {t().resetToDefault}
                </Button>
                <Button variant="ghost" disabled={saving()} onClick={cancel}>
                  {t().cancel}
                </Button>
                <Button icon="plus" label={t().addWidget} disabled={saving()} onClick={openGallery}>
                  {t().addWidgetShort}
                </Button>
                <Button variant="primary" icon="check" mutation={save} failed={t().saveFailed} floats action={() => void done()}>
                  {t().done}
                </Button>
              </Show>
            }
          />
        }
      >
        <Band label={t().dashboardShortcuts}>
          {/* the date and what matters today; it stays while the board is arranged (how arranging works is announced and the
              tools say it), so nothing below moves */}
          <Text type="meta">{[props.today, headlines()].filter(Boolean).join(" · ")}</Text>
          <Canvas label={t().dashboardShortcuts}>
            <ShortcutLine
              label={t().dashboardShortcuts}
              places={resolveShortcuts(shortcuts(), props.apps)}
              editing={editing()}
              remove={(place) => (
                <Button
                  danger
                  variant="ghost"
                  icon="x"
                  label={t().removeNamed({ name: place.title })}
                  disabled={saving()}
                  onClick={() => editable() && setShortcuts(shortcuts().filter((shortcut) => shortcut.id !== place.id))}
                />
              )}
              add={
                <Button variant="text" icon="plus" disabled={saving()} onClick={addShortcut}>
                  {t().addShortcutShort}
                </Button>
              }
            />
          </Canvas>
        </Band>
        <Board
          label={t().widgetsLabel}
          tiles={tilesOf()}
          onArrange={startEdit}
          arrange={editing() ? { onOrder: reorder, onSize: resize, onRemove: remove, disabled: saving() } : undefined}
          empty={{
            illustration: <Illustration name="welcome" />,
            text: t().emptyBoardText,
            inlineAction: { label: t().emptyBoardAct, onClick: openGallery },
          }}
          foot={
            // "Impressum · Datenschutz · Dashboard anpassen": the dots only part the items, so assistive technology skips them
            <Inline>
              <For each={props.legalLinks}>
                {(link) => (
                  <>
                    <span data-link-alone="">
                      <Text type="meta" href={link.href}>
                        {link.label}
                      </Text>
                    </span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
              </For>
              {/* the way into arranging, as quiet as the legal links beside it (maintainer, 29.11.); arranging, it ends it */}
              <Button variant="text" mutation={save} failed={t().saveFailed} action={() => editing() && done()} onClick={startEdit}>
                {editing() ? t().done : t().arrangeDashboard}
              </Button>
            </Inline>
          }
        >
          {(tile) => {
            // the ported drawings stand in a Canvas here, in the Board, where the screen places them
            const drawings: WidgetDrawings = {
              agenda: (items, title) => (
                <Canvas label={title}>
                  <AgendaRows items={items} people={(item) => (item.people?.length ? <Avatar.Stack people={item.people} /> : undefined)} />
                </Canvas>
              ),
              figure: (block, title) => (
                <Canvas label={title}>
                  <FigureTile block={block} />
                </Canvas>
              ),
              shifts: (items, title, accent) => (
                <Canvas label={title}>
                  <ShiftRows items={items} accent={accent} said={(filled, total) => t().unitsFilled({ filled, total })} />
                </Canvas>
              ),
            };
            return (
              <WidgetBody
                drawings={drawings}
                timeZone={props.timeZone}
                widget={tile.widget}
                size={tile.size}
                state={tiles()[tile.id] ?? { status: "loading" }}
                onRetry={() => retry(tile.id)}
                form={formHost(tile.id)}
              />
            );
          }}
        </Board>
      </Pane>
      <DashboardGallery
        open={galleryOpen()}
        onOpenChange={setGalleryOpen}
        catalog={props.catalog}
        onBoard={new Set(board().map((entry) => entry.key))}
        onAdd={add}
      />
      <WidgetSettingsDialog open={openSettings()} onClose={() => setSettingsOf(undefined)} onApply={(next) => void applySettings(next)} />
      <ShortcutDialog
        open={shortcutOpen()}
        apps={props.apps}
        onOpenChange={setShortcutOpen}
        onAdd={(shortcut) => {
          setShortcutOpen(false);
          if (editable() && shortcuts().length < DASHBOARD_MAX_SHORTCUTS) setShortcuts([...shortcuts(), shortcut]);
        }}
      />
    </Workspace>
  );
}
