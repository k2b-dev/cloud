import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import * as codeExecution from "@k2b/cloud/ai";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { generateCodeSdk } from "@k2b/cloud/code";
import { encodeChatValue } from "@k2b/cloud/code/chat-run";
import type { RunnerBridge, RunnerCallResponse } from "@k2b/cloud/code/runner";
import { CapabilityFileMetadataSchema, type CapabilityManifest } from "@k2b/cloud/contracts";
import type { ServiceAccount } from "@k2b/cloud/services";
import { z } from "zod";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { RuntimeCapabilityRequest, runtimeCapabilities } from "./capability-runtime";
import type { ArtifactIdentity } from "./identity";
import { FIXTURE_JOB, runChatRunnerFixture } from "./runner-code.test-fixture";
import { createRunnerCodeHost as createManagedCodeHost } from "./runner-code-host";
import * as sdkProvider from "./runtime/code-run-sdk";
import { testIdentity } from "./test-identity";

useUnitClients();
const NOW = Date.UTC(2030, 0, 2);
afterEach(() => {
  jest.useRealTimers();
});
const manifest = compileCapabilityManifest("demo", {
  protocolVersion: 3,
  types: { folder: { title: "Folder", description: "Fixture folder" } },
  queries: {
    list: {
      title: "List",
      description: "Fixture list",
      target: "folder",
      openWorld: false,
      input: z.object({}).strict(),
      data: z.array(z.object({ name: z.string(), amount: z.number() })),
      run: () => {
        throw new Error("No live provider");
      },
    },
  },
});

/** Real Runner job dispatch and script bytes; this engine fixture only replaces Linux privilege isolation.
 * The image tests exercise the same chat-job adapter with the production workerd engine. */
function fixture(
  options: {
    remote?: boolean;
    manifests?: CapabilityManifest[];
    fetch?: (path: string, init?: RequestInit) => Promise<Response>;
    pieces?: RunnerBridge["pieces"];
    identity?: Pick<ArtifactIdentity, "actor" | "accessSubject">;
  } = {},
) {
  jest.setSystemTime(NOW);
  const sdk = spyOn(sdkProvider, "codeRunSdk").mockResolvedValue(generateCodeSdk(options.manifests ?? [manifest], { mode: "code_run" }));
  const authorization = spyOn(codeExecution, "authorizeCodeExecution").mockResolvedValue({
    config: { kind: "chat", input: "Fixture" },
  } as Awaited<ReturnType<typeof codeExecution.authorizeCodeExecution>>);
  const calls: unknown[] = [];
  const capability = spyOn(runtimeCapabilities, "prepare").mockImplementation(async (request) => {
    calls.push(request);
    return { status: "completed", result: { ok: true, data: { data: [{ name: "Ada", amount: 12.5 }] } } };
  });
  const localPaths: string[] = [];
  const people: ({ id: string; name: string } | null)[] = [];
  const bridgeCalls: { method: string; args: unknown[]; result: unknown }[] = [];
  const httpRequests: unknown[] = [];
  const approve = jest.fn(async (_request: unknown, _signal?: AbortSignal) => ({ approved: true }));
  const transport = jest.fn(async (_request: Request): Promise<Response> => {
    throw new Error("Unexpected live Core request");
  });
  const host = createManagedCodeHost({
    current: () => ({
      turnId: "22222222-2222-4222-8222-222222222222",
      context: {
        ...testIdentity("33333333-3333-4333-8333-333333333333"),
        ...options.identity,
        conversationId: "11111111-1111-4111-8111-111111111111",
        locale: "en-US",
        timeZone: "UTC",
        signal: new AbortController().signal,
      },
    }),
    transport,
    fetch: async (path, init) => {
      localPaths.push(path);
      if (options.fetch && path.includes("/stream/")) return options.fetch(path, init);
      if (path === "/api/assistant/chat-code/runtime/http") {
        const body = JSON.parse(String(init?.body));
        httpRequests.push(body);
        return Response.json({
          id: body.id,
          url: body.request.url,
          method: body.request.method,
          headers: body.request.headers,
          bodyBytes: 4,
          bodyPreview: "test",
          bodyTruncated: false,
        });
      }
      if (path.startsWith("/api/assistant/chat-code/runtime/http/")) {
        const decision = JSON.parse(String(init?.body));
        httpRequests.push(decision);
        return decision.approved
          ? Response.json({ status: 200, headers: {}, body: btoa("response") })
          : Response.json({ code: "ACCESS_DENIED", message: "HTTP request denied" }, { status: 403 });
      }
      if (path.endsWith("/files") && init?.method === "POST") return Response.json({ file: { path: "/files/output.csv", version: 1 } });
      throw new Error(`Unexpected request ${path}`);
    },
    approve,
    start: options.remote
      ? undefined
      : (input, hooks, signal, _bindGuard, bindJob) => {
          bindJob(FIXTURE_JOB);
          people.push(input.context.user);
          return runChatRunnerFixture(
            input,
            {
              ...hooks,
              request: async (method, args, signal) => {
                const result = await hooks.request(method, args, signal);
                bridgeCalls.push({ method, args, result });
                return result;
              },
            },
            signal,
            options.pieces,
          );
        },
  });
  const execute = (name: "code_run" | "code_inspect" | "code_stop" | "code_export", args: unknown, callId = "fixture-run") =>
    host.execute({
      name,
      args,
      callId,
      conversationId: "11111111-1111-4111-8111-111111111111",
      turnId: "22222222-2222-4222-8222-222222222222",
    });
  return {
    host,
    transport,
    execute,
    calls,
    localPaths,
    people,
    bridgeCalls,
    capability,
    authorization,
    approve,
    httpRequests,
    sdk,
    close: async () => {
      await host.close();
      sdk.mockRestore();
      capability.mockRestore();
      authorization.mockRestore();
    },
  };
}

