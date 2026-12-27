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
import { type Refusal, refusalOf } from "./refusals";
import { extendedDay } from "./words";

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

const Failure = (props: { refusal: Refusal }) => (
  <Show when={props.refusal.words}>
    {(words) => (
      <Text tone="bad" icon="alert-circle">
        {words()}
      </Text>
    )}
  </Show>
);

/** The calendar day a stored last day names (`YYYY-MM-DD`), read in UTC as it is stored. */
const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

type Kind = "person" | "guest";
/** After how many days an account of a kind ends when nobody names a last day; 0: it has no end. */
export type DefaultDays = Record<Kind, number>;

/** The last day the server gives an account that is made now without one. */
const defaultDay = (days: number) => (days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) : "");

/** A calendar day in the page's language; the day is a name already, so no time zone moves it. */
const dayWords = (day: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );

/** Whom the account is for, with what becomes of it. */
const KindChoice = (props: { t: PeopleMessages; label: string; value: Kind; onChange: (kind: Kind) => void }) => (
  <Choice
    cards
    name="kind"
    label={props.label}
    value={props.value}
    onChange={(value) => props.onChange(value === "guest" ? "guest" : "person")}
    options={[
      { value: "person", label: props.t.personOfHouse, meta: props.t.personEffect, mark: { icon: "user" } },
      { value: "guest", label: props.t.guestFromOutside, meta: props.t.guestEffect, mark: { icon: "luggage" } },
    ]}
  />
);

/**
 * A new person or guest: names, address, groups from the start and a last day, in one deed; the welcome mail with its
 * sign-in link goes out when asked. The account ends on its last day, and Cloud then deletes it.
 */
export function NewPersonDialog(props: {
  t: PeopleMessages;
  kind: Kind;
  defaultDays: DefaultDays;
  loadGroups: LookupLoad;
  timeZone: string;
  /** `id`: the new account, to open it. */
  close: (id: string | null) => void;
}) {
  const t = () => props.t;
  const locale = useLocale();
  const [kind, setKind] = createSignal<Kind>(props.kind);
  const [givenname, setGivenname] = createSignal("");
  const [sn, setSn] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [groups, setGroups] = createSignal<string[]>([]);
  // null: nobody touched it; the field then shows the day the server gives this kind, and none is sent
  const [lastDay, setLastDay] = createSignal<string | null>(null);
  const given: Record<Kind, string> = { person: defaultDay(props.defaultDays.person), guest: defaultDay(props.defaultDays.guest) };
  const typed = createTypedFields();
  const [invite, setInvite] = createSignal(true);
  const [tried, setTried] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Refusal>({});
  // the account once it stands while its welcome mail did not go out: the dialog stays open to send a sign-in link
  const [unwelcomed, setUnwelcomed] = createSignal<string | null>(null);
  const missing = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  /** A field that changes loses its own refusal, and what stood beside the buttons; the other fields keep theirs. */
  const corrected = (field: keyof Refusal) => setRefusal((now) => ({ ...now, [field]: undefined, words: undefined }));
  const mailMissing = () => tried() && kind() === "guest" && !email().trim();
  const submit = async () => {
    const id = unwelcomed();
    if (id) {
      setRefusal({});
      const sent = await personDeed("POST", `/${id}/login-link`, undefined, t().notDone);
      if (sent.ok) props.close(id);
      else setRefusal({ words: sent.message });
      return;
    }
    setTried(true);
    if (!typed.check() || !givenname().trim() || !sn().trim() || mailMissing()) return;
    setRefusal({});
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
    if (!answer.ok) return setRefusal(refusalOf(answer, t(), kind()));
    // no silent end: a welcome mail that did not go out is said, with the way to send a sign-in link instead
    if (welcome && !answer.data.invited) return setUnwelcomed(answer.data.id);
    props.close(answer.data.id);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => submit(), onError: () => setRefusal({ words: t().notDone }) });
  const busy = sending.loading;
  return (
    <Dialog
      wide
      title={t().newPerson}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(unwelcomed());
      }}
      status={<Failure refusal={refusal()} />}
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
            {unwelcomed() ? t().sendLink : t().create}
          </Button>
        </>
      }
    >
      <Field.Swap
        shown={unwelcomed() ? "unwelcomed" : "entries"}
        versions={{
          entries: (
            <>
              <KindChoice
                t={t()}
                label={t().whoJoins}
                value={kind()}
                onChange={(value) => {
                  setKind(value);
                  setRefusal({});
                }}
              />
              <Field.Row pair>
                <Field name="givenname" label={t().givenname} hint={t().namesHint} error={missing(givenname()) ?? refusal().givenname}>
                  <Input
                    value={givenname()}
                    onInput={(value) => {
                      setGivenname(value);
                      corrected("givenname");
                    }}
                  />
                </Field>
                <Field name="sn" label={t().sn} error={missing(sn()) ?? refusal().sn}>
                  <Input
                    value={sn()}
                    onInput={(value) => {
                      setSn(value);
                      corrected("sn");
                    }}
                  />
                </Field>
              </Field.Row>
              <Field.Row>
                <Field
                  name="email"
                  label={t().email}
                  optional={kind() === "guest" ? undefined : t().optional}
                  hint={t().emailHint}
                  error={mailMissing() ? t().required : refusal().email}
                >
                  <Input
                    type="email"
                    value={email()}
                    onInput={(value) => {
                      setEmail(value);
                      corrected("email");
                    }}
                  />
                </Field>
                <typed.Fields>
                  <Field
                    name="lastDay"
                    label={t().endsOnLabel}
                    optional={given[kind()] ? undefined : t().optional}
                    hint={t().lastDayHint}
                    error={refusal().lastDay}
                  >
                    <DateInput
                      value={lastDay() ?? given[kind()]}
                      onInput={(value) => {
                        setLastDay(value);
                        corrected("lastDay");
                      }}
                      timeZone={props.timeZone}
                      placeholder={given[kind()] ? dayWords(given[kind()], locale()) : t().withoutEnd}
                    />
                  </Field>
                </typed.Fields>
              </Field.Row>
              <Field name="groups" label={t().groups} optional={t().optional} hint={t().groupsHint} error={refusal().groupIds}>
                <Select
                  multiple
                  placeholder={t().findGroup}
                  value={groups()}
                  onChange={(value) => {
                    setGroups(value);
                    corrected("groupIds");
                  }}
                  load={props.loadGroups}
                />
              </Field>
              <Check label={t().sendInvite} checked={invite() && Boolean(email().trim())} disabled={!email().trim()} onChange={setInvite} />
            </>
          ),
          unwelcomed: (
            <Notice tone="warn" icon="mail-off" title={t().welcomeNotSent({ name: `${givenname().trim()} ${sn().trim()}` })}>
              {t().welcomeNotSentText({ email: email().trim() })}
            </Notice>
          ),
        }}
      />
    </Dialog>
  );
}

