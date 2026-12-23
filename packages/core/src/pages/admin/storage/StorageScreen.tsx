import type { AdminStorageBucket, StorageBucketAccess, StorageBucketUsage } from "@k2b/cloud/contracts/storage-buckets";
import { StorageBucketUsageSchema } from "@k2b/cloud/contracts/storage-buckets";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { formatDateTimeRelative } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Choice,
  Dialog,
  Empty,
  Facts,
  Failed,
  Field,
  Illustration,
  Inline,
  Input,
  type NavProps,
  Notice,
  Pane,
  Section,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import RegistryForm from "../_area/RegistryForm";
import type { SettingFieldDef } from "../settings/_components/setting-field";
import { readBucket, readStorageAdmin, StorageAdminError, storageAdminApi } from "./client";
import { type StorageAreaMessages, storageAreaMessages } from "./messages";
import {
  STORAGE_AREA_HREF,
  storageBucketEditHref,
  storageBucketHref,
  storageBucketName,
  storageBucketServer,
  storageBucketState,
  storageFailedLabel,
  storageFailureAdvice,
  storageFailureCause,
  storageKeysLabel,
  storagePackageLabel,
  storageStepLabel,
} from "./presentation";

/**
 * What the address opens: nothing chosen (the list alone), a bucket (`edit` for its form), the form for a new one, or
 * an unknown ID.
 */
export type StorageSelection =
  | { kind: "none" }
  | { kind: "new" }
  | { kind: "bucket"; bucket: AdminStorageBucket; edit: boolean }
  | { kind: "unknown" };

const CONNECTION_KEYS = ["storage.endpoint", "storage.region", "storage.bucket", "storage.access_key_id", "storage.secret_access_key"];

type Draft = {
  name: string;
  access: StorageBucketAccess;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};
const draftOf = (bucket: AdminStorageBucket | null): Draft => ({
  name: bucket?.name ?? "",
  access: bucket?.access ?? "inherit",
  endpoint: bucket?.access === "own" ? (bucket.endpoint ?? "") : "",
  region: bucket?.access === "own" ? (bucket.region ?? "") : "",
  bucket: bucket?.bucket ?? "",
  accessKeyId: "",
  secretAccessKey: "",
});

/** The words of the page in the reader's language and their times in the reader's zone, alike on server and browser. */
type Words = {
  t: StorageAreaMessages;
  /** A moment with day and time: "3. Dez., 14:12". */
  time: (iso: string) => string;
  /** A day: "2. Dez.". */
  day: (iso: string) => string;
  /** How long ago, measured from the moment the server rendered the page: "vor 6 Min.", "gestern, 18:20". */
  ago: (iso: string) => string;
};

/** Tests a bucket and opens `next` with the fresh result; the toast says when it is reachable. */
const useTest = (words: () => Words, next: (bucket: AdminStorageBucket) => string) => {
  const toast = useToast();
  return mutation.create({
    mutation: async ([id]: [id: string], { abortSignal }) => {
      try {
        const bucket = await readBucket(
          await storageAdminApi.buckets[":id"].test.$post({ param: { id } }, { init: { signal: abortSignal } }),
          words().t.testFailed,
        );
        if (bucket.check.state === "ok") toast(words().t.testOk, { status: "ok" });
        return swapPage(next(bucket));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        toast(failure instanceof Error && failure.message ? failure.message : words().t.testFailed, { status: "bad" });
        throw failure;
      }
    },
  });
};

/** The list stays where it is: the address the reader looks at now. */
const here = () => `${window.location.pathname}${window.location.search}`;

