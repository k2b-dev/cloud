import type { PersonRecord } from "@k2b/cloud/contracts";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Check,
  Choice,
  createTypedFields,
  DateInput,
  Dialog,
  Field,
  Input,
  type LookupLoad,
  Notice,
  Select,
  Text,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { PeopleMessages } from "./messages";

const BASE = "/api/admin/core/people";

export type Answer<T = unknown> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** One deed on a Core account; a refusal carries the service's words. */
export const personDeed = async <T = unknown>(
  method: string,
  path: string,
  body?: object,
  fallback = "Request failed",
): Promise<Answer<T>> => {
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await response.json().catch(() => null)) as (T & { message?: string }) | null;
    if (response.ok) return { ok: true, data: data as T };
    return { ok: false, status: response.status, message: data?.message ?? fallback };
  } catch {
    return { ok: false, status: 0, message: fallback };
  }
};

const Failure = (props: { text: string | null }) => (
  <Show when={props.text}>
    {(text) => (
      <Notice tone="bad" icon="alert-circle">
        {text()}
      </Notice>
    )}
  </Show>
);

/** The calendar day a stored last day names (`YYYY-MM-DD`), read in UTC as it is stored. */
const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

/**
 * A new person or guest: names, address, groups from the start and a last day, in one deed; the welcome mail with its
 * sign-in link goes out when asked. A guest's last day is where Cloud deletes the account.
 */
export function NewPersonDialog(props: {
  t: PeopleMessages;
  kind: "person" | "guest";
  loadGroups: LookupLoad;
  timeZone: string;
  /** `id`: the new account, to open it. */
  close: (id: string | null) => void;
}) {
  const t = () => props.t;
  const [kind, setKind] = createSignal<"person" | "guest">(props.kind);
  const [givenname, setGivenname] = createSignal("");
  const [sn, setSn] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [groups, setGroups] = createSignal<string[]>([]);
  const [lastDay, setLastDay] = createSignal("");
  const typed = createTypedFields();
  const [invite, setInvite] = createSignal(true);
  const [tried, setTried] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // the account once it stands while its welcome mail did not go out: the dialog stays open to send a sign-in link
  const [unwelcomed, setUnwelcomed] = createSignal<string | null>(null);
  const missing = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  const mailMissing = () => tried() && kind() === "guest" && !email().trim();
  const submit = async () => {
    const id = unwelcomed();
    if (id) {
      setError(null);
      const sent = await personDeed("POST", `/${id}/login-link`, undefined, t().notDone);
      if (sent.ok) props.close(id);
      else setError(sent.message);
      return;
    }
    setTried(true);
    if (!typed.check() || !givenname().trim() || !sn().trim() || mailMissing()) return;
    setError(null);
    const welcome = invite() && Boolean(email().trim());
    const answer = await personDeed<{ id: string; invited: boolean }>(
      "POST",
      "",
      {
        kind: kind(),
        givenname: givenname().trim(),
        sn: sn().trim(),
        ...(email().trim() ? { email: email().trim() } : {}),
        ...(groups().length ? { groupIds: groups() } : {}),
        ...(lastDay() ? { lastDay: lastDay() } : {}),
        invite: welcome,
      },
      t().notDone,
    );
    if (!answer.ok) return setError(answer.message);
    // no silent end: a welcome mail that did not go out is said, with the way to send a sign-in link instead
    if (welcome && !answer.data.invited) return setUnwelcomed(answer.data.id);
    props.close(answer.data.id);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => submit(), onError: () => setError(t().notDone) });
  const busy = sending.loading;
  return (
    <Dialog
      title={kind() === "guest" ? t().newGuest : t().newPerson}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(unwelcomed());
      }}
      foot={
        <>
          <Button onClick={() => props.close(unwelcomed())} disabled={busy()}>
            {unwelcomed() ? t().openAccount : t().cancel}
          </Button>
          <Button
            variant="primary"
            icon={unwelcomed() ? "mail" : "check"}
            mutation={sending}
            failed={false}
            action={() => void sending.mutate()}
          >
            {unwelcomed() ? t().sendLink : kind() === "guest" ? t().createGuest : t().createPerson}
          </Button>
        </>
      }
    >
      <Show
        when={!unwelcomed()}
        fallback={
          <Notice tone="warn" icon="mail-off" title={t().welcomeNotSent({ name: `${givenname().trim()} ${sn().trim()}` })}>
            {t().welcomeNotSentText({ email: email().trim() })}
          </Notice>
        }
      >
        <Choice
          name="kind"
          label={t().kind}
          value={kind()}
          onChange={(value) => setKind(value === "guest" ? "guest" : "person")}
          options={[
            { value: "person", label: t().personOfHouse },
            { value: "guest", label: t().guestFromOutside },
          ]}
        />
        <Field name="givenname" label={t().givenname} error={missing(givenname())}>
          <Input value={givenname()} onInput={setGivenname} />
        </Field>
        <Field name="sn" label={t().sn} error={missing(sn())}>
          <Input value={sn()} onInput={setSn} />
        </Field>
        <Field
          name="email"
          label={t().email}
          optional={kind() === "guest" ? undefined : t().optional}
          error={mailMissing() ? t().required : undefined}
        >
          <Input type="email" value={email()} onInput={setEmail} />
        </Field>
        <Field name="groups" label={t().groups} optional={t().optional}>
          <Select multiple placeholder={t().findGroup} value={groups()} onChange={setGroups} load={props.loadGroups} />
        </Field>
        <typed.Fields>
          <Field name="lastDay" label={t().ends} optional={t().optional} hint={kind() === "guest" ? t().guestEndHint : t().endHint}>
            <DateInput value={lastDay()} onInput={setLastDay} timeZone={props.timeZone} placeholder={t().noEnd} />
          </Field>
        </typed.Fields>
        <Check label={t().sendInvite} checked={invite() && Boolean(email().trim())} disabled={!email().trim()} onChange={setInvite} />
      </Show>
      <Failure text={error()} />
    </Dialog>
  );
}

