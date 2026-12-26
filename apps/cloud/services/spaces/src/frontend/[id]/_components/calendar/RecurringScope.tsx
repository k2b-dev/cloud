import { Button, Dialog, TileButton } from "@k2b/ui/v2";
import { For } from "solid-js";
import { openDialog } from "../../../lib/open-dialog";
import { useSpaceMessages } from "../../messages";

/** What a change to one event of a series is meant for. */
export type RecurringScope = "occurrence" | "future" | "series";

const ScopeDialog = (props: { choose: (scope: RecurringScope | null) => void }) => {
  const t = useSpaceMessages();
  const scopes = [
    { scope: "occurrence", label: t.thisOccurrence, description: t.thisOccurrenceHelp, icon: "calendar-event" },
    { scope: "future", label: t.thisAndFuture, description: t.thisAndFutureHelp, icon: "arrow-forward-up" },
    { scope: "series", label: t.entireSeries, description: t.entireSeriesHelp, icon: "repeat" },
  ] as const;
  return (
    <Dialog
      open
      title={t.editRecurringEvent}
      meta={t.recurrenceChangeHelp}
      onOpenChange={(open) => !open && props.choose(null)}
      foot={<Button onClick={() => props.choose(null)}>{t.cancel}</Button>}
    >
      <For each={scopes}>
        {(entry) => (
          <TileButton icon={entry.icon} label={entry.label} description={entry.description} onClick={() => props.choose(entry.scope)} />
        )}
      </For>
    </Dialog>
  );
};

/** Asks what a change to one event of a series is meant for; `null` when the person thought better of it. */
export const askRecurringScope = (locale: string): Promise<RecurringScope | null> =>
  openDialog<RecurringScope | null>(locale, (close) => <ScopeDialog choose={close} />);
