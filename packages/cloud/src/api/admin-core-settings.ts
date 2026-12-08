import { AdminGuardError, AdminScopeChangeError, touchesAdminSignIn, withAdminTransaction } from "../services/accounts/admin-guard";
/**
 * Admin API for platform-wide runtime settings.
 *
 * This route lives in cloud-lib because `/admin/settings` is a platform page
 * and needs a typed client without depending on the core app package. The
 * core app mounts it under `/api/admin/core/settings`.
 */

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { ObjectStoreConfigurationError, ObjectStoreConnectionError, testObjectStoreConnection } from "../_internal/object-store-config";
import { listApps } from "../_internal/registry";
import { enrichDirtyAiConversations } from "../ai/enrich";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, getLocale, jsonResponse, requiresAdmin, v } from "../server";
import { settingsDeleteLegacyKeys, settingsListLegacyKeys, settingsService } from "../services";
import { readAccountCategoryPolicy } from "../services/account-category-policy";
import { discardSourceOperation, listSourceOperations } from "../services/account-source/operations";
import {
  changeSourceAdminOwner,
  listAdminSources,
  previewSourceAdminOwner,
  requireAdminMappingConfirmation,
} from "../services/accounts/admin-sources";
import { audit } from "../services/audit";
import { ConfigConflict } from "../services/config-conflict";
import { validateFreeIpaCaCert } from "../services/freeipa-config";
import { ImageMetadataError } from "../services/image-metadata";
import { guardIpaAdminScopeSettings, readIpaAdminScope } from "../services/ipa/admin-scope";
import { testFreeIpaConnection } from "../services/ipa/connection";
import { GotenbergRenderError, testGotenberg } from "../services/pdf";
import { ConfirmedBrowserSignInError } from "../services/session/recent";
import * as settings from "../services/settings";
import { SETTINGS_MAP, validateSettingValue } from "../services/settings/defaults";
import { lockLegalDocuments, touchesLegalDocuments } from "../services/settings/legal-lock";
import { invalidateSettingsCacheForAdmin } from "../services/settings/store";
import { assertSettingVersions } from "../services/settings/versions";
import { localizeAdminAuthorityErrors } from "./admin-authority-messages";
import { adminSettingsEnvRoutes } from "./admin-settings-env";

const SourceAdminPreviewSchema = z.object({ granted: z.array(z.uuid()), revoked: z.array(z.uuid()) }).strict();
const SourceOwnerSchema = z.object({ enabled: z.boolean(), confirmed: SourceAdminPreviewSchema.optional() }).strict();
const AdminScopeRefusalSchema = z.object({
  message: z.string(),
  code: z.literal("ADMIN_REMOVE_FIRST"),
  affectedAccounts: z.array(z.object({ id: z.uuid(), uid: z.string(), displayName: z.string().nullable() })),
});

const BulkUpdatesSchema = z
  .object({
    updates: z.record(z.string(), z.unknown()).optional().default({}),
    resets: z.array(z.string()).optional().default([]),
    replaceUnreadable: z.array(z.string()).optional().default([]),
    expectedUpdatedAt: z.record(z.string(), z.string().nullable()).optional().default({}),
    confirmedAdmins: SourceAdminPreviewSchema.optional(),
  })
  .strict();
const BulkSaveSchema = z.union([
  BulkUpdatesSchema,
  z.record(z.string(), z.unknown()).transform((updates) => BulkUpdatesSchema.parse({ updates })),
]);
const LEGAL_DOCUMENTS = [
  { kind: "terms", path: "/legal/terms" },
  { kind: "privacy", path: "/legal/privacy" },
  { kind: "imprint", path: "/impressum" },
] as const;

type FieldErrors = Record<string, string>;

const unreadableSettingMessage = (locale: string): string =>
  locale.startsWith("de")
    ? "Der gespeicherte Wert kann von dieser Anwendung nicht gelesen werden. Ersetze ihn ausdrücklich oder nutze den Standardwert."
    : "The stored value cannot be read by this application. Replace it explicitly or use the default.";
const settingsNotSavedMessage = (locale: string): string =>
  locale.startsWith("de") ? "Die Einstellungen wurden nicht gespeichert." : "The settings were not saved.";

const isKnownSetting = (key: string): boolean => SETTINGS_MAP.has(key);
// The Geoapify key is written only where Cloud verifies it with the provider first, so a refused key never replaces a working one.
const GEO_KEY = "geo.api_key";
const GEO_KEY_DEDICATED = "Set or remove the Geoapify key with /api/admin/core/geo/key, which verifies it first.";

