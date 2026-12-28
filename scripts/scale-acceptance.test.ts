import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { cloudHostSet, type DomainSnapshot, decideHost } from "../apps/cloud/services/gateway/src/app-domains";
import { notebooksYjs } from "../apps/cloud/services/notebooks/src/lib/yjs";
import { createSharedTextRoomSchemas } from "../packages/cloud/src/shared-text/room-protocol";
import {
  assertBothReplicasServed,
  composeEnvironment,
  dockerEnvironment,
  envFileContents,
  GATEWAY_HOST_HEADER,
  HELP,
  mailAttachmentBytes,
  mailErrorCode,
  mailLeaseBusy,
  notebookPublish,
  notebookReplay,
  openMailComposer,
  parseOptions,
  type Replica,
  registryGapAnswer,
  SCALED_APPS,
  scaleKeySecrets,
} from "./scale-acceptance";
import { releasedAppIds } from "./workspace";

test("the scale Notebooks client speaks the current generation-fenced room protocol", () => {
  const { ClientMessageSchema } = createSharedTextRoomSchemas({ ...notebooksYjs, documentId: z.string() });
  // Apply the application's noteId -> docId wire mapping before the shared room schema.
  const decode = (frame: ReturnType<typeof notebookReplay> | ReturnType<typeof notebookPublish>) => ({
    ...frame,
    payload: { ...frame.payload, docId: frame.payload.noteId },
  });
  const replay = ClientMessageSchema.parse(decode(notebookReplay("abcdef")));
  expect(replay.payload).toMatchObject({ docId: "abcdef", restoreRevision: null, fromCursor: null });
  for (const cursor of [null, "s6t.fixture.12"]) {
    // Use a nonzero, server-confirmed generation; the client must not guess the initial generation.
    const publish = ClientMessageSchema.parse(decode(notebookPublish("abcdef", "AAA=", { restoreRevision: "7", cursor })));
    expect(publish.payload).toMatchObject({ docId: "abcdef", restoreRevision: "7", baseCursor: cursor });
  }
  for (const type of [notebooksYjs.wsType.replayRequest, notebooksYjs.wsType.syncPublish]) {
    expect(ClientMessageSchema.safeParse({ type, payload: { docId: "abcdef", payload: "AAA=", fromCursor: null } }).success).toBe(false);
  }
});