test("code_run uses the runner fixture, generated SDK, same result card and captured CSV export without Chromium", async () => {
  const f = fixture();
  try {
    const result = await f.execute("code_run", {
      code: `import {demo, sheet} from "@sdk";
      export default async () => {
        const {data: rows} = await demo.folder(["dynamic", "folder"].join("-")).list({});
        await cloud.download("output.csv", await sheet.toCsv(rows, {bom:false}));
        console.info("calculated");
        return {answer:42, locale:cloud.locale};
      }`,
    });
    expect(result).toMatchObject({
      runId: "fixture-run",
      status: "ready",
      output: '{"answer":42,"locale":"en-US"}',
      userVisible: false,
      files: [{ name: "output.csv", type: "text/plain;charset=utf-8" }],
      logs: expect.arrayContaining([expect.objectContaining({ text: "calculated" })]),
    });
    expect(f.calls).toMatchObject([
      {
        name: "demo.list",
        target: { type: "demo.folder", id: "dynamic-folder" },
        refs: {},
        conversationId: "11111111-1111-4111-8111-111111111111",
      },
    ]);
    expect(await f.execute("code_export", { runId: "fixture-run", name: "output.csv" }, "export")).toMatchObject({
      path: "/files/output.csv",
      version: 1,
    });
    expect(await f.execute("code_stop", { runId: "fixture-run" }, "stop")).toEqual({ runId: "fixture-run", stopped: true });
  } finally {
    await f.close();
  }
}, 20_000);

test("code_run unpacks a ZIP, reads XML and captures a newly created ZIP", async () => {
  const f = fixture();
  try {
    const result = await f.execute("code_run", {
      code: `export default async () => {
        const source = await cloud.zip.create([{name:"bank/report.xml", data:"<Document>bank report</Document>"}], "input.ZIP");
        const zip = await cloud.zip.open(source);
        const xml = await zip.text("bank/report.xml");
        const bytes = await zip.read("bank/report.xml");
        const output = await cloud.zip.create([{name:"report.xml", data:bytes}], "reports.zip");
        await cloud.download(output.name, output);
        return {entries:zip.entries.length, xml};
      }`,
    });
    expect(result).toMatchObject({
      status: "ready",
      output: '{"entries":1,"xml":"<Document>bank report</Document>"}',
      files: [{ name: "reports.zip", type: "application/zip" }],
    });
  } finally {
    await f.close();
  }
});

test("a script sees the person who runs it themselves, and nobody behind a service account", async () => {
  const owner = testIdentity("33333333-3333-4333-8333-333333333333");
  const account = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Report",
    kind: "standalone",
    status: "active",
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2030-01-01T00:00:00Z",
    owner: { kind: "organization" },
    access: "own",
    managedBy: null,
  } satisfies ServiceAccount;
  const person = { kind: "user", user: owner.user } as const;
  const asAccount = { type: "service_account", serviceAccountId: account.id } as const;
  const program = (facts: Partial<ServiceAccount>, delegatedUser: typeof owner.user | null = null): ArtifactIdentity["actor"] => ({
    kind: "service_account",
    serviceAccount: { ...account, ...facts },
    delegatedUser,
    scopes: ["write"],
  });
  const ofPerson = { kind: "person", userId: owner.user.id } as const;
  const themselves = { id: owner.user.id, name: "Test User" };
  const rows: [string, Pick<ArtifactIdentity, "actor" | "accessSubject">, typeof themselves | null][] = [
    ["a person in the browser", { actor: person, accessSubject: owner.accessSubject }, themselves],
    ["the Cloud app on a phone", { actor: { ...person, sessionKind: "app" }, accessSubject: owner.accessSubject }, themselves],
    ["a program that a person connected", { actor: { ...person, oauthScopes: ["write"] }, accessSubject: owner.accessSubject }, themselves],
    [
      "a program with all rights of a person",
      {
        actor: program({ kind: "user_delegated", delegatedUserId: owner.user.id, owner: ofPerson, access: "owner" }, owner.user),
        accessSubject: { type: "user", userId: owner.user.id, delegatedByServiceAccountId: account.id },
      },
      null,
    ],
    ["a person's own account", { actor: program({ kind: null, owner: ofPerson }), accessSubject: asAccount }, null],
    [
      "the account of an object",
      {
        actor: program({ kind: "resource_bound", owner: { kind: "resource", ref: { type: "inventory.item", id: "made-up" } } }),
        accessSubject: asAccount,
      },
      null,
    ],
    [
      "Code",
      {
        actor: program({
          kind: "code",
          title: "Hidden title",
          owner: { kind: "resource", ref: { type: "inventory.item", id: "made-up" } },
          managedBy: { appId: "core", for: { type: "core.code", id: "made-up" } },
        }),
        accessSubject: asAccount,
      },
      null,
    ],
    ["an account of the organization", { actor: program({}), accessSubject: asAccount }, null],
    [
      "the account with which an app signs in",
      {
        actor: program({
          kind: "resource_bound",
          appId: "inventory",
          resourceType: "cloud.app",
          resourceId: "inventory",
          owner: { kind: "resource", ref: { type: "cloud.app", id: "inventory" } },
        }),
        accessSubject: asAccount,
      },
      null,
    ],
  ];
  for (const [who, identity, seen] of rows) {
    const f = fixture({ identity });
    try {
      await f.execute("code_run", { code: "export default () => 1;" });
      expect({ who, seen: f.people }).toEqual({ who, seen: [seen] });
    } finally {
      await f.close();
    }
  }
}, 60_000);

