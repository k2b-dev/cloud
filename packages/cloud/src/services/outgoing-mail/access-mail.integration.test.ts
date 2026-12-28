import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { app } from "../../../../../apps/cloud/services/core/src/config";
import { createCoreNotificationSender } from "../../../../../apps/cloud/services/core/src/notifications";
import notificationRoutes from "../../../../../apps/cloud/services/gateway-ops/src/observability/notifications/api";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { type SmtpSinkOptions, smtpSink } from "../../../../../scripts/fixtures/smtp-sink";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import * as registry from "../../_internal/registry";
import adminOutgoingMailRoutes from "../../api/admin-outgoing-mail";
import { createAuthRoutes } from "../../api/auth";
import type { MailContentContext, User } from "../../contracts";
import { sql } from "../../runtime/clients";
import { parseNetworkAllowlist } from "../../shared/network-address";
import { registerNotificationDefinitions } from "../notifications/catalog";
import { sendNotificationMail } from "../notifications/email-mail";
import { processOutgoingMail, recoverOutgoingMail } from "./dispatcher";
import { applyOutgoingMailBounce, outgoingMailMessages } from "./messages";
import * as mailNetwork from "./resolve-host";
import { outgoingMailStore } from "./store";

// The suite makes its own mail server the default profile and searches every table, so it has a database of its own.
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("access_mail");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const MESSAGES = "/admin/core/outgoing-mail/messages";
const READER: User = {
  id: "",
  uid: "reader",
  roles: ["admin", "user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mia",
  sn: "Muster",
  displayName: "Mia Muster",
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
/** Quoted-printable without its soft line breaks, so a link in a mail is one string again. */
const decoded = (raw: string) => raw.replace(/=\r\n/g, "").replace(/=3D/g, "=");

suiteFor(
  "database",
  "nats",
  "valkey",
)("mail that carries access", () => {
  const sender = createCoreNotificationSender(app.notifications);
  const routes = new Hono()
    .route("/auth", createAuthRoutes(sender))
    .route("/admin/core/outgoing-mail", adminOutgoingMailRoutes)
    .route("/notifications", notificationRoutes);
  let sink: ReturnType<typeof smtpSink>;
  /** The server's answer to a complete mail, and whether it holds that answer back. */
  let answer: string | undefined;
  let hold: SmtpSinkOptions["hold"];
  let network: ReturnType<typeof spyOn<typeof mailNetwork, "outgoingMailAllowlist">>;
  let registered: ReturnType<typeof spyOn<typeof registry, "listApps">>;
  let client = 0;
  const post = (path: string, body: unknown) =>
    routes.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `2001:db8:77:${(client++).toString(16)}::1` },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    await registerNotificationDefinitions(app.meta.id, app.notifications);
    network = spyOn(mailNetwork, "outgoingMailAllowlist").mockImplementation(async () => parseNetworkAllowlist(["127.0.0.1"]));
    registered = spyOn(registry, "listApps").mockResolvedValue([]);
  });
  beforeEach(async () => {
    answer = undefined;
    hold = undefined;
    sink = smtpSink({
      reply: (command) => (command === "MESSAGE" ? answer : undefined),
      hold: (message, reply) => hold?.(message, reply) ?? false,
    });
    const profileKey = `access-${crypto.randomUUID().slice(0, 8)}`;
    await outgoingMailStore.put(
      profileKey,
      {
        name: "Access mail",
        fromAddress: "sender@example.org",
        fromName: "Cloud",
        smtpHost: sink.host,
        smtpPort: sink.port,
        smtpSecure: false,
        smtpUser: null,
        pacePerMinute: 6000,
        dailyRecipientLimit: null,
        maxAttachmentBytes: 1024,
      },
      { actor: { uid: "access-mail-test" } },
    );
    await outgoingMailStore.setDefault(profileKey, { actor: { uid: "access-mail-test" } });
  });
  afterEach(() => sink?.stop());
  afterAll(() => {
    network?.mockRestore();
    registered?.mockRestore();
  });

  /** Signs in with every code that `text` contains, as a person would who can read it. */
  const signInWith = async (text: string): Promise<string | null> => {
    for (const token of new Set(decoded(text).match(UUID) ?? [])) {
      const response = await post("/auth/verify-token", { token });
      if (response.status === 200) return ((await response.json()) as { user: { id: string } }).user.id;
    }
    return null;
  };

  const newAddress = () => `reader-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const addresses: string[] = [];
  /** The accepted mail to `address`; nothing delivers it before the test does. */
  const accepted = async (address: string): Promise<string> => {
    addresses.push(address);
    for (let attempt = 0; attempt < 300; attempt++) {
      const [row] = await sql<{ id: string }[]>`SELECT id FROM outgoing_mail.messages WHERE ${address} = ANY(to_addresses)`;
      if (row) return row.id;
      await Bun.sleep(50);
    }
    throw new Error("The mail was not accepted");
  };
  const requestLink = async () => {
    const address = newAddress();
    const token = crypto.randomUUID();
    const magicLink = `https://cloud.example.test/auth/login?token=${token}`;
    const sent = sender.sendMagicLink({ email: address, token, magicLink, locale: "en" });
    return { id: await accepted(address), address, token, magicLink, sent };
  };
  const stored = async (id: string) => {
    const [row] = await sql<
      { status: string; text_body: string | null; html_body: string | null; headers: unknown; purged: boolean }[]
    >`SELECT status, text_body, html_body, headers, content_purged_at IS NOT NULL AS purged FROM outgoing_mail.messages WHERE id = ${id}::uuid`;
    return row!;
  };
  const EMPTY = { text_body: null, html_body: null, headers: null, purged: true };
  afterEach(async () => {
    for (const address of addresses.splice(0)) {
      await sql`DELETE FROM outgoing_mail.messages WHERE ${address} = ANY(to_addresses)`;
      await sql`DELETE FROM notifications.events WHERE recipient_email = ${address}`;
    }
  });

  test("no state of the mail and no way of access ever answers with its content", async () => {
    await withAdminOAuth(async ({ userId, readHeaders, adminHeaders, sessionHeaders, oauthHeaders }) => {
      const access = {
        browser: sessionHeaders,
        openid: await oauthHeaders("openid"),
        read: readHeaders,
        "read write": await oauthHeaders("read write"),
        admin: adminHeaders,
      };
      const seen: string[] = [];
      const hidden = async (status: string, mail: Awaited<ReturnType<typeof requestLink>>) => {
        const purged = !["queued", "sending"].includes(status);
        for (const [name, credentials] of Object.entries(access)) {
          const answers: string[] = [];
          for (const path of [`?recipient=${encodeURIComponent(mail.address)}`, `/${mail.id}`, `/${mail.id}/content`]) {
            const response = await routes.request(`${MESSAGES}${path}`, { headers: credentials });
            if (name !== "openid") expect(response.status, `${status}, ${name}: ${path}`).toBe(200);
            answers.push(await response.text());
          }
          expect(answers.join("\n"), `${status}, ${name}`).not.toContain(mail.token);
          if (name === "openid") continue;
          expect(JSON.parse(answers[1]!)).toMatchObject({ status, carriesAccess: true, subject: expect.stringContaining("Sign-in code") });
          expect(JSON.parse(answers[2]!)).toEqual(
            purged
              ? { purged: true, carriesAccess: true, contentPurgedAt: expect.any(String) }
              : { purged: false, carriesAccess: true, text: null, html: null, headers: null },
          );
        }
        // An application reads through its own service: never Core's mail, and Core itself gets the mail without its content.
        const context: MailContentContext = { actor: { kind: "user", user: { ...READER, id: userId } } };
        await expect(outgoingMailMessages.appContent(mail.id, "reader", true, context)).rejects.toMatchObject({ code: "message_unknown" });
        const own = [
          await outgoingMailMessages.appContent(mail.id, "core", true, context),
          await outgoingMailMessages.list({ ids: [mail.id] }, {}, false, "core"),
        ];
        expect(JSON.stringify(own), `${status}, application`).not.toContain(mail.token);
        expect(own[0]).toMatchObject(purged ? { purged: true } : { purged: false, text: null });
        if (purged) expect(await stored(mail.id)).toEqual({ status, ...EMPTY });
        seen.push(status);
      };

      const delivered = await requestLink();
      await hidden("queued", delivered);
      const held = Promise.withResolvers<() => void>();
      hold = (_message, reply) => {
        held.resolve(reply.release);
        return true;
      };
      const attempt = processOutgoingMail(delivered.id);
      const release = await held.promise;
      await hidden("sending", delivered);
      release();
      await attempt;
      hold = undefined;
      await delivered.sent;
      await hidden("sent", delivered);
      expect(decoded(sink.messages[0]!.raw)).toContain(delivered.token);

      // The report names the mail by its Message-ID, so it still reaches the entry whose content is gone.
      const [identity] = await sql<{ profile_id: string; message_id_header: string }[]>`SELECT profile_id, message_id_header
        FROM outgoing_mail.messages WHERE id = ${delivered.id}::uuid`;
      const reason = `5.7.1 smtp; 554 5.7.1 Refused because of ${delivered.magicLink}`;
      await applyOutgoingMailBounce(identity!.profile_id, delivered.id, identity!.message_id_header, [
        { recipient: delivered.address, reason },
      ]);
      await hidden("bounced", delivered);
      expect((await outgoingMailMessages.metadata(delivered.id))?.failures).toEqual([
        { recipient: delivered.address, reason: "5.7.1 554", at: expect.any(String) },
      ]);

      const refused = await requestLink();
      answer = `554 5.7.1 Refused because of ${refused.magicLink}`;
      await processOutgoingMail(refused.id);
      await refused.sent;
      await hidden("failed", refused);
      expect((await outgoingMailMessages.metadata(refused.id))?.error).toBe("Message failed: 554 5.7.1");

      const stopped = await requestLink();
      const cancelled = await routes.request(`${MESSAGES}/${stopped.id}/cancel`, { method: "POST", headers: sessionHeaders });
      expect(cancelled.status).toBe(200);
      await stopped.sent;
      await hidden("cancelled", stopped);

      expect(seen).toEqual(["queued", "sending", "sent", "bounced", "failed", "cancelled"]);
    });
  }, 60_000);

  test("a refused attempt and an interrupted one keep the mail complete until it is sent", async () => {
    const mail = await requestLink();
    answer = `451 4.3.0 Try again, ${mail.magicLink}`;
    await processOutgoingMail(mail.id);
    expect(await stored(mail.id)).toMatchObject({ status: "queued", html_body: expect.stringContaining(mail.token), purged: false });
    expect((await outgoingMailMessages.metadata(mail.id))?.error).toBe("Message failed: 451 4.3.0");
    await mail.sent;

    // The process ends in the middle of the next attempt; recovery hands the mail to another one.
    await sql`UPDATE outgoing_mail.messages SET status = 'sending', updated_at = now() - INTERVAL '10 minutes' WHERE id = ${mail.id}::uuid`;
    expect(await recoverOutgoingMail()).toContain(mail.id);
    answer = undefined;
    await processOutgoingMail(mail.id);
    expect(sink.messages).toHaveLength(1);
    expect(decoded(sink.messages[0]!.raw)).toContain(mail.token);
    expect(await stored(mail.id)).toEqual({ status: "sent", ...EMPTY });
  }, 60_000);

  test("an ordinary mail keeps its content and the server's words", async () => {
    const address = newAddress();
    const { id } = await sendNotificationMail(address, "Hello", { content: "Ordinary text" }, undefined, AbortSignal.abort());
    addresses.push(address);
    answer = "250 2.0.0 Queued as ABC123";
    await processOutgoingMail(id);
    await withAdminOAuth(async ({ readHeaders }) => {
      const read = async (path: string) => (await routes.request(`${MESSAGES}/${id}${path}`, { headers: readHeaders })).json();
      const record = await read("");
      expect(record).toMatchObject({ status: "sent", response: "250 2.0.0 Queued as ABC123" });
      expect(record).not.toHaveProperty("carriesAccess");
      expect(await read("/content")).toMatchObject({
        purged: false,
        text: "Ordinary text",
        html: expect.stringContaining("Ordinary text"),
      });
    });
  }, 60_000);

  test("after the delivery no table holds the code, the link or the password of any such mail", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile, mail)
      VALUES (${`reader-${crypto.randomUUID()}`}, 'local', 'user', ${newAddress()}) RETURNING id`;
    const secrets = { magicLink: crypto.randomUUID(), loginLink: crypto.randomUUID(), passwordReset: crypto.randomUUID() };
    const temporaryPassword = `Pw-${crypto.randomUUID()}`;
    const link = (token: string) => `https://cloud.example.test/auth/open?token=${token}`;
    /** Every table of the database with a row that names one of the secrets. */
    const tablesWith = async (values: string[]) => {
      const tables = await sql<{ name: string }[]>`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_catalog.pg_tables
        WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`;
      const found: string[] = [];
      for (const { name } of tables) {
        const [row] = await sql.unsafe(`SELECT EXISTS(SELECT 1 FROM ${name} AS stored WHERE stored::text ~ $1) AS found`, [
          values.join("|"),
        ]);
        if (row.found) found.push(name);
      }
      return found;
    };
    try {
      const [recipient] = await sql<{ mail: string }[]>`SELECT mail FROM auth.users WHERE id = ${person!.id}::uuid`;
      const reset = newAddress();
      const login = newAddress();
      const first = newAddress();
      const sending = [
        sender.sendMagicLink({ email: first, token: secrets.magicLink, magicLink: link(secrets.magicLink) }),
        sender.sendLoginLink({ email: login, token: secrets.loginLink, magicLink: link(secrets.loginLink) }),
        sender.sendPasswordReset({ email: reset, resetLink: link(secrets.passwordReset) }),
        sender.sendFreeIpaWelcome({ userId: person!.id, uid: "reader", temporaryPassword, accountExpires: null }),
      ];
      const ids = await Promise.all([first, login, reset, recipient!.mail].map(accepted));
      const values = [...Object.values(secrets), temporaryPassword];
      // The search finds what a waiting mail still needs, so an empty result below means something.
      expect(await tablesWith(values)).toEqual(["outgoing_mail.messages"]);
      for (const id of ids) await processOutgoingMail(id);
      await Promise.all(sending);
      const raw = sink.messages.map((message) => decoded(message.raw)).join("\n");
      for (const value of values) expect(raw).toContain(value);
      expect(await tablesWith(values)).toEqual([]);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${person!.id}::uuid`;
    }
  }, 60_000);

  test("no one can readdress a waiting mail or have it sent again", async () => {
    const mail = await requestLink();
    const [origin] = await sql<{ event_id: string; delivery_id: string }[]>`SELECT d.event_id, d.id AS delivery_id
      FROM outgoing_mail.messages m JOIN notifications.deliveries d ON m.idempotency_key = 'notification-delivery:' || d.id::text
      WHERE m.id = ${mail.id}::uuid`;
    const other = newAddress();
    await withAdminOAuth(async ({ sessionHeaders, adminHeaders }) => {
      for (const headers of [sessionHeaders, adminHeaders]) {
        // The editable notifications are a table of their own, which never holds this mail under any of its IDs.
        expect(await (await routes.request("/notifications", { headers })).json()).toMatchObject({ notifications: [] });
        for (const id of [mail.id, origin!.event_id, origin!.delivery_id]) {
          const edited = await routes.request(`/notifications/${id}`, {
            method: "PATCH",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ recipient: other }),
          });
          expect(edited.status).toBe(404);
          expect((await routes.request(`/notifications/${id}/resend`, { method: "POST", headers })).status).toBe(404);
        }
        const pending = await routes.request("/notifications/pending-system/send-all", { method: "POST", headers });
        expect(await pending.json()).toEqual({ sent: 0, failed: 0, errors: [] });
      }
    });
    await processOutgoingMail(mail.id);
    await mail.sent;
    expect(sink.messages).toHaveLength(1);
    expect(sink.messages[0]!.to).toEqual([mail.address]);
    const [copies] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM outgoing_mail.messages WHERE ${other} = ANY(to_addresses)`;
    expect(copies!.count).toBe(0);
  }, 60_000);

  test("a requested sign-in code signs in from the mailbox, and nothing an administrator's program reads does", async () => {
    const address = `reader-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile, mail)
      VALUES (${`reader-${crypto.randomUUID()}`}, 'local', 'user', ${address}) RETURNING id`;
    try {
      await withAdminOAuth(async ({ readHeaders }) => {
        const get = async (path: string) => {
          const response = await routes.request(path, { headers: readHeaders });
          expect(response.status, path).toBe(200);
          return response.json();
        };
        /** Everything the send log answers about the mail: its row in the list, its record and its content. */
        const readable = async (id: string) =>
          JSON.stringify([
            await get(`${MESSAGES}?recipient=${encodeURIComponent(address)}`),
            await get(`${MESSAGES}/${id}`),
            await get(`${MESSAGES}/${id}/content`),
          ]);

        expect((await post("/auth/email-login", { email: address, category: "login" })).status).toBe(200);
        let id: string | undefined;
        for (const until = Date.now() + 15_000; !id && Date.now() < until; await Bun.sleep(50))
          id = (await get(`${MESSAGES}?recipient=${encodeURIComponent(address)}`)).items[0]?.id;
        if (!id) throw new Error("The sign-in mail was not accepted");

        expect(await signInWith(await readable(id))).toBeNull();
        await processOutgoingMail(id);
        expect(sink.messages).toHaveLength(1);
        expect((await get(`${MESSAGES}/${id}`)).status).toBe("sent");
        expect(await signInWith(await readable(id))).toBeNull();
        expect(await signInWith(sink.messages[0]!.raw)).toBe(person!.id);
      });
    } finally {
      await sql`DELETE FROM outgoing_mail.messages WHERE ${address} = ANY(to_addresses)`;
      await sql`DELETE FROM notifications.events WHERE recipient_email = ${address}`;
      await sql`DELETE FROM auth.users WHERE id = ${person!.id}::uuid`;
    }
  }, 60_000);
});