describe("Mail compose acceptance helpers", () => {
  const draft = {
    id: "Drf001",
    editMode: "lock" as const,
    conversationId: null,
    revision: 1,
    body: "Compose opened",
    state: "draft",
    recoveryCopyCount: 0,
    attachments: [],
  };
  const base = "http://127.0.0.1:40001";
  const page = "/app/mail/Mbx001?draft=Drf001";
  const paths = [
    page,
    "/api/mail/mailboxes/Mbx001/drafts/Drf001",
    "/api/mail/mailboxes/Mbx001/drafts/Drf001/attachment-uploads",
    "/api/mail/mailboxes/Mbx001/compose-templates",
    "/api/mail/mailboxes/Mbx001/compose-signature-defaults",
  ];
  test("opens the current mailbox window and all four MailInlineDraft resources with the same session", async () => {
    const calls: string[] = [];
    const opened = await openMailComposer(base, "Mbx001", draft.id, "test-session", GATEWAY_HOST_HEADER, async (url, init) => {
      calls.push(url);
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).get("cookie")).toBe("session_token=test-session");
      expect(new Headers(init.headers).get("host")).toBe(GATEWAY_HOST_HEADER.host);
      expect(new Headers(init.headers).get("origin")).toBe("https://cloud.scale-acceptance.test");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return url === base + page ? new Response(`<main data-path="${page}"></main>`) : Response.json(url.endsWith(draft.id) ? draft : []);
    });
    expect(calls).toEqual(paths.map((path) => base + path));
    expect(opened.draft).toEqual(draft);
    expect(opened.pagePath).toBe(page);
    expect(opened.paths).toEqual(paths.slice(1));
  });
  test("rejects the old composer redirect without following it", async () => {
    let calls = 0;
    await expect(
      openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async () => {
        calls++;
        return new Response(null, { status: 302, headers: { location: page } });
      }),
    ).rejects.toThrow("expected 200, got 302");
    expect(calls).toBe(1);
  });
  test("requires the exclusive mode that its lease scenarios exercise", async () => {
    await expect(
      openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async (url) =>
        url === base + page ? new Response(page) : Response.json(url.endsWith(draft.id) ? { ...draft, editMode: "shared" } : []),
      ),
    ).rejects.toThrow("Invalid Mail draft");
  });
  test("a mailbox shell cannot hide a missing draft, failed hydration read, or malformed resource", async () => {
    for (const failedPath of paths) {
      await expect(
        openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async (url) => {
          if (url === base + failedPath) return new Response("Unavailable", { status: 503 });
          return url === base + page ? new Response(page) : Response.json(url.endsWith(draft.id) ? draft : []);
        }),
      ).rejects.toThrow("expected 200, got 503");
    }
    for (const invalid of [
      { ...draft, id: "Other1" },
      { ...draft, state: "scheduled" },
    ]) {
      await expect(
        openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async (url) =>
          url === base + page ? new Response(page) : Response.json(url.endsWith(draft.id) ? invalid : []),
        ),
      ).rejects.toThrow("different or closed draft");
    }
    await expect(
      openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async (url) =>
        url === base + page ? new Response("Mailbox") : Response.json(draft),
      ),
    ).rejects.toThrow("lost selected draft");
    await expect(
      openMailComposer(base, "Mbx001", draft.id, "test-session", {}, async (url) =>
        url === base + page ? new Response(page) : Response.json(draft),
      ),
    ).rejects.toThrow("must be arrays");
  });
  test("reads flattened respond errors and nested envelopes without trusting JSON", () => {
    expect(mailErrorCode({ code: "DRAFT_LEASE_HELD", message: "Held" })).toBe("DRAFT_LEASE_HELD");
    expect(mailErrorCode({ error: { code: "DRAFT_LEASE_NOT_OWNED", message: "Lost" } })).toBe("DRAFT_LEASE_NOT_OWNED");
    for (const body of [null, undefined, [], "Not found", { code: 409 }, { error: "Held" }, { error: { code: null } }]) {
      expect(mailErrorCode(body)).toBeUndefined();
    }
  });
  test("only 409 lease BUSY qualifies for the save/heartbeat retry", () => {
    expect(mailLeaseBusy({ status: 409, body: { code: "DRAFT_LEASE_BUSY" } })).toBe(true);
    expect(mailLeaseBusy({ status: 409, body: { error: { code: "DRAFT_LEASE_BUSY" } } })).toBe(true);
    for (const status of [200, 404, 500, 503]) expect(mailLeaseBusy({ status, body: { code: "DRAFT_LEASE_BUSY" } })).toBe(false);
    for (const code of ["DRAFT_LEASE_HELD", "DRAFT_LEASE_NOT_OWNED", "CONFLICT", undefined]) {
      expect(mailLeaseBusy({ status: 409, body: { code } })).toBe(false);
    }
  });
  test("classifies only the exact Core fallthrough or the gateway unmatched response", () => {
    const core = { status: 404, body: { code: "NOT_FOUND", message: "Not found" } };
    expect(registryGapAnswer({ status: 404, body: { code: "NOT_FOUND", message: "Not found" } }, core)).toBe(true);
    expect(registryGapAnswer({ status: 404, body: "404 Not Found" }, { status: 404, body: "404 Not Found" })).toBe(true);
    expect(registryGapAnswer({ status: 502, body: "Bad Gateway — no app registered for this path" }, core)).toBe(true);
    for (const answer of [
      { status: 404, body: { code: "NOT_FOUND", message: "Editable draft not found" } },
      { status: 404, body: "Mail route not found" },
      { status: 409, body: { code: "DRAFT_LEASE_HELD" } },
      { status: 500, body: core.body },
      { status: 502, body: "Bad Gateway — upstream unavailable" },
      { status: 503, body: "Bad Gateway — no app registered for this path" },
    ])
      expect(registryGapAnswer(answer, core)).toBe(false);
  });
  test("split attachment fixture has stable bytes and SHA-256", () => {
    const bytes = mailAttachmentBytes(1024 * 1024 + 300 * 1024, 0x5ca1e);
    expect(bytes.byteLength).toBe(1_355_776);
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(
      "a95e91ce4c40ad8ac6844899eec6ee2e21c2535070e8f1b1c0374f55d033fc95",
    );
    expect(mailAttachmentBytes(32, 0x5ca1e)).toEqual(bytes.slice(0, 32));
    expect(mailAttachmentBytes(32, 1)).not.toEqual(bytes.slice(0, 32));
  });
});

