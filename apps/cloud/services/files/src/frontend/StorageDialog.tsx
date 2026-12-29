import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { Button, Dialog, Field, IconInput, Input, List, Menu, type MenuEntry, Row, type RowProps, Section, Text } from "@k2b/ui/v2";
import { createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import {
  type ChangeStorage,
  type CreateStorage,
  FIRST_ACCESS_LIMIT,
  STORAGE_ICONS,
  type Storage,
  type StorageIcon,
  StorageIconSchema,
  type StoragePrincipal,
} from "../contracts";
import { type FilesMessages, useFilesMessages } from "./messages";
import { type Answer, createStorage, isUnsure, type Problem, reasonOf } from "./requests";

/** The person at the screen, as the list of a new storage shows them. */
export type Viewer = { id: string; name: string; avatarHash: string | null };
type Level = Storage["permission"];
type Shared = { picked: PickedPrincipal; principal: StoragePrincipal; level: Level };

const LEVELS = [
  { value: "read", means: "readMeans" },
  { value: "write", means: "writeMeans" },
  { value: "admin", means: "adminMeans" },
] as const satisfies readonly { value: Level; means: keyof FilesMessages }[];

/** Whom a storage can be shared with; null for everyone signed in and everyone with a link. */
const shareable = ({ principal }: PickedPrincipal): StoragePrincipal | null =>
  principal.type === "authenticated" || principal.type === "public" ? null : principal;
const idOf = (principal: StoragePrincipal) =>
  principal.type === "user" ? principal.userId : principal.type === "group" ? principal.groupId : principal.serviceAccountId;

const faceOf = (
  principal: StoragePrincipal,
  { displayName, avatarHash }: PickedPrincipal["display"],
): Pick<RowProps, "avatar" | "mark"> => {
  if (principal.type === "group") return { mark: { icon: "users-group" } };
  const image = cloudAvatarImage({ kind: principal.type, userId: idOf(principal), avatarHash });
  return { avatar: { name: displayName, ...(image ? { image } : {}) } };
};

/** What went wrong, at the field it belongs to or for the whole dialog. */
const explain = (t: FilesMessages, problem: Problem) =>
  (problem.code?.startsWith("NAME_") || problem.code === "STORAGE_NAME_LONG") && problem.message
    ? { field: problem.message }
    : { other: reasonOf(t, problem) };

/** Name and icon side by side. Enter in the name sends the form; Enter in the search for an icon takes that icon. */
const NameAndIcon = (props: {
  form: string;
  name: string;
  icon: StorageIcon;
  hint?: string;
  error?: string;
  disabled: boolean;
  onName: (name: string) => void;
  onIcon: (icon: StorageIcon) => void;
  onSubmit: () => void;
  ref: (field: HTMLInputElement) => void;
}) => {
  const t = useFilesMessages();
  let field: HTMLInputElement | undefined;
  return (
    <form
      id={props.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target !== field) event.preventDefault();
      }}
    >
      <Field.Row>
        <Field label={t().name} name="name" hint={props.hint} error={props.error}>
          <Input
            value={props.name}
            placeholder={t().storageName}
            autocomplete="off"
            disabled={props.disabled}
            ref={(element) => {
              if (!(element instanceof HTMLInputElement)) return;
              field = element;
              props.ref(element);
            }}
            onInput={props.onName}
          />
        </Field>
        <Field label={t().icon}>
          <IconInput
            value={props.icon}
            clearable={false}
            disabled={props.disabled}
            options={STORAGE_ICONS.map((value) => ({ value, label: t()[`icon.${value}`] }))}
            onChange={(value) => {
              const icon = StorageIconSchema.safeParse(value);
              if (icon.success) props.onIcon(icon.data);
            }}
          />
        </Field>
      </Field.Row>
    </form>
  );
};

