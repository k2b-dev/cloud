import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarEventTimeChange } from "@k2b/ui";
import { Button, DateInput, Dialog, Field, Input, TimeInput } from "@k2b/ui/v2";
import { createSignal, createUniqueId } from "solid-js";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { instantFromLocalDateTime } from "../shared/item-form/date";

type Props = {
  item: SpaceItem;
  date: Date;
  items: CalendarItem[];
  dateConfig?: DateContext;
  save: (slot: CalendarEventTimeChange) => Promise<boolean>;
  close: () => void;
};

/** Prefer an hour from 09:00 on the selected day. A fully booked day still allows an explicit choice. */
function suggestedTime(day: string, items: CalendarItem[], context?: DateContext) {
  const initial = Date.parse(instantFromLocalDateTime(day, "09:00", context));
  let start = initial;
  const busy = items
    .flatMap((item) =>
      item.startsAt && item.endsAt && !item.allDay ? [{ start: Date.parse(item.startsAt), end: Date.parse(item.endsAt) }] : [],
    )
    .sort((a, b) => a.start - b.start);
  for (const slot of busy) {
    if (slot.start >= start + 3600000) break;
    start = Math.max(start, slot.end);
  }
  return dates.formatTime(new Date(dates.formatDateKey(new Date(start + 3599999), context) === day ? start : initial), context);
}

export default function ScheduleTask(props: Props) {
  const t = useSpaceMessages();
  const [day, setDay] = createSignal(dates.formatDateKey(props.date, props.dateConfig));
  const [time, setTime] = createSignal(suggestedTime(day(), props.items, props.dateConfig));
  const [duration, setDuration] = createSignal("60");
  const [busy, setBusy] = createSignal(false);
  // The button stands in the dialog's foot, outside the form; as its submit button, Enter in a field plans too.
  const formId = createUniqueId();
  let form!: HTMLFormElement;
  const plan = async () => {
    if (busy() || !form.reportValidity() || !day() || !time()) return;
    const start = new Date(instantFromLocalDateTime(day(), time(), props.dateConfig));
    const end = new Date(start.getTime() + Number(duration()) * 60000);
    if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999) {
      const field = form.querySelector<HTMLInputElement>('input[type="number"]');
      field?.setCustomValidity(t.invalidDuration);
      field?.reportValidity();
      return;
    }
    // The form is inert while it saves and lets the focus go; after a refusal it returns to where the person was.
    const focused = document.activeElement;
    setBusy(true);
    let planned = false;
    try {
      planned = await props.save({ start, end });
    } finally {
      setBusy(false);
    }
    if (planned) props.close();
    else if (focused instanceof HTMLElement && form.contains(focused)) queueMicrotask(() => focused.focus());
  };
  return (
    <Dialog
      open
      title={t.scheduleTask({ title: props.item.title })}
      onOpenChange={(open) => {
        if (!open && !busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={busy()} onClick={props.close}>
            {t.cancel}
          </Button>
          <Button variant="primary" type="submit" form={formId} busy={busy()}>
            {t.scheduleAction}
          </Button>
        </>
      }
    >
      <form
        ref={form}
        id={formId}
        inert={busy()}
        onInput={() => form.querySelector<HTMLInputElement>('input[type="number"]')?.setCustomValidity("")}
        onSubmit={(event) => {
          event.preventDefault();
          void plan();
        }}
      >
        <Field label={t.date} name="day" required>
          <DateInput value={day()} onInput={setDay} timeZone={props.dateConfig?.timeZone} />
        </Field>
        <Field.Row>
          <Field label={t.start} name="start" required>
            <TimeInput value={time()} onInput={setTime} disabled={busy()} />
          </Field>
          <Field label={`${t.duration} (min)`} name="duration" required>
            <Input type="number" min={1} value={duration()} onInput={setDuration} disabled={busy()} />
          </Field>
        </Field.Row>
      </form>
    </Dialog>
  );
}