describe("scale acceptance configuration", () => {
  test("parses only supported arguments", () => {
    expect(parseOptions([])).toEqual({ help: false, imageTag: undefined, replicas: 2 });
    expect(parseOptions(["--image-tag", "sha-abc123", "--replicas", "1"]).replicas).toBe(1);
    expect(parseOptions(["--image-tag", "sha-abc123"]).imageTag).toBe("sha-abc123");
    expect(parseOptions(["--help"]).help).toBe(true);
    for (const args of [
      ["--replicas", "0"],
      ["--replicas", "3"],
      ["--replicas", "1.0"],
      ["--image-tag", "bad/tag"],
      ["--image-tag", ""],
      ["--keep"],
      ["positional"],
    ])
      expect(() => parseOptions(args)).toThrow();
  });
  test("help exits without a heavy slot or Docker", async () => {
    const child = Bun.spawn(
      [process.execPath, "--no-env-file", fileURLToPath(new URL("./scale-acceptance.ts", import.meta.url)), "--help"],
      {
        env: { PATH: "", CLOUD_HEAVY_SLOTS: "invalid" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(output).toBe(HELP + "\n");
    for (const option of ["--help", "--image-tag", "--replicas"]) expect(output).toContain(option);
  });
  test("Compose values are fresh and cannot inherit the shell", () => {
    const before = { ...process.env };
    try {
      Object.assign(process.env, {
        APP_SECRET: "inherited-secret",
        POSTGRES_PASSWORD: "inherited-password",
        CLOUD_IMAGE_TAG: "inherited-tag",
        CLOUD_HOST: "production.example",
        COMPOSE_FILE: "foreign.yml",
        SCALE_ENV_SENTINEL: "never-copy-this",
      });
      const env = composeEnvironment("scale-test", "deadbeef");
      const contents = envFileContents(env);
      expect(env.CLOUD_IMAGE_TAG).toBe("scale-test");
      expect(env.CLOUD_HOST).toBe("cloud.scale-acceptance.test");
      expect(env.POSTGRES_DB).toEndWith("_test");
      expect(env.SYNC_NAMESPACE).toBe("scale-deadbeef");
      for (const value of [
        "inherited-secret",
        "inherited-password",
        "inherited-tag",
        "production.example",
        "foreign.yml",
        "never-copy-this",
      ])
        expect(contents).not.toContain(value);
      expect(composeEnvironment("scale-test", "deadbeef").APP_SECRET).not.toBe(env.APP_SECRET);
      // Cover every interpolation variable, including optional settings of apps we do not boot.
      const production = readFileSync(new URL("../apps/cloud/deploy/compose.prod.yml", import.meta.url), "utf8");
      for (const [, key] of production.matchAll(/\$\{([A-Z_]+)/g)) expect(env).toHaveProperty(key!);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
      Object.assign(process.env, before);
    }
  });
  test("gateway requests name the Cloud host that the gateway admits", () => {
    // The gateway of compose.prod.yml serves https://${CLOUD_HOST}; the harness reaches it on a loopback port.
    const { CLOUD_HOST } = composeEnvironment("scale-test", "deadbeef");
    const snapshot: DomainSnapshot = {
      cloudHosts: cloudHostSet(`https://${CLOUD_HOST}`, [`http://cloud-gateway-${CLOUD_HOST}:3000`], false),
      domains: new Map(),
      domainsReady: true,
      apps: new Map(),
      development: false,
    };
    const loopback = (host: string) => new Request("http://127.0.0.1:49152/api/openapi.json", { headers: { host } });
    expect(decideHost(loopback(GATEWAY_HOST_HEADER.host), snapshot)).toEqual({ kind: "cloud" });
    expect(decideHost(loopback("127.0.0.1:49152"), snapshot)).toEqual({ kind: "unknown" });
  });
  test("Docker gets only its minimal client environment", () => {
    const allowed = {
      PATH: "/bin",
      HOME: "/tmp/home",
      DOCKER_HOST: "unix:///tmp/docker.sock",
      DOCKER_CONFIG: "/tmp/docker",
      DOCKER_CONTEXT: "test",
    };
    expect(
      dockerEnvironment({
        ...allowed,
        APP_SECRET: "secret",
        COMPOSE_PROJECT_NAME: "dev",
        COMPOSE_PROFILES: "all",
        POSTGRES_DB: "dev",
        BUN_OPTIONS: "--env-file=.env",
        NODE_ENV: "production",
      }),
    ).toEqual(allowed);
    expect(dockerEnvironment({})).toEqual({});
  });
  test("selected apps and gateway belong to this workspace", () => {
    for (const app of ["gateway", ...SCALED_APPS]) expect(releasedAppIds()).toContain(app);
    expect(SCALED_APPS).toEqual(["core", "mail", "chat", "notebooks"]);
  });
});

const a: Replica = { id: "container-a", ip: "172.20.0.2", url: "http://127.0.0.1:40001", number: 1 };
const b: Replica = { id: "container-b", ip: "172.20.0.3", url: "http://127.0.0.1:40002", number: 2 };
describe("both-replicas-served guard", () => {
  test("passes only distinct, running, served replicas", () => {
    expect(() => assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id, b.id]) }, new Set([a.id, b.id]))).not.toThrow();
  });
  test("rejects the single-replica negative control even if recorded twice", () => {
    expect(() => assertBothReplicasServed("app-chat", { a, b: a, served: new Set([a.id, a.id]) }, new Set([a.id]))).toThrow(
      "replica B is the same container as replica A; the cross-replica run would be vacuous",
    );
  });
  test("rejects an unserved replica", () => {
    expect(() => assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id]) }, new Set([a.id, b.id]))).toThrow(
      "served no scenario step",
    );
  });
  test("rejects shared IPs and stopped replicas", () => {
    expect(() =>
      assertBothReplicasServed("app-chat", { a, b: { ...b, ip: a.ip }, served: new Set([a.id, b.id]) }, new Set([a.id, b.id])),
    ).toThrow("different internal IPs");
    expect(() => assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id, b.id]) }, new Set([a.id]))).toThrow(
      "no longer running",
    );
  });
  test("only the explicitly killed Core may be stopped", () => {
    const evidence = { a, b, served: new Set([a.id, b.id]) };
    expect(() => assertBothReplicasServed("app-core", evidence, new Set([b.id]), a.id)).not.toThrow();
    expect(() => assertBothReplicasServed("app-core", evidence, new Set(), a.id)).toThrow("no longer running");
  });
});

test("retired replicas may be absent but must still have served a scenario step", () => {
  const retired = new Set([a.id, b.id]);
  expect(() => assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id, b.id]) }, new Set(), undefined, retired)).not.toThrow();
  expect(() => assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id]) }, new Set(), undefined, retired)).toThrow(
    "served no scenario step",
  );
  expect(() =>
    assertBothReplicasServed("app-chat", { a, b, served: new Set([a.id, b.id]) }, new Set(), undefined, new Set([a.id])),
  ).toThrow("no longer running");
});

test("scale acceptance overrides production secret sources with its disposable run directory", () => {
  expect(scaleKeySecrets("/tmp/isolated-scale/keys")).toEqual({
    secrets: {
      "mail-app-key": { file: "/tmp/isolated-scale/keys/mail.key" },
      "chat-app-key": { file: "/tmp/isolated-scale/keys/chat.key" },
      "notebooks-app-key": { file: "/tmp/isolated-scale/keys/notebooks.key" },
    },
  });
});
