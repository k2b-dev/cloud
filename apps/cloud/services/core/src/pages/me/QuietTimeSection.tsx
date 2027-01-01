import { apiClient } from "@k2b/cloud/clients/core";
import {
  NOTIFICATION_DO_NOT_DISTURB_MAX_DAYS,
  NOTIFICATION_QUIET_PERIOD_LIMIT,
  type NotificationQuietHours,
  type NotificationQuietPeriod,
  type NotificationQuietSettings,
  type UpdateNotificationQuietSettings,
} from "@k2b/cloud/contracts";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { Button, Canvas, DatePicker, Dialog, Field, Icon, Menu, Notice, Pane, Select, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, Index, on, onCleanup, onMount, Show } from "solid-js";
import { sideWidth, useAccountMessages } from "./AccountWorkspace";
import BrowserNotificationsSection from "./BrowserNotificationsSection";
import type { AccountMessages } from "./messages";
import { useNotificationMessages } from "./notification-messages";
import { NotificationRow, NotificationSection } from "./notifications.port";

const HOUR_MS = 60 * 60_000;
/** How long to wait before asking again when a refresh failed or the server still reports a passed change. */
const RETRY_MS = 30_000;
const DEFAULT_PERIOD: NotificationQuietPeriod = { days: [1, 2, 3, 4, 5, 6, 7], start: "22:00", end: "07:00" };
const HALF_HOURS = Array.from({ length: 48 }, (_, index) => `${String(Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);
// 1 January 2024 was a Monday, so day n of that week is ISO weekday n.
const weekdayOptions = (locale: string) =>
  [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    value: String(day),
    label: new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2024, 0, day)),
  }));
const timeOptions = (current: string) => (HALF_HOURS.includes(current) ? HALF_HOURS : [...HALF_HOURS, current].sort());

/** "Paused until 08:00" today, with the date when the end is on another day. */
const formatUntil = (until: string, now: number, context: DateContext): string =>
  dates.isSameDay(new Date(until), new Date(now), context) ? dates.formatTime(until, context) : dates.formatDateTime(until, context);

/**
 * How long until the state changes on its own: a pause ends (also inside quiet hours, where `until` lies later),
 * the quiet time ends, or the next quiet hours start. Null when nothing changes within the next week.
 */
const quietRefreshDelay = (settings: NotificationQuietSettings, now: number): number | null => {
  const { doNotDisturbUntil, state } = settings;
  const changes = [doNotDisturbUntil, state.until, state.nextStart].filter((instant) => instant !== null).map(Date.parse);
  if (changes.length === 0) return null;
  const wait = Math.min(...changes) - now;
  // A change the server still reports but this device's clock has passed means the clocks differ: ask again a
  // little later instead of in a loop. Long waits check in hourly instead of relying on a timer that runs for days.
  return wait > 0 ? Math.min(wait + 1_000, HOUR_MS) : RETRY_MS;
};

const statusLabel = (settings: NotificationQuietSettings, t: AccountMessages, now: number, context: DateContext): string => {
  const { state } = settings;
  if (!state.active) return t.quietOff;
  const until = state.until ? formatUntil(state.until, now, context) : null;
  if (state.reason === "doNotDisturb") return until ? t.quietPausedUntil({ time: until }) : t.quietPaused;
  return until ? t.quietHoursUntil({ time: until }) : t.quietHoursNow;
};

/**
 * Notifications › Do not disturb: a pause until a chosen time and recurring quiet hours. The state follows the clock
 * and refreshes itself when it changes on its own; each save replaces the whole snapshot, one at a time.
 */
export default function QuietTimeSection(props: {
  initial: NotificationQuietSettings;
  dateConfig: DateContext;
  shortcut?: boolean;
  onShortcutChange?: (open: boolean) => void;
}) {
  const locale = useLocale();
  const t = useAccountMessages();
  const toast = useToast();
  const labels = useNotificationMessages();
  const context = () => ({ ...props.dateConfig, locale: locale() });
  const [settings, setSettings] = createSignal(props.initial);
  // One write at a time: each response replaces the whole snapshot, so an earlier one must not land last.
  const saving = () => saveMutation.loading();
  const [now, setNow] = createSignal(Date.now());
  const hours = () => settings().quietHours;
  const timeZones = createMemo(() => {
    const zones = Intl.supportedValuesOf("timeZone");
    return zones.includes(hours().timeZone) ? zones : [hours().timeZone, ...zones];
  });

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = (delay: number | null) => {
    clearTimeout(refreshTimer);
    if (delay !== null) refreshTimer = setTimeout(() => void refresh(), delay);
  };
  const snapshot = query.create({
    source: () => true,
    initial: { source: true, data: props.initial },
    load: async (_, { abortSignal }) => {
      const response = await apiClient.me.notifications.quiet.$get(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().quietHoursLoadFailed);
      return response.json();
    },
  });
  const refresh = snapshot.refresh;
  createEffect(on(snapshot.data, (next) => next && setSettings(next)));
  createEffect(() => {
    if (snapshot.error()) scheduleRefresh(RETRY_MS);
  });

  onMount(() => {
    // Presets are relative to now, and the status follows the clock: refresh both while the page stays open.
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    onCleanup(() => clearInterval(tick));
  });
  // Reload the state when it changes on its own.
  createEffect(() => scheduleRefresh(quietRefreshDelay(settings(), Date.now())));
  onCleanup(() => clearTimeout(refreshTimer));

  const presets = () => {
    const at = now();
    const timeZone = props.dateConfig.timeZone ?? "UTC";
    const [today = ""] = dates.instantToZonedInput(new Date(at), timeZone).split("T");
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const morning = dates.zonedDateTimeToInstant(`${tomorrow.toISOString().slice(0, 10)}T08:00`, timeZone, {
      disambiguation: "compatible",
    });
    const minute = (instant: number) => new Date(Math.ceil(instant / 60_000) * 60_000).toISOString();
    return [
      { label: labels().halfHour, value: minute(at + HOUR_MS / 2) },
      { label: t().pauseOneHour, value: minute(at + HOUR_MS) },
      { label: t().pauseTomorrowMorning, value: morning },
      { label: t().pauseOneWeek, value: minute(at + 7 * 24 * HOUR_MS) },
    ];
  };

  const saveMutation = mutation.create({
    onBefore: ({ kind }: { kind: "pause" | "hours"; update: UpdateNotificationQuietSettings }) => ({ kind }),
    mutation: async ({ kind, update }: { kind: "pause" | "hours"; update: UpdateNotificationQuietSettings }, { abortSignal }) => {
      snapshot.abort();
      const response = await apiClient.me.notifications.quiet.$patch({ json: update }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(kind === "pause" ? t().pauseSaveFailed : t().quietHoursSaveFailed);
      setSettings(await response.json());
      void snapshot.refresh();
    },
    onError: (_error, context) => toast(context?.kind === "pause" ? t().pauseSaveFailed : t().quietHoursSaveFailed, { status: "bad" }),
  });
  const save = async (kind: "pause" | "hours", update: UpdateNotificationQuietSettings) =>
    (await saveMutation.mutate({ kind, update })) === "success";

  /** Why a pause cannot end at this instant, or null when it can. */
  const pauseProblem = (until: string): string | null => {
    if (Date.parse(until) <= Date.now()) return t().pauseInPast;
    if (Date.parse(until) > Date.now() + NOTIFICATION_DO_NOT_DISTURB_MAX_DAYS * 24 * HOUR_MS) return t().pauseTooFar;
    return null;
  };
  const pause = async (until: string | null): Promise<boolean> => {
    const problem = until ? pauseProblem(until) : null;
    if (problem) {
      toast(problem, { status: "bad" });
      return false;
    }
    const saved = await save("pause", { doNotDisturbUntil: until });
    if (saved) toast(until ? t().pauseSaved : t().pauseResumed, { status: "ok" });
    return saved;
  };

  // ── A pause until a chosen day and time, in the zone of the person ──
  const zone = () => props.dateConfig.timeZone ?? "UTC";
  const [customOpen, setCustomOpen] = createSignal(false);
  const [customError, setCustomError] = createSignal<string | undefined>();
  const dayIn = (instant: number) => dates.instantToZonedInput(new Date(instant), zone()).slice(0, 10);
  const customValue = () => {
    const until = pausedUntil();
    return until ? dates.instantToZonedInput(new Date(until), zone()).slice(0, 16) : undefined;
  };
  const openCustom = () => {
    setCustomError(undefined);
    setCustomOpen(true);
  };
  const pickCustom = async (wallTime: string) => {
    const until = dates.zonedDateTimeToInstant(wallTime, zone(), { disambiguation: "compatible" });
    const problem = pauseProblem(until);
    if (problem) return setCustomError(problem);
    if (await pause(until)) setCustomOpen(false);
  };

  /** Saves the quiet hours as a whole; the shown hours are always the saved ones. */
  const saveHours = async (next: NotificationQuietHours): Promise<boolean> => {
    const saved = await save("hours", { quietHours: next });
    if (saved) toast(t().quietHoursSaved, { status: "ok" });
    return saved;
  };

  // ── One quiet period in a dialog: a new one (index null) or a saved one ──
  const [editing, setEditing] = createSignal<{ index: number | null; period: NotificationQuietPeriod } | null>(null);
  const change = (update: Partial<NotificationQuietPeriod>) =>
    setEditing((current) => (current ? { ...current, period: { ...current.period, ...update } } : current));
  const savePeriod = async () => {
    const current = editing();
    if (!current || current.period.days.length === 0) return;
    const periods = hours().periods;
    const next =
      current.index === null
        ? [...periods, current.period]
        : periods.map((period, position) => (position === current.index ? current.period : period));
    if (await saveHours({ ...hours(), periods: next })) setEditing(null);
  };

  const days = (period: NotificationQuietPeriod) => {
    const names = weekdayOptions(locale());
    return period.days.length === 7 ? t().quietEveryDay : period.days.map((day) => names[day - 1]?.label ?? String(day)).join(", ");
  };
  const toggleDay = (day: number) => {
    const period = editing()?.period;
    if (!period) return;
    change({
      days: (period.days.includes(day) ? period.days.filter((value) => value !== day) : [...period.days, day]).sort(
        (left, right) => left - right,
      ),
    });
  };
  const pausedUntil = () => settings().doNotDisturbUntil;

  const PauseMenu = () => (
    <Menu
      disabled={saving()}
      items={[
        ...presets().map((preset) => ({ label: preset.label, icon: "player-pause", onClick: () => void pause(preset.value) })),
        { label: t().customDate, icon: "calendar", onClick: openCustom },
        ...(pausedUntil() ? ["separator" as const, { label: t().pauseResume, icon: "player-play", onClick: () => void pause(null) }] : []),
      ]}
    >
      {pausedUntil() ? t().pauseChange : t().pauseNotPaused}
    </Menu>
  );
  // the dialog on the phone shows the hours a second time; only the page carries the anchor
  const Periods = (props: { id?: string }) => (
    <NotificationSection id={props.id} icon="moon" title={t().quietHours}>
      <Index each={hours().periods} fallback={<div class="side-content">{labels().quietHint}</div>}>
        {(period, index) => (
          <>
            <NotificationRow
              icon="moon"
              title={days(period())}
              description={t().quietPeriodTitle({ from: period().start, to: period().end })}
            >
              <Button
                variant="ghost"
                icon="pencil"
                label={t().quietEditPeriod}
                disabled={saving()}
                onClick={() => setEditing({ index, period: period() })}
              />
            </NotificationRow>
            <div class="side-action">
              <Button
                danger
                variant="text"
                icon="trash"
                disabled={saving()}
                onClick={() => void saveHours({ ...hours(), periods: hours().periods.filter((_, position) => position !== index) })}
              >
                {t().quietRemovePeriod}
              </Button>
            </div>
          </>
        )}
      </Index>
      <Show when={hours().periods.length < NOTIFICATION_QUIET_PERIOD_LIMIT}>
        <div class="side-action">
          <Button variant="text" icon="plus" disabled={saving()} onClick={() => setEditing({ index: null, period: DEFAULT_PERIOD })}>
            {hours().periods.length ? t().quietAddPeriod : labels().setup}
          </Button>
        </div>
      </Show>
    </NotificationSection>
  );
  const pauseDescription = () => (settings().state.active ? statusLabel(settings(), t(), now(), context()) : labels().pauseHint);
  return (
    <>
      <Pane side label={labels().pauseAndHours} width={sideWidth}>
        <Canvas label={labels().pauseAndHours}>
          <div class="me-notifications" data-port="">
            <NotificationSection id="browser" title={t().thisBrowser}>
              <BrowserNotificationsSection />
              <NotificationRow title={t().quietTitle} description={pauseDescription()}>
                <PauseMenu />
              </NotificationRow>
            </NotificationSection>
            <Show when={snapshot.error()}>
              <Notice tone="bad" actions={[{ label: labels().retry, icon: "refresh", onClick: () => void refresh() }]}>
                {t().quietHoursLoadFailed}
              </Notice>
            </Show>
            <Periods id="quiet-hours" />

            <NotificationSection id="time-zone" icon="world" title={t().quietTimeZone}>
              <div class="side-content">
                <Select
                  label={t().quietTimeZone}
                  disabled={saving()}
                  options={timeZones()}
                  value={hours().timeZone}
                  onChange={(timeZone) => timeZone && timeZone !== hours().timeZone && void saveHours({ ...hours(), timeZone })}
                />
              </div>
            </NotificationSection>
            <NotificationSection icon="bell" title={labels().required}>
              <div class="side-content">
                <Icon name="lock" /> {labels().lockHint}
              </div>
            </NotificationSection>
          </div>
        </Canvas>
      </Pane>
      <Show when={props.shortcut}>
        <Dialog
          title={labels().pauseAndHours}
          open
          onOpenChange={(open) => props.onShortcutChange?.(open)}
          foot={<Button onClick={() => props.onShortcutChange?.(false)}>{t().close}</Button>}
        >
          <Canvas label={t().quietTitle}>
            <div class="me-notifications" data-port="">
              <NotificationRow title={t().quietTitle} description={pauseDescription()}>
                <PauseMenu />
              </NotificationRow>
              <Periods />
            </div>
          </Canvas>
        </Dialog>
      </Show>
      <Dialog
        title={t().pauseCustomTitle}
        open={customOpen()}
        onOpenChange={(open) => !saving() && setCustomOpen(open)}
        foot={
          <Button disabled={saving()} onClick={() => setCustomOpen(false)}>
            {t().cancel}
          </Button>
        }
      >
        <Text muted>{t().pauseCustomHint}</Text>
        <DatePicker
          time
          value={customValue()}
          defaultTime="08:00"
          min={dayIn(now())}
          max={dayIn(now() + NOTIFICATION_DO_NOT_DISTURB_MAX_DAYS * 24 * HOUR_MS)}
          timeZone={zone()}
          label={t().pauseUntil}
          error={customError()}
          onPick={(value) => void pickCustom(value)}
          autoFocus
        />
      </Dialog>
      <Dialog
        title={editing()?.index === null ? t().quietAddPeriod : t().quietEditPeriod}
        open={editing() !== null}
        onOpenChange={(open) => !open && !saving() && setEditing(null)}
        foot={
          <>
            <Button disabled={saving()} onClick={() => setEditing(null)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              mutation={saveMutation}
              failed={false}
              disabled={(editing()?.period.days.length ?? 0) === 0}
              action={() => void savePeriod()}
            >
              {t().save}
            </Button>
          </>
        }
      >
        <Show when={editing()}>
          {(current) => (
            <>
              <Field.Row>
                <Field
                  name="quietDays"
                  label={t().quietDays}
                  error={current().period.days.length === 0 ? t().quietDaysRequired : undefined}
                >
                  <Menu
                    label={t().quietDays}
                    items={weekdayOptions(locale()).map((option) => ({
                      label: option.label,
                      checked: current().period.days.includes(Number(option.value)),
                      onClick: () => toggleDay(Number(option.value)),
                    }))}
                  >
                    {current().period.days.length > 0 ? days(current().period) : t().quietDaysRequired}
                  </Menu>
                </Field>
                <Field name="quietFrom" label={t().quietFrom}>
                  <Select
                    options={timeOptions(current().period.start)}
                    value={current().period.start}
                    onChange={(start) => start && change({ start })}
                  />
                </Field>
                <Field name="quietTo" label={t().quietTo}>
                  <Select
                    options={timeOptions(current().period.end)}
                    value={current().period.end}
                    onChange={(end) => end && change({ end })}
                  />
                </Field>
              </Field.Row>
              <Text muted>{t().quietHoursDescription}</Text>
              <Notice tone="note" icon="moon">
                {labels().quietZone({ zone: hours().timeZone })}
              </Notice>
            </>
          )}
        </Show>
      </Dialog>
    </>
  );
}