/** A bucket's state at its row: a failure names its step in red, an untested one stays quiet; each can be tested there. */
const StateCell = (props: { words: Words; bucket: AdminStorageBucket; deed: boolean }) => {
  const t = () => props.words.t;
  const test = useTest(
    () => props.words,
    () => here(),
  );
  const state = () => storageBucketState(props.bucket);
  const button = (label: string, icon: string) => (
    <Show when={props.deed}>
      {" "}
      <Button variant="text" icon={icon} mutation={test} failed={false} action={() => void test.mutate([props.bucket.id])}>
        {label}
      </Button>
    </Show>
  );
  return (
    <Switch>
      <Match when={state() === "failed"}>
        <Text tone="bad">{storageFailedLabel(t(), props.bucket.check.step)}</Text>
        {button(t().testAgain, "refresh")}
      </Match>
      <Match when={state() === "untested"}>
        <Text muted>{t().stateUntested}</Text>
        {button(t().testShort, "player-play")}
      </Match>
      <Match when={state() === "removed"}>
        <Text muted>{t().removedOnDay({ day: props.bucket.removedAt ? props.words.day(props.bucket.removedAt) : "" })}</Text>
      </Match>
      <Match when={state() === "ok"}>{t().stateOk}</Match>
    </Switch>
  );
};

/** The bucket's name; the default bucket says it is built in, a removed one stays grey. */
const NameCell = (props: { t: StorageAreaMessages; bucket: AdminStorageBucket }) => (
  <Show when={!props.bucket.removedAt} fallback={<Text muted>{props.bucket.name}</Text>}>
    {storageBucketName(props.t, props.bucket)}
    <Show when={props.bucket.isDefault}>
      <Text muted>{` · ${props.t.builtIn}`}</Text>
    </Show>
  </Show>
);

/** Which apps have data in a bucket, by their names. It is read from the bucket on request, so the page never waits for it. */
const UsedBy = (props: {
  t: StorageAreaMessages;
  id: string;
  appNames: Record<string, string>;
  onLoaded: (usage: StorageBucketUsage | null) => void;
}) => {
  const [requested, setRequested] = createSignal(false);
  const usage = query.create({
    source: () => props.id,
    enabled: requested,
    load: async (id, { abortSignal }) => {
      try {
        const value = await readStorageAdmin(
          await storageAdminApi.buckets[":id"].usage.$get({ param: { id } }, { init: { signal: abortSignal } }),
          StorageBucketUsageSchema,
          "usage",
        );
        props.onLoaded(value);
        return { id, value };
      } catch (failure) {
        if (!abortSignal.aborted) props.onLoaded(null);
        throw failure;
      }
    },
  });
  const value = () => (usage.data()?.id === props.id ? usage.data()?.value : undefined);
  const loading = () => usage.loading() || usage.refreshing();
  const load = async () => {
    if (!requested()) setRequested(true);
    else await usage.refresh();
  };
  return (
    <Section
      title={props.t.usedBy}
      actions={requested() ? undefined : [{ label: props.t.usageShow, icon: "eye", onClick: () => void load() }]}
    >
      <Switch>
        <Match when={usage.error() && !loading()}>
          <Failed text={props.t.usageFailed} onRetry={() => void load()} />
        </Match>
        <Match when={value()}>
          {(found) => (
            <Show when={found().packages.length > 0} fallback={<Empty quiet text={props.t.usageNone} />}>
              <Inline>
                <For each={found().packages}>{(app) => <Chip tag>{storagePackageLabel(props.appNames, app)}</Chip>}</For>
                <Show when={found().truncated}>
                  <Text muted>{props.t.usageMore}</Text>
                </Show>
              </Inline>
            </Show>
          )}
        </Match>
        <Match when={loading()}>
          <Text muted>{props.t.usageLoading}</Text>
        </Match>
      </Switch>
    </Section>
  );
};

/**
 * An open bucket as the mockup reads it: its last test when it failed or is missing, its connection, which apps use
 * it and who changed it last. Its form opens with "Bearbeiten"; "Entfernen" asks once and names the apps it knows.
 */
