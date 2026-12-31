import { createEffect, createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js";
import { Button } from "../button";
import { Field, Input } from "../controls";
import { Kbd } from "../kbd";
import { Dialog } from "../overlays";
import { type Calendar, useCalendar } from "./calendar";
import { commandMessages } from "./command-messages";
import { dayOfKey, keyOfDay } from "./days";
import type { Editing } from "./editing";
import { parseGoTo } from "./go-to";
import { stepName } from "./slider";
import { stepBeside } from "./steps";
import type { TimeCalendarCommand } from "./types";

/** The steps with a key of their own; `+` and `-` reach those between them. */
const STEPS = ["day", "week", "month", "year"] as const;

/**
 * The calendar's commands for the page's shortcuts, its palette and its help, and the two dialogs they open. Each does what
 * a click in the calendar does. The keys that only work inside the calendar stay with it (`keys.ts`).
 */
export const createCommands = (calendar: Calendar, editing: Editing, create: (kind: "event" | "task") => void) => {
  const [dialog, setDialog] = createSignal<"go" | "help">();
  let closed: (() => void)[] = [];
  const close = () => {
    setDialog(undefined);
    for (const done of closed.splice(0)) done();
  };
  const zoom = (by: 1 | -1) => {
    // The step beside the one that open zooming comes to rest at.
    calendar.endZoom();
    const next = stepBeside(calendar.step(), calendar.offered(), by);
    if (next) calendar.open(next);
  };
  /** One set of commands per language and offer, so that the page does not register them again at every step. */
  const commands = createMemo((): (TimeCalendarCommand & { inside?: string })[] => {
    const words = calendar.words();
    const t = commandMessages(words.locale);
    const names = words.messages;
    const kinds = calendar.props.onCreate ? (calendar.props.createKinds ?? ["event"]) : [];
    return [
      { id: "calendar.today", label: names.today, description: t.todayHelp, shortcut: "h", icon: "calendar-event", run: calendar.goToNow },
      {
        id: "calendar.next",
        label: t.next,
        description: t.nextHelp,
        shortcut: "j",
        icon: "chevron-right",
        run: () => untrack(calendar.view) !== "list" && calendar.turn(1),
      },
      {
        id: "calendar.previous",
        label: t.previous,
        description: t.previousHelp,
        shortcut: "k",
        icon: "chevron-left",
        run: () => untrack(calendar.view) !== "list" && calendar.turn(-1),
      },
      ...STEPS.flatMap((step, index) =>
        calendar.offered().includes(step)
          ? [
              {
                id: `calendar.step.${step}`,
                label: t.step({ name: stepName(step, names) }),
                description: t.stepHelp,
                shortcut: String(index + 1),
                icon: "layout-columns",
                run: () => calendar.open(step),
              },
            ]
          : [],
      ),
      { id: "calendar.zoom-in", label: t.zoomIn, description: t.zoomInHelp, inside: "+", icon: "zoom-in", run: () => zoom(-1) },
      { id: "calendar.zoom-out", label: t.zoomOut, description: t.zoomOutHelp, inside: "-", icon: "zoom-out", run: () => zoom(1) },
      ...(calendar.draws("list") && (calendar.props.steps?.includes("list") ?? true)
        ? [{ id: "calendar.list", label: names.list, description: t.listHelp, icon: "list", run: () => calendar.open("list") }]
        : []),
      { id: "calendar.goto", label: t.goTo, description: t.goToHelp, shortcut: "g", icon: "calendar-search", run: () => setDialog("go") },
      ...kinds.map((kind, index) => ({
        id: `calendar.new.${kind}`,
        label: kind === "task" ? names.newTask : names.newEvent,
        description: kind === "task" ? t.newTaskHelp : t.newEventHelp,
        shortcut: index === 0 ? "n" : "shift+n",
        icon: kind === "task" ? "circle-plus" : "plus",
        run: () => create(kind),
      })),
    ];
  });
  createEffect(() => {
    // While something is typed in the window for creating, a letter belongs to it.
    const now = editing.open() ? commands().map((command) => ({ ...command, shortcut: undefined })) : commands();
    untrack(() => calendar.props.onCommandsChange?.(now.map(({ inside: _, ...command }) => command)));
  });
  return {
    commands,
    dialog,
    close,
    openShortcuts: () =>
      new Promise<void>((done) => {
        closed = [...closed, done];
        setDialog("help");
      }),
  };
};
export type Commands = ReturnType<typeof createCommands>;

/** "Go to" and the help with the shortcuts, above the whole page. */
export const CommandDialogs = (props: { commands: Commands }) => {
  const calendar = useCalendar();
  const t = () => commandMessages(calendar.words().locale);
  const form = createUniqueId();
  const GoTo = () => {
    const [text, setText] = createSignal("");
    const found = createMemo(() => parseGoTo(text(), keyOfDay(calendar.today())));
    const hint = () => {
      const key = found();
      if (key) return `→ ${calendar.words().date(dayOfKey(key), { weekday: "long" })}`;
      return text().trim() ? t().goToUnknown : t().goToHint;
    };
    return (
      <Dialog
        open
        title={t().goTo}
        onOpenChange={(open) => !open && props.commands.close()}
        foot={
          <>
            <Button onClick={props.commands.close}>{t().close}</Button>
            <Button variant="primary" type="submit" form={form} disabled={!found()}>
              {t().go}
            </Button>
          </>
        }
      >
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            const key = found();
            if (!key) return;
            props.commands.close();
            calendar.goTo(dayOfKey(key), { glide: true });
          }}
        >
          <Field label={t().goTo} name="day" hint={hint()}>
            <Input value={text()} onInput={setText} placeholder={t().goToPlaceholder} autocomplete="off" />
          </Field>
        </form>
      </Dialog>
    );
  };
  const Help = () => (
    <Dialog
      open
      title={t().shortcuts}
      meta={t().shortcutsNote}
      onOpenChange={(open) => !open && props.commands.close()}
      foot={<Button onClick={props.commands.close}>{t().close}</Button>}
    >
      <dl class="k2-tcal-keys">
        <For each={props.commands.commands().filter((command) => command.shortcut ?? command.inside)}>
          {(command) => (
            <div>
              <dt>
                <Kbd keys={command.shortcut ?? command.inside ?? ""} />
              </dt>
              <dd>{command.label}</dd>
            </div>
          )}
        </For>
      </dl>
    </Dialog>
  );
  return (
    <>
      <Show when={props.commands.dialog() === "go"}>
        <GoTo />
      </Show>
      <Show when={props.commands.dialog() === "help"}>
        <Help />
      </Show>
    </>
  );
};
