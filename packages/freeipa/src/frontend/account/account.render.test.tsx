import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import * as linux from "../../backend/accounts/linux";
import * as me from "../../backend/me";
import { rsaBits } from "./account.port";
import { GRACE, GRACE_SOON, IDENTITIES, TODAY } from "./account-fixture";
import { accountMessages } from "./messages";

const root = mkdtempSync(join(tmpdir(), "freeipa-account-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { accountPage } = await import("./account.page");
const { linuxPage } = await import("../linux/linux.page");

beforeAll(() => setSystemTime(TODAY));
afterAll(() => setSystemTime());

const grace: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ghopper",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Grace",
  sn: "Hopper",
  displayName: "Grace Hopper",
  mail: "grace.hopper@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

const read = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ");

type Actor = AuthContext["Variables"]["actor"];
const own: Actor = { kind: "user", user: grace };

/** The page's answer for `actor`; the route's middleware already let a user-backed actor in. */
const answer = async (path: string, account: me.MeResult<me.OwnAccount>, days: number | null, actor: Actor) => {
  const reads = spyOn(me, "ownAccount").mockResolvedValue(account);
  const spies = [
    stubRailSnapshot(),
    reads,
    spyOn(me.meDeps, "expiryDays").mockResolvedValue(days),
    spyOn(linux, "listLinuxIdentities").mockResolvedValue({ identities: IDENTITIES, next: null, storedAt: TODAY.toISOString() }),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", actor);
      c.set("user", grace);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/app/freeipa/me", ...accountPage);
    app.get("/admin/freeipa/linux-identities", ...linuxPage);
    const response = await app.request(path, { headers: { "Accept-Language": "de" } });
    return { response, reads: reads.mock.calls.length };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

const page = async (path: string, account: me.MeResult<me.OwnAccount>, days: number | null = 365) => {
  const { response } = await answer(path, account, days, own);
  const html = await response.text();
  expect(response.status, html).toBe(200);
  return { html, text: read(html) };
};

const failure = (code: me.MeErrorCode): me.MeResult<me.OwnAccount> => ({ ok: false, error: { code, message: code, status: 404 } });

test("the account page shows the account, its sections and the way to extend it, read on the server", async () => {
  const { text, html } = await page("/app/freeipa/me", { ok: true, data: GRACE });
  for (const part of ["Grace Hopper", "FreeIPA-Konto", "ghopper", "grace.hopper@example.test", "noch 114 Tage"])
    expect(text).toContain(part);
  // the term from today, to the end of that day
  expect(text).toContain("Verlängern bis 07.12.2027");
  for (const section of ["Kontakt", "SSH-Schlüssel", "Passwort", "Linux"]) expect(text).toContain(section);
  // an RSA key with its size, read from the key itself
  for (const key of ["grace@thinkpad · ED25519", "grace@build-runner · RSA 4096", "yubikey-5c · ED25519-SK"]) expect(text).toContain(key);
  expect(text).toContain("SHA256:4mT0vYz9QeJ1sW8kP2rLxN6aH3dF7gC5bU0iO9yE1qA");
  // no way to connect without a login host to name, and no claim who sees the contact
  expect(text).not.toContain("Verbindung über");
  expect(text).not.toContain("host-ip");
  expect(text).not.toContain("ssh-keygen");
  expect(text).not.toContain("sichtbar für alle");
  expect(text).toContain("Nach dem Ändern meldet Cloud dich überall sonst ab.");
  expect(text).not.toContain("Gilt auch für SSH");
  expect(text).toContain("gültig bis 14.02.2027");
  expect(text).toContain("1284400012");
  // the sidebar's entries under "Mein Konto" jump to the sections
  for (const id of ["konto", "kontakt", "ssh", "passwort", "linux"]) {
    expect(html).toContain(`href="#${id}"`);
    expect(html).toContain(`id="${id}"`);
  }
});

test("an account that ends soon warns; one the administration extends says so; one that never ends offers nothing", async () => {
  const soon = await page("/app/freeipa/me", { ok: true, data: GRACE_SOON });
  expect(soon.text).toContain("12.12.2026 · in 5 Tagen");
  expect(soon.html).toMatch(/data-tone="warn"/);
  expect(soon.text).toContain("Verlängern bis 07.12.2027");

  const off = await page("/app/freeipa/me", { ok: true, data: { ...GRACE, extend: "off" } });
  expect(off.text).toContain("Verlängern kann nur die Verwaltung");
  expect(off.text).not.toContain("Verlängern bis");

  const never = await page("/app/freeipa/me", { ok: true, data: { ...GRACE, extend: "never_expires", expiresAt: null } });
  expect(never.text).toContain("unbefristet");
  expect(never.text).not.toContain("Verlängern");

  // a term that ends before the account does: nothing to extend now
  const short = await page("/app/freeipa/me", { ok: true, data: GRACE }, 30);
  expect(short.text).not.toContain("Verlängern bis");
});

test("without an account to show, the page says why and what the person can do", async () => {
  const other = await page("/app/freeipa/me", failure("not_freeipa"));
  expect(other.text).toContain("Dein Konto kommt nicht aus FreeIPA");
  expect(other.html).toContain('href="/share/freeipa/request"');
  expect((await page("/app/freeipa/me", failure("not_owner"))).text).toContain("FreeIPA-Konten werden hier noch nicht verwaltet");
  const down = await page("/app/freeipa/me", failure("unavailable"));
  expect(down.text).toContain("FreeIPA ist nicht erreichbar");
  expect(down.text).toContain("Erneut versuchen");
  expect(down.html).not.toContain('href="#kontakt"');
});

test("administrators see every Linux ID, also of preserved users and IDs above 2^31", async () => {
  const { text } = await page("/admin/freeipa/linux-identities", { ok: true, data: GRACE });
  for (const part of ["Linux-IDs", "aturing", "ghopper", "klovelace", "aufbewahrt", "4294967295", "3000000000", "/bin/zsh"])
    expect(text).toContain(part);
});

test("a credential that acts for the person sees no account page, as the API answers it", async () => {
  const delegated = {
    kind: "service_account",
    serviceAccount: { id: "22222222-2222-4222-8222-222222222222" },
    delegatedUser: grace,
    scopes: [],
  } as unknown as Actor;
  const { response, reads } = await answer("/app/freeipa/me", { ok: true, data: GRACE }, 365, delegated);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("grace.hopper@example.test");
  expect(reads).toBe(0);
});

test("an RSA key's size is read from its body; anything else has none", () => {
  const field = (bytes: number[]) => [0, 0, (bytes.length >> 8) & 0xff, bytes.length & 0xff, ...bytes];
  const body = (...fields: number[][]) => btoa(String.fromCharCode(...fields.flatMap(field)));
  const type = [...new TextEncoder().encode("ssh-rsa")];
  const modulus = [0x00, 0xc0, ...new Array<number>(255).fill(0x5a)];
  expect(rsaBits(GRACE.sshKeys.find((key) => key.key.startsWith("ssh-rsa"))!.key.split(" ")[1]!)).toBe(4096);
  expect(rsaBits(body(type, [1, 0, 1], modulus))).toBe(2048);
  for (const broken of [
    body([], [], [1]), // no type, no exponent, a modulus of 1
    body(type, [1, 0, 1], [1]), // far below the size OpenSSH accepts
    body([...new TextEncoder().encode("ssh-dss")], [1, 0, 1], modulus), // another type
    body(type, [0], modulus), // an exponent of 0
    body(type, [1, 0, 1], [0xc0, ...modulus.slice(2)]), // a negative modulus
    body(type, [1, 0, 1], modulus, [1]), // bytes after the modulus
    body(type, [1, 0, 1]), // no modulus
    "not base64!",
  ])
    expect(rsaBits(broken)).toBeNull();
});

test("the account messages are complete in every locale", () => {
  expect(accountMessages.check()).toEqual([]);
});