/** Name, icon, and whom the storage is shared with: one dialog, one request. */
export const NewStorageDialog = (props: {
  viewer: Viewer;
  /** Whether a storage of the list has this name already. It may, and the dialog says so. */
  isTaken: (name: string) => boolean;
  onClose: () => void;
  onCreated: (storage: Storage, shared: boolean) => void;
  /** The dialog goes while nobody knows whether the storage exists that was sent under this name. */
  onLeftUnsure: (name: string) => void;
  /** An attempt whose answer got lost has created this storage, and something else was asked for since. */
  onFound: (id: string, reason: string) => void;
}) => {
  const t = useFilesMessages();
  const form = createUniqueId();
  // One for the whole dialog: when an answer got lost, the next press finds the storage of the first one.
  const key = crypto.randomUUID();
  const [name, setName] = createSignal("");
  const [icon, setIcon] = createSignal<StorageIcon>(STORAGE_ICONS[0]);
  const [shared, setShared] = createSignal<readonly Shared[]>([]);
  const [problem, setProblem] = createSignal<{ field?: string; other?: string }>({});
  const [busy, setBusy] = createSignal(false);
  /**
   * What was sent and never answered. It may be stored already, with everyone in the list, so it is only sent again as
   * it was until the server has said whether the storage exists. A refusal that says nothing about that, such as too
   * many requests or an ended sign-in, leaves it as it is.
   */
  const [unsure, setUnsure] = createSignal<CreateStorage | null>(null);
  const locked = () => busy() || unsure() !== null;
  const leave = () => {
    const sent = unsure();
    if (sent) props.onLeftUnsure(sent.name);
    else props.onClose();
  };
  let field: HTMLInputElement | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const add = (picked: readonly PickedPrincipal[]) => {
    const known = new Set([props.viewer.id, ...shared().map(({ principal }) => idOf(principal))]);
    const more = picked.flatMap((each): Shared[] => {
      const principal = shareable(each);
      if (!principal || known.has(idOf(principal))) return [];
      known.add(idOf(principal));
      return [{ picked: each, principal, level: "write" }];
    });
    const all = [...shared(), ...more];
    setProblem(all.length > FIRST_ACCESS_LIMIT ? { other: t().tooMany({ limit: FIRST_ACCESS_LIMIT }) } : {});
    setShared(all.slice(0, FIRST_ACCESS_LIMIT));
  };
  const remove = (principal: StoragePrincipal) => {
    setShared(shared().filter((each) => each.principal !== principal));
    setProblem({});
    // Its menu is gone with the row, so the focus goes on to the last button of the list, which adds the next one.
    requestAnimationFrame(() => {
      const buttons = field?.closest('[data-k2-part="Dialog"]')?.querySelectorAll<HTMLButtonElement>('[data-k2-part="Section"] button');
      [...(buttons ?? [])].at(-1)?.focus();
    });
  };
  const menu = ({ principal, level }: Shared): MenuEntry[] => [
    {
      title: "",
      choice: level,
      onChoose: (value) => setShared(shared().map((each) => (each.principal === principal ? { ...each, level: value as Level } : each))),
      items: LEVELS.map(({ value, means }) => ({ value, label: t()[value], description: t()[means] })),
    },
    "separator",
    {
      label: t().remove,
      icon: "x",
      // Nothing is stored yet, so nobody loses anything.
      danger: false,
      onClick: () => remove(principal),
    },
  ];

  const submit = async () => {
    if (busy() || (!name().trim() && !unsure())) return;
    const input = unsure() ?? {
      name: name().trim(),
      icon: icon(),
      access: shared().map(({ principal, level }) => ({ principal, permission: level })),
      key,
    };
    setBusy(true);
    setProblem({});
    const result = await createStorage(input);
    if (result.ok) return props.onCreated(result.data, input.access.length > 0);
    if (!alive) return;
    setBusy(false);
    const { problem: refusal } = result;
    if (refusal.code === "CREATED_BEFORE" && refusal.storage) return props.onFound(refusal.storage, reasonOf(t(), refusal));
    if (isUnsure(refusal.status)) {
      setUnsure(input);
      return setProblem({ other: t().notSure });
    }
    // Only these say that nothing was stored under the key: the server looks for the key before it reads the list.
    if (unsure() && refusal.code !== "ACCESS_GONE" && refusal.code !== "ACCESS_TWICE" && !explain(t(), refusal).field)
      return setProblem({ other: `${reasonOf(t(), refusal)} ${t().stillNotSure}` });
    setUnsure(null);
    setProblem(explain(t(), refusal));
    if (problem().field) requestAnimationFrame(() => field?.focus());
  };
  return (
    <Dialog
      open
      title={t().newStorage}
      busy={busy()}
      firstFocus={() => field}
      onOpenChange={(open) => !open && leave()}
      status={problem().other ? <Text tone="bad">{problem().other}</Text> : undefined}
      foot={
        <>
          <Button onClick={leave} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" type="submit" form={form} busy={busy()} disabled={!name().trim()} reserve={[t().create, t().retry]}>
            {unsure() ? t().retry : t().create}
          </Button>
        </>
      }
    >
      <NameAndIcon
        form={form}
        name={name()}
        icon={icon()}
        hint={name().trim() && !unsure() && props.isTaken(name()) ? t().sameName : undefined}
        error={problem().field}
        disabled={locked()}
        onName={(value) => {
          setName(value);
          setProblem({});
        }}
        onIcon={setIcon}
        onSubmit={() => void submit()}
        ref={(element) => {
          field = element;
        }}
      />
      {/* Outside the form, so that Enter in the search for people never creates the storage. */}
      <Section title={t().shareWith}>
        <List label={t().shareWith}>
          <Row
            {...faceOf({ type: "user", userId: props.viewer.id }, { displayName: props.viewer.name, avatarHash: props.viewer.avatarHash })}
            lines={[t().you]}
            end={
              <Text muted type="row">
                {t().admin}
              </Text>
            }
          />
          <For each={shared()}>
            {(each) => (
              <Row
                {...faceOf(each.principal, each.picked.display)}
                lines={[each.picked.display.displayName]}
                end={
                  <Menu
                    variant="ghost"
                    label={t().levelOf({ name: each.picked.display.displayName })}
                    disabled={locked()}
                    items={menu(each)}
                  >
                    {t()[each.level]}
                  </Menu>
                }
              />
            )}
          </For>
        </List>
        <Show when={!locked()}>
          <PrincipalPicker
            label={t().peopleAndGroups}
            value={[]}
            existing={[{ type: "user", userId: props.viewer.id }, ...shared().map(({ principal }) => principal)]}
            onChange={add}
            serviceAccountKinds={["agent", "standalone"]}
            serviceAccountStatus="active"
            allowAuthenticated={false}
          />
        </Show>
        <Show when={shared().some(({ principal }) => principal.type === "group")}>
          <Text muted>{t().higherCounts}</Text>
        </Show>
      </Section>
    </Dialog>
  );
};

