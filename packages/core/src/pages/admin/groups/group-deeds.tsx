import { groupDisplayName } from "@k2b/cloud/shared";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Dialog, Field, Input, Lookup, type LookupLoad, Notice } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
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
        group: z.object({ id: z.string(), name: z.string(), description: z.string().nullish(), provider: z.string() }),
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
 * Finds people, guests, agents and Core groups in the directory the access editors use. Agents only, of all accounts
 * without a person; FreeIPA's groups stay out, Core may not contain them.
 */
export const searchEntries =
  (kinds: readonly ("user" | "group" | "service_account")[], t: GroupsMessages, locale: string): LookupLoad =>
  async (text, context) => {
    const params = new URLSearchParams({ kinds: kinds.join(","), search: text.trim(), per_page: String(context.limit) });
    if (kinds.includes("service_account")) params.set("service_account_kinds", "agent,standalone");
    const response = await fetch(`/api/accounts/entities?${params}`, { signal: context.signal });
    if (!response.ok) throw new Error(t.lookupFailed);
    const items = EntitiesSchema.parse(await response.json()).items.flatMap((item) => {
      if (item.kind === "user")
        return [
          {
            value: entryKey({ type: "user", id: item.user.id }),
            label: item.user.displayName || item.user.uid,
            meta: [item.user.profile === "guest" ? t.guest : t.person, item.user.mail].filter(Boolean).join(" · "),
          },
        ];
      if (item.kind === "group")
        return item.group.provider === "local"
          ? [
              {
                value: entryKey({ type: "group", id: item.group.id }),
                label: groupDisplayName(item.group.name, locale),
                meta: [t.group, item.group.description].filter(Boolean).join(" · "),
              },
            ]
          : [];
      return [{ value: entryKey({ type: "service_account", id: item.serviceAccount.id }), label: item.serviceAccount.name, meta: t.agent }];
    });
    return { items };
  };

/**
 * Adds what is ticked in the lookup, one after the other. Who stands there already is named as such; any other
 * refusal names its reason and stays ticked, so "Add" tries those once more. Closes when nothing went wrong.
 */
export function AddEntriesDialog(props: {
  t: GroupsMessages;
  title: string;
  lookup: string;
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
      <Lookup label={props.lookup} value={chosen()} onChange={setChosen} load={load} />
      <Show when={props.hint}>{(hint) => <Notice tone="note">{hint()}</Notice>}</Show>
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

/** A new Core group: its name in Core's short form, what it is for, and who is in it and manages it from the start. */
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
  const short = () =>
    name()
      .trim()
      .toLowerCase()
      .replace(/[_ ]/g, "-")
      .replace(/[^a-z0-9-]/g, "");
  const submit = async () => {
    if (!short()) return setError(props.t.nameNeeded);
    if (description().length > DESCRIPTION_MAX) return setError(props.t.descriptionTooLong);
    setError(null);
    const response = await fetch(BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: short(), description: description().trim() || undefined }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (!response?.ok || !body?.id) return setError(body?.message ?? props.t.notDone);
    const id = body.id;
    // the group stands; whoever could not be added is named on its record by their absence, and the person adds them there
    for (const key of members()) await addEntry(id, "members", entryOf(key));
    for (const key of managers()) await addEntry(id, "managers", entryOf(key));
    props.close(id);
  };
  // one call at a time; the button turns busy while it runs
  const sending = mutation.create({ mutation: (_: void) => submit(), onError: () => setError(props.t.notDone) });
  const busy = sending.loading;
  return (
    <Dialog
      title={props.t.newGroup}
      open
      onOpenChange={(open) => {
        if (!open && !busy()) props.close(null);
      }}
      foot={
        <>
          <Button onClick={() => props.close(null)} disabled={busy()}>
            {props.t.cancel}
          </Button>
          <Button variant="primary" icon="check" mutation={sending} failed={false} action={() => void sending.mutate()}>
            {props.t.createGroup}
          </Button>
        </>
      }
    >
      <Field name="name" label={props.t.name} hint={short() && short() !== name().trim() ? props.t.storedAs({ name: short() }) : undefined}>
        <Input value={name()} onInput={setName} />
      </Field>
      <Field name="description" label={props.t.purpose} optional={props.t.optional}>
        <Input value={description()} onInput={setDescription} />
      </Field>
      <Field name="members" label={props.t.members} optional={props.t.optional}>
        <Lookup label={props.t.members} value={members()} onChange={setMembers} load={props.load(["user", "group", "service_account"])} />
      </Field>
      <Field name="managers" label={props.t.managers} optional={props.t.optional} hint={props.t.managersHint}>
        <Lookup
          label={props.t.managers}
          value={managers()}
          onChange={setManagers}
          load={props.load(["user", "group", "service_account"])}
        />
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
        <Input value={description()} onInput={setDescription} />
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
