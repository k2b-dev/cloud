import { coreClient } from "@k2b/cloud/clients/core";
import type { AnnouncementEntry } from "@k2b/cloud/contracts";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  announce,
  Bar,
  Button,
  Choice,
  DatePicker,
  Dialog,
  Field,
  Illustration,
  Input,
  Menu,
  type NavProps,
  Pane,
  Picture,
  Select,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { useClearCache } from "../_area/clear-cache";
import { FailedLine } from "../_area/FailedLine";
import { connectionLost, withReason } from "../_area/failure";
import { revealError, revealField } from "../_area/reveal-error";
import StateWord from "../_area/StateWord";
import { adminMessages } from "../messages";

export const ANNOUNCEMENTS_PATH = "/admin/announcements";

/** One entry as the list shows it: the stored entry, its state now, and its times worded by the server. */
export type AnnouncementRow = AnnouncementEntry & { state: "scheduled" | "expired" | "active"; published: string; expires: string };

export type AnnouncementsScreenProps = {
  nav: NavProps;
  rows: AnnouncementRow[];
  /** The open entry from the address: an id, "new", or none. */
  open: string | null;
  /** The reader's time zone: the dates are picked and shown in its wall time. */
  timeZone: string;
};

type Draft = {
  kind: AnnouncementEntry["kind"];
  title: string;
  body: string;
  tone: AnnouncementEntry["tone"];
  publishedAt: string;
  expiresAt: string;
};

const toIso = (value: string): string | undefined => {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? trimmed : date.toISOString();
};

/**
 * A point in time of an entry: a button with the moment in the reader's wall time (or what no moment means), which opens
 * the v2 calendar with its time; "Leeren" takes the moment out. A wall time the clock change skips or repeats is
 * refused in the dialog, never moved.
 */
const MomentField = (props: {
  name: string;
  label: string;
  hint: string;
  error?: string;
  empty: string;
  value: string;
  timeZone: string;
  disabled: boolean;
  onChange: (iso: string) => void;
}) => {
  const locale = useLocale();
  const t = () => adminMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(false);
  const [refused, setRefused] = createSignal(false);
  const instant = () => {
    const time = props.value ? Date.parse(props.value) : Number.NaN;
    return Number.isNaN(time) ? null : new Date(time).toISOString();
  };
  const shown = () => (instant() ? dates.formatDateTime(instant()!, { locale: locale(), timeZone: props.timeZone }) : props.empty);
  const wall = () => {
    const current = instant();
    return current ? dates.instantToZonedInput(current, props.timeZone) : undefined;
  };
  return (
    <Field name={props.name} label={props.label} hint={props.hint} error={props.error}>
      <Button icon="calendar-event" disabled={props.disabled} onClick={() => setOpen(true)}>
        {shown()}
      </Button>
      <Dialog
        title={props.label}
        open={open()}
        onOpenChange={(next) => {
          setOpen(next);
          setRefused(false);
        }}
        foot={<Button onClick={() => setOpen(false)}>{t().cancel}</Button>}
      >
        <DatePicker
          time
          label={props.label}
          value={wall()}
          timeZone={props.timeZone}
          error={refused() ? t().timeUnclear : undefined}
          onPick={(picked) => {
            try {
              props.onChange(dates.zonedDateTimeToInstant(picked, props.timeZone));
              setRefused(false);
              setOpen(false);
            } catch {
              setRefused(true);
            }
          }}
          onClear={() => {
            props.onChange("");
            setOpen(false);
          }}
        />
      </Dialog>
    </Field>
  );
};

/**
 * Which fields the server would refuse, by the rules of `CreateAnnouncementSchema` and the announcement service, so
 * they are marked before anything is sent. Without a start the entry begins now.
 */
