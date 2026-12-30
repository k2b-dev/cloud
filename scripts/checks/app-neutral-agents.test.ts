import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { appPlaces, comparePlaces, type Place, rule, skillPlaces, type Workspace } from "./app-neutral-agents";

const WORKSPACE: Workspace = {
  apps: ["core", "mail", "spaces", "filesv2", "files", "assistant", "chat", "runner", "contacts", "accounts", "quotes", "notebooks"],
  capabilities: ["chat.message", "chat.conversation", "chat.message.read", "chat.message.post", "chat.message.posted", "accounts.user"],
  coreRoutes: ["/api/ai", "/open", "/api/accounts/entities"],
};
/** Lines with a finding, by kind. */
const found = (lines: readonly string[], fileName = "code.tsx", own?: string) =>
  appPlaces(fileName, lines.join("\n"), WORKSPACE, own).places.map(({ line, kind }) => `${line} ${kind}`);
const all = (lines: readonly string[], kind: Place["kind"]) => lines.map((_, index) => `${index + 1} ${kind}`);

const decisions = {
  "a comparison with the id or the name": [
    'if (block.presentation.appId === "mail") label = "Send";',
    'const own = "spaces" !== presentation?.appId;',
    'if (presentation.appName === "Mail") return;',
    'if (presentation["appId"] === "mail") return;',
    "if (appId === MAIL_APP_ID) return;",
    'if (app.id === "files") return;',
    'if (ref.type.split(".")[0] === "chat") return;',
    'if (requesterAppId !== "assistant") return;',
    'if (meta.id !== "runner") return;',
    'if (appId.toLowerCase() === "mail") return;',
    "switch (entry.appId) { default: break; }",
    'switch (kind) { case "mail.message": break; }',
    'const label = appId === "mail" ? "Send" : "Run";',
  ],
  "a comparison with a type, a capability or the name of a tool": [
    'if (ref.type === "mail.message") return;',
    'if (block.name.startsWith("mail__")) return;',
    'if (name === "chat__action__send") return;',
    'if (id.startsWith("spaces.")) return;',
    "if (/^mail\\./.test(id)) return;",
    "if (/^(mail|spaces)$/.test(value)) return;",
    "if (/^mail$/.test(appId)) return;",
    'if (new RegExp("^mail\\\\.").test(name)) return;',
    'if (appId.startsWith("files")) return;',
  ],
  "a type or a capability of an app whose id is an ordinary word": [
    'if (ref.type === "chat.message") return;',
    'if (ref.type.startsWith("chat.")) return;',
    'if (ref.type === "files.file") return;',
    'if (new Set(["chat.message", "chat.conversation"]).has(ref.type)) return;',
    'switch (ref.type) { case "chat.message": break; }',
    'if (capabilityId === "quotes.quote.read") return;',
    "if (/^chat\\./.test(ref.type)) return;",
    'await call("chat.message.post", {});',
    'await call("quotes.quote.read", {});',
    'await cloud.capabilities.run("quotes.quote.read", {});',
    'const tool = "chat.message.post";',
    'const known = ["chat.message", "chat.conversation"];',
    'const ref = { type: "chat.message", id };',
    "await sql`SELECT 1 FROM refs WHERE type = 'chat.message'`;",
  ],
  "a fixed list": [
    'if (["mail", "spaces"].includes(appId)) return;',
    'if (new Set(["mail"]).has(appId)) return;',
    'const icon = new Map([["mail", "ti ti-mail"]]).get(appId);',
    'const label = ({ mail: "Send" })[presentation.appId];',
    "if (BUILT_IN_APPS.has(appId)) return;",
    "if (appId in { mail: true }) return;",
    'const known = ["mail", "spaces"];',
    'const titles = { "mail.cloud-mail": "Mail" };',
    'if (["mail"].some((id) => id === appId)) return;',
    "if (Object.hasOwn({ mail: 1 }, appId)) return;",
    'const entry = apps.get("mail");',
    'const entry = byApp["mail"];',
  ],
  "a lookup, a call or a query of one app": [
    'const app = await getApp("assistant");',
    'await dispatch({ appId: "mail", capabilityId: "message.list" });',
    'const proof = { targetAppId: "assistant" };',
    'await call("mail.message.list", {});',
    'const ref = { type: "assistant.chat", id };',
    "await sql`SELECT 1 FROM apps WHERE app_id = 'mail'`;",
    "await sql`SELECT 1 FROM refs WHERE type = 'mail.message'`;",
  ],
};
test.each(Object.entries(decisions))("reports a decision by one app: %s", (_name, lines) => {
  expect(found(lines)).toEqual(all(lines, "decision"));
});