test("raw code_run retries a failed catalog load without admitting an unchecked call", async () => {
  const f = fixture();
  f.sdk.mockRejectedValueOnce(new Error("Catalog temporarily unavailable"));
  try {
    const result = await f.execute("code_run", {
      code: `export default async () => {
        try { await cloud.capabilities.run("demo.list", {folder:"Folder001"}); } catch {}
        return await cloud.capabilities.run("demo.list", {folder:"Folder001"});
      }`,
    });
    expect(result).toMatchObject({ status: "ready" });
    expect(f.sdk).toHaveBeenCalledTimes(2);
    expect(f.calls).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 20_000);

test("code_run returns script exceptions and unavailable Studio database grants in its existing error/result fields", async () => {
  const f = fixture();
  try {
    expect(await f.execute("code_run", { code: 'export default () => {throw new Error("fixture failure");}' })).toMatchObject({
      status: "error",
      error: expect.stringContaining("fixture failure"),
    });
    expect(
      await f.execute(
        "code_run",
        { code: 'export default async () => {try {await cloud.db.list("rows");} catch(e) {return e.message;}}' },
        "db-run",
      ),
    ).toMatchObject({ status: "ready", output: expect.stringContaining("Studio RSQL database grants are unavailable") });
  } finally {
    await f.close();
  }
}, 20_000);

test("runner SDK HTTP keeps personal secret references and the turn approval decision", async () => {
  const f = fixture();
  try {
    const source = `import {http} from "@sdk"; export default async () => {
      const result = await http.fetch("https://api.example.com/data", {method:"POST",body:"test",headers:{authorization:"Bearer [secret:TOKEN]"}});
      return result.bodyBase64;
    }`;
    expect(await f.execute("code_run", { code: source })).toMatchObject({ status: "ready", output: JSON.stringify(btoa("response")) });
    expect(f.httpRequests).toMatchObject([
      { request: { method: "POST", body: btoa("test"), headers: { authorization: { secret: "TOKEN", prefix: "Bearer " } } } },
      { approved: true },
    ]);
    expect(f.approve).toHaveBeenCalledTimes(1);
    f.approve.mockResolvedValue({ approved: false });
    expect(await f.execute("code_run", { code: source }, "denied-run")).toMatchObject({
      status: "error",
      error: expect.stringContaining("HTTP request denied"),
    });
  } finally {
    await f.close();
  }
}, 20_000);

test.each([true, false])(
  "runner capability Action waits for the turn decision (%s)",
  async (approved) => {
    const f = fixture();
    const id = "55555555-5555-4555-8555-555555555555";
    f.capability.mockResolvedValue({
      status: "approval",
      id,
      name: "demo.list",
      input: {},
      appName: "Demo",
      appIcon: "folder",
      appId: "demo",
      localId: "list",
      kind: "action",
      schemaHash: "fixture",
      approval: "rememberable",
      title: "List",
      review: null,
      allowAlways: false,
      scope: null,
    });
    const resolve = spyOn(runtimeCapabilities, "resolve").mockImplementation(async (_id, decision) => ({
      status: "completed",
      result: decision.approved
        ? { ok: true, data: { data: [{ name: "Approved", amount: 1 }] } }
        : { ok: false, error: { code: "denied", message: "Fixture Action rejected" } },
    }));
    f.approve.mockResolvedValue({ approved });
    try {
      const result = await f.execute("code_run", {
        code: 'import {demo} from "@sdk"; export default async()=>(await demo.folder("folder").list({})).data;',
      });
      expect(f.approve).toHaveBeenCalledTimes(1);
      expect(resolve.mock.calls[0]?.slice(0, 2)).toEqual([id, { approved }]);
      expect(result).toMatchObject(
        approved
          ? { status: "ready", output: '[{"name":"Approved","amount":1}]' }
          : { status: "error", error: expect.stringContaining("Fixture Action rejected") },
      );
    } finally {
      resolve.mockRestore();
      await f.close();
    }
  },
  20_000,
);

test("an Action that changed after the person was asked is asked once more with a note, then runs", async () => {
  const f = fixture();
  const approval = (id: string) => ({
    status: "approval" as const,
    id,
    name: "demo.list",
    input: {},
    appName: "Demo",
    appIcon: "folder",
    appId: "demo",
    localId: "list",
    kind: "action" as const,
    schemaHash: "fixture",
    approval: "rememberable" as const,
    title: "List",
    review: null,
    allowAlways: false,
    scope: null,
  });
  f.capability.mockImplementation(async (request, _identity, _caller, options) => ({
    ...approval(z.object({ id: z.string() }).parse(request).id),
    ...(options?.changed ? { changed: true as const } : {}),
  }));
  const resolve = spyOn(runtimeCapabilities, "resolve")
    .mockResolvedValueOnce({ status: "changed" })
    .mockResolvedValueOnce({ status: "completed", result: { ok: true, data: { data: [{ name: "Current", amount: 2 }] } } });
  try {
    const result = await f.execute("code_run", {
      code: 'import {demo} from "@sdk"; export default async()=>(await demo.folder("folder").list({})).data;',
    });
    expect(result).toMatchObject({ status: "ready", output: '[{"name":"Current","amount":2}]' });
    // The person decides twice: the first card, then the current version with its note.
    expect(f.approve).toHaveBeenCalledTimes(2);
    expect(f.approve.mock.calls[0]?.[0]).not.toHaveProperty("changed");
    expect(f.approve.mock.calls[1]?.[0]).toMatchObject({ changed: true });
    const ids = f.capability.mock.calls.map((call) => z.object({ id: z.string() }).parse(call[0]).id);
    expect(ids).toHaveLength(2);
    const [first = "", second = ""] = ids;
    expect(second).not.toBe(first);
    // A changed Action is withdrawn, not declined on the person's behalf.
    expect(resolve.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [first, { approved: true }],
      [second, { approved: true }],
    ]);
  } finally {
    resolve.mockRestore();
    await f.close();
  }
}, 20_000);

test("an automatic call that changed asks without claiming the person was asked before", async () => {
  const f = fixture();
  f.capability.mockResolvedValueOnce({ status: "changed" }).mockImplementationOnce(async (request, _identity, _caller, options) => ({
    status: "approval" as const,
    id: z.object({ id: z.string() }).parse(request).id,
    name: "demo.list",
    input: {},
    appName: "Demo",
    appIcon: "folder",
    appId: "demo",
    localId: "list",
    kind: "action" as const,
    schemaHash: "fixture",
    approval: "rememberable" as const,
    title: "List",
    review: null,
    allowAlways: false,
    scope: null,
    ...(options?.changed ? { changed: true as const } : {}),
  }));
  const resolve = spyOn(runtimeCapabilities, "resolve").mockResolvedValue({
    status: "completed",
    result: { ok: true, data: { data: [{ name: "Current", amount: 3 }] } },
  });
  try {
    const result = await f.execute("code_run", {
      code: 'import {demo} from "@sdk"; export default async()=>(await demo.folder("folder").list({})).data;',
    });
    expect(result).toMatchObject({ status: "ready", output: '[{"name":"Current","amount":3}]' });
    expect(f.capability.mock.calls[1]?.[3]).toEqual({});
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(f.approve.mock.calls[0]?.[0]).not.toHaveProperty("changed");
  } finally {
    resolve.mockRestore();
    await f.close();
  }
}, 20_000);

test("an Action that changes again while asked ends the run with a sentence instead of asking forever", async () => {
  const f = fixture();
  f.capability.mockImplementation(async (request) => ({
    status: "approval" as const,
    id: z.object({ id: z.string() }).parse(request).id,
    name: "demo.list",
    input: {},
    appName: "Demo",
    appIcon: "folder",
    appId: "demo",
    localId: "list",
    kind: "action" as const,
    schemaHash: "fixture",
    approval: "rememberable" as const,
    title: "List",
    review: null,
    allowAlways: false,
    scope: null,
  }));
  const resolve = spyOn(runtimeCapabilities, "resolve").mockResolvedValue({ status: "changed" });
  try {
    const result = await f.execute("code_run", {
      code: 'import {demo} from "@sdk"; export default async()=>(await demo.folder("folder").list({})).data;',
    });
    expect(f.approve).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      status: "error",
      error: expect.stringContaining("The app changed this action again while you were asked, so nothing has run."),
    });
  } finally {
    resolve.mockRestore();
    await f.close();
  }
}, 20_000);

