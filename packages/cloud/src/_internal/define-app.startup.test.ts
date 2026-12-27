import { describe, expect, spyOn, test } from "bun:test";
import type { Sync } from "@k2b/sync";
import { z } from "zod";
import * as appSkills from "../ai/app-skills";
import { type CapabilityDefinitions, type CapabilityInvocationResult, defineCapabilities } from "../contracts/capabilities";
import { FileProviderListInputSchema, FileProviderReadInputSchema } from "../contracts/file-provider";
import { stubConnections } from "../runtime/connections.test-fixture";
import * as catalogStore from "../services/app-catalog-store";
import * as linksRuntime from "../services/links/runtime";
import * as capabilityRevisions from "../services/mandates/capability-revisions";
import * as notificationCatalog from "../services/notifications/catalog";
import * as settingsService from "../services/settings";
import * as applicationPackage from "./application-package";
import { defineApp } from "./define-app";
import * as heartbeat from "./heartbeat";
import * as processSync from "./process-sync";
import * as registry from "./registry";
import * as registryStartup from "./registry-startup";
import * as watcher from "./runtime-watcher";
import * as workload from "./workload-credential";

/** A file provider whose entries have more fields than the contract asks for. */
const fileProviderWith = (extra: Record<string, z.ZodType>, name: z.ZodType = z.string().min(1).max(255)): CapabilityDefinitions => {
  const entry = z.object({ kind: z.literal("file"), id: z.string().min(1).max(2048), name, size: z.number().int().min(0), ...extra });
  const run = (): CapabilityInvocationResult<never> => ({ ok: false, error: { code: "INTERNAL", message: "Not invoked.", status: 500 } });
  return defineCapabilities({
    protocolVersion: 2,
    queries: {
      "folder.list": {
        title: "List",
        description: "List one folder.",
        input: FileProviderListInputSchema,
        data: z
          .object({ items: z.array(entry.strict()).max(100), next: z.string().min(1).max(16_384).nullable(), writable: z.boolean() })
          .strict(),
        openWorld: false,
        run,
      },
      "file.read": {
        title: "Read",
        description: "Read one file.",
        input: FileProviderReadInputSchema,
        data: z.object({}).strict(),
        openWorld: false,
        stream: { direction: "read", maxBytes: 1024, read: async () => new Response("") },
        run,
      },
    },
    fileProvider: { list: "folder.list", read: "file.read" },
  });
};
// Fields that applications could already declare when the contract had no `detail` and no `thumbnailHref`.
const fieldsWithAnotherMeaning = {
  "detail as any text": { detail: z.string().optional() },
  "detail as an object": { detail: z.object({ pages: z.number() }).strict().optional() },
  "thumbnailHref that may be null": { thumbnailHref: z.string().nullable() },
};
const isOtherMeaning = (mode: string | null): mode is keyof typeof fieldsWithAnotherMeaning =>
  mode !== null && Object.hasOwn(fieldsWithAnotherMeaning, mode);

