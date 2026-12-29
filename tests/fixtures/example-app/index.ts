import { fileURLToPath } from "node:url";
import { getApp } from "@k2b/cloud";
import {
  compileCapabilities,
  invokeCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../../packages/cloud/src/_internal/capabilities";
import { getCapability } from "../../../packages/cloud/src/_internal/registry";
import type { User } from "../../../packages/cloud/src/contracts";
import type { CapabilityRegistryEntry } from "../../../packages/cloud/src/contracts/registry";
import { type ExampleApp, type ExampleAppVersion, exampleAppId } from "./definition";

export * from "./definition";

/** An invented person for calls in the process of the test. */
export const examplePerson = (id = "11111111-1111-4111-8111-111111111111"): User => ({
  id,
  uid: "example-person",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Mia",
  sn: "Muster",
  displayName: "Mia Muster",
  mail: "mia.muster@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});

/** The app as the directory would show it, for a test that needs no running app. */
export const exampleAppEntry = ({ id, options, capabilities }: ExampleApp): CapabilityRegistryEntry => ({
  appId: id,
  appName: options.name,
  appIcon: options.icon,
  appDescription: options.description,
  endpoint: `http://${id}.test:3000/api/_internal/capabilities/v1`,
  manifest: compileCapabilities(id, capabilities).manifest,
  ...(capabilities.presentation ? { presentation: capabilities.presentation } : {}),
  ...(options.presentation ? { appPresentation: options.presentation } : {}),
});

/** Runs a query or an action in the process of the test and returns the answer as Cloud receives it. */
export const callExampleApp = async (example: ExampleApp, localId: string, input: unknown): Promise<unknown> => {
  const compiled = compileCapabilities(example.id, example.capabilities);
  const kind = compiled.queries.has(localId) ? ("query" as const) : ("action" as const);
  const operation = compiled.queries.get(localId) ?? compiled.actions.get(localId);
  if (!operation) throw new Error(`The example app has no ${localId}`);
  const user = examplePerson();
  const result = await invokeCompiledCapability({
    compiled,
    kind,
    localId,
    input,
    expectedSchemaHash: operation.manifest.schemaHash,
    context: {
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: user.id },
      user,
      ...(kind === "action" ? { idempotencyKey: crypto.randomUUID() } : {}),
      locale: "en",
      requestId: crypto.randomUUID(),
      origin: "assistant",
      signal: new AbortController().signal,
    },
  });
  return JSON.parse(serializeCapabilityProviderResult(result, { locale: "en" }).body);
};

export type RunningExampleApp = {
  id: string;
  version: ExampleAppVersion;
  baseUrl: string;
  /** Ends the process as an operator does. The app then leaves the directory by itself. */
  stop: () => Promise<void>;
  [Symbol.asyncDispose]: () => Promise<void>;
};

const freePort = async (): Promise<number> => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  await server.stop(true);
  if (!port) throw new Error("No free port");
  return port;
};

/**
 * Starts the example app in a process of its own and waits until the directory has it. The test needs a database, NATS and
 * Valkey, and `scripts/fixtures/authorization-preload` when the app shall answer calls. Use `await using`, or call `stop()`.
 * Each app has its own id and its own things, so several can run at the same time.
 */
export const startExampleApp = async (
  version: ExampleAppVersion,
  { id = exampleAppId() }: { id?: string } = {},
): Promise<RunningExampleApp> => {
  const port = await freePort();
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", fileURLToPath(new URL("./server.ts", import.meta.url)), JSON.stringify({ id, version, port })],
    { stdout: "pipe", stderr: "pipe" },
  );
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 20_000);
      const code = await child.exited;
      clearTimeout(killed);
      if (code !== 0) throw new Error(`The example app ${id} did not stop cleanly (${code}):\n${(await output).join("\n")}`);
    })());

  const baseUrl = `http://127.0.0.1:${port}`;
  // The directory has the app a moment before its server answers, and only then it can also stop cleanly.
  const answers = () =>
    fetch(baseUrl).then(
      () => true,
      () => false,
    );
  const deadline = Date.now() + 40_000;
  while (!((await getApp(id)) && (await getCapability(id)) && (await answers()))) {
    if (child.exitCode !== null) throw new Error(`The example app ${id} did not start:\n${(await output).join("\n")}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`The example app ${id} did not reach the directory in time:\n${(await output).join("\n")}`);
    }
    await Bun.sleep(50);
  }
  return { id, version, baseUrl, stop, [Symbol.asyncDispose]: stop };
};