test("a late approval cannot execute after the runner mailbox has ended", async () => {
  const f = fixture({ remote: true });
  const id = "55555555-5555-4555-8555-555555555555";
  f.capability.mockResolvedValue({
    status: "approval",
    id,
    name: "demo.list",
    input: {},
    appName: "Demo",
    appIcon: "folder",
    appId: "demo",
    localId: "list",
    kind: "action",
    schemaHash: "fixture",
    approval: "rememberable",
    title: "List",
    review: null,
    allowAlways: false,
    scope: null,
  });
  const resolve = spyOn(runtimeCapabilities, "resolve").mockResolvedValue({
    status: "completed",
    result: { ok: false, error: { code: "denied", message: "cancelled" } },
  });
  let polled = false;
  f.transport.mockImplementation(async (req) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/start")) return Response.json({ id, deadlineAt: NOW + 60_000 });
    if (path.endsWith("/status")) return Response.json({ active: false });
    if (path.endsWith("/poll")) {
      if (polled) return Response.json({ state: "failed", result: { kind: "error", code: "code_job_failed" }, calls: [] });
      polled = true;
      return Response.json({
        state: "running",
        result: null,
        calls: [
          {
            id,
            operation: "chat.message",
            input: await encodeChatValue({
              type: "rpc",
              id: 1,
              method: "capabilities.run",
              args: ["demo.list", {}, { target: { type: "demo.folder", id: "folder" }, refs: {} }],
            }),
          },
        ],
      });
    }
    return Response.json({ resolved: true });
  });
  try {
    expect(await f.execute("code_run", { code: "export default()=>1" })).toMatchObject({ status: "error" });
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls.map((call) => call[1])).toEqual([{ approved: false }]);
  } finally {
    resolve.mockRestore();
    await f.close();
  }
}, 20_000);

