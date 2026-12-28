import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { oauthTokens } from "@k2b/cloud/services";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import type { MailSecurityReport } from "../security-contracts";
import app from ".";

// The production API stack includes the Valkey-backed rate limit, so these requests need all three services.
const suite = suiteFor("database", "nats", "valkey");

suite("Mail API decides a report about a suspicious mail", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  let adminId = "";
  let userId = "";
  let mailboxId = "";
  let reportId = "";
  let verifyAccessToken: { mockRestore: () => void } | undefined;

  const request = (token: "admin" | "user", path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
    });
  const decide = (token: "admin" | "user", body: unknown) =>
    request(token, `/admin/security/reports/${reportId}`, { method: "PATCH", body: JSON.stringify(body) });
  const listed = async () => {
    const response = await request("admin", `/admin/security/reports?q=${suffix}&limit=10`);
    expect(response.status).toBe(200);
    return (await response.json()) as MailSecurityReport[];
  };

  beforeAll(async () => {
    for (const admin of [true, false]) {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, admin)
        VALUES (${`mail-report-decision-${admin ? "admin" : "user"}-${suffix}`}, 'local', 'user', 'Report decision', ${admin})
        RETURNING id
      `;
      if (admin) adminId = row!.id;
      else userId = row!.id;
    }
    verifyAccessToken = spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async (token: string) => {
      const admin = token === "admin";
      return {
        kind: "user",
        payload: {},
        scopes: ["admin"],
        user: {
          id: admin ? adminId : userId,
          uid: `mail-report-decision-${token}-${suffix}`,
          roles: admin ? ["admin", "user"] : ["user"],
          provider: "local",
          profile: "user",
          givenname: "Report",
          sn: "Decision",
          displayName: "Report decision",
          mail: `${token}-${suffix}@example.test`,
          avatarHash: null,
          ipa: null,
          accountExpires: null,
          lastLoginLocal: null,
          memberofGroup: [],
          memberofGroupIds: [],
          manages: [],
          managesGroupIds: [],
        },
      };
    });
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, ${`Report decision ${suffix}`}) RETURNING id
    `;
    mailboxId = mailbox!.id;
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents
        (short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${suffix}@example.test>`}, 'Invoice', 'invoice', now(), 64, ${"a".repeat(64)}, 'complete')
      RETURNING id
    `;
    const [report] = await sql<{ id: string }[]>`
      INSERT INTO mail.security_reports (mailbox_id, message_id, sender_address, assessment)
      VALUES (${mailboxId}::uuid, ${message!.id}::uuid, ${`billing@${suffix}.example`},
        ${{ risk: "warning", verdict: "suspicious", linksDisabled: false, evaluatedAt: "2026-01-01T00:00:00Z", findings: [] }}::jsonb)
      RETURNING id
    `;
    reportId = report!.id;
  }, 30_000);

  afterAll(async () => {
    verifyAccessToken?.mockRestore();
    if (mailboxId) await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${[adminId, userId].filter(Boolean)}::jsonb))`;
  }, 30_000);

  test("a Cloud administrator confirms and dismisses a report, and the list shows the new state", async () => {
    for (const status of ["confirmed", "dismissed"] as const) {
      const response = await decide("admin", { status, resolutionNote: `Checked: ${status}` });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: reportId, status, resolutionNote: `Checked: ${status}` });
      expect(await listed()).toMatchObject([{ id: reportId, status }]);
    }
  });

  test("nobody else decides a report", async () => {
    expect((await decide("user", { status: "confirmed" })).status).toBe(403);
    expect(await listed()).toMatchObject([{ id: reportId, status: "dismissed" }]);
  });
});
