import { beforeAll, expect, test } from "bun:test";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { accountsAppService, LOGIN_LINKS_PER_ACCOUNT, LOGIN_LINKS_PER_ADMINISTRATOR } from "./app";
import type { AccountsNotificationSender } from "./notification-sender";

const suite = suiteFor("database", "valkey");
const prefix = `link-limit-${crypto.randomUUID().slice(0, 8)}`;
const administrator = (name: string) => ({ userId: crypto.randomUUID(), uid: `${prefix}-${name}`, roles: ["admin"], provider: "local" });
const accepted = { id: "test", status: "queued" as const };
let sent = 0;
const sender: AccountsNotificationSender = {
  sendLoginLink: async () => {
    sent += 1;
    return accepted;
  },
  sendFreeIpaWelcome: async () => accepted,
  sendLocalWelcome: async () => accepted,
  sendRequestDenied: async () => accepted,
  sendAdministrativeMessage: async () => accepted,
};

const account = async (actor: ReturnType<typeof administrator>, name: string) => {
  const created = await accountsAppService.user.create({
    actor,
    processedBy: actor.userId,
    notificationSender: sender,
    data: {
      provider: "local",
      profile: "user",
      email: `${name}.${prefix}@example.test`,
      givenname: "Ada",
      sn: name,
      autoSendNotification: false,
    },
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.data.id;
};
const link = (actor: ReturnType<typeof administrator>, id: string) =>
  accountsAppService.user.sendLoginLink({ actor, id, notificationSender: sender });

suite("sign-in links an administrator sends", () => {
  beforeAll(async () => {
    for (const name of ["auth", "settings", "audit", "logging"])
      await (await import(`../../../../core/src/migrate/core/${name}.ts`)).migrate();
  }, 30000);

  test("one account gets three links in five minutes; the next is refused and mails nobody, other accounts still get theirs", async () => {
    const ada = administrator("ada");
    const target = await account(ada, "target");
    const other = await account(ada, "other");
    sent = 0;
    for (let index = 0; index < LOGIN_LINKS_PER_ACCOUNT; index++) expect(await link(ada, target)).toMatchObject({ ok: true });
    expect(await link(ada, target)).toMatchObject({ ok: false, error: { code: "TOO_MANY_REQUESTS", status: 429 } });
    // another administrator cannot send more to the same inbox either
    expect(await link(administrator("ben"), target)).toMatchObject({ ok: false, error: { status: 429 } });
    expect(sent).toBe(LOGIN_LINKS_PER_ACCOUNT);
    expect(await link(ada, other)).toMatchObject({ ok: true });
  });

  test("one administrator sends thirty links in five minutes; the next is refused, another administrator still sends", async () => {
    const cleo = administrator("cleo");
    const targets = [];
    for (let index = 0; index <= LOGIN_LINKS_PER_ADMINISTRATOR; index++) targets.push(await account(cleo, `team-${index}`));
    sent = 0;
    for (const id of targets.slice(0, LOGIN_LINKS_PER_ADMINISTRATOR)) expect(await link(cleo, id)).toMatchObject({ ok: true });
    const last = targets.at(-1)!;
    expect(await link(cleo, last)).toMatchObject({ ok: false, error: { code: "TOO_MANY_REQUESTS", status: 429 } });
    expect(sent).toBe(LOGIN_LINKS_PER_ADMINISTRATOR);
    expect(await link(administrator("dora"), last)).toMatchObject({ ok: true });
  }, 60000);
});