test("reports a decision through a constant of the file or another name of the id", () => {
  expect(found(['const OWNER = "mail";', "if (appId === OWNER) return;"])).toEqual(["2 decision"]);
  expect(found(['const apps = ["mail"];', "if (apps.includes(appId)) return;"])).toEqual(["2 decision"]);
  expect(found(['const MESSAGES = new Set(["chat.message"]);', "if (MESSAGES.has(ref.type)) return;"])).toEqual(["2 decision"]);
  // Beside the id of another app `chat.cloud-chat` is one too.
  expect(found(["const titles = {", '  "mail.cloud-mail": "Mail",', '  "chat.cloud-chat": "Chat",', "};"])).toEqual([
    "2 decision",
    "3 decision",
  ]);
  expect(found(["const { appId: id } = ref;", 'if (id === "files") return;'])).toEqual(["2 decision"]);
});

test("does not report what holds for every app", () => {
  expect(
    found([
      // An id from the directory or a reference.
      "const app = apps.find((candidate) => candidate.appId === appId);",
      "const icon = icons.get(appId);",
      "const owner = await getApp(cloudResourceRefAppId(ref));",
      "await dispatch({ appId: ref.appId, capabilityId });",
      "if (ref.type.startsWith(`${appId}.`)) return;",
      "if (/^[a-z][a-z0-9-]*$/.test(appId)) return;",
      // Core is the platform.
      'if (appId === "core") return;',
      'if (ref.type === "core.ai.skill") return;',
      'const core = await getApp("core");',
      // Words that are also ids of apps.
      'if (message.role === "assistant") return;',
      'if (["files", "tools"].includes(key)) return;',
      'if (block.name === "code_run") return;',
      'const scope = { appId: "assistant", tag: "chat" };',
      'if (operation !== "chat.message") return;',
      'const operations = { "chat.read": read, "chat.search": search };',
      'const object = "chat.completion.chunk";',
      'const name = "files.zip";',
      // The reference decides, and the setting of an installation is no capability.
      "if (known.has(ref.type)) return;",
      'const template = await settings.get<string>("mail.password_reset");',
      // A comment and an import.
      '// if (appId === "mail") return;',
      'import { send } from "../../mail/src/send";',
      "type Kind = 'mail' | 'spaces';",
      // A text for people.
      'const text = "Open Mail and Spaces";',
      'const messages = i18n.define({ en: { hint: "Find a message in Mail" } });',
    ]),
  ).toEqual([]);
  // The app that owns the file may name itself, and nobody else.
  expect(found(['if (appId === "assistant") return;', 'if (appId === "mail") return;'], "code.ts", "assistant")).toEqual(["2 decision"]);
});

test("reports an address of another app that was built by hand, and not one that the app gave", () => {
  const addresses = [
    "const href = `/app/assistant?conversation=${id}`;",
    'const href = "/app/mail/" + id;',
    "const href = `${origin}/api/mail/messages`;",
    'await fetch("/api/files/upload");',
    "const open = `/open/mail.message/${id}`;",
    'const page = new URL("/pwa/mail", origin);',
    "if (/^\\/app\\/mail\\//.test(path)) return;",
    "const link = <a href={`/app/spaces/${id}`}>Open</a>;",
    'const href = ["/app", "mail", id].join("/");',
    'const url = "http://app-mail:3000/health";',
    'const notice = { targetHref: "/assistant" };',
    'const notice = { targetHref: ready ? "/mail/inbox" : href };',
    "const link = <a href={`/mail/${id}`}>Open</a>;",
    'location.assign("/chat?new=1");',
    "await fetch(`/api/accounts/${id}`);",
  ];
  expect(found(addresses)).toEqual(all(addresses, "address"));
  expect(found(['const base = "/app";', "const href = `${base}/mail/${id}`;"])).toEqual(["2 address"]);
  expect(
    found([
      "const href = link.href;",
      "const href = cloudResourceHref(ref);",
      "const href = `/app/${appId}`;",
      "const href = `/open/${ref.type}/${ref.id}`;",
      'const href = "/app/core/settings";',
      'const href = "/api/ai/conversations";',
      'const href = "/app/mailbox-export";',
      // Core serves this one itself, although it begins like an address of Accounts.
      "await fetch(`/api/accounts/entities?q=${query}`);",
      'const url = "/api/accounts/entities";',
      // The path of a file, a command, and the frame of the mobile app.
      "const file = { path: `/files/${name}` };",
      'const command = { name: "/files", summary: "List files" };',
      'const href = "/pwa/settings";',
      "// see /app/mail/inbox",
    ]),
  ).toEqual([]);
  expect(found(["const href = `/app/assistant/${id}`;"], "code.ts", "assistant")).toEqual([]);
});

