import type { CodeDatabase, CodeKv } from "./authoring-types";
import { generateCodeSdk } from "./generator";
import type { CodeSdkBridge } from "./types";

let instance = 0;
/** A fresh generated runtime with the same db bridge as a checked Code bundle. */
export async function kvRuntime(bridge: CodeSdkBridge) {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const module: { kv: CodeKv; db: CodeDatabase; __codeSdk: { bind(bridge: CodeSdkBridge): void } } = await import(
    `data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// kv fixture ${++instance}`).toString("base64")}`
  );
  module.__codeSdk.bind(bridge);
  return module;
}
