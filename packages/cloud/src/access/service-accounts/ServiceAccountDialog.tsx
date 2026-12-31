import { listenPopState, protectUnsavedInput } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import {
  Band,
  Button,
  Canvas,
  Check,
  Choice,
  type ConfirmOptions,
  confirm,
  DangerZone,
  Dialog,
  Field,
  Group,
  Notice,
  Picture,
  Row,
  Text,
  usePhone,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import type { ProfilePictureChange, ProfilePictureState } from "../../account/ProfilePictureDialog";
import { insideMobileApp } from "../../browser/app-session";
import { randomRobotAvatar } from "../../contracts/avatar";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { renderAvatarSvg } from "../../shared/avatar-art";
import { AccountFace, AccountPortrait, nameProblem } from "./AccountFace.port";
import { accountImage, codeWords, isCode, levelWords } from "./account-words";
import { type Account, accepted, changed, type Level, refusalText, ServiceAccountError, serviceAccountsOf } from "./api";
import { KeyOnce, KeyValidityField, type ValidityChoice } from "./KeyParts";
import { type KeyValidity, keyEndLine, personDay, usedWhen, validUntil } from "./key-time";
import type { ServiceAccountWords } from "./messages";

const LEVEL_ICONS: Record<Level, string> = { read: "eye", write: "pencil", admin: "settings" };

/** The picture of an account that does not exist yet, as the picture dialog reads and writes it. */
const newPicture = (): ProfilePictureState => ({
  kind: "built",
  built: randomRobotAvatar(),
  hasPhoto: false,
  photo: null,
  avatarHash: null,
});
const withChange = (picture: ProfilePictureState, change: ProfilePictureChange): ProfilePictureState => {
  if ("dataUrl" in change) return { ...picture, kind: "photo", hasPhoto: true, photo: change.dataUrl };
  return "built" in change ? { ...picture, kind: "built", built: change.built } : { ...picture, kind: change.use };
};
/** What the service takes: an account has a photo or a robot, never the face of a person. */
const pictureInput = (change: ProfilePictureChange) => {
  if ("dataUrl" in change) return change;
  if ("built" in change) return change.built.kind === "robot" ? { built: change.built } : undefined;
  return change.use === "initials" ? undefined : { use: change.use };
};
const pictureSource = ({ kind, photo, built }: ProfilePictureState) => {
  if (kind === "photo" && photo) return photo;
  return built ? `data:image/svg+xml,${encodeURIComponent(renderAvatarSvg(built))}` : undefined;
};

/** What a new key was made for: with its account, for an account without one, or in place of an old one. */
type NewKey = { token: string; from: "created" | "added" | "replaced" };
type Step = "form" | "validity" | "key" | "ready";
type Key = NonNullable<Account["key"]>;
/** "As before" exists only with a key to replace and with the end that it has. */
type KeyPlan =
  | { replaces: null; validity: KeyValidity }
  | { replaces: Key; keeps: string | null; validity: KeyValidity }
  | { replaces: Key; keeps: string; validity: "keep" };

/**
 * One dialog for the whole life of an account: create it, see its key once, change it, replace its key and delete it.
 * A step takes the place of the one before, so the focus never has to find its way between two dialogs.
 */
export function ServiceAccountDialog(props: {
  /** The object it was opened for. It never changes while the dialog is there. */
  object: CloudResourceRef;
  levels: readonly Level[];
  levelDescriptions?: Partial<Record<Level, string>>;
  /** Null for a new account. */
  account: Account | null;
  t: ServiceAccountWords;
  locale: string;
  /** Something changed, or somebody else changed it: reads the list again and answers what the account is now. */
  refresh: (id: string | undefined) => Promise<Account | undefined>;
  close: () => void;
}) {
  const toast = useToast();
  const phone = usePhone();
  const time = () => ({ t: props.t, locale: props.locale });
  const [account, setAccount] = createSignal(props.account);
  const [step, setStep] = createSignal<Step>("form");
  const [name, setName] = createSignal(props.account?.name ?? "");
  const [level, setLevel] = createSignal<Level | null>(props.account ? props.account.level : (props.levels[0] ?? null));
  const [withKey, setWithKey] = createSignal(true);
  /** What the person chose for the end of a new key, or null, and whether the step opened for a key without an end. */
  const [wanted, setWanted] = createSignal<{ validity: ValidityChoice | null; endless: boolean }>({ validity: null, endless: false });
  const choose = (validity: ValidityChoice) => setWanted((now) => ({ ...now, validity }));
  /** The end of a key that has no old one to follow: 90 days, or what the person chose. */
  const newValidity = (): KeyValidity => {
    const { validity } = wanted();
    return validity === null || validity === "keep" ? "90" : validity;
  };
  /**
   * The key that a new one takes the place of, and the end of the new one. Read from the account as it is now, because
   * somebody else can replace or delete the key while the step is open: what the field shows is what the request sends.
   */
  const plan = createMemo((): KeyPlan => {
    const { validity, endless } = wanted();
    const key = account()?.key;
    if (!key) return { replaces: null, validity: newValidity() };
    // The end of a key that is over is no end for a new one.
    const keeps = key.state === "expired" ? null : key.expiresAt;
    if (keeps && (validity === null || validity === "keep")) return { replaces: key, keeps, validity: "keep" };
    // Without an end only if the person chose that, or saw a key without one from the start.
    return { replaces: key, keeps, validity: validity === null && endless && !key.expiresAt ? "never" : newValidity() };
  });
  const [picture, setPicture] = createSignal(newPicture());
  const [pictureChanged, setPictureChanged] = createSignal(false);
  const [newKey, setNewKey] = createSignal<NewKey | null>(null);
  const [copied, setCopied] = createSignal(false);
  const [tried, setTried] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let nameInput: HTMLElement | undefined;
  /** Aborted when the dialog goes, also because the section shows another object: what it opened goes with it. */
  const gone = new AbortController();
  onCleanup(() => gone.abort());

  /** The mobile app may change an account, but it creates and deletes neither accounts nor keys. */
  const inApp = insideMobileApp();
  const managed = () => account()?.managedBy ?? null;
  const usable = () => account()?.status === "active";
  const image = () => {
    const known = account();
    return known ? accountImage(known) : pictureSource(picture());
  };
  const shownName = () => name().trim() || props.t.one;
  const dirty = () => {
    const known = account();
    if (managed()) return false;
    return known ? name().trim() !== known.name || level() !== known.level : name().trim() !== "" || pictureChanged();
  };

  /** The step that a press started from leaves the page, and the focus with it: it goes to the first control of the next. */
  const goTo = (next: Step) => {
    // An answer that comes late moves no focus in the dialog that somebody opened since.
    if (gone.signal.aborted) return;
    const frame = document.activeElement?.closest("[data-k2-part='Dialog']");
    setError(null);
    setStep(next);
    queueMicrotask(() => {
      const foot = "[data-slot='foot'] button:not(:disabled)";
      const body = ":is(button, input, [tabindex='0']):not(:disabled, [data-slot='head'] *, [data-slot='foot'] *)";
      const first = next === "form" ? null : frame?.querySelector<HTMLElement>(body);
      (first ?? frame?.querySelector<HTMLElement>(foot))?.focus();
    });
  };
  const goToKey = (key: NewKey) => {
    setCopied(false);
    setNewKey(key);
    goTo("key");
  };

  /** What the account is now. A field that the person left alone follows it, so Save never takes back somebody else's change. */
  const follow = (now: Account) => {
    const before = account();
    if (before && name() === before.name) setName(now.name);
    if (before && level() === before.level) setLevel(now.level);
    setAccount(now);
  };

  /** Shows the refusal, and what is true now: after an answer that got lost the change may have happened. */
  const refused = async (cause: Error) => {
    setError(refusalText(cause, props.t));
    const now = await props.refresh(account()?.id);
    if (!now) return;
    follow(now);
    // Disabled meanwhile, or waiting for its app: trying again gives no key, and the form says why.
    if (cause instanceof ServiceAccountError && step() === "validity" && !usable()) goTo("form");
  };
  function act<V = void>(run: (vars: V) => Promise<void>) {
    return mutation.create<void, V>({
      onBefore: () => setError(null),
      mutation: run,
      onError: (cause) => void refused(cause),
    });
  }

  const create = act<void>(async () => {
    const chosen = level();
    if (!chosen) return;
    const { kind, photo, built } = picture();
    const { routes, param } = await serviceAccountsOf(props.object);
    const json = {
      name: name().trim(),
      level: chosen,
      key: withKey() ? { expiresAt: validUntil(newValidity()) } : null,
      picture: pictureInput(kind === "photo" && photo ? { dataUrl: photo } : { built: built ?? randomRobotAvatar() }),
    };
    const made = await changed(json.key ? props.t.lostWithKey : props.t.lostAccount, async () =>
      (await accepted(routes.$post({ param, json }))).json(),
    );
    setAccount(made.account);
    if (made.key) goToKey({ token: made.key.token, from: "created" });
    else goTo("ready");
    void props.refresh(made.account.id);
  });
  const save = act<void>(async () => {
    const known = account();
    const chosen = level();
    if (!known) return;
    const { routes, param } = await serviceAccountsOf(props.object);
    const json = {
      ...(name().trim() === known.name ? {} : { name: name().trim() }),
      ...(chosen === null || chosen === known.level ? {} : { level: chosen }),
    };
    await changed(props.t.lostChange, () => accepted(routes[":accountId"].$patch({ param: { ...param, accountId: known.id }, json })));
    void props.refresh(known.id);
    props.close();
  });
  const makeKey = act<void>(async () => {
    const known = account();
    const next = plan();
    if (!known) return;
    const { routes, param } = await serviceAccountsOf(props.object);
    const at = { ...param, accountId: known.id };
    const made = next.replaces
      ? await changed(props.t.lostReplaced, async () =>
          (
            await accepted(
              routes[":accountId"].key[":keyId"].replace.$post({
                param: { ...at, keyId: next.replaces.id },
                json: next.validity === "keep" ? {} : { expiresAt: validUntil(next.validity) },
              }),
            )
          ).json(),
        )
      : await changed(props.t.lostKey, async () =>
          (await accepted(routes[":accountId"].key.$post({ param: at, json: { expiresAt: validUntil(next.validity) } }))).json(),
        );
    follow(made.account);
    goToKey({ token: made.key.token, from: next.replaces ? "replaced" : "added" });
    void props.refresh(known.id);
  });
  const deleteKey = act(async (key: { accountId: string; keyId: string }) => {
    const { routes, param } = await serviceAccountsOf(props.object);
    follow(
      await changed(props.t.lostChange, async () =>
        (await accepted(routes[":accountId"].key[":keyId"].$delete({ param: { ...param, ...key } }))).json(),
      ),
    );
    toast(props.t.keyDeleted, { status: "ok" });
    void props.refresh(key.accountId);
    goTo("form");
  });
  const remove = act(async (accountId: string) => {
    const { routes, param } = await serviceAccountsOf(props.object);
    await changed(props.t.lostChange, () => accepted(routes[":accountId"].$delete({ param: { ...param, accountId } })));
    toast(props.t.removed, { status: "ok" });
    void props.refresh(undefined);
    props.close();
  });
  const busy = () => [create, save, makeKey, deleteKey, remove].some((deed) => deed.loading());

  const submit = () => {
    setTried(true);
    if (nameProblem(name(), props.t)) return nameInput?.focus();
    if (account()) void save.mutate();
    else void create.mutate();
  };
  /** The offer to keep the end of a key that still works. */
  const keptEnd = () => {
    const next = plan();
    return next.replaces && next.keeps ? props.t.asBefore({ date: personDay(next.keeps, time()) }) : undefined;
  };
  const askForKey = () => {
    setWanted({ validity: null, endless: account()?.key?.expiresAt === null });
    goTo("validity");
  };
  const askToDeleteKey = async () => {
    const known = account();
    if (!known?.key) return;
    const agreed = await ask({
      title: props.t.deleteKeyTitle,
      description: props.t.deleteKeyText({ name: known.name }),
      confirm: props.t.deleteKeyConfirm,
      cancel: props.t.cancel,
      danger: true,
    });
    if (agreed) await deleteKey.mutate({ accountId: known.id, keyId: known.key.id });
  };
  const askToRemove = async () => {
    const known = account();
    if (!known) return;
    const agreed = await ask({
      title: props.t.removeTitle({ name: known.name }),
      description: props.t.removeText,
      confirm: props.t.remove,
      cancel: props.t.cancel,
      danger: true,
    });
    if (agreed) await remove.mutate(known.id);
  };

  const openPicture = async () => {
    const known = account();
    try {
      // The builder with its parts loads with the first press; no page needs it before.
      const { openProfilePictureDialog } = await import("../../account/ProfilePictureDialog");
      if (!known) {
        const next = (change: ProfilePictureState) => {
          setPicture(change);
          setPictureChanged(true);
          return Promise.resolve(change);
        };
        await openProfilePictureDialog({
          subject: "service_account",
          name: shownName(),
          signal: gone.signal,
          load: () => Promise.resolve(picture()),
          save: (change) => next(withChange(picture(), change)),
          deletePhoto: () => next({ ...picture(), kind: "built", hasPhoto: false, photo: null }),
        });
        return;
      }
      const { routes, param } = await serviceAccountsOf(props.object);
      const route = routes[":accountId"].avatar;
      const at = { param: { ...param, accountId: known.id } };
      const changed = await openProfilePictureDialog({
        subject: "service_account",
        name: known.name,
        signal: gone.signal,
        load: async () => (await accepted(route.$get(at))).json(),
        save: async (change) => {
          const json = pictureInput(change);
          if (!json) throw new Error(props.t.robotFailed);
          return (await accepted(route.$put({ ...at, json }))).json();
        },
        deletePhoto: async () => (await accepted(route.$delete(at))).json(),
      });
      if (!changed) return;
      setAccount((now) => now && { ...now, avatarHash: changed.avatarHash });
      void props.refresh(known.id);
    } catch {
      if (!gone.signal.aborted) toast(props.t.robotFailed, { status: "bad" });
    }
  };

  /** One question at a time, whoever asks it. While one is open the answer to another is no. */
  let asking = false;
  const ask = async (question: ConfirmOptions): Promise<boolean> => {
    if (asking) return false;
    asking = true;
    try {
      return await confirm({ ...question, signal: gone.signal });
    } finally {
      asking = false;
    }
  };
  const losesKey = () => step() === "key" && !copied();
  /** The one rule for every way out. What was typed in the form is still there behind a new key. */
  const losing = () => busy() || losesKey() || dirty();
  const mayLeave = async (): Promise<boolean> => {
    // The answer on its way may hold a new key.
    if (busy()) return false;
    if (!losing()) return true;
    return ask(
      losesKey()
        ? { title: props.t.loseTitle, description: props.t.loseText, confirm: props.t.lose, cancel: props.t.stay, danger: true }
        : { title: props.t.discardTitle, confirm: props.t.discard, cancel: props.t.back, danger: true },
    );
  };
  /** The dialog covers the page, so its address does not change until the person goes Back or Forward. */
  const openedAt = window.location.href;
  let agreed = false;
  protectUnsavedInput({
    dirty: losing,
    // Another tab or view of the same page takes the section away, and the dialog with it. The section cannot know which
    // address keeps it. The entry of the picture dialog has the same address and leaves nothing.
    leaves: (url) => url.href !== openedAt,
    confirm: async () => {
      agreed = await mayLeave();
      return agreed;
    },
  });
  // Back and Forward close the dialog, also when the page shows the same object at the other address. A page without page
  // swaps asks nothing before them, so there the dialog stays as long as it has something to lose.
  onCleanup(
    listenPopState(({ url }) => {
      if (url.href !== openedAt && (agreed || !losing())) props.close();
    }),
  );
  const leave = async () => {
    if (await mayLeave()) props.close();
  };
  /** The account was just created, with a key or without one. */
  const isNew = () => step() === "ready" || newKey()?.from === "created";
  /** After a new key of a known account its dialog comes back; a new account is done. */
  const done = async () => {
    const back = !isNew();
    if (losesKey() && !(await mayLeave())) return;
    setNewKey(null);
    if (back) goTo("form");
    else props.close();
  };

  const title = () => {
    if (isNew()) return props.t.ready({ name: account()?.name ?? shownName() });
    if (step() === "key") return props.t.newKey;
    if (step() === "validity") return account()?.key ? props.t.replaceTitle : props.t.newKeyTitle;
    return account() ? props.t.one : props.t.add;
  };

  const levels = () => {
    const words: Record<Level, [string, string]> = {
      read: [props.t.read, props.t.readMeta],
      write: [props.t.write, props.t.writeMeta],
      admin: [props.t.admin, props.t.adminMeta],
    };
    return props.levels.map((value) => ({
      value,
      label: words[value][0],
      meta: props.levelDescriptions?.[value] ?? words[value][1],
      picture: (
        <>
          <Picture.Sign icon="robot" />
          <Picture.Gap dotted />
          <Picture.Sign icon={LEVEL_ICONS[value]} color="var(--k2-app)" />
        </>
      ),
    }));
  };
  const accessRow = (value: Level | null, meta = (value && props.levelDescriptions?.[value]) ?? props.t.access) => (
    <Row icon={value ? LEVEL_ICONS[value] : "lock"} lines={[levelWords(value, props.t), meta]} />
  );
  const offered = (value: string | null) => props.levels.find((known) => known === value);
  /** The access was taken away elsewhere, or the type does not offer this level: the person gives it one that it offers. */
  const levelMissing = () => {
    const known = account();
    return known !== null && !offered(known.level);
  };

  const keyRow = () => {
    const key = account()?.key;
    if (!key)
      return (
        <Row
          icon="key"
          lines={[props.t.noKey, props.t.noKeyText]}
          end={
            <Show when={usable() && !inApp}>
              <Button variant="ghost" disabled={busy()} onClick={askForKey}>
                {props.t.createKeyShort}
              </Button>
            </Show>
          }
        />
      );
    return (
      <Row
        icon="key"
        lines={[
          keyEndLine(key, time()),
          key.lastUsedAt ? props.t.usedAlone({ when: usedWhen(key.lastUsedAt, time()) }) : props.t.neverUsedAlone,
        ]}
        end={
          <Show when={!inApp}>
            <Show when={usable()}>
              <Button variant="ghost" disabled={busy()} onClick={askForKey}>
                {props.t.replace}
              </Button>
            </Show>
            <Button variant="ghost" danger disabled={busy()} mutation={deleteKey} failed={false} action={askToDeleteKey}>
              {props.t.deleteKey}
            </Button>
          </Show>
        }
      />
    );
  };

  const form = () => (
    <>
      <Show when={account()?.status === "disabled"}>
        <Notice tone="warn" title={props.t.disabled}>
          {props.t.disabledText}
        </Notice>
      </Show>
      <Show when={account()?.status === "waiting"}>
        <Notice tone="note" title={props.t.waiting}>
          {props.t.waitingText}
        </Notice>
      </Show>
      <Canvas label={props.t.one}>
        <AccountFace
          image={image()}
          name={name()}
          words={props.t}
          error={tried() ? nameProblem(name(), props.t) : undefined}
          disabled={busy()}
          onName={setName}
          onRobot={() => void openPicture()}
          input={(input) => {
            nameInput = input;
          }}
        />
      </Canvas>
      <Show when={levelMissing()}>{accessRow(account()?.level ?? null, props.t.levelMissing)}</Show>
      <Show when={props.levels.length > 1 || levelMissing()} fallback={accessRow(level())}>
        <Field label={props.t.access}>
          <Choice
            cards
            name="service-account-level"
            label={props.t.access}
            value={offered(level())}
            disabled={busy()}
            onChange={(value) => setLevel(offered(value) ?? null)}
            options={levels()}
          />
        </Field>
      </Show>
      <Show when={account()} fallback={newKeyChoice()}>
        {keyRow()}
        <Show when={phone() && !inApp}>
          <DangerZone
            label={props.t.remove}
            items={[
              {
                title: props.t.remove,
                text: props.t.removeText,
                action: { label: props.t.deleteKey, danger: true, disabled: busy(), onClick: () => void askToRemove() },
              },
            ]}
          />
        </Show>
      </Show>
    </>
  );
  const newKeyChoice = () => (
    <>
      <Group icon="key" title={props.t.apiKey}>
        <Field.Row>
          <Field>
            <Check
              label={props.t.createKey}
              description={props.t.createKeyMeta}
              checked={withKey()}
              disabled={busy()}
              onChange={setWithKey}
            />
          </Field>
          <KeyValidityField t={props.t} value={plan().validity} disabled={!withKey() || busy()} onChange={choose} />
        </Field.Row>
      </Group>
      <Band tone="note" label={props.t.inHistory}>
        <Text type="meta" muted>
          {props.t.inHistory}
        </Text>
        <Row avatar={{ name: shownName(), image: image() }} lines={[shownName(), props.t.historyDeed]} time={props.t.justNow} />
      </Band>
    </>
  );
  /** An account that a Code or the app looks after: the same facts, and nothing to press. */
  const readOnly = (known: Account) => (
    <>
      <Row avatar={{ name: known.name, image: accountImage(known) }} lines={[known.name, props.t.belongsHere]} />
      {accessRow(known.level)}
      <Row
        icon={isCode(known) ? "code" : "apps"}
        lines={isCode(known) ? [codeWords(props.t.codeRuns, known, time()), props.t.codeRunsText] : [props.t.byApp, props.t.byAppText]}
      />
      <Show when={known.status === "disabled"}>
        <Notice tone="warn" title={props.t.disabled}>
          {props.t.disabledText}
        </Notice>
      </Show>
    </>
  );

  return (
    <Dialog
      title={title()}
      meta={step() === "form" && !account() ? props.t.createMeta : undefined}
      open
      wide={step() === "form" && !account()}
      busy={busy()}
      // Neither a key that nobody has copied nor something typed goes with a stray press outside.
      dismissible={step() !== "key" && !dirty()}
      onOpenChange={(open) => {
        if (!open) void leave();
      }}
      firstFocus={() => (account() ? undefined : nameInput)}
      status={
        <Show when={error()}>
          {(message) => (
            <Text tone="bad" icon="alert-circle">
              {message()}
            </Text>
          )}
        </Show>
      }
      footStart={
        <Show when={step() === "form" && account() && !managed() && !inApp}>
          <Button variant="text" danger disabled={busy()} mutation={remove} failed={false} action={askToRemove}>
            {props.t.remove}
          </Button>
        </Show>
      }
      foot={
        <Switch>
          <Match when={managed()}>
            <Button onClick={() => props.close()}>{props.t.close}</Button>
          </Match>
          <Match when={step() === "form"}>
            <Button disabled={busy()} onClick={() => void leave()}>
              {props.t.cancel}
            </Button>
            <Button
              variant="primary"
              disabled={account() !== null && !dirty()}
              mutation={account() ? save : create}
              failed={false}
              action={submit}
            >
              {account() ? props.t.save : props.t.create}
            </Button>
          </Match>
          <Match when={step() === "validity"}>
            <Button disabled={busy()} onClick={() => goTo("form")}>
              {props.t.back}
            </Button>
            <Button
              variant="primary"
              danger={account()?.key != null}
              mutation={makeKey}
              failed={false}
              action={() => void makeKey.mutate()}
            >
              {account()?.key ? props.t.replaceKey : props.t.createKey}
            </Button>
          </Match>
          <Match when={true}>
            <Button onClick={() => void done()}>{props.t.done}</Button>
          </Match>
        </Switch>
      }
    >
      <Switch>
        <Match when={managed() && account()}>{(known) => readOnly(known())}</Match>
        <Match when={step() === "form"}>{form()}</Match>
        <Match when={step() === "validity"}>
          <Text>{account()?.key ? props.t.replaceText : props.t.newKeyText({ name: account()?.name ?? "" })}</Text>
          <KeyValidityField t={props.t} value={plan().validity} disabled={busy()} onChange={choose} keep={keptEnd()} />
        </Match>
        <Match when={true}>
          <Canvas label={account()?.name ?? props.t.one}>
            <AccountPortrait image={image()} />
          </Canvas>
          <Show when={newKey()} fallback={<Text>{props.t.readyWithoutKey}</Text>}>
            {(key) => (
              <>
                <KeyOnce
                  t={props.t}
                  token={key().token}
                  hint={key().from === "replaced" ? props.t.onlyOnceReplaced : props.t.onlyOnce}
                  copied={copied()}
                  onCopied={() => setCopied(true)}
                />
                <Show when={key().from === "created"}>
                  <Row icon="circle-check" lines={[props.t.startsNow, props.t.startsNowMeta]} />
                </Show>
              </>
            )}
          </Show>
        </Match>
      </Switch>
    </Dialog>
  );
}
