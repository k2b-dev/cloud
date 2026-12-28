import type { ServiceAccountStatus } from "@k2b/cloud/contracts";
import { Canvas, Facts, Mark, Pane, Section, Workspace } from "@k2b/ui/v2";
import AccountsNav from "../../AccountsNav";
import { useAccountsMessages } from "../../messages";
import ApiKeysSection from "../../service-accounts/ApiKeysSection";
import type { KeyPage } from "../../service-accounts/account-keys";
import { useAccountSwitch } from "../../service-accounts/account-switch";
import { useApiKeyMessages } from "../../service-accounts/messages";
import { useUserRecordMessages } from "./messages";
import { PortState, RecordPortHead } from "./record-port";

/**
 * Where an app's own account (`cloud.app`) has its rotating keys managed: the app's keys in Verwaltung › Apps. Revoking
 * one switches the whole app off, so the record shows them read-only and leads there.
 */
const appKeysHref = (account: ResourceAccountView): string | undefined =>
  account.object?.type === "cloud.app" ? `/admin/apps?${new URLSearchParams({ app: account.object.id, view: "keys" })}` : undefined;

/** The app that an object belongs to: an app itself is `cloud.app/<id>`, every other kind starts with the id of its app. */
const appOf = (object: ResourceAccountView["object"]): string =>
  object ? (object.type === "cloud.app" ? object.id : object.type.split(".")[0]!) : "–";

/** A service account of an object, as the record shows it. */
export type ResourceAccountView = {
  id: string;
  name: string;
  status: ServiceAccountStatus;
  /** Its app has not taken it over yet, also while an administrator has disabled it. */
  waitsForApp: boolean;
  object: { type: string; id: string } | null;
  /** The app signs in with this account: it is stopped under Administration › Apps, not here. */
  ofApp: boolean;
};

type Props = {
  account: ResourceAccountView;
  /** The first page of the account's API keys, as `firstKeyPage` read it; null when it could not be read. */
  keys: KeyPage | null;
  timeZone: string;
  pendingRequests: number;
};

/**
 * The record of a service account of an object. The head names the account with its app and the kind of the object; the
 * record shows its keys and the switch for the whole account. That an administrator disabled it and that it waits for its
 * app are two facts.
 */
export default function ResourceScreen(props: Props) {
  const r = useUserRecordMessages();
  const t = useAccountsMessages();
  const words = useApiKeyMessages();
  const switchDeed = useAccountSwitch();
  const active = () => props.account.status === "active";
  const status = () => ({ active: t().active, disabled: t().accountDisabled, waiting: r().waiting })[props.account.status];
  return (
    <Workspace sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}>
      <Pane label={r().resourceKind} scrollKey="accounts-resource-record">
        {/* the head, ported from the mockup (accounts-v2-mockup v4, screen 1), as on every account record */}
        <Canvas label={props.account.name}>
          <RecordPortHead
            face={<Mark icon="key" color="#0d9488" />}
            name={props.account.name}
            meta={r().resourceKind}
            facts={[
              { label: t().status, value: <PortState tone={active() ? "ok" : "warn"}>{status()}</PortState> },
              { label: r().app, value: appOf(props.account.object) },
              { label: r().resourceType, value: props.account.object?.type ?? "–" },
              ...(props.account.waitsForApp ? [{ label: r().waiting, value: r().yes }] : []),
            ]}
            problem={
              props.account.status === "disabled" && props.account.waitsForApp ? { tone: "warn", text: r().disabledAndWaiting } : undefined
            }
          />
        </Canvas>
        <Pane.Split>
          <Pane label={r().resourceKind} scrollKey="accounts-resource-record">
            <ApiKeysSection
              account={{
                kind: "object",
                id: props.account.id,
                name: props.account.name,
                active: active(),
                waiting: props.account.status === "waiting",
                managedAt: appKeysHref(props.account),
              }}
              first={props.keys}
              timeZone={props.timeZone}
            />
          </Pane>
          <Pane side label={r().details} width={{ min: 280, default: 340 }}>
            <Section icon="apps" title={words().belongsTo} actions={props.account.ofApp ? undefined : [switchDeed(props.account)]}>
              <Facts
                items={[
                  { label: r().app, value: appOf(props.account.object), mono: Boolean(props.account.object) },
                  { label: r().resourceType, value: props.account.object?.type ?? "–", mono: Boolean(props.account.object) },
                  {
                    label: r().resource,
                    value: props.account.object?.id ?? "–",
                    mono: Boolean(props.account.object),
                    copy: props.account.object?.id,
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}