test("a script that ran out of memory says how much there is and what to do", async () => {
  const f = fixture({ remote: true });
  f.transport.mockImplementation(async (req) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/start")) return Response.json({ id: FIXTURE_JOB, deadlineAt: NOW + 60_000 });
    if (path.endsWith("/poll")) return Response.json({ state: "succeeded", result: { kind: "chat", outcome: "memory_limit" }, calls: [] });
    return Response.json({});
  });
  try {
    const result = await f.execute("code_run", { code: "export default()=>1" });
    expect(result).toMatchObject({ status: "error" });
    expect(JSON.stringify(result)).toContain(
      "The script needed more memory than a run has (128 MiB by default). Keep less data at once, for example pass on rows one by one.",
    );
  } finally {
    await f.close();
  }
}, 20_000);

test("closing a runner host drains a script that reported progress but never finishes", async () => {
  const f = fixture();
  try {
    expect(
      await f.execute("code_run", {
        code: 'export default async (_input,{progress})=>{progress(0,1,"Waiting");await new Promise(()=>{});}',
      }),
    ).toMatchObject({ status: "starting", work: { status: "running" } });
  } finally {
    await f.close();
  }
}, 20_000);

test("completed disposable runner results are reclaimed when the host reaches its run ceiling", async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 33; index++)
      expect(await f.execute("code_run", { code: "export default()=>42" }, `pressure-${index}`)).toMatchObject({
        status: "ready",
        output: "42",
      });
    expect(await f.execute("code_inspect", { runId: "pressure-0" })).toMatchObject({
      failed: true,
      error: expect.stringContaining("no longer available"),
    });
  } finally {
    await f.close();
  }
}, 60_000);

test("signed chat code_run route resolves chat authority and executes through the runner fixture", async () => {
  const { Hono } = await import("hono");
  const { chatCodeToolRoutes } = await import("./code-tool-routes");
  const { agentHost } = await import("./agent-host");
  const identity = testIdentity("33333333-3333-4333-8333-333333333333");
  const f = fixture();
  const conversation = spyOn(codeExecution.aiConversations, "getConversation").mockResolvedValue({
    id: "11111111-1111-4111-8111-111111111111",
    createdByUserId: identity.user.id,
    archivedAt: null,
    projectId: null,
  } as Awaited<ReturnType<typeof codeExecution.aiConversations.getConversation>>);
  const invocation = chatCodeToolRoutes.routes.filter((route) => route.path === "/code_run")[1];
  if (!invocation) throw new Error("Missing signed invocation middleware");
  // Replace only credential verification. Keep the registered tool handler, chat ownership and Runner execution real.
  const signed = spyOn(invocation, "handler").mockImplementation(async (_c, next) => next());
  const call = spyOn(agentHost, "call").mockImplementation(async (input, context) => {
    expect(context.actor).toEqual(identity.actor);
    expect(context.accessSubject).toEqual(identity.accessSubject);
    expect(context.conversationId).toBe("11111111-1111-4111-8111-111111111111");
    return {
      status: "done",
      result: await f.execute("code_run", input.args, input.callId),
      approvals: [],
      phase: undefined,
      receipts: [],
      moreReceipts: false,
    };
  });
  const router = new Hono<import("@k2b/cloud/server").AuthContext>()
    .use("*", async (c, next) => {
      c.set("actor", identity.actor);
      c.set("accessSubject", identity.accessSubject);
      await next();
    })
    .route("/tools", chatCodeToolRoutes);
  try {
    const response = await router.request("/tools/code_run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "11111111-1111-4111-8111-111111111111",
        input: {
          name: "code_run",
          turnId: "22222222-2222-4222-8222-222222222222",
          callId: "signed-run",
          args: {
            code: 'import {demo} from "@sdk"; export default async()=>({rows:(await demo.folder("dynamic-folder").list({})).data});',
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { status: "done", result: { runId: "signed-run", status: "ready", output: '{"rows":[{"name":"Ada","amount":12.5}]}' } },
    });
    expect(f.calls).toHaveLength(1);
    conversation.mockResolvedValue(null);
    const denied = await router.request("/tools/code_run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "11111111-1111-4111-8111-111111111111",
        input: {
          name: "code_run",
          turnId: "22222222-2222-4222-8222-222222222222",
          callId: "denied",
          args: { code: "export default()=>42" },
        },
      }),
    });
    expect(denied.status).toBe(403);
    expect(call).toHaveBeenCalledTimes(1);
  } finally {
    signed.mockRestore();
    call.mockRestore();
    conversation.mockRestore();
    await f.close();
  }
}, 20_000);