/** A Core account's names, address, kind and last day; FreeIPA keeps its own. */
export function EditPersonDialog(props: { t: PeopleMessages; record: PersonRecord; timeZone: string; close: (saved: boolean) => void }) {
  const t = () => props.t;
  const [kind, setKind] = createSignal<"person" | "guest">(props.record.kind === "guest" ? "guest" : "person");
  const [givenname, setGivenname] = createSignal(props.record.givenname ?? "");
  const [sn, setSn] = createSignal(props.record.sn ?? "");
  const [displayName, setDisplayName] = createSignal(props.record.name);
  const [email, setEmail] = createSignal(props.record.mail ?? "");
  const [lastDay, setLastDay] = createSignal(dayOf(props.record.expires));
  const typed = createTypedFields();
  const [tried, setTried] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const missing = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  const save = async () => {
    setTried(true);
    if (!typed.check() || !givenname().trim() || !sn().trim()) return;
    setError(null);
    const address = email().trim();
    const edited = await personDeed(
      "PATCH",
      `/${props.record.id}`,
      {
        givenname: givenname().trim(),
        sn: sn().trim(),
        displayName: displayName().trim() || undefined,
        // an emptied field removes the address; the service decides whether the account may lack one
        ...(address ? { email: address } : props.record.mail ? { email: null } : {}),
        ...(kind() !== (props.record.kind === "guest" ? "guest" : "person") ? { kind: kind() } : {}),
      },
      t().notDone,
    );
    const ended =
      edited.ok && lastDay() !== dayOf(props.record.expires)
        ? await personDeed("PUT", `/${props.record.id}/last-day`, { lastDay: lastDay() || null }, t().notDone)
        : edited;
    if (ended.ok) props.close(true);
    else setError(ended.message);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => save(), onError: () => setError(t().notDone) });
  const busy = sending.loading;
  return (
    <Dialog
      title={t().editTitle({ name: props.record.name })}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      foot={
        <>
          <Button onClick={() => props.close(false)} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="check" mutation={sending} failed={false} action={() => void sending.mutate()}>
            {t().save}
          </Button>
        </>
      }
    >
      <Choice
        name="kind"
        label={t().kind}
        value={kind()}
        onChange={(value) => setKind(value === "guest" ? "guest" : "person")}
        options={[
          { value: "person", label: t().personOfHouse },
          { value: "guest", label: t().guestFromOutside },
        ]}
      />
      <Field name="givenname" label={t().givenname} error={missing(givenname())}>
        <Input value={givenname()} onInput={setGivenname} />
      </Field>
      <Field name="sn" label={t().sn} error={missing(sn())}>
        <Input value={sn()} onInput={setSn} />
      </Field>
      <Field name="displayName" label={t().displayName}>
        <Input value={displayName()} onInput={setDisplayName} />
      </Field>
      <Field name="email" label={t().email}>
        <Input type="email" value={email()} onInput={setEmail} />
      </Field>
      <typed.Fields>
        <Field name="lastDay" label={t().ends} optional={t().optional}>
          <DateInput value={lastDay()} onInput={setLastDay} timeZone={props.timeZone} placeholder={t().noEnd} />
        </Field>
      </typed.Fields>
      <Failure text={error()} />
    </Dialog>
  );
}