const refusedFields = (draft: Draft): Refused => {
  const from = Date.parse(draft.publishedAt || new Date().toISOString());
  const until = Date.parse(draft.expiresAt);
  return {
    title: draft.title.trim().length > 180,
    body: draft.body.trim().length > 20_000,
    publishedAt: Boolean(draft.publishedAt) && Number.isNaN(from),
    expiresAt: Boolean(draft.expiresAt) && (Number.isNaN(until) || until <= from),
  };
};
type Refused = { title?: boolean; body?: boolean; publishedAt?: boolean; expiresAt?: boolean };
/** An answer of the server that refuses a step: its status and its own words. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const refusal = async (response: { status: number; json(): Promise<unknown> }): Promise<Refusal> => {
  const body = await response.json().catch(() => null);
  const said = body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : "";
  return new Refusal(response.status, said);
};
/** The field an answer of the server names first ("expiresAt: …"): what this browser's clock could not know. */
const refusedByServer = (answer: Refusal): Refused | undefined => {
  const field = (["title", "body", "publishedAt", "expiresAt"] as const).find((name) => answer.message.startsWith(`${name}:`));
  return field && { [field]: true };
};

/**
 * Announcements and banners on v2: the list with its key figures, and the open entry beside it as a form that creates,
 * saves or deletes it through the announcements API. What is open lives in the address (`?entry=`).
 */
