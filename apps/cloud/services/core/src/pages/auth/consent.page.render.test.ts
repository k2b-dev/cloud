import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "core-consent-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./consent.page");

const documents = [
  { kind: "terms", mode: "local", value: "Terms" },
  { kind: "privacy", mode: "local", value: "Privacy" },
] as const;
const version = createHash("sha256").update(JSON.stringify(documents)).digest("hex");
const pendingUser: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "consent-reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Reader",
  displayName: "Ada Reader",
  mail: "ada@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  spies.push(
    spyOn(auth.session, "getToken").mockReturnValue(null),
    spyOn(services.legalConsent, "pending").mockResolvedValue({ user: pendingUser, sid: "consent-session", authEpoch: 0 }),
    spyOn(services.legalConsent, "review").mockResolvedValue({
      version,
      acceptedAt: null,
      documents: documents.map((document) => ({ ...document, updatedAt: null, changed: false, changes: [] })),
    }),
    spyOn(services.coreSettings, "get").mockResolvedValue("Example Cloud" as never),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("the consent page renders the pending document version in a stable attribute", async () => {
  const app = new Hono().get("/auth/continue", ...handler);
  const response = await withCoreStylesheet(() => app.request("https://cloud.example.test/auth/continue"));
  expect(response.status).toBe(200);
  // The nightly, release and Chat smokes read this attribute to accept the documents.
  const html = await response.text();
  expect(/data-legal-version="([a-f0-9]{64})"/.exec(html)?.[1]).toBe(version);
  expect(html).toContain(pendingUser.id);
});

test("after a change it names the day the person agreed, what is new in the changed document, and the unchanged one", async () => {
  spies.push(
    spyOn(services.legalConsent, "review").mockResolvedValue({
      version,
      acceptedAt: new Date("2026-03-12T12:00:00Z"),
      documents: [
        {
          ...documents[0],
          updatedAt: new Date("2026-11-28T12:00:00Z"),
          changed: true,
          changes: ["Gruppen bekommen 50 GB Speicher statt 20 GB (Abschnitt 4).", "Gelöschte Dateien bleiben 30 Tage im Papierkorb."],
        },
        { ...documents[1], updatedAt: new Date("2026-10-03T12:00:00Z"), changed: false, changes: [] },
      ],
    }),
  );
  const app = new Hono().get("/auth/continue", ...handler);
  const response = await withCoreStylesheet(() =>
    app.request("https://cloud.example.test/auth/continue", { headers: { "Accept-Language": "de" } }),
  );
  const html = await response.text();
  expect(html).toMatch(/<h1 id="core-visit-title" class="cv-title">Geänderte Nutzungsbedingungen<\/h1>/);
  expect(html).toContain("Seit deiner Zustimmung am 12. März 2026 haben sich die Nutzungsbedingungen geändert.");
  expect(html).toContain("Geändert am 28. November 2026");
  expect(html).toContain("Das ist neu:");
  expect(html).toContain("<li>Gruppen bekommen 50 GB Speicher statt 20 GB (Abschnitt 4).</li>");
  expect(html).toContain("Nutzungsbedingungen lesen");
  // the privacy policy did not change: it stands as a row, with the day it was last changed
  expect(html).toContain("Unverändert · Stand 3. Oktober 2026");
  expect(html).toContain("Ich akzeptiere die geänderten Nutzungsbedingungen.");
  expect(/data-legal-version="([a-f0-9]{64})"/.exec(html)?.[1]).toBe(version);
});

test("at first use each document says when it was last changed and how long it reads", async () => {
  spies.push(
    spyOn(services.legalConsent, "review").mockResolvedValue({
      version,
      acceptedAt: null,
      documents: documents.map((document) => ({ ...document, updatedAt: new Date("2026-11-28T12:00:00Z"), changed: false, changes: [] })),
    }),
  );
  const app = new Hono().get("/auth/continue", ...handler);
  const html = await (
    await withCoreStylesheet(() => app.request("https://cloud.example.test/auth/continue", { headers: { "Accept-Language": "de" } }))
  ).text();
  expect(html).toMatch(/<h1 id="core-visit-title" class="cv-title">Bevor du startest<\/h1>/);
  expect(html).toContain("Stand 28. November 2026 · etwa 1 Minute");
  expect(html).not.toContain("Das ist neu");
});

test("the consent page stands in the Empfang column, without v1 or Tailwind markup", async () => {
  const app = new Hono().get("/auth/continue", ...handler);
  const html = await (await withCoreStylesheet(() => app.request("https://cloud.example.test/auth/continue"))).text();
  expect(html).toMatch(/<main class="minimal-layout-main ?" data-reception="form"/);
  expect(html).toMatch(/<h1 id="core-visit-title" class="cv-title">Before you start<\/h1>/);
  // each document to agree to opens in a new tab
  expect(html).toContain('<a class="cv-row" href="/legal/terms" target="_blank" rel="noopener">');
  expect(html).toContain('data-k2-part="Check"');
  expect(html).not.toMatch(/k2b-button|k2b-checkbox|bg-zinc|standalone-card|rounded-2xl/);
});
