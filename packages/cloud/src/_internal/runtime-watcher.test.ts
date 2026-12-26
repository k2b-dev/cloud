import { expect, spyOn, test } from "bun:test";
import type { AppRegistryEntry } from "../contracts/registry";
import * as registry from "./registry";
import { ensureRuntimeWatcher, registeredCoreRelease, registeredPwaBuilds, stopRuntimeWatcher } from "./runtime-watcher";

test("Core's release follows registry refreshes and is cleared on stop", async () => {
  const entry = (id: string, release: string): AppRegistryEntry => ({
    id,
    name: id,
    icon: "ti ti-stack",
    description: "Registry version probe",
    baseUrl: `http://${id}:3000`,
    routes: [],
    runtime: { release, syncVersion: "test" },
  });
  let apps = [entry("mail", "sha-mail"), entry("core", "sha-core-before")];
  let onChange: (() => Promise<void>) | undefined;
  const spies = [
    spyOn(registry, "listApps").mockImplementation(async () => apps),
    spyOn(registry, "listCapabilities").mockResolvedValue([]),
    spyOn(registry, "watchRuntimeRegistry").mockImplementation(async (options) => {
      onChange = options.onChange;
      await onChange();
      await new Promise<void>((resolve) => {
        if (options.signal.aborted) resolve();
        else options.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }),
  ];
  try {
    expect(registeredCoreRelease()).toBeUndefined();
    expect(registeredPwaBuilds()).toEqual({});
    await ensureRuntimeWatcher();
    expect(registeredCoreRelease()).toBe("sha-core-before");
    expect(registeredPwaBuilds()).toEqual({ core: ":sha-core-before" });
    expect(onChange).toBeDefined();
    expect(spies[0]).toHaveBeenCalledTimes(1);
    apps = [entry("core", "sha-core-after")];
    await onChange!();
    expect(registeredCoreRelease()).toBe("sha-core-after");
    expect(registeredPwaBuilds()).toEqual({ core: ":sha-core-after" });
    apps = [entry("mail", "sha-mail")];
    await onChange!();
    expect(registeredCoreRelease()).toBeUndefined();
    expect(registeredPwaBuilds()).toEqual({});
    apps = [entry("core", "sha-core-after")];
    await onChange!();
    await stopRuntimeWatcher();
    expect(registeredCoreRelease()).toBeUndefined();
    expect(registeredPwaBuilds()).toEqual({});
    await ensureRuntimeWatcher();
    expect(registeredCoreRelease()).toBe("sha-core-after");
    expect(registeredPwaBuilds()).toEqual({ core: ":sha-core-after" });
  } finally {
    await stopRuntimeWatcher();
    for (const spy of spies.toReversed()) spy.mockRestore();
  }
  expect(registeredCoreRelease()).toBeUndefined();
});

test("initial registry failure rejects initialization, and the next call starts over", async () => {
  const failure = new Error("NATS unavailable during initial snapshot");
  const watch = spyOn(registry, "watchRuntimeRegistry").mockRejectedValue(failure);
  try {
    await expect(ensureRuntimeWatcher()).rejects.toBe(failure);
    await expect(ensureRuntimeWatcher()).rejects.toBe(failure);
    // One attempt each: the caller decides about the next one, not the supervisor.
    expect(watch).toHaveBeenCalledTimes(2);
  } finally {
    await stopRuntimeWatcher();
    watch.mockRestore();
  }
});
