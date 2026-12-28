import { LocaleProvider } from "@k2b/ui";
import { KEYS_PER_PAGE, type KeyPage, toKeyPage } from "../service-accounts/account-keys";
import type { AccountKey } from "../service-accounts/api-key-row";
import { directoryPage, HUGE_TOTAL, hugeSources, organizationKeys, worstKeys } from "../service-accounts/keys-and-new-user.fixture";
import OrganizationAccountScreen, { type OrganizationAccountView } from "./OrganizationAccountScreen";
import { ACCOUNT_ID } from "./organization-account-screens.fixture-ids";

// Frozen sample data for the screens: dates are formatted text as the server sends them, ids are fixed.

export const account: OrganizationAccountView = {
  id: ACCOUNT_ID,
  name: "Wochenbericht",
  active: true,
  image: `/api/accounts/users/${ACCOUNT_ID}/avatar`,
  created: "22.09.2026, 09:14",
  createdBy: { name: "Jana Berger", href: "/app/accounts/users/7a3c0000-0000-4000-8000-000000000001" },
};

/** The account's keys and directory access as their sections' first pages, from the sections' own sample. */
const firstKeys = (keys: AccountKey[], total = keys.length): KeyPage => ({ keys, total, page: 1 });
export type KeysState = "sample" | "empty" | "failed" | "worst" | "huge";
const keyPage = (state: KeysState): KeyPage | null =>
  state === "failed"
    ? null
    : state === "empty"
      ? firstKeys([])
      : state === "worst"
        ? firstKeys(worstKeys)
        : state === "huge"
          ? toKeyPage({ items: hugeSources(1, KEYS_PER_PAGE), total: HUGE_TOTAL }, 1, {
              locale: "de",
              timeZone: "Europe/Berlin",
              now: new Date("2026-11-25T12:00:00.000Z"),
            })
          : firstKeys(organizationKeys);

export const OrganizationAccountScreenFixture = (props: { keys?: KeysState; active?: boolean }) => (
  <LocaleProvider locale="de">
    <OrganizationAccountScreen
      account={{ ...account, active: props.active ?? true }}
      keys={keyPage(props.keys ?? "sample")}
      directory={directoryPage}
      timeZone="Europe/Berlin"
      pendingRequests={2}
    />
  </LocaleProvider>
);