const INTEGER_FREEIPA_SETTINGS = new Set(["freeipa.sync_guard.max_user_changes", "freeipa.sync_guard.max_group_deletions"]);
const changesIpaScope = (keys: string[]) =>
  keys.some((key) => key === "freeipa.groups.base_sync" || key === "freeipa.groups.base_ipa_realm");

const invalidateCommittedSettings = async (keys: readonly string[]): Promise<void> => {
  try {
    await settings.invalidateSettingsCache(keys);
  } catch (error) {
    console.error("[settings] committed values but failed to invalidate the shared cache; TTL recovery remains active", error);
  }
};
const liveSettingKeys = async () => (await listApps()).flatMap((app) => [...(app.settingKeys ?? [])]);

const SourceOperationSchema = z.object({
  operationId: z.uuid(),
  operation: z.string(),
  keys: z.array(z.string()),
  startedAt: z.string(),
  expiresAt: z.string(),
  expired: z.boolean(),
});

const app = new Hono<AuthContext>()
  .use(localizeAdminAuthorityErrors)
  .route("/env", adminSettingsEnvRoutes)
  .get(
    "/account-sources",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Read administrator ownership and protected source reports",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(
          z.object({
            sources: z.array(z.object({ id: z.string(), maySetAdmin: z.boolean() })),
            protectedReports: z.array(
              z.object({
                id: z.uuid(),
                source: z.string(),
                uid: z.string(),
                displayName: z.string().nullable(),
                observedAt: z.string(),
              }),
            ),
            noneLeft: z.boolean(),
            hasPermanentUsableAdmin: z.boolean(),
            upgradePending: z.boolean(),
          }),
          "Current source ownership and administrator protection",
        ),
      },
    }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(await listAdminSources(auth.getAuthority(c)));
    },
  )
  .get(
    "/account-sources/:source/preview",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Preview administrator authority determined by a source",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(SourceAdminPreviewSchema, "Accounts gaining or losing administrator authority"),
        400: { description: "Invalid administrator group mapping" },
        404: { description: "Account source not found" },
      },
    }),
    v("query", z.object({ adminGroups: z.union([z.string(), z.array(z.string())]).optional() })),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const input = c.req.valid("query").adminGroups;
      const groups = typeof input === "string" ? [input] : input;
      return c.json(await previewSourceAdminOwner(auth.getAuthority(c), c.req.param("source")!, groups));
    },
  )
  .put(
    "/account-sources/:source",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Choose whether a source determines administrators",
      ...requiresAdmin,
      responses: {
        204: { description: "Administrator ownership changed" },
        403: { description: "A recent direct administrator browser sign-in is required" },
        404: { description: "Account source not found" },
        409: jsonResponse(
          z.object({
            message: z.string(),
            code: z.enum(["LAST_ADMIN", "ADMIN_PREVIEW_CHANGED", "ADMIN_UPGRADE_PENDING"]),
          }),
          "Refresh the preview, preserve a usable administrator, or wait for the upgrade",
        ),
      },
    }),
    v("json", SourceOwnerSchema),
    async (c) => {
      const body = c.req.valid("json");
      const result = await changeSourceAdminOwner(auth.getAuthority(c), c.req.param("source")!, body.enabled, body.confirmed);
      if (!result.ok) return c.json({ message: result.error, code: result.code }, result.status ?? 400);
      return c.body(null, 204);
    },
  )
  .get(
    "/account-sources/:source/operations",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "List Core's directory operations of a source that are still in progress or expired",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(z.object({ operations: z.array(SourceOperationSchema) }), "Claims of running and expired operations"),
      },
    }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ operations: await listSourceOperations(c.req.param("source")!) });
    },
  )
  .delete(
    "/account-sources/:source/operations/:operation",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Discard an expired directory operation that nobody retries",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(z.object({ operation: z.string(), keys: z.array(z.string()) }), "The discarded operation"),
        404: { description: "No such directory operation" },
        409: { description: "The operation is still running" },
      },
    }),
    v("param", z.object({ source: z.string(), operation: z.uuid() })),
    async (c) => {
      const { source, operation } = c.req.valid("param");
      const user = c.get("user");
      const result = await discardSourceOperation(source, operation, {
        userId: user.id,
        uid: user.uid,
        provider: user.provider,
        roles: user.roles,
      });
      if (!result.ok) return c.json({ message: result.error, code: result.code }, result.status ?? 400);
      return c.json(result.data);
    },
  )
  .get("/web-vitals", auth.requireRole("admin"), async (c) =>
    c.json({ enabled: (await settings.get("observability.web_vitals.enabled")) === true }),
  )
  .delete(
    "/cache",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Invalidate registered settings cache",
      ...requiresAdmin,
      responses: { 200: jsonResponse(z.object({ success: z.literal(true) }), "Cache invalidated") },
    }),
    async (c) => {
      await invalidateSettingsCacheForAdmin(c.get("user"), await liveSettingKeys());
      c.header("Cache-Control", "no-store");
      return c.json({ success: true as const });
    },
  )
  .get(
    "/documentation",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Read the documentation website configuration",
      ...requiresAdmin,
      responses: { 200: jsonResponse(z.object({ url: z.string() }), "Documentation base URL") },
    }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ url: await settings.get<string>("app.documentation_url") });
    },
  )
  .get(
    "/app-sign-in",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Read app sign-in configuration",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(z.object({ enabled: z.boolean(), origin: z.string(), adminPairing: z.boolean() }), "App sign-in configuration"),
      },
    }),
    async (c) =>
      c.json({
        enabled: await settings.get<boolean>("user.app_approval.enabled"),
        origin: await settings.get<string>("user.app_approval.origin"),
        adminPairing: await settings.get<boolean>("user.app_approval.admin_pairing"),
      }),
  )
  .get("/account-categories", auth.requireRole("admin"), async (c) => c.json(await readAccountCategoryPolicy()))
  .get(
    "/account-administration",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Read account-request policy and follow-up notice configuration",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(z.object({ requestsEnabled: z.boolean(), actionNotice: z.string() }), "Current account administration options"),
      },
    }),
    async (c) => {
      const [requestsEnabled, actionNotice] = await Promise.all([
        settings.get<boolean>("user.account_requests.enabled"),
        settings.get<string>("user.action_notice"),
      ]);
      c.header("Cache-Control", "no-store");
      return c.json({ requestsEnabled, actionNotice });
    },
  )
  .get("/legal", auth.requireRole("admin"), async (c) => {
    const items = await Promise.all(
      LEGAL_DOCUMENTS.map(async ({ kind, path }) => {
        const [rawMode, content, url] = await Promise.all([
          settings.get<string>(`legal.${kind}.mode`),
          settings.get<string>(`legal.${kind}.content`),
          settings.get<string>(`legal.${kind}.url`),
        ]);
        return {
          kind,
          path,
          mode: rawMode === "external" ? "external" : "local",
          content: content ?? "",
          url: url ?? "",
        };
      }),
    );
    return c.json({ items });
  })
  // The current values and versions of one settings group, so a form can continue after a save without a reload.
  .get(
    "/entries",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Read the settings of one group with their versions",
      ...requiresAdmin,
    }),
    v("query", z.object({ group: z.string().min(1).max(64) })),
    async (c) => {
      const result = await settingsService.entry.list({ filter: { group: c.req.valid("query").group }, locale: getLocale(c) });
      c.header("Cache-Control", "no-store");
      return c.json({ items: result.items });
    },
  )
  .get("/legacy", auth.requireRole("admin"), async (c) => {
    return c.json(await settingsListLegacyKeys(await liveSettingKeys()));
  })
  .delete("/legacy", auth.requireRole("admin"), async (c) => {
    const result = await settingsDeleteLegacyKeys(await liveSettingKeys());
    await audit.record({
      action: "settings.legacy.delete",
      outcome: "allowed",
      actor: { userId: c.get("user").id },
      metadata: { keys: result.deleted },
    });
    return c.json(result);
  })
  .post("/run-ai-enrichment", auth.requireRole("admin"), async (c) => {
    try {
      // Small manual batch — the cron handles bulk; this is "kick it now".
      const summary = await enrichDirtyAiConversations({ limit: 25 });
      await audit.record({ action: "ai.enrichment.run", outcome: "allowed", actor: { userId: c.get("user").id } });
      return c.json({ ok: true, summary });
    } catch (error) {
      return c.json({ message: error instanceof Error ? error.message : "AI enrichment run failed" }, 500);
    }
  })
  .post("/test-pdf", auth.requireRole("admin"), async (c) => {
    try {
      const result = await testGotenberg();
      await audit.record({ action: "settings.test.pdf", outcome: "allowed", actor: { userId: c.get("user").id } });
      return c.json({ ok: true, bytes: result.bytes, contentType: result.contentType });
    } catch (error) {
      if (error instanceof GotenbergRenderError) {
        return c.json(
          { message: error.message, code: error.code, status: error.status },
          error.code === "busy" ? 503 : error.code === "not_configured" ? 400 : 502,
        );
      }
      return c.json({ message: "Failed to test Gotenberg PDF rendering" }, 500);
    }
  })
  .post(
    "/test-storage",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Test the saved Garage storage connection",
      ...requiresAdmin,
      responses: { 200: jsonResponse(z.object({ ok: z.literal(true) }), "Object written, read and deleted") },
    }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      try {
        await testObjectStoreConnection();
        await audit.record({ action: "settings.test.storage", outcome: "allowed", actor: { userId: c.get("user").id } });
        return c.json({ ok: true as const });
      } catch (error) {
        return c.json(
          {
            message:
              error instanceof ObjectStoreConfigurationError || error instanceof ObjectStoreConnectionError
                ? error.message
                : "Storage test failed. Check the saved settings, Garage availability and bucket permissions, then retry.",
          },
          502,
        );
      }
    },
  )
  .post("/test-freeipa", auth.requireRole("admin"), async (c) => {
    const result = await testFreeIpaConnection();
    if (result.ok) {
      await audit.record({ action: "settings.test.freeipa", outcome: "allowed", actor: { userId: c.get("user").id } });
      return c.json({ ok: true });
    }
    return c.json({ message: result.error, kind: result.kind }, result.status);
  })
  .put(
    "/",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Save platform settings",
      ...requiresAdmin,
      responses: {
        204: { description: "Settings saved" },
        400: jsonResponse(z.object({ message: z.string(), errors: z.record(z.string(), z.string()).optional() }), "Invalid settings"),
        403: jsonResponse(
          z.object({ message: z.string(), code: z.enum(["FORBIDDEN", "REAUTHENTICATE"]) }),
          "A source-owned administrator mapping requires a recent direct browser sign-in",
        ),
        409: jsonResponse(
          z.union([
            z.object({ message: z.string(), errors: z.record(z.string(), z.string()), code: z.literal("setting_unreadable").optional() }),
            z.object({ message: z.string(), code: z.enum(["LAST_ADMIN", "ADMIN_PREVIEW_CHANGED", "ADMIN_UPGRADE_PENDING"]) }),
            AdminScopeRefusalSchema,
          ]),
          "Stored setting unreadable, access conflict, administrator protection, changed preview or upgrade wait",
        ),
      },
    }),
    v("json", BulkSaveSchema),
    async (c) => {
      const { updates, resets, replaceUnreadable, expectedUpdatedAt, confirmedAdmins } = c.req.valid("json");
      const replace = new Set(replaceUnreadable);
      const updateKeys = Object.keys(updates);
      const keys = [...updateKeys, ...resets];

      if (keys.length === 0 && replace.size === 0 && Object.keys(expectedUpdatedAt).length === 0) {
        return c.body(null, 204);
      }

      const ownership: FieldErrors = {};
      for (const key of keys) {
        if (!isKnownSetting(key)) {
          ownership[key] = `Unknown setting "${key}"`;
        }
      }
      for (const key of Object.keys(expectedUpdatedAt)) {
        if (!keys.includes(key)) ownership[key] = `Setting "${key}" must be included in updates or resets`;
      }
      for (const key of replace) {
        if (!Object.hasOwn(updates, key)) ownership[key] = `Setting "${key}" must be included in updates to replace its unreadable value`;
      }
      for (const key of resets) {
        if (key in updates) {
          ownership[key] = `Setting "${key}" cannot be updated and reset in the same save`;
        }
      }
      if (keys.includes("freeipa.groups.admin")) ownership["freeipa.groups.admin"] = "Reserved administrator compatibility setting";
      if (keys.includes(GEO_KEY)) ownership[GEO_KEY] = GEO_KEY_DEDICATED;
      if (Object.keys(ownership).length > 0) {
        return c.json({ message: "Invalid keys", errors: ownership }, 400);
      }

      const states = await settings.readStates(updateKeys);
      const unreadable: FieldErrors = {};
      for (const key of updateKeys) {
        if (states.get(key)?.stored === "unreadable" && !replace.has(key)) unreadable[key] = unreadableSettingMessage(getLocale(c));
      }
      if (Object.keys(unreadable).length > 0) {
        return c.json({ message: settingsNotSavedMessage(getLocale(c)), errors: unreadable, code: "setting_unreadable" }, 409);
      }

      const finalValues = updates;

      // Validate everything up front. settings.set validates as it writes, so a
      // single bad field used to leave the earlier keys already saved — with the
      // AI profiles among them, whose save also prunes credentials.
      const invalid: FieldErrors = {};
      const validatedValues: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(finalValues)) {
        const def = SETTINGS_MAP.get(key);
        if (!def) continue;
        const validated = validateSettingValue(def, value);
        if (validated.ok) validatedValues[key] = validated.value;
        else invalid[key] = validated.error;
        if (key === "freeipa.ca_cert") {
          const certificate = validateFreeIpaCaCert(value);
          if (!certificate.ok) invalid[key] = certificate.error;
        }
        if (INTEGER_FREEIPA_SETTINGS.has(key) && (typeof value !== "number" || !Number.isInteger(value))) {
          invalid[key] = "Value must be a whole number";
        }
      }
      if (Object.keys(invalid).length > 0) {
        return c.json({ message: "Invalid values", errors: invalid }, 400);
      }

      const fieldErrors: FieldErrors = {};
      try {
        // Every settings and AI credential write runs on the transaction's own
        // connection, so a failure rolls the whole save back.
        await (touchesAdminSignIn(keys)
          ? (write: (tx: typeof sql) => Promise<void>) =>
              withAdminTransaction(
                { action: "settings.update", actor: { userId: c.get("user").id }, target: { type: "settings", id: "core" } },
                write,
              )
          : (write: (tx: typeof sql) => Promise<void>) => sql.begin(write))(async (tx) => {
          // A save that changes a legal document holds all of them first, before any other setting's lock, whatever
          // versions it sends, as every change of a document and every acceptance do.
          if (touchesLegalDocuments([...Object.keys(validatedValues), ...resets])) await lockLegalDocuments(tx);
          await assertSettingVersions(expectedUpdatedAt, tx);
          const beforeScope = changesIpaScope(keys) ? await readIpaAdminScope(tx) : undefined;
          if (keys.includes("freeipa.admin_groups"))
            await requireAdminMappingConfirmation(
              tx,
              auth.getAuthority(c),
              validatedValues["freeipa.admin_groups"] ?? SETTINGS_MAP.get("freeipa.admin_groups")!.default,
              confirmedAdmins,
            );

          for (const [key, value] of Object.entries(validatedValues)) {
            try {
              await settings.set(key, value, tx, { replaceUnreadable: replace.has(key) });
              await tx`UPDATE settings.entries SET updated_by=${c.get("user").id}::uuid WHERE key=${key}`;
            } catch (error) {
              fieldErrors[key] = `Failed to save ${key}`;
              throw error;
            }
          }
          for (const key of resets) {
            try {
              await settings.remove(key, tx);
              await audit.record(
                { action: "settings.reset", outcome: "allowed", actor: { userId: c.get("user").id }, target: { type: "setting", id: key } },
                tx,
              );
            } catch (error) {
              fieldErrors[key] = `Failed to reset ${key}`;
              throw error;
            }
          }
          if (beforeScope) await guardIpaAdminScopeSettings(tx, beforeScope);
          await audit.record(
            {
              action: "settings.update",
              outcome: "allowed",
              actor: { userId: c.get("user").id },
              target: { type: "settings", id: "core" },
              metadata: { keys, resets },
            },
            tx,
          );
          const categoryKeys = keys.filter((key) => key.startsWith("user.category."));
          if (categoryKeys.length > 0)
            await audit.record(
              {
                action: "accounts.categories.configure",
                outcome: "allowed",
                actor: { userId: c.get("user").id },
                target: { type: "settings", id: "user.category" },
                metadata: {
                  keys: categoryKeys,
                  updates: Object.fromEntries(
                    categoryKeys.filter((key) => key in validatedValues).map((key) => [key, validatedValues[key]]),
                  ),
                  resets: resets.filter((key) => categoryKeys.includes(key)),
                },
              },
              tx,
            );
        });
      } catch (error) {
        if (error instanceof AdminScopeChangeError)
          return c.json({ message: error.message, code: error.code, affectedAccounts: error.affectedAccounts }, 409);
        if (error instanceof ConfirmedBrowserSignInError) return c.json({ message: error.message, code: error.code }, 403);
        if (error instanceof AdminGuardError) return c.json({ message: error.message, code: error.code }, 409);
        if (error instanceof settings.SettingUnreadableError) {
          return c.json(
            {
              message: settingsNotSavedMessage(getLocale(c)),
              errors: { [error.key]: unreadableSettingMessage(getLocale(c)) },
              code: "setting_unreadable",
            },
            409,
          );
        }
        if (error instanceof ImageMetadataError) return c.json({ message: error.message, code: error.code, errors: fieldErrors }, 422);
        if (error instanceof ConfigConflict)
          return c.json(
            { code: error.code, current: error.current, key: error.key, changedBy: error.changedBy, changedAt: error.changedAt },
            409,
          );
        if (error instanceof HTTPException) return error.getResponse();
        console.error("[settings] failed to commit settings update", error);
        return c.json(
          {
            message: "Save failed",
            errors: Object.keys(fieldErrors).length > 0 ? fieldErrors : { _form: "The settings could not be saved." },
          },
          500,
        );
      }

      // Only now: dropping the cache before the commit would let another
      // container miss, read the pre-commit row and cache it for the full TTL.
      await invalidateCommittedSettings(keys);

      return c.body(null, 204);
    },
  )
  .delete(
    "/:key{.+}",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Administration"],
      summary: "Reset a platform setting",
      ...requiresAdmin,
      responses: {
        204: { description: "Setting reset" },
        400: { description: "Unknown or reserved setting" },
        403: { description: "A source-owned administrator mapping requires a recent direct browser sign-in" },
        409: jsonResponse(
          z.union([
            AdminScopeRefusalSchema,
            z.object({
              message: z.string(),
              code: z.enum(["LAST_ADMIN", "ADMIN_PREVIEW_CHANGED", "ADMIN_UPGRADE_PENDING", "setting_unreadable"]),
            }),
          ]),
          "Administrator protection, changed preview, upgrade wait or unreadable setting",
        ),
      },
    }),
    async (c) => {
      const key = c.req.param("key");
      if (!isKnownSetting(key)) {
        return c.json({ message: `Unknown setting "${key}"` }, 400);
      }
      if (key === "freeipa.groups.admin") return c.json({ message: "Reserved administrator compatibility setting" }, 400);
      if (key === GEO_KEY) return c.json({ message: GEO_KEY_DEDICATED, errors: { [GEO_KEY]: GEO_KEY_DEDICATED } }, 400);

      try {
        await (touchesAdminSignIn([key])
          ? (write: (tx: typeof sql) => Promise<void>) =>
              withAdminTransaction(
                { action: "settings.reset", actor: { userId: c.get("user").id }, target: { type: "setting", id: key } },
                write,
              )
          : (write: (tx: typeof sql) => Promise<void>) => sql.begin(write))(async (tx) => {
          const beforeScope = changesIpaScope([key]) ? await readIpaAdminScope(tx) : undefined;
          if (key === "freeipa.admin_groups")
            await requireAdminMappingConfirmation(tx, auth.getAuthority(c), SETTINGS_MAP.get(key)!.default);
          await settings.remove(key, tx);
          if (beforeScope) await guardIpaAdminScopeSettings(tx, beforeScope);
          await audit.record(
            { action: "settings.reset", outcome: "allowed", actor: { userId: c.get("user").id }, target: { type: "setting", id: key } },
            tx,
          );
          if (key.startsWith("user.category."))
            await audit.record(
              {
                action: "accounts.categories.configure",
                outcome: "allowed",
                actor: { userId: c.get("user").id },
                target: { type: "setting", id: key },
                metadata: { reset: true },
              },
              tx,
            );
        });
      } catch (error) {
        if (error instanceof AdminScopeChangeError)
          return c.json({ message: error.message, code: error.code, affectedAccounts: error.affectedAccounts }, 409);
        if (error instanceof ConfirmedBrowserSignInError) return c.json({ message: error.message, code: error.code }, 403);
        if (error instanceof AdminGuardError) return c.json({ message: error.message, code: error.code }, 409);
        if (error instanceof settings.SettingUnreadableError) return error.getResponse();
        if (error instanceof HTTPException) return error.getResponse();
        console.error(`[settings] failed to reset "${key}"`, error);
        return c.json({ message: "Reset failed" }, 500);
      }
      await invalidateCommittedSettings([key]);
      return c.body(null, 204);
    },
  );

export default app;
export type ApiType = typeof app;
