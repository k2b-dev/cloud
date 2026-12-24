import { timing } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import { onCleanup } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailboxMenuOptions } from "./MailboxMenu";
import { createRetryToasts } from "./mail-feedback";
import type { mailSidebarMessages } from "./mail-sidebar-messages";

type Refresh = { key?: string };

/** A waited sync settles after the requested folders, not when the command enters the queue.
 * A lost answer retries that same command. Only a terminal failure warrants another sync. */
export function createMailRefresh(options: () => MailboxMenuOptions, text: () => ReturnType<typeof mailSidebarMessages.resolve>["t"]) {
  const retryToast = createRetryToasts();
  const canSync = () => {
    const box = options();
    return box.canAdmin && !box.assignedOnly && box.syncEnabled && !box.needsConnection;
  };
  const refresh = mutation.create<void, Refresh, { request: Refresh }>({
    onBefore: (request) => ({ request: { ...request } }),
    mutation: async ({ key }, { abortSignal, request }) => {
      const { mailboxId, reconcile } = options();
      if (key) {
        if (!canSync()) throw new Error(text().syncFailed);
        // Same foreground wait budget as the CLI. The durable job may continue after we stop watching.
        const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(120_000)]);
        const commands = apiClient.mailboxes[":mailboxId"].commands;
        const start = await commands.$post(
          { param: { mailboxId }, json: { kind: "sync_mailbox", wait: true, idempotencyKey: key } },
          { init: { signal } },
        );
        if (!start.ok) throw new Error(text().syncFailed);
        let command = await start.json();
        while (["queued", "executing", "ambiguous"].includes(command.state)) {
          await timing.sleep(1000);
          signal.throwIfAborted();
          const status = await commands[":commandId"].$get({ param: { mailboxId, commandId: command.id } }, { init: { signal } });
          if (!status.ok) throw new Error(text().syncFailed);
          command = await status.json();
        }
        if (!["confirmed", "reconciled"].includes(command.state) || command.result.reason || !Number(command.result.queuedFolders)) {
          request.key = crypto.randomUUID();
          throw new Error(text().syncFailed);
        }
        // If only reloading the workspace fails, Retry should only repeat the read.
        delete request.key;
      }
      if (!abortSignal.aborted) await reconcile();
    },
    onSuccess: () => {
      toast.success(text().refreshed);
    },
    onError: (_, context) => {
      if (!context) return;
      const { request } = context;
      retryToast(request.key ? text().syncFailed : text().refreshFailed, {
        retryLabel: text().retry,
        retry: () => !refresh.loading() && refresh.mutate(request),
      });
    },
  });
  onCleanup(() => refresh.abort());
  return {
    get label() {
      return canSync() ? text().fetchMail : text().refreshList;
    },
    icon: "refresh",
    get busy() {
      return refresh.loading();
    },
    onClick: () => {
      if (!refresh.loading()) void refresh.mutate(canSync() ? { key: crypto.randomUUID() } : {});
    },
  };
}
