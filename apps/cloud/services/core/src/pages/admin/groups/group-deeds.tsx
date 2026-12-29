import { groupDisplayName } from "@k2b/cloud/shared";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Dialog, Field, Input, type LookupLoad, Notice, Select } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { batch, createSignal, Show } from "solid-js";
import { z } from "zod";
import type { GroupsMessages } from "./messages";

/** Longest description the service takes. */
const DESCRIPTION_MAX = 4000;

/** An entry of a group, as the deeds name it: its kind and id. */
export type Entry = { type: "user" | "group" | "service_account"; id: string };
export type DeedResult = { ok: true } | { ok: false; status: number; message: string };

const BASE = "/api/admin/core/groups";

/** One deed on Core's groups; a refusal carries the service's words. */
export const deed = async (method: string, path: string, body?: object, fallback = "Request failed"): Promise<DeedResult> => {
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.ok) return { ok: true };
    const error = (await response.json().catch(() => null)) as { message?: string } | null;
    return { ok: false, status: response.status, message: error?.message ?? fallback };
  } catch {
    return { ok: false, status: 0, message: fallback };
  }
};
export const addEntry = (group: string, role: "members" | "managers", entry: Entry) => deed("POST", `/${group}/${role}`, entry);
export const removeEntry = (group: string, role: "members" | "managers", entry: Entry) =>
  deed("DELETE", `/${group}/${role}/${entry.type}/${entry.id}`);

const EntitiesSchema = z.object({
  items: z.array(
    z.union([
      z.object({
        kind: z.literal("user"),
        user: z.object({
          id: z.string(),
          displayName: z.string().nullish(),
          uid: z.string(),
          mail: z.string().nullish(),
          profile: z.string(),
        }),
      }),
      z.object({
        kind: z.literal("group"),
        group: z.object({
          id: z.string(),
          name: z.string(),
          label: z.string().optional(),
          description: z.string().nullish(),
          provider: z.string(),
        }),
      }),
      z.object({ kind: z.literal("service_account"), serviceAccount: z.object({ id: z.string(), name: z.string(), kind: z.string() }) }),
    ]),
  ),
});
export const entryKey = (entry: Entry) => `${entry.type}:${entry.id}`;
export const entryOf = (key: string): Entry => {
  const [type, id] = key.split(":") as [Entry["type"], string];
  return { type, id };
};

/**
 * Finds people, guests, service accounts and Core groups in the directory the access editors use. Of the service accounts
 * only those of the organization, which can be in groups; FreeIPA's groups stay out, Core may not contain them.
 */
export const searchEntries =
  (kinds: readonly ("user" | "group" | "service_account")[], t: GroupsMessages, locale: string): LookupLoad =>
  async (text, context) => {
    const params = new URLSearchParams({ kinds: kinds.join(","), search: text.trim(), per_page: String(context.limit) });
    if (kinds.includes("service_account")) params.set("service_account_owner", "organization");
    const response = await fetch(`/api/accounts/entities?${params}`, { signal: context.signal });
    if (!response.ok) throw new Error(t.lookupFailed);
    const items = EntitiesSchema.parse(await response.json()).items.flatMap((item): LookupItem[] => {
      if (item.kind === "user")
        return [
          {
            value: entryKey({ type: "user", id: item.user.id }),
            label: item.user.displayName || item.user.uid,
            meta: [item.user.profile === "guest" ? t.guest : t.person, item.user.mail].filter(Boolean).join(" · "),
            face: { avatar: { name: item.user.displayName || item.user.uid } },
          },
        ];
      if (item.kind === "group")
        return item.group.provider === "local"
          ? [
              {
                value: entryKey({ type: "group", id: item.group.id }),
                label: groupDisplayName(item.group, locale),
                meta: [t.group, item.group.name, item.group.description].filter(Boolean).join(" · "),
                face: { mark: { icon: "users" } },
              },
            ]
          : [];
      return [
        {
          value: entryKey({ type: "service_account", id: item.serviceAccount.id }),
          label: item.serviceAccount.name,
          meta: t.serviceAccount,
          face: { mark: { icon: "robot" } },
        },
      ];
    });
    return { items };
  };

