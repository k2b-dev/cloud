import { usePersonServiceAccounts } from "@k2b/cloud/account/service-accounts";
import { Button, Pane } from "@k2b/ui/v2";
import { type ComponentProps, Show } from "solid-js";
import AccountWorkspace, { useAccountMessages } from "./AccountWorkspace";
import { signInAgain, takeReturnIntent } from "./confirm-identity";

/** Back from signing in again: the dialog for the account opens with what the person had entered. */
const RETURN = { key: "continue", value: "service-account" };

type Accounts = Parameters<typeof usePersonServiceAccounts>[0];

/** The page "Service accounts" of a person's own account. */
export default function ServiceAccountsScreen(
  props: Pick<ComponentProps<typeof AccountWorkspace>, "user"> & Pick<Accounts, "person" | "initial" | "now" | "timeZone" | "mayCreate">,
) {
  const t = useAccountMessages();
  const accounts = usePersonServiceAccounts({
    person: props.person,
    initial: props.initial,
    now: props.now,
    timeZone: props.timeZone,
    mayCreate: props.mayCreate,
    signInAgain: (drafts) => signInAgain(RETURN, drafts),
    takeDraft: () => takeReturnIntent(RETURN)?.draft ?? null,
  });
  const primary = () => {
    const create = accounts.create();
    return create && { label: accounts.label(), icon: "plus", onClick: create };
  };
  return (
    <AccountWorkspace
      user={props.user}
      place="service-accounts"
      primary={primary()}
      actions={
        <Show when={primary()}>
          {(action) => (
            <Button variant="primary" icon="plus" floats onClick={action().onClick}>
              {action().label}
            </Button>
          )}
        </Show>
      }
    >
      <Pane label={t().serviceAccounts}>{accounts.section()}</Pane>
      {accounts.dialog()}
    </AccountWorkspace>
  );
}