/** Moves the last day on: by three months, a year, or to a day of one's own. */
export function ExtendDialog(props: {
  t: PeopleMessages;
  record: PersonRecord;
  timeZone: string;
  today: string;
  close: (saved: boolean) => void;
}) {
  const t = () => props.t;
  const locale = useLocale();
  // from the later of today and the current last day
  const from = () => [dayOf(props.record.expires), props.today].sort().at(-1)!;
  const shifted = (months: number) => {
    const date = new Date(`${from()}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + months);
    return date.toISOString().slice(0, 10);
  };
  const [choice, setChoice] = createSignal("3");
  const [day, setDay] = createSignal(shifted(3));
  const typed = createTypedFields();
  const target = () => (choice() === "3" ? shifted(3) : choice() === "12" ? shifted(12) : day());
  const [error, setError] = createSignal<string | null>(null);
  // a calendar day in the page's language; the day is a name already, so no time zone moves it
  const words = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const save = async () => {
    if (!typed.check() || !target()) return;
    const answer = await personDeed("PUT", `/${props.record.id}/last-day`, { lastDay: target() }, t().notDone);
    if (answer.ok) props.close(true);
    else setError(answer.message);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => save(), onError: () => setError(t().notDone) });
  const busy = sending.loading;
  return (
    <Dialog
      title={t().extendTitle}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      foot={
        <>
          <Button onClick={() => props.close(false)} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="check" mutation={sending} failed={false} action={() => void sending.mutate()}>
            {target() ? t().extendUntil({ day: words(target()) }) : t().extend}
          </Button>
        </>
      }
    >
      <Show when={props.record.expires}>{(ends) => <Text>{t().endsOnDay({ day: words(dayOf(ends())) })}</Text>}</Show>
      <Choice
        name="extend"
        label={t().extendBy}
        value={choice()}
        onChange={setChoice}
        options={[
          { value: "3", label: t().threeMonths },
          { value: "12", label: t().oneYear },
          { value: "other", label: t().otherDay },
        ]}
      />
      <Show when={choice() === "other"}>
        <typed.Fields>
          <Field name="day" label={t().newLastDay}>
            <DateInput value={day()} onInput={setDay} timeZone={props.timeZone} />
          </Field>
        </typed.Fields>
      </Show>
      <Failure text={error()} />
    </Dialog>
  );
}

/** A one-time sign-in link to hand over; shown once, and no mail goes out. */
export function TokenDialog(props: { t: PeopleMessages; name: string; link: string; onCopy: (value: string) => void; close: () => void }) {
  return (
    <Dialog
      title={props.t.tokenTitle({ name: props.name })}
      open
      dismissible={false}
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
      foot={
        <Button variant="primary" onClick={props.close}>
          {props.t.done}
        </Button>
      }
    >
      <Text>{props.t.tokenText}</Text>
      <Field name="link" label={props.t.signInLink}>
        <Input
          value={props.link}
          end={<Button variant="ghost" icon="copy" label={props.t.copyLink} onClick={() => props.onCopy(props.link)} />}
        />
      </Field>
    </Dialog>
  );
}