/** The name and the icon of a storage that is there already. */
export const StorageLooksDialog = (props: {
  storage: Pick<Storage, "name" | "icon">;
  isTaken: (name: string) => boolean;
  /** Stores what changed. A refusal keeps the dialog open with what was typed. */
  save: (change: ChangeStorage) => Promise<Answer<unknown>>;
  onClose: () => void;
}) => {
  const t = useFilesMessages();
  const form = createUniqueId();
  const [name, setName] = createSignal(props.storage.name ?? "");
  const [icon, setIcon] = createSignal(props.storage.icon);
  const [problem, setProblem] = createSignal<{ field?: string; other?: string }>({});
  const [busy, setBusy] = createSignal(false);
  /** After a lost answer nobody knows which name and icon the storage has, so both are sent, also when they look unchanged. */
  let unsure = false;
  let field: HTMLInputElement | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const submit = async () => {
    const wanted = name().trim();
    if (busy() || !wanted) return;
    const change = {
      ...(wanted === props.storage.name && !unsure ? {} : { name: wanted }),
      ...(icon() === props.storage.icon && !unsure ? {} : { icon: icon() }),
    };
    if (Object.keys(change).length === 0) return props.onClose();
    setBusy(true);
    setProblem({});
    const result = await props.save(change);
    if (!alive) return;
    setBusy(false);
    if (result.ok) return props.onClose();
    unsure ||= isUnsure(result.problem.status);
    setProblem(explain(t(), result.problem));
    requestAnimationFrame(() => field?.focus());
  };
  return (
    <Dialog
      open
      title={t().nameAndIcon}
      busy={busy()}
      firstFocus={() => field}
      onOpenChange={(open) => !open && props.onClose()}
      status={problem().other ? <Text tone="bad">{problem().other}</Text> : undefined}
      foot={
        <>
          <Button onClick={props.onClose} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" type="submit" form={form} busy={busy()} disabled={!name().trim()}>
            {t().save}
          </Button>
        </>
      }
    >
      <NameAndIcon
        form={form}
        name={name()}
        icon={icon()}
        hint={name().trim() && name().trim() !== props.storage.name && props.isTaken(name()) ? t().sameName : undefined}
        error={problem().field}
        disabled={busy()}
        onName={(value) => {
          setName(value);
          setProblem({});
        }}
        onIcon={setIcon}
        onSubmit={() => void submit()}
        ref={(element) => {
          field = element;
        }}
      />
    </Dialog>
  );
};
