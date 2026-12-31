import type { InfiniteQueryResult } from "@k2b/stdlib/solid";
import { createMemo } from "solid-js";
import type { HomeAccount } from "./account-home";

/** The list that a dialog of an account stands above. */
export type AccountList = {
  /** The account as its row shows it. Undefined when it stands on no page that was read. */
  listed: (id: string) => HomeAccount | undefined;
  /** Reads the list again. False when it could not be read: then its rows are from before. */
  read: () => Promise<boolean>;
};

/** What the page of a person and the section of an object ask their list of accounts. */
export const accountList = <Page, A extends HomeAccount>(list: InfiniteQueryResult<Page>, accounts: () => readonly A[]) => {
  /** One failure has one message: at the end of the list for its next page, above the list for a list that was read again. */
  const failure = createMemo<{ loadingMore: boolean; of: "page" | "list" | null }>(
    (before) => {
      // The query forgets its error when it asks again. The list is out of date until the answer is there.
      if (before.of === "list" && list.refreshing()) return before;
      const of = !list.error() ? null : (before.of ?? (before.loadingMore ? "page" : "list"));
      return { loadingMore: list.loadingMore(), of };
    },
    { loadingMore: false, of: null },
  );
  return {
    listed: (id: string) => accounts().find((account) => account.id === id),
    // Not `refresh`: that joins a request on its way, which may have left before the change.
    read: () =>
      list.invalidate().then(
        () => true,
        () => false,
      ),
    failed: () => failure().of,
  };
};
