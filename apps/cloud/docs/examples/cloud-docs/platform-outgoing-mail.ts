import { defineApp, sql } from "@k2b/cloud";
import type {
  AccessSubject,
  MailFilter,
  MailMessage,
  MailPage,
  MailProfile,
  MailRecord,
  PlatformPermission,
  RequestActor,
} from "@k2b/cloud/contracts";
import { type AuthContext, auth, hasCredentialScope, type RequestAuthority } from "@k2b/cloud/server";
import { isCodeAccount, mail, renderHtmlToPdf } from "@k2b/cloud/services";
import { createPgOutbox } from "@k2b/cloud/services/outbox";
import { fail } from "@k2b/stdlib";
import { Hono } from "hono";

const permissions: readonly PlatformPermission[] = ["mail:send"];
export const outgoingMailApp = defineApp({
  id: "inventory",
  name: "Inventory",
  icon: "ti ti-box",
  description: "Inventory",
  baseUrl: "http://inventory:3000",
  routes: ["/api/inventory"],
  platformPermissions: permissions,
});
/** Call after outgoingMailApp.start() completes. */
export const availableSenders = async (): Promise<MailProfile[]> => {
  const result = await mail.profiles();
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};

/** Stream each attachment once, and use the returned status for delivery outcome. */
export const sendOrderMail = async (attachment: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<MailRecord> => {
  const message: MailMessage = {
    to: ["customer@example.org"],
    subject: "Your order",
    text: "Your order is ready.",
    html: "<p>Your order is ready.</p>",
    ref: { scope: "order", id: "42" },
    key: "order-42-ready",
    headers: { "X-Order": "42" },
    attachments: [{ filename: "order.txt", contentType: "text/plain", content: attachment }],
  };
  const result = await mail.send(message, { signal });
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
export const orderMailLog = async (cursor?: string): Promise<MailPage> => {
  const result = await mail.list({ ref: { scope: "order", id: "42" } }, { perPage: 20, cursor });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
export const enqueueStockMail = async (): Promise<MailPage> => {
  const batch = await mail.enqueue([
    { to: ["first@example.org"], subject: "Stock update", text: "New stock arrived.", key: "stock-42-first" },
    { to: ["second@example.org"], subject: "Stock update", text: "New stock arrived.", key: "stock-42-second" },
  ]);
  if (!batch.ok) throw new Error(`${batch.error.code}: ${batch.error.message}`);
  const status = await mail.list({ batchId: batch.data.batchId }, { perPage: 100 });
  if (!status.ok) throw new Error(status.error.message);
  return status.data;
};

// The mail commits with the order, so a crash cannot lose it, and no lock is held while it is sent.
type OrderMail = { id: string; attempts: number; order_id: string; recipient: string };

export const orderMails = createPgOutbox<OrderMail>({
  table: "inventory.order_mails",
  name: "inventory:order-mails",
  orderBy: "order_id",
  sequence: "seq",
  reconcileIntervalMs: 10_000,
  publish: async (row) => {
    const result = await mail.send(
      {
        to: [row.recipient],
        subject: "Your order is ready",
        text: "You can pick up your order.",
        ref: { scope: "order", id: row.order_id },
        key: `order-mail-${row.id}`,
      },
      // Return once the mail is accepted; the send log shows its delivery.
      { acceptWithinMs: 10_000, signal: AbortSignal.abort() },
    );
    if (result.ok) return;
    const { code, message } = result.error;
    if (code === "bad_input") {
      // This message can never be accepted. Show that on the order instead of repeating it.
      await sql`UPDATE inventory.orders SET mail_error = ${message} WHERE id = ${row.order_id}::uuid`;
      return;
    }
    // Keep the row. The next attempt uses the same key, so it also settles an unknown outcome.
    throw new Error(`${code}: ${message}`);
  },
});

export const completeOrder = async (orderId: string): Promise<boolean> => {
  const completed = await sql.begin(async (tx) => {
    const [order] = await tx`UPDATE inventory.orders SET status = 'ready' WHERE id = ${orderId}::uuid AND status = 'open' RETURNING email`;
    if (!order) return false;
    await tx`INSERT INTO inventory.order_mails (order_id, recipient) VALUES (${orderId}::uuid, ${order.email})`;
    return true;
  });
  if (completed) void orderMails.notify();
  return completed;
};

export const sendInvoiceMail = async (
  invoice: { id: string; version: number; to: string; html: string },
  saveMailId: (invoiceId: string, recordId: string) => Promise<void>,
  actor?: RequestActor,
) => {
  const pdf = await renderHtmlToPdf({ html: invoice.html, title: `Invoice ${invoice.id}` });
  const result = await mail.send({
    to: [invoice.to],
    subject: `Invoice ${invoice.id}`,
    text: "Your issued invoice is attached.",
    attachments: [{ filename: `invoice-${invoice.id}.pdf`, contentType: pdf.contentType, content: pdf.pdf }],
    ref: { scope: "invoice", id: invoice.id },
    key: `invoice-${invoice.id}-v${invoice.version}`,
    actor,
  });
  if (!result.ok) {
    switch (result.error.code) {
      case "quota_exceeded":
        return { accepted: false, action: "retry_later" };
      case "attachments_too_large":
        return { accepted: false, action: "reduce_attachment" };
      case "profile_required":
        return { accepted: false, action: "choose_profile" };
      default:
        throw new Error(`${result.error.code}: ${result.error.message}`);
    }
  }
  await saveMailId(invoice.id, result.data.id);
  const status = result.data.status;
  const delivery = status === "queued" || status === "sending" ? "pending" : status;
  return { accepted: true, record: result.data, delivery };
};

type DownloadToken = { id: string; value: string; expiresAt: string };
type StoredDownloadToken = { id: string; downloadId: string; tokenHash: string; expiresAt: string };

export const sendDownloadLink = async (
  downloadId: string,
  to: string,
  origin: string,
  token: DownloadToken,
  storeToken: (token: StoredDownloadToken) => Promise<void>,
) => {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token.value)));
  const tokenHash = [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await storeToken({ id: token.id, downloadId, tokenHash, expiresAt: token.expiresAt });
  const link = new URL("/downloads/confirm", origin);
  link.searchParams.set("token", token.value);
  return mail.send({
    to: [to],
    subject: "Your download link",
    text: `Download your file: ${link.href}`,
    ref: { scope: "download", id: downloadId },
    key: `download-link-${token.id}`,
  });
};

export const enqueueStockRun = async (
  runId: string,
  customers: { id: string; email: string }[],
  startOffset: number,
  saveBatch: (batch: { batchId: string; ids: string[]; nextOffset: number }) => Promise<void>,
) => {
  let size = 1000;
  for (let offset = startOffset; offset < customers.length; ) {
    const messages = customers.slice(offset, offset + size).map((customer) => ({
      to: [customer.email],
      subject: "Stock update",
      text: "New stock arrived. Visit our catalogue to see it.",
      key: `stock-${runId}-${customer.id}`,
    }));
    const batch = await mail.enqueue(messages);
    if (!batch.ok) {
      const { code, limit, used } = batch.error;
      if (code === "quota_exceeded" && limit !== undefined && used !== undefined && limit > used) {
        // Each rejected chunk shrinks, so retries terminate.
        size = limit - used;
        continue;
      }
      if (code === "backlog_full" || code === "quota_exceeded") return { nextOffset: offset, reason: code };
      throw new Error(`${code}: ${batch.error.message}`);
    }
    await saveBatch({ ...batch.data, nextOffset: offset + messages.length });
    offset += messages.length;
  }
  return { nextOffset: customers.length };
};

export const readStockBatch = async (batchId: string, cursor?: string) => {
  const filter: MailFilter = { batchId };
  const items: MailRecord[] = [];
  // At most 1000 messages per batch, with 100 records per page.
  for (let page = 0; page < 10; page++) {
    const result = await mail.list(filter, { perPage: 100, cursor });
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    items.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: cursor };
};

export const createEmailRoutes = (mayReadSentMail: (userId: string) => Promise<boolean>) =>
  new Hono<AuthContext>()
    .use("*", auth.requireRole("authenticated"))
    .use("*", auth.requireUser())
    .get("/emails", async (c) => {
      // Cloud decides whose mail this app may read; this app decides who sees it.
      const { person } = auth.getCaller(c);
      if (!person || !(await mayReadSentMail(person.id))) return c.json({ code: "forbidden" }, 403);
      const apps = await mail.readableApps();
      if (!apps.ok) return c.json({ code: apps.error.code }, apps.error.status);
      const { q, recipient, since, until, cursor } = c.req.query();
      const filter: MailFilter = {
        apps: apps.data,
        ...(q ? { q } : {}),
        ...(recipient ? { recipient } : {}),
        ...(since ? { since } : {}),
        ...(until ? { until } : {}),
      };
      const page = await mail.list(filter, { perPage: 50, cursor });
      if (!page.ok) return c.json({ code: page.error.code, message: page.error.message }, page.error.status);
      return c.json({
        items: page.data.items.map(({ id, appId, to, subject, status, failures, createdAt }) => ({
          id,
          appId,
          to,
          subject,
          status,
          failures,
          createdAt,
        })),
        nextCursor: page.data.nextCursor,
      });
    });

// The route must authenticate first and pass auth.getAuthority(c). This service owns the
// domain check before it returns any metadata or asks Cloud for content.
export const createInvoiceMailReader =
  (mayReadInvoice: (subject: AccessSubject, invoiceId: string) => Promise<boolean>) =>
  async (id: string, authority: RequestAuthority, requestId: string) => {
    const hidden = () => fail({ code: "message_unknown" as const, message: "Mail unavailable.", status: 404 as const });
    if (!hasCredentialScope(authority, "backoffice", "read", "write", "admin")) return hidden();
    const { actor, accessSubject } = authority;
    const apps = await mail.readableApps();
    if (!apps.ok) return apps;
    const page = await mail.list({ ids: [id], apps: apps.data }, { perPage: 1 });
    if (!page.ok) return page;
    const record = page.data.items[0];
    if (!record || record.appId !== "invoices" || record.ref?.scope !== "invoice") return hidden();
    // The account of an object stays at its object. A person has no service account, and Code reaches what was shared with it.
    if ("serviceAccount" in actor && !isCodeAccount(actor.serviceAccount)) {
      const { owner } = actor.serviceAccount;
      if (!owner) return hidden();
      if (owner.kind === "resource" && (owner.ref.type !== "backoffice.invoice" || owner.ref.id !== record.ref.id)) return hidden();
    }
    if (!(await mayReadInvoice(accessSubject, record.ref.id))) return hidden();
    return mail.content(record.id, { actor, requestId });
  };
