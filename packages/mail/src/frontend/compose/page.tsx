import type { AuthContext } from "@k2b/cloud/server";
import { ssr } from "../../config";
import { ResourceShortIdSchema } from "../../contracts";
import type { MailRequestContext } from "../../service";
import { mailComposeDialogHref } from "../_components/mail-compose-route";
import { readMailWorkspacePreferences } from "../_components/mail-workspace-preferences";
import { loadMailLanding } from "../mail-sidebar-data";

export default ssr<AuthContext>(async (c) => {
  const context: MailRequestContext = {
    actor: c.get("actor"),
    accessSubject: c.get("accessSubject"),
    requestId: c.req.header("x-request-id") ?? null,
  };
  // New message is a dialog over the requested mailbox, or the one Mail opens.
  // With no mailbox, Mail's own page explains how to create one.
  const requested = ResourceShortIdSchema.safeParse(c.req.query("mailbox"));
  const landing = requested.success
    ? null
    : await loadMailLanding(context, readMailWorkspacePreferences(c.req.header("cookie")).lastMailboxId);
  const mailboxId = requested.success ? requested.data : landing?.ok ? landing.data : null;
  return c.redirect(mailboxId ? mailComposeDialogHref(mailboxId, new URL(c.req.url).searchParams) : "/app/mail");
});