/**
 * Adds what is chosen in the field, one after the other. Who stands there already is named as such; any other
 * refusal names its reason and stays chosen, so "Add" tries those once more. Closes when nothing went wrong.
 */
export function AddEntriesDialog(props: {
  t: GroupsMessages;
  title: string;
  lookup: string;
  /** The words in the empty field, such as "Search groups". */
  placeholder: string;
  load: LookupLoad;
  hint?: string;
  add: (entry: Entry) => Promise<DeedResult>;
  /** `added`: how many were added, so the page shows them. */
  close: (added: number) => void;
}) {
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [added, setAdded] = createSignal(0);
  const [report, setReport] = createSignal<string | null>(null);
  const names = new Map<string, string>();
  const load: LookupLoad = (query, context) =>
    props.load(query, context).then((result) => {
      for (const item of result.items) names.set(item.value, item.label);
      return result;
    });
  const submit = async () => {
    if (chosen().length === 0) return setReport(props.t.chooseFirst);
    setReport(null);
    const refused: string[] = [];
    let now = 0;
    for (const key of chosen()) {
      const result = await props.add(entryOf(key));
      const name = names.get(key) ?? key;
      if (result.ok) now += 1;
      else refused.push(result.status === 409 ? props.t.alreadyThere({ name }) : props.t.refusedFor({ name, reason: result.message }));
      if (result.ok || result.status === 409) setChosen((keys) => keys.filter((entry) => entry !== key));
    }
    setAdded((count) => count + now);
    if (refused.length === 0) return props.close(added());
    setReport([now > 0 ? props.t.addedSome({ count: now }) : "", ...refused].filter(Boolean).join(" "));
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => submit(), onError: () => setReport(props.t.notDone) });
  const busy = sending.loading;
  const close = () => {
    if (!busy()) props.close(added());
  };
  return (
    <Dialog
      title={props.title}
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      foot={
        <>
          <Button onClick={close} disabled={busy()}>
            {report() ? props.t.done : props.t.cancel}
          </Button>
          <Button variant="primary" icon="plus" mutation={sending} failed={false} action={() => void sending.mutate()}>
            {props.t.addChosen({ count: chosen().length })}
          </Button>
        </>
      }
    >
      <Field name="entries" label={props.lookup} hint={props.hint}>
        <Select multiple placeholder={props.placeholder} value={chosen()} onChange={setChosen} load={load} disabled={busy()} />
      </Field>
      <Show when={report()}>
        {(text) => (
          <Notice tone="bad" icon="alert-circle">
            {text()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}

/** A new Core group: its display name, what it is for, and who is in it and manages it from the start. */
export function NewGroupDialog(props: {
  t: GroupsMessages;
  load: (kinds: readonly Entry["type"][]) => LookupLoad;
  /** `id`: the new group, to open it. */
  close: (id: string | null) => void;
}) {
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [members, setMembers] = createSignal<string[]>([]);
  const [managers, setManagers] = createSignal<string[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  // the group once it stands, and whom it could not take in yet: the dialog stays open for them
  const [made, setMade] = createSignal<string | null>(null);
  // the name the group was made with: the notice names it, whatever the field showed meanwhile
  const [sent, setSent] = createSignal("");
  const [refused, setRefused] = createSignal<{ role: "members" | "managers"; key: string; reason: string }[]>([]);
  const names = new Map<string, string>();
  const load = (kinds: readonly Entry["type"][]): LookupLoad => {
    const inner = props.load(kinds);
    return (query, context) =>
      inner(query, context).then((result) => {
        for (const item of result.items) names.set(item.value, item.label);
        return result;
      });
  };
  /**
   * Adds the entries to the group that stands; whoever is there already counts as added. The dialog shows the outcome
   * only once every entry has answered: the group and whom it is missing arrive together, never a notice without names.
   */
  const fill = async (id: string, entries: { role: "members" | "managers"; key: string }[]) => {
    const left: { role: "members" | "managers"; key: string; reason: string }[] = [];
    for (const entry of entries) {
      const result = await addEntry(id, entry.role, entryOf(entry.key));
      if (!result.ok && result.status !== 409) left.push({ ...entry, reason: result.message });
    }
    if (left.length === 0) return props.close(id);
    batch(() => {
      setMade(id);
      setRefused(left);
    });
  };
  const submit = async () => {
    const id = made();
    // the group stands already: only whom it could not take in is tried again
    if (id) return fill(id, refused());
    if (!name().trim()) return setError(props.t.nameNeeded);
    if (description().length > DESCRIPTION_MAX) return setError(props.t.descriptionTooLong);
    setError(null);
    const submittedName = name().trim();
    const response = await fetch(BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: submittedName, description: description().trim() || undefined }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (!response?.ok || !body?.id) return setError(body?.message ?? props.t.notDone);
    setSent(submittedName);
    await fill(body.id, [
      ...members().map((key) => ({ role: "members" as const, key })),
      ...managers().map((key) => ({ role: "managers" as const, key })),
    ]);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => submit(), onError: () => setError(props.t.notDone) });
  const busy = sending.loading;
  // once the group stands, leaving opens it, also with entries still missing
  const leave = () => props.close(made());
  return (
    <Dialog
      title={props.t.newGroup}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) leave();
      }}
      foot={
        <>
          <Button onClick={leave} disabled={busy()}>
            {made() ? props.t.openNewGroup : props.t.cancel}
          </Button>
          <Button
            variant="primary"
            icon={made() ? "refresh" : "check"}
            mutation={sending}
            failed={false}
            action={() => void sending.mutate()}
          >
            {made() ? props.t.tryAgain : props.t.createGroup}
          </Button>
        </>
      }
    >
      <Show
        when={made()}
        fallback={
          <>
            <Field name="name" label={props.t.name}>
              <Input value={name()} onInput={setName} disabled={busy()} />
            </Field>
            <Field name="description" label={props.t.purpose} optional={props.t.optional}>
              <Input value={description()} onInput={setDescription} disabled={busy()} />
            </Field>
            <Field name="members" label={props.t.members} optional={props.t.optional}>
              <Select
                multiple
                placeholder={props.t.findEntry}
                value={members()}
                onChange={setMembers}
                load={load(["user", "group", "service_account"])}
                disabled={busy()}
              />
            </Field>
            <Field name="managers" label={props.t.managers} optional={props.t.optional} hint={props.t.managersHint}>
              <Select
                multiple
                placeholder={props.t.findEntry}
                value={managers()}
                onChange={setManagers}
                load={load(["user", "group", "service_account"])}
                disabled={busy()}
              />
            </Field>
          </>
        }
      >
        <Notice tone="warn" icon="alert-triangle" title={props.t.madeNotAll({ group: sent() })}>
          {refused()
            .map((entry) =>
              props.t.refusedFor({
                name: `${names.get(entry.key) ?? entry.key} (${entry.role === "members" ? props.t.asMember : props.t.asManager})`,
                reason: entry.reason,
              }),
            )
            .join(" ")}
        </Notice>
      </Show>
      <Show when={error()}>
        {(text) => (
          <Notice tone="bad" icon="alert-circle">
            {text()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}

/** What a group is for. Its name stays: Core keeps a group's name, as rights and shares name it. */
export function EditGroupDialog(props: {
  t: GroupsMessages;
  title: string;
  description: string | null;
  id: string;
  close: (saved: boolean) => void;
}) {
  const [description, setDescription] = createSignal(props.description ?? "");
  const [error, setError] = createSignal<string | null>(null);
  const save = async () => {
    if (description().length > DESCRIPTION_MAX) return setError(props.t.descriptionTooLong);
    const result = await deed("PATCH", `/${props.id}`, { description: description().trim() }, props.t.notDone);
    if (result.ok) props.close(true);
    else setError(result.message);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => save(), onError: () => setError(props.t.notDone) });
  const busy = sending.loading;
  return (
    <Dialog
      title={props.title}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(false);
      }}
      foot={
        <>
          <Button onClick={() => props.close(false)} disabled={busy()}>
            {props.t.cancel}
          </Button>
          <Button variant="primary" icon="check" mutation={sending} failed={false} action={() => void sending.mutate()}>
            {props.t.save}
          </Button>
        </>
      }
    >
      <Field name="description" label={props.t.purpose} optional={props.t.optional}>
        <Input value={description()} onInput={setDescription} disabled={busy()} />
      </Field>
      <Show when={error()}>
        {(text) => (
          <Notice tone="bad" icon="alert-circle">
            {text()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}
