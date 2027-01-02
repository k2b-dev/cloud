import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleFirstPartyModule } from "../apps/cloud/cli/test/fixtures/first-party";
import { type PluginCloudState, servedEchoPlugin, servedPlugin, startPluginCloud } from "../apps/cloud/cli/test/fixtures/plugin-cloud";
import { contactsMessages } from "../apps/cloud/services/contacts/src/service/messages";
import { gatewayOpsMessages } from "../apps/cloud/services/gateway-ops/src/messages";
import { notebookServiceMessages } from "../apps/cloud/services/notebooks/src/service/messages";
import { resolvePulseMessages } from "../apps/cloud/services/pulse/src/messages";
import { spacesMessages } from "../apps/cloud/services/spaces/src/service/messages";
import { lastingAccessApiMessages } from "../packages/cloud/src/api/lasting-access-messages";

/**
 * A route that is gone tells people which command took its place. They read this in an older plugin, and a new `cld` leaves
 * that plugin as it is. So the commands of the message have to work exactly as written, one after the other.
 */
const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const [account, serviceAccounts] = await Promise.all([bundleFirstPartyModule("account"), bundleFirstPartyModule("service-accounts")]);
const older = await Promise.all(["account", "service-accounts"].map((name) => servedEchoPlugin("1.0.0", "1.0.0", { name })));

const noAccounts = { items: [], pagination: { page: 1, per_page: 100, total: 0, total_pages: 0, has_next: false } };
const answers: Record<string, unknown> = {
  "/api/me/service-accounts": noAccounts,
  "/api/resources/types/gateway-ops.metrics/service-accounts": { path: "/api/metrics-accounts", levels: ["read"] },
  "/api/metrics-accounts/cloud": noAccounts,
  "/api/resources/types/notebooks.notebook/service-accounts": { path: "/api/notebook-accounts", levels: ["read", "write", "admin"] },
  "/api/notebook-accounts/hArb27": noAccounts,
  "/api/resources/types/contacts.book/service-accounts": {
    path: "/api/contacts/_cloud/service-accounts/book",
    levels: ["read", "write", "admin"],
  },
  "/api/contacts/_cloud/service-accounts/book/Ab12Cd": noAccounts,
  "/api/resources/types/pulse.source/service-accounts": { path: "/api/pulse/_cloud/service-accounts/source", levels: ["write"] },
  "/api/pulse/_cloud/service-accounts/source/Src001": noAccounts,
  "/api/resources/types/spaces.space/service-accounts": {
    path: "/api/spaces/_cloud/service-accounts/space",
    levels: ["read", "write", "admin"],
  },
  "/api/spaces/_cloud/service-accounts/space/Sp12Ab": noAccounts,
};

/** One person with two profiles, whose Clouds were updated after the person installed these plugins. */
const updatedCloud = async (installed: readonly string[]) => {
  const dir = await mkdtemp(join(tmpdir(), "cld-moved-commands-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const asked: string[] = [];
  const cloud: PluginCloudState = {
    plugins: older,
    authorizations: [],
    respond: (request) => {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      return pathname in answers ? Response.json(answers[pathname]) : undefined;
    },
  };
  const server = startPluginCloud(cloud);
  cleanup.push(() => server.stop(true));
  const config = join(dir, "config.json");
  const profile = { server: server.url.origin, token: "token" };
  await writeFile(config, JSON.stringify({ currentProfile: "home", profiles: { home: profile, work: profile } }));
  const run = async (args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../apps/cloud/cli/src/index.ts"), ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: dir, XDG_CONFIG_HOME: dir, CLD_CONFIG: config },
      stdout: "ignore",
      stderr: "pipe",
    });
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { exitCode, stderr };
  };
  for (const name of installed) expect(await run(["--profile", "work", "plugins", "install", name])).toMatchObject({ exitCode: 0 });
  cloud.plugins = [servedPlugin("account", "2.0.0", account), servedPlugin("service-accounts", "2.0.0", serviceAccounts)];
  return { asked, run };
};

const keys = (locale: string) => lastingAccessApiMessages.resolve([locale]).t.apiKeysMoved({ page: "https://cloud.example.test/me" });
const metrics = (locale: string) => gatewayOpsMessages.resolve([locale]).t.metricsTokensReplaced;
const notebook = (locale: string) => notebookServiceMessages.resolve([locale]).t.apiKeysMoved({ notebook: "hArb27" });
const contacts = (locale: string) => contactsMessages(locale).apiKeysMoved({ id: "Ab12Cd" });
const pulse = (locale: string) => resolvePulseMessages(locale).t.sourceKeysMoved({ source: "Src001" });
const space = (locale: string) => spacesMessages(locale).apiKeysMoved({ space: "Sp12Ab" });

test.each([
  ["personal keys, with an older account plugin", keys, ["account"], "/api/me/service-accounts"],
  ["metrics tokens, without the plugin", metrics, [], "/api/metrics-accounts/cloud"],
  ["metrics tokens, with an older plugin", metrics, ["service-accounts"], "/api/metrics-accounts/cloud"],
  ["keys of a notebook, without the plugin", notebook, [], "/api/notebook-accounts/hArb27"],
  ["keys of a notebook, with an older plugin", notebook, ["service-accounts"], "/api/notebook-accounts/hArb27"],
  ["keys of an address book, without the plugin", contacts, [], "/api/contacts/_cloud/service-accounts/book/Ab12Cd"],
  ["keys of an address book, with an older plugin", contacts, ["service-accounts"], "/api/contacts/_cloud/service-accounts/book/Ab12Cd"],
  ["keys of a Pulse source, without the plugin", pulse, [], "/api/pulse/_cloud/service-accounts/source/Src001"],
  ["keys of a Pulse source, with an older plugin", pulse, ["service-accounts"], "/api/pulse/_cloud/service-accounts/source/Src001"],
  ["keys of a Space, without the plugin", space, [], "/api/spaces/_cloud/service-accounts/space/Sp12Ab"],
  ["keys of a Space, with an older plugin", space, ["service-accounts"], "/api/spaces/_cloud/service-accounts/space/Sp12Ab"],
] as const)(
  "the commands that took the place of %s work as the message writes them",
  async (_, message, installed, list) => {
    const [en, de] = ["en", "de"].map((locale) => [...message(locale).matchAll(/[“„]cld ([^”“]+)[”“]/g)].map(([, words = ""]) => words));
    expect(de).toEqual(en);
    const commands = (en ?? []).map((words) => ["--profile", "work", ...words.split(" ")]);
    const last = commands.at(-1) ?? [];
    const { asked, run } = await updatedCloud(installed);
    expect((await run(last)).exitCode).not.toBe(0);
    expect(asked).not.toContain(list);
    for (const command of commands) expect(await run(command), command.join(" ")).toMatchObject({ exitCode: 0 });
    expect(asked).toContain(list);
  },
  30_000,
);
