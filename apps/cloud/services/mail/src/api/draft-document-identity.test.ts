import { describe, expect, test } from "bun:test";
import type { AccessSubject } from "@k2b/cloud/server";
import { Hono } from "hono";
import { draftDocumentAccountMatches, requireDraftDocumentAccount } from "./draft-document-identity";
import type { MailApiContext } from "./public-resource-boundary";

const person = (userId: string): AccessSubject => ({ type: "user", userId });

describe("Mail document account binding", () => {
  test("only the authenticated person can satisfy an explicit binding", () => {
    expect(draftDocumentAccountMatches(person("A"), true, ["A"])).toBe(true);
    expect(draftDocumentAccountMatches(person("B"), true, ["A"])).toBe(false);
    expect(draftDocumentAccountMatches(undefined, true, ["A"])).toBe(false);
    expect(draftDocumentAccountMatches(person("A"), true, undefined)).toBe(false);
    for (const expected of [[], [""], ["A", "A"], ["A", "B"]]) {
      expect(draftDocumentAccountMatches(person("A"), true, expected)).toBe(false);
    }
  });

  test("unbound non-session clients remain supported; supplied bindings are enforced", () => {
    expect(draftDocumentAccountMatches(person("B"), false, undefined)).toBe(true);
    expect(draftDocumentAccountMatches(person("B"), false, ["A"])).toBe(false);
    expect(draftDocumentAccountMatches(person("A"), false, ["A"])).toBe(true);
  });

  test("a program that uses the rights of a person binds that person, and an account with rights of its own binds nobody", () => {
    const own: AccessSubject = { type: "service_account", serviceAccountId: "27aff9bc-2800-4435-ac5d-cd48b0910b83" };
    expect(draftDocumentAccountMatches(person("A"), false, ["A"])).toBe(true);
    expect(draftDocumentAccountMatches(own, false, undefined)).toBe(true);
    for (const expected of [["A"], [own.serviceAccountId]]) expect(draftDocumentAccountMatches(own, false, expected)).toBe(false);
  });

  test("session requests reject missing, empty and repeated query bindings", async () => {
    const app = new Hono<MailApiContext>()
      .use("*", async (c, next) => {
        c.set("accessSubject", person("A"));
        c.set("credentialKind", "session");
        await next();
      })
      .use("*", requireDraftDocumentAccount)
      .get("*", (c) => c.json({ allowed: true }));
    for (const query of ["", "?expectedUserId=", "?expectedUserId=A&expectedUserId=A", "?expectedUserId=A&expectedUserId=B"])
      expect((await app.request(`http://localhost/${query}`)).status).toBe(403);
  });

  test.each(["", "/updates", "/snapshot", "/rest", "/table-action", "/socket"])(
    "same-request mismatch rejects %s before reading its body or reaching document work",
    async (suffix) => {
      let current = "A";
      let admitted = 0;
      const path = "/mailboxes/:mailboxId/drafts/:draftId/document";
      const app = new Hono<MailApiContext>()
        .use("*", async (c, next) => {
          c.set("accessSubject", person(current));
          c.set("credentialKind", "session");
          await next();
        })
        .use(path, requireDraftDocumentAccount)
        .use(`${path}/*`, requireDraftDocumentAccount)
        .all(`${path}${suffix}`, async (c) => {
          // Both accounts are allowed through this simulated domain access boundary.
          admitted++;
          if (c.req.method === "POST") await c.req.json();
          return c.json({ allowed: true });
        });
      const url = `http://localhost/mailboxes/Box001/drafts/Draft1/document${suffix}?expectedUserId=A`;
      const get = suffix === "" || suffix === "/socket";
      const first = await app.request(url, get ? undefined : { method: "POST", body: "{}" });
      expect(first.status).toBe(200);
      expect(first.headers.get("Cache-Control")).toBe("no-store");
      current = "B";
      const request = new Request(url, get ? undefined : { method: "POST", body: "not even valid JSON" });
      const denied = await app.request(request);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "DRAFT_ACCOUNT_MISMATCH" });
      expect(request.bodyUsed).toBe(false);
      expect(admitted).toBe(1);
    },
  );
});