describe("application startup readiness", () => {
  for (const mode of [
    "package",
    "links",
    "setup",
    "settings",
    "start",
    "ready",
    "skills",
    "advertise",
    "workload",
    "unanswered",
    "calendar",
    "file provider",
    "detail as any text",
    "detail as an object",
    "thumbnailHref that may be null",
    null,
    "skip",
    "budget",
    "spent-budget",
  ] as const) {
    const skipSetup = mode === "skip";
    const failure = skipSetup || mode === "budget" || mode === "spent-budget" || isOtherMeaning(mode) ? null : mode;
    test(`advertises only ready resources and cleans up ${mode ?? "successful startup"}`, async () => {
      const events: string[] = [];
      let publishCatalogs: ((force?: boolean) => Promise<void>) | undefined;
      const skillWrite = spyOn(appSkills, "registerAppSkills").mockImplementation(() => step("skills").then(() => true));
      let elapsed = 0;
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const timeout = spyOn(AbortSignal, "timeout");
      let settingsSignal: AbortSignal | undefined;

      const signals = ["SIGTERM", "SIGINT"] as const;
      const previousListeners = signals.map((signal) => new Set(process.listeners(signal)));
      const step = async (name: string) => {
        events.push(name);
        // Any other error of a registry step counts as a missing answer, which the start waits for.
        if (name === failure) throw new registryStartup.RegistrationRefusedError(`failed:${name}`);
      };
      // Only the methods used by startup are implemented; heartbeat transport is stubbed.
      const sync = {
        ephemeral: () => ({}),
        ready: () => step("ready"),
        mutex: () => ({
          ready: () => step("setup-lock-ready"),
          acquire: async ({ resource }: { resource: string }) => {
            await step("setup-lock-acquire");
            return { resource, ownerToken: "startup-test", fence: 1n, expiresAt: new Date("2026-01-01T00:01:00Z") };
          },
          release: () => step("setup-lock-release").then(() => true),
        }),
      } as unknown as Sync;
      const current = spyOn(registry, "getApp").mockResolvedValue(null);
      const exists = spyOn(catalogStore, "appCatalogExists").mockResolvedValue(true);
      const legacy = spyOn(catalogStore, "usesLegacyCatalogRenewal").mockReturnValue(false);
      const spies = [
        warn,
        legacy,
        current,
        exists,
        skillWrite,
        timeout,
        spyOn(performance, "now").mockImplementation(() => elapsed),
        // The setup mutex always acquires immediately; its fixed lease uses this clock.
        spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00Z")),
        spyOn(workload, "createAppWorkloadCredential").mockImplementation(() => ({
          start: () => step("workload"),
          refresh: async () => {},
          stop: async () => {
            events.push("stop-workload");
          },
        })),
        stubConnections(),
        spyOn(capabilityRevisions, "applyCapabilityRevisions").mockResolvedValue({ mandates: 0, codes: 0, activations: 0, lowered: 0 }),
        spyOn(linksRuntime, "startLinksRuntime").mockImplementation(async (applicationId) => {
          expect(applicationId).toBe("startup-test");
          await step("links");
          return async () => {
            events.push("stop-links");
          };
        }),
        spyOn(applicationPackage, "registerApplicationPackage").mockImplementation(() => step("package")),
        spyOn(processSync, "startProcessSync").mockImplementation(async () => {
          processSync.bindProcessSync(sync);
          events.push("connect");
          if (mode === "budget") elapsed = 4 * 60_000;
          if (mode === "spent-budget") elapsed = 5 * 60_000;
          return {
            sync,
            stop: async () => {
              events.push("disconnect");
              processSync.unbindProcessSync();
            },
          };
        }),
        spyOn(heartbeat, "createRegistryMembership").mockReturnValue({
          instanceId: "0123456789abcdef",
          register: () => step("register-instance"),
          leave: () => step("leave-instance"),
          join: async () => {},
          publish: async () => {},
          adopt: async () => {},
          renew: async () => {},
        }),
        spyOn(heartbeat, "createHeartbeat").mockImplementation((_id, _entry, options) => {
          // An application with capabilities has a second heartbeat for them, without this hook.
          publishCatalogs = options.beforeWrite ?? publishCatalogs;
          return {
            start: async () => {
              await options.beforeWrite?.();
              await step("advertise");
            },
            stop: async () => {
              events.push("unregister");
            },
          };
        }),
        spyOn(watcher, "ensureRuntimeWatcher").mockImplementation(() => step("watch")),
        spyOn(watcher, "stopRuntimeWatcher").mockImplementation(() => step("stop-watch")),
        spyOn(watcher, "getCurrentRuntime").mockReturnValue({ apps: [] }),
        spyOn(notificationCatalog, "startNotificationDefinitionRegistration").mockImplementation(async () => {
          events.push("notifications");
          return () => {
            events.push("stop-notifications");
          };
        }),
        ...(mode === "unanswered"
          ? [
              spyOn(registryStartup, "createRegistryStartup").mockReturnValue({
                run: async (step, attempt) => {
                  if (step === "prepare its NATS resources") throw new registryStartup.RegistryStartupEndedError();
                  await attempt();
                },
              }),
              spyOn(process, "exit").mockImplementation((code) => {
                events.push(`exit-${code}`);
                throw new Error("failed:unanswered");
              }),
            ]
          : []),
        spyOn(settingsService, "loadCache").mockImplementation((signal) => {
          settingsSignal = signal;
          if (mode === "budget") expect(timeout.mock.calls.at(-1)).toEqual([60_000]);
          if (mode === "spent-budget") expect(timeout.mock.calls.at(-1)).toEqual([0]);
          return step("settings");
        }),
      ];
      try {
        const app = defineApp({
          skills: [appSkills.skill({ markdown: "---\nname: startup-test\ndescription: Verify publication.\n---\nFollow the workflow." })],
          id: "startup-test",
          name: "Startup test",
          icon: "box",
          description: "Startup regression",
          baseUrl: "http://startup-test:3000",
          routes: ["/api/startup-test"],
        });
        const started = app.start({
          fetch: () => new Response("application"),
          skipSetup,
          ...(mode === "calendar"
            ? { capabilities: { protocolVersion: 2 as const, calendarSource: { calendars: "missing", events: "missing" } } }
            : {}),
          ...(mode === "file provider" ? { capabilities: fileProviderWith({}, z.string().min(1).max(4000)) } : {}),
          ...(isOtherMeaning(mode) ? { capabilities: fileProviderWith(fieldsWithAnotherMeaning[mode]) } : {}),
          lifecycle: {
            setup: async () => {
              expect(events).toContain("setup-lock-acquire");
              await step("setup");
            },
            start: () => step("start"),
            stop: async () => {
              events.push("stop-lifecycle");
              // Cleanup must continue even when one dependency cannot stop cleanly.
              if (failure === "start") throw new Error("cleanup error");
            },
          },
        });
        if (failure === "calendar" || failure === "file provider" || failure === "package") {
          const message = {
            package: "failed:package",
            calendar: "calendarSource does not match",
            "file provider":
              "fileProvider does not match the file-provider contract:\n- list (folder.list) $.items[]: does not match any allowed shape",
          };
          await expect(started).rejects.toThrow(message[failure]);
          expect(events).toEqual(["connect", "package", "disconnect"]);
          expect(() => processSync.getProcessSync()).toThrow("not available");
        } else if (failure) {
          await expect(started).rejects.toThrow(`failed:${failure}`);
          if (failure === "skills") await expect(started).rejects.toThrow('"startup-test" could not write its Skills to PostgreSQL');
          if (failure !== "links") expect(events).toContain("setup-lock-release");
          // A start that waited in vain cleans up like any other and then ends without a stack trace.
          if (failure === "unanswered") expect(events.pop()).toBe("exit-1");
          expect(events.at(-1)).toBe("disconnect");
          expect(events).toContain("stop-lifecycle");
          expect(events).toContain("stop-watch");
          expect(events).toContain("unregister");
          if (failure !== "setup" && failure !== "links") expect(events).toContain("stop-notifications");
          if (failure !== "advertise" && failure !== "workload") expect(events).not.toContain("advertise");
          if (failure === "workload") {
            expect(events.indexOf("stop-lifecycle")).toBeLessThan(events.indexOf("stop-workload"));
            expect(events.indexOf("stop-workload")).toBeLessThan(events.indexOf("disconnect"));
          }
          expect(() => processSync.getProcessSync()).toThrow("not available");
        } else {
          const server = await started;
          const warnings = warn.mock.calls.map((values) => values.join(" ")).filter((line) => line.includes("fileProvider"));
          expect(warnings).toHaveLength(isOtherMeaning(mode) ? 1 : 0);
          if (isOtherMeaning(mode)) {
            expect(warnings[0]).toContain("The application starts and its files are still offered.");
            expect(warnings[0]).toContain(`\n- list (folder.list) $.items[].${Object.keys(fieldsWithAnotherMeaning[mode])[0]}: `);
            expect(warnings[0]).toContain("you do not have to change anything");
            // The words of the error that refuses a provider.
            expect(warnings[0]).not.toContain("fileProvider does not match");
          }
          expect(publishCatalogs).toBeDefined();
          const skillHash = skillWrite.mock.calls[0]?.[2];
          if (!skillHash) throw new Error("Missing published catalogs");
          current.mockResolvedValue({
            id: "startup-test",
            name: "Startup test",
            icon: "box",
            description: "Startup regression",
            baseUrl: "http://startup-test:3000",
            routes: ["/api/startup-test"],
            skills: { manifestHash: skillHash },
          });
          for (let round = 0; round < 60; round++) await publishCatalogs!();
          expect(skillWrite).toHaveBeenCalledTimes(1);
          expect(exists).toHaveBeenCalledTimes(60);
          exists.mockResolvedValue(false);
          await publishCatalogs!();
          expect(skillWrite).toHaveBeenCalledTimes(2);
          exists.mockResolvedValue(true);
          current.mockResolvedValue(null); // Standby with a different or absent registry entry does not republish old hashes.
          await publishCatalogs!();
          expect(skillWrite).toHaveBeenCalledTimes(2);
          await publishCatalogs!(true); // Membership adoption cancels source retention before advertising.
          expect(skillWrite).toHaveBeenCalledTimes(3);
          legacy.mockReturnValue(true);
          await publishCatalogs!();
          await publishCatalogs!();
          expect(skillWrite).toHaveBeenCalledTimes(5);
          legacy.mockReturnValue(false);
          await publishCatalogs!();
          expect(skillWrite).toHaveBeenCalledTimes(5);
          expect(settingsSignal).toBeInstanceOf(AbortSignal);
          if (skipSetup) {
            expect(events).not.toContain("setup");
            expect(events).not.toContain("setup-lock-ready");
            expect(events).not.toContain("setup-lock-acquire");
          } else {
            expect(events.indexOf("setup-lock-release")).toBeLessThan(events.indexOf("start"));
          }
          expect(events.indexOf("advertise")).toBeGreaterThan(events.indexOf("start"));
          expect(events.indexOf("advertise")).toBeGreaterThan(events.indexOf("ready"));
          expect(events.indexOf("workload")).toBeLessThan(events.indexOf("start"));
          expect(events.indexOf("register-instance")).toBeLessThan(events.indexOf("workload"));
          expect(await (await server.fetch(new Request("http://startup-test/_cloud/ready"))).json()).toEqual({
            status: "ready",
            appId: "startup-test",
            version: "0.0.0-local",
            release: "development",
          });
        }
      } finally {
        for (const [index, signal] of signals.entries()) {
          for (const listener of process.listeners(signal)) {
            if (!previousListeners[index]!.has(listener)) process.off(signal, listener);
          }
        }
        processSync.unbindProcessSync();
        for (const spy of spies.toReversed()) spy.mockRestore();
      }
    });
  }
});