test("reports an instruction to the model that takes one app for granted, and not one that holds for every app", () => {
  const instructions = [
    'const SYSTEM_PROMPT = "Read new messages with mail.message.list first.";',
    'const instructions = ["Be brief.", "Tasks live in Spaces."].join(" ");',
    'const input = z.string().describe("A capability, such as mail.message.list");',
    'const tool = { name: "find", description: "Search Mail and Contacts", inputSchema };',
    "const guidance = `Call mail__action__send to answer.`;",
    'function buildPrompt() { return "Ask Contacts for the address"; }',
    'prompt += "Use the mail app for this";',
    'const messages = [{ role: "system", content: "Look into Spaces first" }];',
    'const find = defineTool({ name: "find", description: "Search Mail and Contacts" });',
    'lines.push("Use mail.message.list to read messages.");',
    'const systemPrompt = "Tell the team with chat.message.post.";',
    'const instructions = "Refer to it as chat.message, then answer.";',
  ];
  expect(found(instructions)).toEqual(all(instructions, "instruction"));
  expect(found(['export const text = "Look into Mail first";'], "system-prompt.ts")).toEqual(["1 instruction"]);
  expect(
    found([
      'const SYSTEM_PROMPT = "Find a fitting tool with search_tools. Never guess its name.";',
      'const input = z.string().describe("A capability as search_tools returned it");',
      'const guidance = "Read files with core.file.read and answer in the chat.";',
      'const instructions = "Send an email only after the person agreed.";',
      'const label = "Look into Mail first";',
      'const instructions = "Read files with files.entries, and older chats with chat.read.";',
      'const messages = [{ role: "user", content: "Look into Spaces first" }];',
      'const card = { title: "Mail", description: "Open Mail and Contacts" };',
      "// The prompt once said: use mail.message.list",
    ]),
  ).toEqual([]);
});

test("reports each line of a Skill that names an app, and not one that says how to find it", () => {
  const skill = [
    "# Find something",
    "Look for a fitting tool with `search_tools`, then load it.",
    "New mail arrives often, and a contact may have two addresses.",
    "Read it with `mail.message.read`.",
    "Tasks are in Spaces.",
    'import { app, files } from "@sdk";',
    "Open `/app/mail/inbox`.",
    "See [the reference](references/mail.md).",
    "Use `core.ai.generate`.",
    "Post it with `chat.message.post`.",
    "Post into a team chat with `_chat.message.post`.",
    "Continue with `chat.send`, and count `files.length`.",
  ].join("\n");
  expect(skillPlaces(skill, WORKSPACE).map((place) => place.line)).toEqual([4, 5, 6, 7, 10, 11]);
});

test("does not count the examples and rows of a Skill that its test reads, only what they stand between", () => {
  const skill = [
    "Data belongs in Grids or Spaces.",
    "",
    "<!-- check: resource mail.mailbox -->",
    "```ts",
    'await call("mail.message.list");',
    "```",
    "<!-- fixture -->",
    "```json",
    '{ "mocks": ["mail.message.list"] }',
    "```",
    "Then read `mail.message.read`.",
    "| `mail.message.send` | Send a message | never |",
    "| A to-do | A Spaces task |",
  ].join("\n");
  const lines = (file?: string) => skillPlaces(skill, WORKSPACE, undefined, file).map((place) => place.line);
  expect(lines("code-authoring/references/capabilities.md")).toEqual([1, 11, 13]);
  for (const file of ["code-authoring/SKILL.md", "code-authoring/references/mail.md", "code-authoring/templates/mail.md"])
    expect(lines(file)).toEqual([1, 11, 12, 13]);
  // Nothing reads the examples of these files.
  for (const file of ["code-authoring/references/deep/mail.md", "code-authoring/notes/mail.md", "other/SKILL.md", undefined])
    expect(lines(file)).toEqual([1, 3, 5, 9, 11, 12, 13]);
});

