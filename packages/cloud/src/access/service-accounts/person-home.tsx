import { Choice, Field, Picture, Row } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { coreClient } from "../../clients/core";
import type { ServiceAccountAccess } from "../../contracts/shared";
import { HistoryActorName, historyActorFace } from "../../history/v2";
import type { AccountDraft, AccountHome } from "./account-home";
import { accepted, LARGEST_PAGE } from "./api";
import type { PersonAccountWords } from "./person-messages";

export type AccountPerson = { id: string; name: string; avatarHash?: string | null };

const isAccess = (value: string | null): value is ServiceAccountAccess => value === "own" || value === "owner";
/** Any id: the preview shows an account that does not exist yet. */
const PREVIEW_ID = "00000000-0000-4000-8000-000000000000";

const APPS = [
  { icon: "mail", color: "var(--k2-data-cyan)" },
  { icon: "note", color: "var(--k2-data-amber)" },
  { icon: "layout-kanban", color: "var(--k2-data-emerald)" },
  { icon: "folders", color: "var(--k2-data-blue)" },
] as const;
/** Four applications, and the robot at each one that the account opens. */
const AccessPicture = (props: { opens: (icon: string) => boolean }) => (
  <Picture.Row>
    {APPS.map(({ icon, color }) => (
      <Picture.Sign
        icon={icon}
        color={props.opens(icon) ? color : undefined}
        corner={props.opens(icon) ? <Picture.Seal icon="robot" /> : undefined}
      />
    ))}
  </Picture.Row>
);

/** The accounts of the signed-in person. What one may do is decided once, when it is created. */
export const personHome = (props: {
  person: AccountPerson;
  readonly t: PersonAccountWords;
  readonly locale: string;
  timeZone: string;
  now: () => Date;
  /** The emergency account gets no accounts and no keys. */
  makesKeys: boolean;
  /** False when the browser cannot keep the draft. Then the person is still here. */
  signInAgain: (draft: AccountDraft) => boolean;
}): AccountHome => {
  const routes = coreClient.me["service-accounts"];
  const at = (id: string) => ({ param: { id } });
  return {
    get t() {
      return props.t;
    },
    get locale() {
      return props.locale;
    },
    now: props.now,
    timeZone: props.timeZone,
    makesKeys: props.makesKeys,
    firstAccess: "own",

    page: async (page) => (await accepted(routes.$get({ query: { page: String(page), per_page: LARGEST_PAGE } }))).json(),
    create: async ({ access, ...account }) =>
      (await accepted(routes.$post({ json: { ...account, access: isAccess(access) ? access : "own" } }))).json(),
    save: (id, { name = "" }) => accepted(routes[":id"].$patch({ ...at(id), json: { name } })),
    createKey: async (id, json) => (await accepted(routes[":id"].keys.$post({ ...at(id), json }))).json(),
    replaceKey: async (id, keyId, json) =>
      (await accepted(routes[":id"].keys[":keyId"].replace.$post({ param: { id, keyId }, json }))).json(),
    deleteKey: async (id, keyId) => (await accepted(routes[":id"].keys[":keyId"].$delete({ param: { id, keyId } }))).json(),
    remove: (id) => accepted(routes[":id"].$delete(at(id))),
    picture: (id) => ({
      load: async () => (await accepted(routes[":id"].avatar.$get(at(id)))).json(),
      save: async (json) => (await accepted(routes[":id"].avatar.$put({ ...at(id), json }))).json(),
      deletePhoto: async () => (await accepted(routes[":id"].avatar.$delete(at(id)))).json(),
    }),

    AccessField: (field) => (
      <Show
        when={field.account}
        fallback={
          <Field label={props.t.access}>
            <Choice
              cards
              name="service-account-access"
              label={props.t.access}
              value={field.value ?? undefined}
              disabled={field.disabled}
              onChange={field.onChange}
              options={[
                {
                  value: "own",
                  label: props.t.onlyWhereIAdd,
                  meta: props.t.onlyWhereIAddMeta,
                  picture: <AccessPicture opens={(icon) => icon === "note"} />,
                },
                {
                  value: "owner",
                  label: props.t.allThatIMay,
                  meta: props.t.allThatIMayMeta,
                  picture: <AccessPicture opens={() => true} />,
                },
              ]}
            />
          </Field>
        }
      >
        {(known) => (
          <Row
            icon={known().access === "owner" ? "user-shield" : "user-plus"}
            lines={[known().access === "owner" ? props.t.allThatYouMay : props.t.onlyWhereYouAdd, props.t.accessStays]}
          />
        )}
      </Show>
    ),
    // Drawn by the parts of a real history, so it looks there as it does here.
    Preview: (shown) => {
      const actor = () => ({
        person: { id: props.person.id, name: props.person.name, avatarHash: props.person.avatarHash ?? undefined },
        account: { id: PREVIEW_ID, name: shown.name },
      });
      const face = () => historyActorFace(actor(), props.locale);
      return (
        <Row
          avatar={{ name: face().name, image: face().image }}
          badge={{ icon: face().badge ?? "key", label: props.t.one }}
          lines={[<HistoryActorName actor={actor()} />, props.t.historyDeed]}
          time={props.t.justNow}
        />
      );
    },
    Ready: (ready) => (
      <Show
        when={ready.access === "owner"}
        fallback={
          <Row
            mark={{ icon: "note", color: "var(--k2-data-amber)" }}
            badge={{ icon: "robot", label: props.t.one }}
            lines={[props.t.addNow, props.t.addNowMeta]}
          />
        }
      >
        <Show when={ready.withKey}>
          <Row icon="circle-check" lines={[props.t.startsNow, props.t.startsNowMeta]} />
        </Show>
      </Show>
    ),
    keyOpens: (access) => (access === "owner" ? props.t.opensAll : undefined),
    signInAgain: {
      question: () => ({ title: props.t.signInTitle, description: props.t.signInText, confirm: props.t.signIn, cancel: props.t.cancel }),
      leave: (draft) => (props.signInAgain(draft) ? undefined : { words: props.t.draftNoRoom, failed: true }),
    },
  };
};