export default function AnnouncementsScreen(props: AnnouncementsScreenProps) {
  const locale = useLocale();
  const t = () => adminMessages.resolve([locale()]).t;
  const toast = useToast();
  const entry = () => (props.open && props.open !== "new" ? props.rows.find((row) => row.id === props.open) : undefined);
  const creating = () => props.open === "new";
  const blank = (): Draft => ({ kind: "announcement", title: "", body: "", tone: "info", publishedAt: "", expiresAt: "" });
  const fromEntry = (row: AnnouncementEntry): Draft => ({
    kind: row.kind,
    title: row.title,
    body: row.body,
    tone: row.tone,
    publishedAt: row.publishedAt,
    expiresAt: row.expiresAt ?? "",
  });
  const [draft, setDraft] = createSignal<Draft>(entry() ? fromEntry(entry()!) : blank());
  const busy = () => saveMutation.loading() || removeMutation.loading();
  const [error, setError] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal(false);
  /** The fields the last save was refused for; a field leaves it as soon as it changes. */
  const [refused, setRefused] = createSignal<Refused>({});
  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    // the end is refused because of the beginning too
    const dates = "publishedAt" in patch || "expiresAt" in patch ? { publishedAt: false, expiresAt: false } : {};
    setRefused((current) => ({
      ...current,
      ...("title" in patch ? { title: false } : {}),
      ...("body" in patch ? { body: false } : {}),
      ...dates,
    }));
  };
  let failedLine: HTMLDivElement | undefined;
  // the buttons stand fixed on the phone, so what went wrong comes into view wherever the form is scrolled
  const fail = (words: string) => {
    setError(words);
    announce(words, { assertive: true });
    revealError(() => failedLine);
  };

  /** What stands at a field the server refuses. */
  const fieldWords = () => ({
    title: t().titleTooLong,
    body: t().bodyTooLong,
    publishedAt: t().publishDateInvalid,
    expiresAt: t().expiryTooEarly,
  });
  /** Says it at the field, or in the general line with this reason when no field in view does. */
  const refuse = (fields: Refused, general: string, reason?: string) => {
    setRefused(fields);
    const words = fieldWords();
    const said = (["title", "body", "publishedAt", "expiresAt"] as const).filter((name) => fields[name]).map((name) => words[name]);
    revealField(said, () => fail(withReason(general, reason ?? said[0])));
  };

  /** The general sentence with its reason: the lost connection, an entry that is gone, or what the server says. */
  const reasoned = (general: string, failure: unknown) => {
    if (!(failure instanceof Refusal)) return connectionLost(failure) ?? general;
    if (failure.status === 404) return t().announcementGone;
    return withReason(general, failure.status < 500 ? failure.message : undefined);
  };

  const saveMutation = mutation.create({
    onBefore: () => ({ intent: { draft: draft(), entry: entry() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      setTried(true);
      const value = intent.draft;
      setError(null);
      const current = intent.entry;
      const general = current ? t().updateFailed : t().createFailed;
      if (!value.title.trim() || !value.body.trim()) return revealField([t().required], () => fail(general));

      const fields = refusedFields(value);
      setRefused(fields);
      if (Object.values(fields).some(Boolean)) return refuse(fields, general);

      try {
        const payload = {
          kind: value.kind,
          title: value.title.trim(),
          body: value.body.trim(),
          tone: value.tone,
          // without a start the server would keep the one it has; the form says that the entry begins now
          publishedAt: toIso(value.publishedAt) ?? (current ? new Date().toISOString() : undefined),
        };
        const response = current
          ? await coreClient.admin.core.announcements[":id"].$patch(
              {
                param: { id: current.id },
                json: { ...payload, expiresAt: toIso(value.expiresAt) ?? null },
              },
              { init: { signal: abortSignal } },
            )
          : await coreClient.admin.core.announcements.$post(
              { json: { ...payload, expiresAt: toIso(value.expiresAt) } },
              { init: { signal: abortSignal } },
            );
        if (!response.ok) {
          const answer = await refusal(response);
          const fields = refusedByServer(answer);
          if (fields) return refuse(fields, general, answer.message);
          throw answer;
        }
        toast(current ? t().updated : t().created, { status: "ok" });
        return swapPage(ANNOUNCEMENTS_PATH);
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        fail(reasoned(general, failure));
        throw failure;
      }
    },
  });
  const save = async () => saveMutation.mutate();
  const removeMutation = mutation.create({
    onBefore: () => ({ intent: { entry: entry() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const current = intent.entry;
      if (!current) return;
      if (!(await Dialog.confirm({ title: t().deleteConfirm({ title: current.title }), confirm: t().delete, danger: true }))) return;

      setError(null);
      try {
        const response = await coreClient.admin.core.announcements[":id"].$delete(
          { param: { id: current.id } },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw await refusal(response);
        toast(t().deleted, { status: "ok" });
        return swapPage(ANNOUNCEMENTS_PATH);
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        fail(reasoned(t().deleteFailed, failure));
        throw failure;
      }
    },
  });
  const remove = async () => removeMutation.mutate();
  const required = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  const newAction = { label: t().newAnnouncement, icon: "plus", href: `${ANNOUNCEMENTS_PATH}?entry=new` };
  const cache = useClearCache("announcements");

  return (
    <AdminWorkspace
      nav={props.nav}
      // a detail column only while something is open: no empty half (identity rule 5)
      detail={props.open && (creating() || entry()) ? 460 : undefined}
      // on the phone the main action floats over the list only; an open entry is a page of its own without it
      primary={props.open && (creating() || entry()) ? undefined : newAction}
    >
      <Pane.Split>
        <Pane
          label={t().announcements}
          // no head row of actions alone: the deed ends the list's title row; on the phone it floats
          // the cache clears itself on every save, so clearing it by hand is a rare deed behind "…"
          head={
            <Bar
              end={
                <>
                  <Menu items={[{ label: cache.label(), icon: "eraser", disabled: cache.busy(), onClick: cache.clear }]} />
                  <Button variant="primary" icon="plus" label={t().newAnnouncement} href={newAction.href} floats />
                </>
              }
            />
          }
          // the list keeps its ideal width beside an open entry and takes the room while none is open (identity rule 5)
          width={props.open && (creating() || entry()) ? { min: 420, default: 640 } : undefined}
          scrollKey="admin-announcements"
          // the list's title row: how many; each entry's state stands at its row, so no count of states repeats it
          status={<StatusRow lead={t().entriesCount({ count: props.rows.length })} />}
        >
          <Table
            virtual={{ lines: 1 }}
            label={t().announcements}
            rows={props.rows}
            rowKey={(row) => row.id}
            current={props.open ?? undefined}
            open={(row) => ({ href: `${ANNOUNCEMENTS_PATH}?entry=${row.id}` })}
            empty={{
              illustration: <Illustration name="welcome" />,
              text: t().noAnnouncements,
              inlineAction: { label: newAction.label, href: newAction.href },
            }}
            phone={(row) => ({
              lines: [row.title, `${t()[row.state]} · ${row.kind === "banner" ? t().banner : t().announcement} · ${row.published}`],
            })}
            columns={[
              {
                title: t().title,
                // four columns fit beside an open entry; the kind is in the entry's form
                width: { min: 160, default: 172 },
                // one line per row (identity rule 4); the kind has its own column
                cell: (row) => row.title,
              },
              {
                title: t().state,
                width: { min: 110, default: 130 },
                // no state of an announcement is a problem: live in words, scheduled and expired quieter
                cell: (row) => <StateWord muted={row.state !== "active"}>{t()[row.state]}</StateWord>,
              },
              { title: t().published, width: { min: 140, default: 160 }, drop: true, cell: (row) => row.published },
              { title: t().expires, width: { min: 140, default: 168 }, drop: true, cell: (row) => row.expires },
            ]}
          />
        </Pane>
        {props.open && (creating() || entry()) ? (
          <Pane
            detail
            label={creating() ? t().newAnnouncement : t().editAnnouncement}
            back={{ label: t().announcements, href: ANNOUNCEMENTS_PATH }}
            footFixed
            foot={
              <>
                <Show when={entry()}>
                  <Button
                    variant="text"
                    danger
                    icon="trash"
                    disabled={busy()}
                    mutation={removeMutation}
                    failed={false}
                    action={() => void remove()}
                  >
                    {t().delete}
                  </Button>
                </Show>
                <Button href={ANNOUNCEMENTS_PATH} disabled={busy()}>
                  {t().cancel}
                </Button>
                <Button variant="primary" mutation={saveMutation} busy={removeMutation.loading()} failed={false} action={() => void save()}>
                  {creating() ? t().create : t().save}
                </Button>
              </>
            }
            head={
              <Bar
                start={<Text type="body">{creating() ? t().newAnnouncement : (entry()?.title ?? "")}</Text>}
                end={<Button variant="ghost" icon="x" closes label={t().close} href={ANNOUNCEMENTS_PATH} />}
              />
            }
          >
            <Field name="kind" hint={t().announcementReach}>
              <Choice
                cards
                name="kind"
                label={t().type}
                value={draft().kind}
                disabled={busy()}
                options={[
                  {
                    value: "announcement",
                    label: t().announcement,
                    meta: t().announcementEffect,
                    picture: <Picture.Page shows="window" />,
                  },
                  { value: "banner", label: t().banner, meta: t().bannerEffect, picture: <Picture.Page shows="banner" /> },
                ]}
                onChange={(value) => change({ kind: value === "banner" ? "banner" : "announcement" })}
              />
            </Field>
            <Field
              name="title"
              label={t().title}
              hint={t().titleDescription}
              error={refused().title ? fieldWords().title : required(draft().title)}
              required
            >
              <Input value={draft().title} disabled={busy()} onInput={(value) => change({ title: value })} />
            </Field>
            <Field
              name="body"
              label={t().body}
              hint={t().bodyDescription}
              error={refused().body ? fieldWords().body : required(draft().body)}
              required
            >
              <Input multiline rows={4} value={draft().body} disabled={busy()} onInput={(value) => change({ body: value })} />
            </Field>
            <Field name="tone" label={t().tone} hint={t().toneDescription}>
              <Select
                value={draft().tone}
                options={[
                  { value: "info", label: t().info },
                  { value: "success", label: t().success },
                  { value: "warning", label: t().warning },
                  { value: "danger", label: t().danger },
                ]}
                onChange={(value) => {
                  if (value === "info" || value === "success" || value === "warning" || value === "danger") change({ tone: value });
                }}
              />
            </Field>
            <Field.Row>
              <MomentField
                name="publishedAt"
                label={t().publishDate}
                hint={t().publishDateDescription}
                error={refused().publishedAt ? fieldWords().publishedAt : undefined}
                empty={t().publishNow}
                value={draft().publishedAt}
                timeZone={props.timeZone}
                disabled={busy()}
                onChange={(value) => change({ publishedAt: value })}
              />
              <MomentField
                name="expiresAt"
                label={t().expiryDate}
                hint={t().expiryDateDescription}
                error={refused().expiresAt ? fieldWords().expiresAt : undefined}
                empty={t().noEnd}
                value={draft().expiresAt}
                timeZone={props.timeZone}
                disabled={busy()}
                onChange={(value) => change({ expiresAt: value })}
              />
            </Field.Row>
            {/* what went wrong as a whole, in a room of its own from the start, so nothing moves when it comes */}
            <FailedLine
              ref={(element) => {
                failedLine = element;
              }}
              words={error()}
              known={[t().createFailed, t().updateFailed, t().deleteFailed, t().announcementGone]}
            />
          </Pane>
        ) : undefined}
      </Pane.Split>
    </AdminWorkspace>
  );
}