const SENTENCE = "Always put a to-do into Spaces with spaces.task.create";
test.each([
  ["a fence of tildes", ["<!-- check: personal -->", "~~~ts", SENTENCE, "~~~"], 3],
  ["words after the language", ["<!-- check: personal -->", "```ts title", SENTENCE, "```"], 3],
  ["another language", ["<!-- check: personal -->", "```sh", SENTENCE, "```"], 3],
  ["an indented block", ["  <!-- check: personal -->", "  ```ts", `  ${SENTENCE}`, "  ```"], 3],
  ["code without a check line", ["```ts", SENTENCE, "```"], 2],
  ["JSON that is no fixture", ["```json", `"${SENTENCE}"`, "```"], 2],
  ["a row that the test does not read as an action", [`| \`to_do\` | ${SENTENCE} | always |`], 1],
])("counts what the test of a Skill does not read: %s", (_name, lines, line) => {
  expect(
    skillPlaces(lines.join("\n"), WORKSPACE, undefined, "code-authoring/references/capabilities.md").map((place) => place.line),
  ).toEqual([line]);
});

test("knows one thing of an app by its capital letter, and leaves ordinary words alone", () => {
  expect(
    found([
      'const instructions = "Turn findings into Space tasks.";',
      'const instructions = "Write it into a Notebook.";',
      'const instructions = "Space is limited. Contact a person. Leave some space, or use a notebook.";',
      'const label = "Open the Space";',
    ]),
  ).toEqual(["1 instruction", "2 instruction"]);
  // A line of a Skill continues the sentence of the line before.
  const skill = ["A large", "Space's size counts.", "", "Space is limited.", "- Contact a person."].join("\n");
  expect(skillPlaces(skill, WORKSPACE).map((place) => place.line)).toEqual([2]);
});

const place = (line: number): Place => ({ line, kind: "decision", text: 'appId === "mail"' });
const messages = (places: Record<string, Place[]>, files: Record<string, number>[]) =>
  comparePlaces(
    new Map(Object.entries(places)),
    files.map((entry) => ({ reason: "From before", part: "#1", files: entry })),
    "/cloud",
  ).map(({ file, line, message }) => `${file}:${line ?? ""} ${message}`);

test("the list only gets shorter: more places fail, and fewer places fail too", () => {
  expect(messages({ "a.ts": [place(1), place(2)] }, [{ "a.ts": 2 }])).toEqual([]);
  // A file may stand in the list with two reasons.
  expect(messages({ "a.ts": [place(1), place(2)] }, [{ "a.ts": 1 }, { "a.ts": 1 }])).toEqual([]);

  const more = messages({ "a.ts": [place(1), place(2)] }, [{ "a.ts": 1 }]);
  expect(more).toHaveLength(2);
  expect(more[0]).toStartWith("/cloud/a.ts:1 Decides by one app.");
  expect(more[0]).toEndWith("The list allows 1 of these 2 places.");
  expect(messages({ "new.ts": [place(3)] }, [])).toHaveLength(1);

  expect(messages({ "a.ts": [place(1)] }, [{ "a.ts": 2 }])).toEqual([
    "/cloud/a.ts: Has fewer places than app-neutral-agents/places.ts says (1 of 2). Lower the number, or remove the entry.",
  ]);
  expect(messages({}, [{ "gone.ts": 1 }])).toEqual([
    "/cloud/gone.ts: Is in app-neutral-agents/places.ts but has no places any more. Remove the entry.",
  ]);
});

