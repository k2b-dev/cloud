import { Choice, Field, Notice, Picture, Row } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { CloudResourceRef } from "../../contracts/capabilities";
import type { AccountHome, HomeAccount } from "./account-home";
import { accountImage, codeWords, isCode, levelWords } from "./account-words";
import { type Account, accepted, LARGEST_PAGE, type Level, serviceAccountsOf } from "./api";
import type { ServiceAccountWords } from "./messages";

const LEVEL_ICONS: Record<Level, string> = { read: "eye", write: "pencil", admin: "settings" };

export const objectAccount = (account: Account) => ({ ...account, access: account.level });
const levelOf = ({ access }: Pick<HomeAccount, "access">): Level | null =>
  access === "read" || access === "write" || access === "admin" ? access : null;

/** The accounts of one object. They belong there, with a level that the person can change. */
export const objectHome = (props: {
  object: CloudResourceRef;
  levels: readonly Level[];
  readonly t: ServiceAccountWords;
  readonly locale: string;
  /** Runs after a request that creates or deletes an account, or changes its name or its level. */
  onChange?: () => void;
  accessNote?: (access: { accountId: string | null; level: Level }) => string | undefined;
  readonly levelDescriptions?: Partial<Record<Level, string>>;
}): AccountHome => {
  const { object, levels } = props;
  const time = () => ({ t: props.t, locale: props.locale });
  const changing = <T,>(run: () => Promise<T>): Promise<T> =>
    run().finally(() => {
      // On its own: if the page fails to follow, the person still gets the answer, which can hold a new key.
      queueMicrotask(() => props.onChange?.());
    });
  const offered = (value: string | null | undefined) => levels.find((known) => known === value);
  const accessRow = (value: Level | null, ...meta: [string] | [string, string]) => (
    <Row icon={value ? LEVEL_ICONS[value] : "lock"} lines={[levelWords(value, props.t), ...meta]} wrapMiddle />
  );
  /** A level that nobody can choose: what it means here, and below that how far it reaches at this account. */
  const fixedRow = (value: Level | null, note?: string) => {
    const description = value ? props.levelDescriptions?.[value] : undefined;
    return description && note ? accessRow(value, description, note) : accessRow(value, description ?? note ?? props.t.access);
  };
  const noteOf = (account: Pick<HomeAccount, "id" | "access">) => {
    const level = levelOf(account);
    return level ? props.accessNote?.({ accountId: account.id, level }) : undefined;
  };
  const options = () => {
    const words: Record<Level, [string, string]> = {
      read: [props.t.read, props.t.readMeta],
      write: [props.t.write, props.t.writeMeta],
      admin: [props.t.admin, props.t.adminMeta],
    };
    return levels.map((value) => ({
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
  const at = async (accountId: string) => {
    const { routes, param } = await serviceAccountsOf(object);
    return { route: routes[":accountId"], param: { ...param, accountId } };
  };

  return {
    get t() {
      return props.t;
    },
    get locale() {
      return props.locale;
    },
    now: () => new Date(),
    makesKeys: true,
    firstAccess: levels[0] ?? null,
    prepare: () => serviceAccountsOf(object),

    page: async (page) => {
      const { routes, param } = await serviceAccountsOf(object);
      const { items, pagination } = await (
        await accepted(routes.$get({ param, query: { page: String(page), per_page: LARGEST_PAGE } }))
      ).json();
      return { items: items.map(objectAccount), pagination };
    },
    create: async ({ access, ...account }) => {
      const level = offered(access);
      if (!level) throw new Error(props.t.failed);
      return changing(async () => {
        const { routes, param } = await serviceAccountsOf(object);
        const made = await (await accepted(routes.$post({ param, json: { ...account, level } }))).json();
        return { account: objectAccount(made.account), key: made.key };
      });
    },
    save: (id, { access, ...change }) =>
      changing(async () => {
        const level = offered(access);
        const { route, param } = await at(id);
        await accepted(route.$patch({ param, json: { ...change, ...(level ? { level } : {}) } }));
      }),
    createKey: async (id, json) => {
      const { route, param } = await at(id);
      const made = await (await accepted(route.key.$post({ param, json }))).json();
      return { account: objectAccount(made.account), key: made.key };
    },
    replaceKey: async (id, keyId, json) => {
      const { route, param } = await at(id);
      const made = await (await accepted(route.key[":keyId"].replace.$post({ param: { ...param, keyId }, json }))).json();
      return { account: objectAccount(made.account), key: made.key };
    },
    deleteKey: async (id, keyId) => {
      const { route, param } = await at(id);
      return objectAccount(await (await accepted(route.key[":keyId"].$delete({ param: { ...param, keyId } }))).json());
    },
    remove: (id) =>
      changing(async () => {
        const { route, param } = await at(id);
        await accepted(route.$delete({ param }));
      }),
    picture: (id) => ({
      load: async () => {
        const { route, param } = await at(id);
        return (await accepted(route.avatar.$get({ param }))).json();
      },
      save: async (json) => {
        const { route, param } = await at(id);
        return (await accepted(route.avatar.$put({ param, json }))).json();
      },
      deletePhoto: async () => {
        const { route, param } = await at(id);
        return (await accepted(route.avatar.$delete({ param }))).json();
      },
    }),

    AccessField: (field) => {
      /** The access was taken away elsewhere, or the type does not offer this level: the person gives it one that it offers. */
      const missing = () => field.account !== null && !offered(field.account.access);
      const note = () => {
        const level = offered(field.value);
        return level && props.accessNote?.({ accountId: field.account?.id ?? null, level });
      };
      return (
        <>
          <Show when={missing() && field.account}>{(known) => accessRow(levelOf(known()), props.t.levelMissing)}</Show>
          <Show when={levels.length > 1 || missing()} fallback={fixedRow(levelOf({ access: field.value }), note())}>
            <Field label={props.t.access} hint={note()}>
              <Choice
                cards
                name="service-account-level"
                label={props.t.access}
                value={offered(field.value)}
                disabled={field.disabled}
                onChange={(value) => field.onChange(offered(value) ?? null)}
                options={options()}
              />
            </Field>
          </Show>
        </>
      );
    },
    Preview: (shown) => (
      <Row avatar={{ name: shown.name, image: shown.image }} lines={[shown.name, props.t.historyDeed]} time={props.t.justNow} />
    ),
    Ready: (ready) => (
      <Show when={ready.withKey}>
        <Row icon="circle-check" lines={[props.t.startsNow, props.t.startsNowMeta]} />
      </Show>
    ),
    /** An account that a Code or the app looks after: the same facts, and nothing to press. */
    ReadOnly: (shown) => (
      <>
        <Row avatar={{ name: shown.account.name, image: accountImage(shown.account) }} lines={[shown.account.name, props.t.belongsHere]} />
        {fixedRow(levelOf(shown.account), noteOf(shown.account))}
        <Row
          icon={isCode(shown.account) ? "code" : "apps"}
          lines={
            isCode(shown.account)
              ? [codeWords(props.t.codeRuns, shown.account, time()), props.t.codeRunsText]
              : [props.t.byApp, props.t.byAppText]
          }
        />
        <Show when={shown.account.status === "disabled"}>
          <Notice tone="warn" title={props.t.disabled}>
            {props.t.disabledText}
          </Notice>
        </Show>
      </>
    ),
  };
};