const fileMetadata = { name: "invoice.pdf", mediaType: "application/pdf", size: 5 };
// App-local fictional provider: this test uses only the public capability contract.
const fileImportManifest = (maxBytes: number) =>
  compileCapabilityManifest("imports", {
    protocolVersion: 3,
    actions: {
      import: {
        title: "Import file",
        description: "Import a fictional file.",
        input: z.object({ file: CapabilityFileMetadataSchema }).strict(),
        data: z.object({ imported: z.boolean() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        policy: { silent: "shared" },
        review: () => ({
          ok: true,
          data: {
            locale: "en",
            sentence: { action: "Import file", running: "Importing file", done: "Imported file", confirm: "Import", decline: "Cancel" },
            slots: {},
            scope: "import",
          },
        }),
        run: () => {
          throw new Error("No live provider");
        },
        stream: {
          direction: "write",
          maxBytes,
          write: async () => ({ data: { imported: true } }),
          status: async () => ({ state: "open" }),
          abort: async () => {},
        },
      },
    },
  });

const mailFileManifest = compileCapabilityManifest("mail", {
  protocolVersion: 3,
  queries: {
    "message.content.read": {
      title: "Read message text",
      description: "Read inline message text.",
      input: z.object({ id: z.string().describe("Message ID.") }).strict(),
      data: z.object({ text: z.string() }).strict(),
      openWorld: true,
      run: () => ({ ok: true, data: { data: { text: "Message" } } }),
    },
    "attachment.text.read": {
      title: "Read attachment text",
      description: "Read inline extracted Markdown.",
      input: z.object({ id: z.string().describe("Attachment ID.") }).strict(),
      data: z.object({ markdown: z.string() }).strict(),
      openWorld: false,
      run: () => ({ ok: true, data: { data: { markdown: "# Attachment" } } }),
    },
    "attachment.content.read": {
      title: "Read attachment file",
      description: "Read the original attachment file.",
      input: z.object({ id: z.string().describe("Attachment ID.") }).strict(),
      data: CapabilityFileMetadataSchema,
      openWorld: false,
      run: () => {
        throw new Error("No live provider");
      },
      stream: {
        direction: "read",
        maxBytes: 100 * 1024 * 1024,
        read: async () => {
          throw new Error("No live provider");
        },
      },
    },
  },
});

test("compiled runner SDK dispatches the distinct inline Mail content names without a file stream", async () => {
  const f = fixture({ manifests: [mailFileManifest] });
  f.capability.mockImplementation(async (input) => {
    const request = RuntimeCapabilityRequest.parse(input);
    f.calls.push(request);
    return {
      status: "completed",
      result: {
        ok: true,
        data: { data: request.name === "mail.message.content.read" ? { text: "Message" } : { markdown: "# Attachment" } },
      },
    };
  });
  try {
    expect(
      await f.execute("code_run", {
        code: `import {mail} from "@sdk";
export default async () => {
  const message = await mail.message.content.read({id:"Msg001"});
  const attachment = await mail.attachment.text.read({id:"Att001"});
  return {text:message.data.text, markdown:attachment.data.markdown};
}`,
      }),
    ).toMatchObject({ status: "ready", output: JSON.stringify({ text: "Message", markdown: "# Attachment" }) });
    expect(f.calls).toMatchObject([
      { name: "mail.message.content.read", input: { id: "Msg001" } },
      { name: "mail.attachment.text.read", input: { id: "Att001" } },
    ]);
    expect(f.calls).toHaveLength(2);
    expect(f.approve).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 20_000);

test("chat code_run refuses a sandbox capability outside its admitted catalog before preparation", async () => {
  const f = fixture();
  try {
    const result = await f.execute("code_run", {
      code: 'export default () => cloud.capabilities.run("core.ai.generate", {});',
    });
    expect(result).toMatchObject({ status: "error", error: expect.stringContaining("code_capability_undeclared") });
    expect(f.calls).toEqual([]);
    expect(f.capability).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 20_000);

test("chat code_run admits declared raw calls with canonical targets and preserves turn approvals", async () => {
  const f = fixture();
  try {
    const result = await f.execute("code_run", {
      code: 'export default () => cloud.capabilities.run("demo.list", {folder:"Folder001"});',
    });
    expect(result).toMatchObject({ status: "ready" });
    expect(f.calls).toEqual([
      expect.objectContaining({ name: "demo.list", input: {}, target: { type: "demo.folder", id: "Folder001" }, refs: {} }),
    ]);
    expect(f.authorization).toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 20_000);

test.each([
  { target: { type: "other.folder", id: "Folder001" }, refs: {} },
  { target: { type: "demo.folder", id: "Folder001" }, refs: { hidden: { type: "other.folder", id: "Folder002" } } },
])(
  "chat code_run rejects coordinates outside its admitted target/ref shape (%j)",
  async (coordinates) => {
    const f = fixture();
    try {
      const result = await f.execute("code_run", {
        code: `export default () => cloud.capabilities.run("demo.list", {}, ${JSON.stringify(coordinates)});`,
      });
      expect(result).toMatchObject({ status: "error" });
      expect(f.capability).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  },
  20_000,
);

test.each([
  { approved: true, maxBytes: 100 * 1024 * 1024 },
  { approved: false, maxBytes: 100 * 1024 * 1024 },
  { approved: true, maxBytes: 4 },
])(
  "compiled runner SDK composes files outside the worker bridge (approved=$approved, maxBytes=$maxBytes)",
  async ({ approved, maxBytes }) => {
    const bytes = new Uint8Array([0, 255, 37, 80, 10]);
    const transfers: string[] = [];
    let uploaded: Uint8Array | undefined;
    const f = fixture({
      manifests: [mailFileManifest, fileImportManifest(maxBytes)],
      fetch: async (path, init) => {
        transfers.push(path);
        if (path.endsWith("/read")) return new Response(bytes);
        if (path.endsWith("/write")) {
          expect(init?.body).toBeInstanceOf(Blob);
          uploaded = new Uint8Array(await new Response(init?.body).arrayBuffer());
          return Response.json({ data: { imported: true } });
        }
        throw new Error("Unexpected stream verb");
      },
    });
    f.capability.mockImplementation(async (input) => {
      const request = RuntimeCapabilityRequest.parse(input);
      f.calls.push(request);
      const direction = request.name === "mail.attachment.content.read" ? "read" : "write";
      if (direction === "write")
        return {
          status: "approval",
          id: request.id,
          name: request.name,
          input: request.input,
          appName: "Imports",
          appIcon: "file",
          appId: "imports",
          localId: "import",
          kind: "action",
          schemaHash: "fixture",
          approval: "rememberable",
          title: "Import file",
          review: null,
          allowAlways: false,
          scope: null,
        };
      return {
        status: "completed",
        result: {
          ok: true,
          data: {
            data: fileMetadata,
            stream: { ...fileMetadata, id: "read-offer", direction, expiresAt: new Date(NOW + 60_000).toISOString() },
          },
        },
      };
    });
    const resolve = spyOn(runtimeCapabilities, "resolve").mockImplementation(async (_id, decision) => ({
      status: "completed",
      result: decision.approved
        ? {
            ok: true,
            data: {
              data: { imported: false },
              stream: {
                ...fileMetadata,
                name: "stored-invoice.pdf",
                id: "write-offer",
                direction: "write",
                expiresAt: new Date(NOW + 60_000).toISOString(),
              },
            },
          }
        : { ok: false, error: { code: "denied", message: "Import declined" } },
    }));
    f.approve.mockResolvedValue({ approved });
    try {
      const result = await f.execute("code_run", {
        code: `import {mail, imports} from "@sdk";
      export default async () => {
        const file = await mail.attachment.content.read({id:"At4g00"});
        if (!file.id || "direction" in file || "callId" in file) throw new Error("Expected an opaque FileRef");
        const result = await imports.import({file, idempotencyKey:"invoice-import"});
        return {file, result};
      }`,
      });
      if (maxBytes < fileMetadata.size) {
        expect(result).toMatchObject({ status: "error", error: expect.stringContaining("destination's stream limit") });
        expect(f.calls).toMatchObject([{ name: "mail.attachment.content.read" }]);
        expect(f.calls).toHaveLength(1);
        expect(f.approve).not.toHaveBeenCalled();
        expect(transfers).toEqual([]);
        return;
      }
      expect(f.approve).toHaveBeenCalledTimes(1);
      if (!approved) {
        expect(result).toMatchObject({ status: "error", error: expect.stringContaining("Import declined") });
        expect(transfers).toEqual([]);
        expect(uploaded).toBeUndefined();
        return;
      }
      expect(result).toMatchObject({
        status: "ready",
        output: JSON.stringify({ file: { id: "read-offer", ...fileMetadata }, result: { imported: true } }),
      });
      expect(uploaded).toEqual(bytes);
      const prepared = f.calls.map((call) => RuntimeCapabilityRequest.parse(call));
      expect(transfers).toEqual([
        `/api/assistant/chat-code/runtime/capabilities/${prepared[0]?.id}/stream/read`,
        `/api/assistant/chat-code/runtime/capabilities/${prepared[1]?.id}/stream/write`,
      ]);
      expect(f.calls).toMatchObject([
        { name: "mail.attachment.content.read", input: { id: "At4g00" } },
        { name: "imports.import", input: { file: fileMetadata }, idempotencyKey: "invoice-import" },
      ]);
      expect(f.bridgeCalls).toHaveLength(2);
      expect(f.bridgeCalls.map((call) => call.result)).toEqual([
        { data: { id: "read-offer", ...fileMetadata } },
        { data: { imported: true } },
      ]);
      // The only worker messages are capability calls carrying JSON metadata, never the binary body.
      expect(f.bridgeCalls.every((call) => call.method === "capabilities.run")).toBe(true);
      expect(f.bridgeCalls.map((call) => call.args)).toEqual([
        ["mail.attachment.content.read", { id: "At4g00" }, { refs: {} }, "read"],
        ["imports.import", { file: { id: "read-offer", ...fileMetadata } }, { refs: {}, idempotencyKey: "invoice-import" }, "write"],
      ]);
    } finally {
      resolve.mockRestore();
      await f.close();
    }
  },
  20_000,
);

const stream = { maxBytes: 50 * 1024 * 1024 };
const piecesManifests = [
  compileCapabilityManifest("core", {
    protocolVersion: 3,
    queries: {
      "file.sheet.rows-to-csv.v1": {
        title: "Create CSV in pieces",
        description: "Fixture of the Core query.",
        openWorld: false,
        input: z.strictObject({ name: z.string().describe("Fixture name."), rows: z.string().describe("Fixture ticket.") }),
        data: z.null(),
        stream: { ...stream, direction: "read", read: async () => new Response() },
        run: () => {
          throw new Error("No live provider");
        },
      },
    },
  }),
  compileCapabilityManifest("filesv2", {
    protocolVersion: 3,
    sdkExportName: "files",
    types: { entry: { title: "File or folder", description: "Fixture entry" } },
    actions: {
      "file.save.v1": {
        title: "Save file",
        description: "Fixture of the Files action.",
        target: "entry",
        openWorld: false,
        destructive: false,
        idempotency: "required",
        input: z.strictObject({ path: z.string().describe("Fixture path."), file: CapabilityFileMetadataSchema.describe("Fixture file.") }),
        data: z.object({ saved: z.boolean() }),
        run: () => {
          throw new Error("No live provider");
        },
        stream: {
          ...stream,
          direction: "write",
          write: async () => ({ data: { saved: true } }),
          status: async () => ({ state: "open" }),
          abort: async () => {},
        },
      },
    },
  }),
];
const PIECES_FILE = "55555555-5555-4555-8555-555555555555";
const root = resolve(import.meta.dir, "../../../../../..");
test.each([
  "apps/cloud/docs/docs/en/platform/code-files-and-pages.md",
  "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/files.md",
])(
  "the example with 20,000 rows works as it is printed in %s",
  async (document) => {
    const code = (await Bun.file(resolve(root, document)).text())
      .split("<!-- csv-rows-example -->")[1]
      ?.split("```ts\n")[1]
      ?.split("```")[0];
    if (!code) throw new Error("Missing example");
    const chunks: Uint8Array[] = [];
    let uploaded = "";
    const f = fixture({
      manifests: piecesManifests,
      pieces: async ({ proof, step }): Promise<RunnerCallResponse> => {
        expect(proof).toMatchObject({ jobId: FIXTURE_JOB });
        if (step.op === "open") {
          const messages = { source: "", piece: "", row: "", column: "", columns: "" };
          return { ok: true, data: { id: PIECES_FILE, decimal: ",", messages } };
        }
        if (step.op === "append") chunks.push(Buffer.from(step.chunk, "base64"));
        if (step.op === "finish") return { ok: true, data: { ticket: `${FIXTURE_JOB}.${PIECES_FILE}` } };
        return { ok: true, data: null };
      },
      fetch: async (path, init) => {
        if (path.endsWith("/read")) return new Response(new Uint8Array(Buffer.concat(chunks)));
        uploaded = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await new Response(init?.body).arrayBuffer());
        return Response.json({ data: { saved: true } });
      },
    });
    f.capability.mockImplementation(async (raw) => {
      const request = RuntimeCapabilityRequest.parse(raw);
      f.calls.push(request);
      const file = { name: "stock.csv", mediaType: "text/csv", size: Buffer.concat(chunks).byteLength };
      const direction = request.name === "core.file.sheet.rows-to-csv.v1" ? "read" : "write";
      return {
        status: "completed",
        result: {
          ok: true,
          data: { data: null, stream: { ...file, id: `${direction}-offer`, direction, expiresAt: new Date(NOW + 60_000).toISOString() } },
        },
      };
    });
    try {
      expect(await f.execute("code_run", { code })).toMatchObject({ status: "ready", output: JSON.stringify({ saved: true }) });
      const lines = uploaded.split("\r\n");
      expect(lines.slice(0, 2)).toEqual(["\uFEFFarticle;stock;price", "A-00001;1;4,5"]);
      expect(lines.filter(Boolean)).toHaveLength(20_001);
      expect(f.calls).toMatchObject([
        { name: "core.file.sheet.rows-to-csv.v1", input: { name: "stock.csv", rows: `${FIXTURE_JOB}.${PIECES_FILE}` } },
        { name: "filesv2.file.save.v1", input: { path: "Reports/stock.csv" }, target: { id: "Root001" } },
      ]);
      // Neither the chat nor its tool result carries a row.
      expect(JSON.stringify(f.bridgeCalls)).not.toContain("A-00001");
    } finally {
      await f.close();
    }
  },
  20_000,
);

test("a script in a chat cannot take over a file that another run wrote in pieces", async () => {
  const f = fixture({ manifests: piecesManifests });
  try {
    const result = await f.execute("code_run", {
      code: `export default () => cloud.capabilities.run("core.file.sheet.rows-to-csv.v1",
        { name: "a.csv", rows: "11111111-1111-4111-8111-111111111111.${PIECES_FILE}" });`,
    });
    expect(result).toMatchObject({ status: "error", error: expect.stringContaining("not written by this run") });
    expect(f.capability).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 20_000);
