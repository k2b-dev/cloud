import { type DateContext, dates } from "@k2b/stdlib";
import { Button, Dialog, TileButton } from "@k2b/ui/v2";
import { For } from "solid-js";
import { openDialog } from "../../../lib/open-dialog";
import { useSpaceMessages } from "../../messages";

/** What a change to one event of a series is meant for. */
export type RecurringScope = "occurrence" | "future" | "series";
/** The event of a series that someone wants to delete. */
export type RemovedEvent = { title: string; startsAt: string; dateConfig?: DateContext };

const ScopeDialog = (props: { removes?: RemovedEvent; choose: (scope: RecurringScope | null) => void }) => {
  const t = useSpaceMessages();
  const words = () => {
    const { removes } = props;
    if (!removes)
      return {
        title: t.editRecurringEvent,
        meta: t.recurrenceChangeHelp,
        help: { occurrence: t.thisOccurrenceHelp, future: t.thisAndFutureHelp, series: t.entireSeriesHelp },
      };
    const day = dates.formatDate(removes.startsAt, removes.dateConfig);
    return {
      title: t.deleteRecurringEvent,
      meta: t.deleteRecurringEventHelp({ title: removes.title }),
      help: { occurrence: t.deleteThisHelp({ day }), future: t.deleteFollowingHelp({ day }), series: t.deleteSeriesHelp },
    };
  };
  const scopes = [
    { scope: "occurrence", label: t.thisOccurrence, icon: "calendar-event" },
    { scope: "future", label: t.thisAndFuture, icon: "arrow-forward-up" },
    { scope: "series", label: t.entireSeries, icon: "repeat" },
  ] as const;
  return (
    <Dialog
      open
      title={words().title}
      meta={words().meta}
      onOpenChange={(open) => !open && props.choose(null)}
      foot={<Button onClick={() => props.choose(null)}>{t.cancel}</Button>}
    >
      <For each={scopes}>
        {(entry) => (
          <TileButton
            icon={entry.icon}
            label={entry.label}
            description={words().help[entry.scope]}
            onClick={() => props.choose(entry.scope)}
          />
        )}
      </For>
    </Dialog>
  );
};

/** Asks what a change to one event of a series is meant for; `null` when the person thought better of it. */
export const askRecurringScope = (locale: string): Promise<RecurringScope | null> =>
  openDialog<RecurringScope | null>(locale, (close) => <ScopeDialog choose={close} />);

/** The same question before events of a series go away. It says which ones do. */
export const askRemovalScope = (locale: string, removes: RemovedEvent): Promise<RecurringScope | null> =>
  openDialog<RecurringScope | null>(locale, (close) => <ScopeDialog removes={removes} choose={close} />);