const BucketView = (props: {
  words: Words;
  bucket: AdminStorageBucket;
  base: AdminStorageBucket | undefined;
  appNames: Record<string, string>;
}) => {
  const t = () => props.words.t;
  const toast = useToast();
  const bucket = () => props.bucket;
  const [usage, setUsage] = createSignal<StorageBucketUsage | null | undefined>(undefined);
  const test = useTest(
    () => props.words,
    (tested) => storageBucketHref(tested.id),
  );
  const run = () => void test.mutate([bucket().id]);
  const names = (list: string[]) => list.map((app) => storagePackageLabel(props.appNames, app)).join(", ");
  const removeMutation = mutation.create({
    onBefore: () => ({ intent: { bucket: bucket(), usage: usage() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const stored = intent.bucket;
      const known = intent.usage;
      const where =
        known === undefined || known === null
          ? t().removeUsageUnknown
          : known.packages.length
            ? t().removeUsage({ list: names(known.packages) + (known.truncated ? `, ${t().usageMore}` : "") })
            : t().removeUsageNone;
      // k2b-ui gap: a destructive question asks with a red button once #4275 lands (danger: true).
      const confirmed = await Dialog.confirm({
        title: t().removeTitle({ name: stored.name }),
        description: [t().removeLead, where, t().removeLimits, t().removeReserved].join(" "),
        confirm: t().remove,
      });
      if (!confirmed) return;

      try {
        await readBucket(
          await storageAdminApi.buckets[":id"].$delete({ param: { id: stored.id } }, { init: { signal: abortSignal } }),
          t().saveFailed,
        );
        toast(t().removedOk({ name: stored.name }), { status: "ok" });
        return swapPage(storageBucketHref(stored.id));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        toast(failure instanceof Error && failure.message ? failure.message : t().saveFailed, { status: "bad" });
        throw failure;
      }
    },
  });
  const changed = () => {
    const at = bucket().updatedAt;
    return at ? [bucket().updatedBy?.name, props.words.time(at)].filter(Boolean).join(" · ") : null;
  };
  return (
    <Pane
      detail
      label={storageBucketName(t(), bucket())}
      back={{ label: t().area, href: STORAGE_AREA_HREF }}
      head={
        <Bar
          start={<Text type="body">{storageBucketName(t(), bucket())}</Text>}
          end={
            <>
              <Button variant="ghost" href={storageBucketEditHref(bucket().id)}>
                {t().edit}
              </Button>
              <Show when={!bucket().isDefault}>
                <Button variant="ghost" mutation={removeMutation} failed={false} action={() => void removeMutation.mutate()}>
                  {t().remove}
                </Button>
              </Show>
              <Button variant="ghost" icon="x" closes label={t().close} href={STORAGE_AREA_HREF} />
            </>
          }
        />
      }
    >
      <Switch>
        <Match when={bucket().check.state === "failed"}>
          <Notice
            tone="bad"
            title={[
              t().failedNotice({ step: storageStepLabel(t(), bucket().check.step) }),
              bucket().check.code ? `(${bucket().check.code})` : "",
            ]
              .filter(Boolean)
              .join(" ")}
            actions={[{ label: t().testAgain, icon: "refresh", onClick: run, disabled: test.loading() }]}
          >
            {[
              bucket().check.checkedAt ? props.words.ago(bucket().check.checkedAt!) : "",
              bucket().check.message ? storageFailureCause(t(), bucket().check.code) : null,
              storageFailureAdvice(t(), bucket().check.step),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Notice>
        </Match>
        <Match when={bucket().check.state === "untested"}>
          <Notice tone="note" actions={[{ label: t().testShort, icon: "player-play", onClick: run, disabled: test.loading() }]}>
            {t().untestedNotice}
          </Notice>
        </Match>
      </Switch>
      <Section
        title={t().connection}
        // a reachable bucket can be tested again where its connection stands; a failed or untested one has its band
        actions={
          bucket().check.state === "ok"
            ? [{ label: t().testShort, icon: "player-play", onClick: run, disabled: test.loading() }]
            : undefined
        }
      >
        <Facts
          items={[
            { label: t().server, value: storageBucketServer(t(), bucket(), props.base) },
            { label: t().regionFact, value: (bucket().access === "inherit" ? props.base?.region : bucket().region) ?? "" },
            { label: t().s3Bucket, value: bucket().bucket },
            { label: t().keys, value: storageKeysLabel(t(), bucket(), true) },
            { label: t().id, value: bucket().id, mono: true, copy: bucket().id },
          ]}
        />
      </Section>
      <UsedBy t={t()} id={bucket().id} appNames={props.appNames} onLoaded={setUsage} />
      <Show when={changed()}>
        {(text) => (
          <Section title={t().history}>
            <Facts items={[{ label: t().changed, value: text() }]} />
          </Section>
        )}
      </Show>
    </Pane>
  );
};

/** A further bucket's form: add it, change it, or restore it after it was removed. Saving opens its view again. */
const BucketForm = (props: { t: StorageAreaMessages; bucket: AdminStorageBucket | null; time: (iso: string) => string }) => {
  const t = () => props.t;
  const toast = useToast();
  const [base, setBase] = createSignal<AdminStorageBucket | null>(props.bucket);
  const [draft, setDraft] = createSignal<Draft>(draftOf(props.bucket));
  const saving = () => saveMutation.loading() || restoreMutation.loading();
  const [error, setError] = createSignal("");
  const [fieldErrors, setFieldErrors] = createSignal<Partial<Record<keyof Draft, string>>>({});
  const [conflict, setConflict] = createSignal<AdminStorageBucket | null>(null);
  const isNew = () => base() === null;
  const removed = () => Boolean(base()?.removedAt);
  const hasKeys = () => base()?.access === "own" && base()?.hasCredentials === true;
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    const cleared = { ...fieldErrors() };
    for (const key of Object.keys(patch) as (keyof Draft)[]) delete cleared[key];
    setFieldErrors(cleared);
  };
  const dirty = () => {
    const current = draft();
    return (
      JSON.stringify({ ...current, accessKeyId: "", secretAccessKey: "" }) !== JSON.stringify(draftOf(base())) ||
      !!current.accessKeyId ||
      !!current.secretAccessKey
    );
  };
  // Keys are needed to add an own bucket, to switch to own keys, and to restore an own bucket.
  const keysNeeded = () => draft().access === "own" && !hasKeys();
  const missing = (): Partial<Record<keyof Draft, string>> => {
    const current = draft();
    const required: (keyof Draft)[] = ["name", "bucket"];
    if (current.access === "own") required.push("endpoint", "region");
    if (keysNeeded()) required.push("accessKeyId", "secretAccessKey");
    return Object.fromEntries(required.filter((key) => !current[key].trim()).map((key) => [key, t().required]));
  };
  const fail = (failure: unknown, fallback: string) => {
    if (failure instanceof StorageAdminError && failure.code === "storage_bucket_conflict" && failure.current)
      return void setConflict(failure.current);
    if (failure instanceof StorageAdminError && failure.code === "storage_bucket_name_taken") {
      // A removed bucket shows no name field; restoring says what to rename first.
      if (removed()) setError(t().nameTakenRestore);
      else setFieldErrors({ ...fieldErrors(), name: t().nameTaken });
      return;
    }
    setError(failure instanceof Error && failure.message ? failure.message : fallback);
  };
  const saveMutation = mutation.create({
    onBefore: () => ({ intent: { draft: draft(), base: base() } }),
    mutation: async ([revision]: [revision: number | null], { abortSignal, intent }) => {
      const errors = missing();
      if (Object.keys(errors).length) return void setFieldErrors(errors);

      setError("");
      const current = intent.draft;
      try {
        const keys = {
          ...(current.accessKeyId.trim() ? { accessKeyId: current.accessKeyId.trim() } : {}),
          ...(current.secretAccessKey ? { secretAccessKey: current.secretAccessKey } : {}),
        };
        const stored = intent.base;
        const bucket =
          stored === null
            ? await readBucket(
                await storageAdminApi.buckets.$post(
                  {
                    json:
                      current.access === "inherit"
                        ? { access: "inherit", name: current.name, bucket: current.bucket }
                        : {
                            access: "own",
                            name: current.name,
                            endpoint: current.endpoint,
                            region: current.region,
                            bucket: current.bucket,
                            accessKeyId: current.accessKeyId.trim(),
                            secretAccessKey: current.secretAccessKey,
                          },
                  },
                  { init: { signal: abortSignal } },
                ),
                t().saveFailed,
              )
            : await readBucket(
                await storageAdminApi.buckets[":id"].$put(
                  {
                    param: { id: stored.id },
                    json:
                      current.access === "inherit"
                        ? { access: "inherit", revision: revision ?? 1, name: current.name, bucket: current.bucket }
                        : {
                            access: "own",
                            revision: revision ?? 1,
                            name: current.name,
                            endpoint: current.endpoint,
                            region: current.region,
                            bucket: current.bucket,
                            ...keys,
                          },
                  },
                  { init: { signal: abortSignal } },
                ),
                t().saveFailed,
              );
        if (bucket.check.state === "ok") toast(stored === null ? t().createdOk({ name: bucket.name }) : t().saved, { status: "ok" });
        else toast(stored === null ? t().createdFailed({ name: bucket.name }) : t().saved, { status: stored === null ? "bad" : "ok" });
        return swapPage(storageBucketHref(bucket.id));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        fail(failure, t().saveFailed);
        throw failure;
      }
    },
  });
  const save = async (revision = base()?.revision ?? null) => saveMutation.mutate([revision]);
  const restoreMutation = mutation.create({
    onBefore: () => ({ intent: { base: base(), keysNeeded: keysNeeded(), draft: draft() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const stored = intent.base;
      if (!stored) return;
      if (intent.keysNeeded) {
        const errors = Object.fromEntries(
          (["accessKeyId", "secretAccessKey"] as const).filter((key) => !intent.draft[key].trim()).map((key) => [key, t().required]),
        );
        if (Object.keys(errors).length) return void setFieldErrors(errors);
      }

      setError("");
      try {
        const bucket = await readBucket(
          await storageAdminApi.buckets[":id"].restore.$post(
            {
              param: { id: stored.id },
              json:
                stored.access === "own"
                  ? { accessKeyId: intent.draft.accessKeyId.trim(), secretAccessKey: intent.draft.secretAccessKey }
                  : {},
            },
            { init: { signal: abortSignal } },
          ),
          t().saveFailed,
        );
        toast(t().restoredOk({ name: bucket.name }), { status: "ok" });
        return swapPage(storageBucketHref(bucket.id));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        fail(failure, t().saveFailed);
        throw failure;
      }
    },
  });
  const restore = async () => restoreMutation.mutate();
  const keyFields = () => (
    <>
      <Field
        name="accessKeyId"
        label={t().accessKeyId}
        hint={hasKeys() && !removed() ? t().keyStored : t().keyNeeded}
        error={fieldErrors().accessKeyId}
      >
        <Input
          value={draft().accessKeyId}
          placeholder={hasKeys() && !removed() ? t().storedPlaceholder : "GK…"}
          disabled={saving()}
          onInput={(accessKeyId) => update({ accessKeyId })}
        />
      </Field>
      <Field
        name="secretAccessKey"
        label={t().secretAccessKey}
        hint={hasKeys() && !removed() ? t().keyStored : t().keyNeeded}
        error={fieldErrors().secretAccessKey}
      >
        <Input
          type="password"
          value={draft().secretAccessKey}
          placeholder={hasKeys() && !removed() ? t().storedPlaceholder : ""}
          disabled={saving()}
          onInput={(secretAccessKey) => update({ secretAccessKey })}
        />
      </Field>
    </>
  );
  return (
    <>
      <Show when={removed() ? base() : undefined}>
        {(bucket) => (
          <Notice tone="note" title={`${t().removedOn} ${bucket().removedAt ? props.time(bucket().removedAt!) : ""}.`}>
            {t().removedDetail}
          </Notice>
        )}
      </Show>
      <Show when={conflict()}>
        {(current) => (
          <Notice
            tone="warn"
            title={current().updatedBy ? t().conflictTitle({ name: current().updatedBy?.name ?? "" }) : t().conflictTitleUnknown}
            actions={[
              {
                label: t().takeTheirs,
                onClick: () => {
                  setBase(current());
                  setDraft(draftOf(current()));
                  setConflict(null);
                },
              },
              {
                label: t().keepMine,
                onClick: () => {
                  setBase(current());
                  setConflict(null);
                  void save(current().revision);
                },
              },
            ]}
          >
            {t().conflictDetail}
          </Notice>
        )}
      </Show>
      <Show when={error()}>
        <Notice tone="bad" title={t().saveFailed}>
          {error()}
        </Notice>
      </Show>
      <Show
        when={!removed()}
        fallback={
          <Section icon="history" title={t().lastTarget} summary={base()?.access === "own" ? t().restoreKeys : t().restoreHelp}>
            <Facts
              items={[
                { label: t().id, value: base()?.id ?? "", mono: true, copy: base()?.id },
                { label: t().endpoint, value: base()?.access === "inherit" ? t().likeDefault : (base()?.endpoint ?? "") },
                { label: t().bucket, value: base()?.bucket ?? "" },
              ]}
            />
            <Show when={base()?.access === "own"}>{keyFields()}</Show>
            <Bar
              end={
                <Button variant="primary" mutation={restoreMutation} failed={false} action={() => void restore()}>
                  {t().restore}
                </Button>
              }
            />
          </Section>
        }
      >
        <Section icon="id" title={t().identity} summary={t().identityHelp}>
          <Field name="name" label={t().name} hint={t().nameHelp} error={fieldErrors().name} required>
            <Input value={draft().name} placeholder={t().namePlaceholder} disabled={saving()} onInput={(name) => update({ name })} />
          </Field>
          <Show
            when={base()}
            fallback={
              <Text type="meta" muted>
                {t().idAfterCreate}
              </Text>
            }
          >
            {(bucket) => <Facts items={[{ label: t().id, value: bucket().id, mono: true, copy: bucket().id }]} />}
          </Show>
        </Section>
        <Section icon="plug-connected" title={t().connection} summary={isNew() ? t().afterCreate : undefined}>
          <Field name="access" label={t().access} hint={draft().access === "inherit" ? t().inheritHelp : t().ownHelp}>
            <Choice
              name="access"
              value={draft().access}
              disabled={saving()}
              options={[
                { value: "inherit", label: t().inherit },
                { value: "own", label: t().own },
              ]}
              onChange={(value) => update({ access: value === "own" ? "own" : "inherit" })}
            />
          </Field>
          <Show when={draft().access === "own"}>
            <Field name="endpoint" label={t().endpoint} hint={t().endpointHelp} error={fieldErrors().endpoint}>
              <Input
                type="url"
                value={draft().endpoint}
                placeholder="https://s3.example.org"
                disabled={saving()}
                onInput={(endpoint) => update({ endpoint })}
              />
            </Field>
            <Field name="region" label={t().region} hint={t().regionHelp} error={fieldErrors().region}>
              <Input value={draft().region} placeholder="garage" disabled={saving()} onInput={(region) => update({ region })} />
            </Field>
          </Show>
          <Field name="bucket" label={t().bucket} hint={isNew() ? t().bucketHelp : t().targetChange} error={fieldErrors().bucket}>
            <Input value={draft().bucket} placeholder="cloud-archive" disabled={saving()} onInput={(bucket) => update({ bucket })} />
          </Field>
          <Show when={draft().access === "own"}>{keyFields()}</Show>
          <Text type="meta" muted>
            {t().backup}
          </Text>
          <Bar
            end={
              <Button
                variant="primary"
                disabled={(!isNew() && !dirty()) || !!conflict()}
                mutation={saveMutation}
                busy={restoreMutation.loading()}
                failed={false}
                action={() => void save()}
              >
                {isNew() ? t().create : t().save}
              </Button>
            }
          />
        </Section>
      </Show>
    </>
  );
};

/** The default bucket's form: its connection and limits are the storage settings. */
const DefaultForm = (props: { t: StorageAreaMessages; entries: SettingFieldDef[] }) => (
  <RegistryForm
    groups={["storage", "previews"]}
    sections={[
      { title: props.t.connection, keys: CONNECTION_KEYS },
      {
        title: props.t.limits,
        description: props.t.maxSize,
        keys: ["storage.max_object_bytes", "storage.deleted_object_retention_days", "previews.max_bytes"],
      },
    ]}
    entries={props.entries}
    reloadAfter={CONNECTION_KEYS}
  />
);

export type StorageScreenProps = {
  nav: NavProps;
  /** `null` when the list could not be read. */
  items: AdminStorageBucket[] | null;
  selection: StorageSelection;
  /** The storage settings that configure the default bucket. */
  defaultEntries: SettingFieldDef[];
  /** App names by app ID, so "Genutzt von" names apps as people know them. */
  appNames: Record<string, string>;
  documentationHref?: string;
  /** The reader's time zone, so the server and the browser word times alike. */
  timeZone: string;
  /** When the server rendered the page; "vor 6 Min." counts from it, so the browser's first picture is the server's. */
  now: string;
};

/**
 * Storage on v2 after the approved mockup (admin-aufwertung v8): every bucket with where it lives, its keys, its last
 * test and its state, a failed or untested one testable at its row; the open bucket beside a narrower list. What is
 * open lives in the address (`?bucket=`, `&edit=1` for its form).
 */
export default function StorageScreen(props: StorageScreenProps) {
  const locale = useLocale();
  const t = () => storageAreaMessages.resolve([locale()]).t;
  const words = (): Words => ({
    t: t(),
    time: (iso) =>
      new Intl.DateTimeFormat(locale(), {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: props.timeZone,
      }).format(new Date(iso)),
    day: (iso) => new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: props.timeZone }).format(new Date(iso)),
    ago: (iso) => {
      const text = formatDateTimeRelative(iso, { locale: locale(), timeZone: props.timeZone, base: props.now, style: "short" });
      // the short form leads a line with an upper-case letter; here it stands inside one, so today and yesterday
      // read "vor 3 Std." and "gestern, 18:20", while a weekday or date keeps its own case
      const day = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: props.timeZone }).format(date);
      const today = day(new Date(props.now));
      const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      const near = [today, yesterday].includes(day(new Date(iso)));
      return near ? text.charAt(0).toLocaleLowerCase(locale()) + text.slice(1) : text;
    },
  });
  const formTime = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short", timeZone: props.timeZone }).format(new Date(iso));
  const items = () => props.items ?? [];
  const base = () => items().find((bucket) => bucket.isDefault);
  const open = (): AdminStorageBucket | null => (props.selection.kind === "bucket" ? props.selection.bucket : null);
  const opened = () => props.items !== null && props.selection.kind !== "none";
  const currentKey = () => open()?.id;
  const add = { label: t().add, icon: "plus", href: storageBucketHref("new") };
  const lastTest = (bucket: AdminStorageBucket) =>
    !bucket.removedAt && bucket.check.checkedAt ? words().ago(bucket.check.checkedAt) : <Text muted={!!bucket.removedAt}>–</Text>;

  /**
   * A pane with a form or a message: its title, and one way back to where the reader came from (the bucket's view while
   * editing it, the list otherwise): the × on a wide screen, the way back named after that place on the phone.
   */
  const formPane = (title: string, back: { label: string; href: string }, body: JSX.Element) => (
    <Pane
      detail
      label={title}
      back={back}
      head={
        <Bar start={<Text type="body">{title}</Text>} end={<Button variant="ghost" icon="x" closes label={t().close} href={back.href} />} />
      }
    >
      {body}
    </Pane>
  );
  const detail = (): JSX.Element => {
    const selection = props.selection;
    if (props.items === null || selection.kind === "none") return undefined;
    const list = { label: t().area, href: STORAGE_AREA_HREF };
    if (selection.kind === "unknown")
      return formPane(
        t().unknownTitle,
        list,
        <Empty illustration={<Illustration name="missing" />} text={t().unknownDetail} inlineAction={list} />,
      );
    if (selection.kind === "new") return formPane(t().newBucket, list, <BucketForm t={t()} bucket={null} time={formTime} />);
    const bucket = selection.bucket;
    const name = storageBucketName(t(), bucket);
    if (bucket.removedAt) return formPane(name, list, <BucketForm t={t()} bucket={bucket} time={formTime} />);
    if (selection.edit)
      return formPane(
        name,
        // cancelling an edit returns to the bucket it edits, on the phone as on a wide screen
        { label: name, href: storageBucketHref(bucket.id) },
        bucket.isDefault ? <DefaultForm t={t()} entries={props.defaultEntries} /> : <BucketForm t={t()} bucket={bucket} time={formTime} />,
      );
    return <BucketView words={words()} bucket={bucket} base={base()} appNames={props.appNames} />;
  };

  return (
    <AdminWorkspace
      nav={props.nav}
      // a detail column only while something is open: no empty half (identity rule 5)
      detail={opened() ? 480 : undefined}
      // on the phone the main action floats over the list only; an open entry is a page of its own without it
      primary={opened() ? undefined : add}
    >
      <Pane.Split>
        <Pane
          label={t().area}
          // the deeds end the list's title row ("5 Buckets … +"), never a head row of their own
          head={
            <Bar
              end={
                <>
                  <Show when={props.documentationHref}>
                    {(href) => <Button variant="ghost" icon="book" label={t().documentation} href={href()} />}
                  </Show>
                  <Button variant="primary" icon="plus" label={t().add} href={add.href} floats />
                </>
              }
            />
          }
          // the list keeps its width beside an open bucket and takes the room while none is open (identity rule 5)
          width={opened() ? { min: 360, default: 620 } : undefined}
          scrollKey="admin-storage"
          status={<StatusRow lead={t().bucketCount({ count: items().length })} />}
        >
          <Show
            when={props.items !== null}
            fallback={
              <Failed illustration={<Illustration name="error" />} text={t().loadFailed} onRetry={() => void swapPage(STORAGE_AREA_HREF)} />
            }
          >
            <Table
              virtual={{ lines: 1 }}
              label={t().area}
              rows={items()}
              rowKey={(row) => row.id}
              current={currentKey()}
              open={(row) => ({ href: storageBucketHref(row.id) })}
              empty={{
                illustration: <Illustration name="welcome" />,
                text: t().noBuckets,
                inlineAction: { label: t().noBucketsAct, href: add.href },
              }}
              phone={(row) => ({
                lines: [
                  <NameCell t={t()} bucket={row} />,
                  row.removedAt ? (
                    <Text muted>{storageBucketServer(t(), row, base(), true)}</Text>
                  ) : (
                    <>
                      <StateCell words={words()} bucket={row} deed={false} />
                      {row.check.checkedAt ? ` · ${words().ago(row.check.checkedAt)}` : ""}
                    </>
                  ),
                ],
              })}
              columns={
                opened()
                  ? [
                      { title: t().colBucket, rest: true, cell: (row) => <NameCell t={t()} bucket={row} /> },
                      { title: t().lastTest, width: { min: 110, default: 120 }, cell: lastTest },
                      {
                        title: t().state,
                        width: { min: 200, default: 240 },
                        // beside an open bucket only a first test fits at the row; a failed one is tested again in its view
                        cell: (row) => (
                          <StateCell
                            words={words()}
                            bucket={row}
                            deed={row.id !== currentKey() && storageBucketState(row) === "untested"}
                          />
                        ),
                      },
                    ]
                  : [
                      { title: t().colBucket, width: { min: 150, default: 180 }, cell: (row) => <NameCell t={t()} bucket={row} /> },
                      {
                        title: t().where,
                        rest: true,
                        cell: (row) =>
                          row.removedAt ? (
                            <Text muted>{storageBucketServer(t(), row, base(), true)}</Text>
                          ) : (
                            storageBucketServer(t(), row, base(), true)
                          ),
                      },
                      {
                        title: t().keys,
                        width: { min: 110, default: 120 },
                        cell: (row) =>
                          row.removedAt ? <Text muted>{storageKeysLabel(t(), row, false)}</Text> : storageKeysLabel(t(), row, false),
                      },
                      { title: t().lastTest, width: { min: 120, default: 130 }, cell: lastTest },
                      {
                        title: t().state,
                        width: { min: 330, default: 340 },
                        cell: (row) => <StateCell words={words()} bucket={row} deed />,
                      },
                    ]
              }
            />
            <Show when={items().length > 0 && items().every((bucket) => bucket.isDefault)}>
              <Text muted>{t().noFurther}</Text>
            </Show>
          </Show>
        </Pane>
        {detail()}
      </Pane.Split>
    </AdminWorkspace>
  );
}
