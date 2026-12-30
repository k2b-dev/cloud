import {
  compileCapabilities,
  invokeCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../../packages/cloud/src/_internal/capabilities";
import type { User } from "../../../packages/cloud/src/contracts";
import type { CapabilityRegistryEntry } from "../../../packages/cloud/src/contracts/registry";
import type { ExampleApp } from "./definition";

export { prepareBedAccess } from "./bed-access";
export * from "./definition";
export { type RunningExampleApp, startExampleApp } from "./start.test-fixture";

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