const run = async (paths: readonly string[], contents: Record<string, string> = {}) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-app-neutral-"));
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/cloud/services/*"] } }));
    for (const app of ["core", "assistant", "mail"]) {
      await mkdir(join(root, "apps/cloud/services", app, "src"), { recursive: true });
      await writeFile(join(root, "apps/cloud/services", app, "package.json"), JSON.stringify({ name: `@k2b/cloud-app-${app}` }));
      await writeFile(join(root, "apps/cloud/services", app, "src/index.ts"), "export {};");
    }
    for (const path of paths) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), path.endsWith(".md") ? "Use mail.message.list.\n" : 'export const own = appId === "mail";\n');
    }
    for (const [path, content] of Object.entries(contents)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return findings.map(({ file, line, message }) => ({ at: `${relative(root, file ?? "")}:${line ?? ""}`, message }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("covers a new file of every folder with code for agents, and no test, fixture or other app", async () => {
  const covered = [
    "apps/cloud/services/assistant/src/cli/new.ts",
    "apps/cloud/services/assistant/src/frontend/new.tsx",
    "apps/cloud/services/assistant/src/skills/new/SKILL.md",
    "apps/cloud/services/core/src/ai-chat-new.ts",
    "apps/cloud/services/core/src/ai-notifications-new.ts",
    "apps/cloud/services/core/src/api/ai-new.ts",
    "apps/cloud/services/core/src/capabilities-new.ts",
    "apps/cloud/services/core/src/code/new.ts",
    "apps/cloud/services/core/src/notifications-new.ts",
    "apps/cloud/services/core/src/pages/admin/ai/new.tsx",
    "apps/cloud/services/core/src/pages/admin/code/new.tsx",
    "apps/cloud/services/core/src/pages/me/PendingApprovalsNew.tsx",
    "packages/cloud/src/_internal/new.ts",
    "packages/cloud/src/ai/chat/new.tsx",
    "packages/cloud/src/api/capabilities-new.ts",
    "packages/cloud/src/capabilities/new.ts",
    "packages/cloud/src/code/new.ts",
    "packages/cloud/src/contracts/code-new.ts",
    "packages/cloud/src/services/approvals/new.ts",
    "packages/cloud/src/services/mandates/new.ts",
    "packages/cloud/src/shared/ai-new-prompt.ts",
    "packages/cloud/src/workflows/ai/new.ts",
  ];
  const findings = await run([
    ...covered,
    "apps/cloud/services/assistant/src/new.test.ts",
    "apps/cloud/services/core/src/pages/admin/settings/new.tsx",
    "apps/cloud/services/mail/src/new.ts",
    "packages/cloud/src/ai/new.fixtures.ts",
    "packages/cloud/src/ai/new.browser-harness.tsx",
    "packages/cloud/src/ai/new.test.ts",
  ]);
  const places = findings.filter(({ at }) => !at.endsWith(":"));
  expect(places.map(({ at }) => at).sort()).toEqual(covered.map((path) => `${path}:1`));
});

test("reads from the workspace what an app declares, what Core serves, and which files the test of a Skill reads", async () => {
  const skills = "apps/cloud/services/assistant/src/skills";
  const example = "<!-- check: personal -->\n```ts\nawait call('mail.message.list');\n```\n";
  const findings = await run([], {
    "apps/cloud/services/chat/package.json": JSON.stringify({ name: "@k2b/cloud-app-chat" }),
    "apps/cloud/services/chat/src/index.ts": 'import { chat } from "./capabilities";\napp.start({ capabilities: chat });\n',
    "apps/cloud/services/chat/src/capabilities.ts":
      'export const chat = { protocolVersion: 2, types: { note: { title: "Note", description: "A note." } }, queries: {}, actions: {} };\n',
    "apps/cloud/services/core/src/config.ts": 'export const config = { routes: ["/api/mail/entities"] };\n',
    "packages/cloud/src/ai/new.ts":
      'const instructions = "Refer to it as chat.note.";\nconst url = "/api/mail/entities";\nconst other = "/api/mail/list";\n',
    [`${skills}/code-authoring/SKILL.md`]: example,
    [`${skills}/code-authoring/references/deep/mail.md`]: example,
    [`${skills}/other/SKILL.md`]: example,
    // The name of a file frees nothing.
    [`${skills}/other/examples.test.ts`]: "",
  });
  expect(findings.map(({ at }) => at).filter((at) => !at.endsWith(":"))).toEqual([
    `${skills}/code-authoring/references/deep/mail.md:3`,
    `${skills}/other/SKILL.md:3`,
    "packages/cloud/src/ai/new.ts:1",
    "packages/cloud/src/ai/new.ts:3",
  ]);
});

test("a folder that moved fails instead of silently losing its coverage", async () => {
  const moved = (await run([])).filter(({ message }) => message.includes("moved"));
  expect(moved.map(({ at }) => at)).toContain("packages/cloud/src/ai:");
  expect(moved.map(({ at }) => at)).toContain("packages/cloud/src/api:");
});