/** A Core account's names, address, kind and last day; FreeIPA keeps its own. */
export function EditPersonDialog(props: {
  t: PeopleMessages;
  record: PersonRecord;
  defaultDays: DefaultDays;
  timeZone: string;
  close: (saved: boolean) => void;
}) {
  const t = () => props.t;
  const locale = useLocale();
  const before: Kind = props.record.kind === "guest" ? "guest" : "person";
  const [kind, setKind] = createSignal<Kind>(before);
  const [givenname, setGivenname] = createSignal(props.record.givenname ?? "");
  const [sn, setSn] = createSignal(props.record.sn ?? "");
  const [displayName, setDisplayName] = createSignal(props.record.name);
  const [email, setEmail] = createSignal(props.record.mail ?? "");
  // null: nobody touched it
  const [touched, setTouched] = createSignal<string | null>(null);
  // the day an account without one gets from the server when its kind changes; an account keeps the day it has
  const given: Record<Kind, string> = { person: defaultDay(props.defaultDays.person), guest: defaultDay(props.defaultDays.guest) };
  const gets = () => (props.record.expires || kind() === before ? "" : given[kind()]);
  const lastDay = () => touched() ?? dayOf(props.record.expires);
  const typed = createTypedFields();
  const [tried, setTried] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Refusal>({});
  const missing = (value: string) => (tried() && !value.trim() ? t().required : undefined);
  /** A field that changes loses its own refusal, and what stood beside the buttons; the other fields keep theirs. */
  const corrected = (field: keyof Refusal) => setRefusal((now) => ({ ...now, [field]: undefined, words: undefined }));
  const save = async () => {
    setTried(true);
    if (!typed.check() || !givenname().trim() || !sn().trim()) return;
    setRefusal({});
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
        ...(kind() !== before ? { kind: kind() } : {}),
      },
      t().notDone,
    );
    const ended =
      edited.ok && lastDay() !== dayOf(props.record.expires)
        ? await personDeed("PUT", `/${props.record.id}/last-day`, { lastDay: lastDay() || null }, t().notDone)
        : edited;
    if (ended.ok) props.close(true);
    else setRefusal(refusalOf(ended, t(), kind()));
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => save(), onError: () => setRefusal({ words: t().notDone }) });
  const busy = sending.loading;
  return (
    <Dialog
      wide
      title={t().editTitle({ name: props.record.name })}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      status={<Failure refusal={refusal()} />}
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
      <KindChoice
        t={t()}
        label={t().kind}
        value={kind()}
        onChange={(value) => {
          setKind(value);
          setRefusal({});
        }}
      />
      <Field.Row pair>
        <Field name="givenname" label={t().givenname} hint={t().namesEditHint} error={missing(givenname()) ?? refusal().givenname}>
          <Input
            value={givenname()}
            onInput={(value) => {
              setGivenname(value);
              corrected("givenname");
            }}
          />
        </Field>
        <Field name="sn" label={t().sn} error={missing(sn()) ?? refusal().sn}>
          <Input
            value={sn()}
            onInput={(value) => {
              setSn(value);
              corrected("sn");
            }}
          />
        </Field>
      </Field.Row>
      <Field.Row>
        <Field name="displayName" label={t().displayName} hint={t().displayNameHint} error={refusal().displayName}>
          <Input
            value={displayName()}
            onInput={(value) => {
              setDisplayName(value);
              corrected("displayName");
            }}
          />
        </Field>
        <Field name="email" label={t().email} hint={t().emailHint} error={refusal().email}>
          <Input
            type="email"
            value={email()}
            onInput={(value) => {
              setEmail(value);
              corrected("email");
            }}
          />
        </Field>
      </Field.Row>
      <typed.Fields>
        <Field name="lastDay" label={t().endsOnLabel} optional={t().optional} hint={t().lastDayHint} error={refusal().lastDay}>
          <DateInput
            value={touched() ?? (dayOf(props.record.expires) || gets())}
            onInput={(value) => {
              setTouched(value);
              corrected("lastDay");
            }}
            timeZone={props.timeZone}
            placeholder={gets() ? dayWords(gets(), locale()) : t().withoutEnd}
          />
        </Field>
      </typed.Fields>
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
  const shifted = (months: number) => extendedDay(dayOf(props.record.expires), props.today, months);
  const [choice, setChoice] = createSignal("3");
  const [day, setDay] = createSignal(shifted(3));
  const typed = createTypedFields();
  const target = () => (choice() === "3" ? shifted(3) : choice() === "12" ? shifted(12) : day());
  const [tried, setTried] = createSignal(false);
  const [refusal, setRefusal] = createSignal<Refusal>({});
  const words = (day: string) => dayWords(day, locale());
  /** The day in the button; while none is there, zeros as wide as one, so the buttons keep their places. */
  const named = () => (target() ? words(target()) : words(props.today).replace(/\d/g, "0"));
  const save = async () => {
    setTried(true);
    // text in the field of "another day" counts only while that is chosen
    if ((choice() === "other" && !typed.check()) || !target()) return;
    setRefusal({});
    const answer = await personDeed("PUT", `/${props.record.id}/last-day`, { lastDay: target() }, t().notDone);
    if (answer.ok) props.close(true);
    else setRefusal(refusalOf(answer, t()));
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => save(), onError: () => setRefusal({ words: t().notDone }) });
  const busy = sending.loading;
  return (
    <Dialog
      wide
      title={t().extendTitle}
      meta={props.record.expires ? t().nameEndsOn({ name: props.record.name, day: words(dayOf(props.record.expires)) }) : props.record.name}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      // the day has a field only while a day of one's own is chosen
      status={<Failure refusal={choice() === "other" ? refusal() : { words: refusal().words ?? refusal().lastDay }} />}
      foot={
        <>
          <Button onClick={() => props.close(false)} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="check" evenDigits mutation={sending} failed={false} action={() => void sending.mutate()}>
            {t().extendUntil({ day: named() })}
          </Button>
        </>
      }
    >
      <Choice
        cards
        name="extend"
        label={t().extendBy}
        value={choice()}
        onChange={(value) => {
          setChoice(value);
          setRefusal({});
        }}
        options={[
          { value: "3", label: t().threeMonths, meta: t().untilDay({ day: words(shifted(3)) }) },
          { value: "12", label: t().oneYear, meta: t().untilDay({ day: words(shifted(12)) }) },
          { value: "other", label: t().otherDay, meta: t().otherDayEffect },
        ]}
      />
      <typed.Fields>
        <Field.Swap
          shown={choice() === "other" ? "other" : "counted"}
          versions={{
            counted: null,
            other: (
              <Field name="day" label={t().newLastDay} hint={t().lastDayHint} error={tried() && !day() ? t().required : refusal().lastDay}>
                <DateInput
                  value={day()}
                  onInput={(value) => {
                    setDay(value);
                    setRefusal({});
                  }}
                  timeZone={props.timeZone}
                />
              </Field>
            ),
          }}
        />
      </typed.Fields>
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
