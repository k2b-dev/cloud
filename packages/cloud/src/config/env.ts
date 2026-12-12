/**
 * Platform environment registry.
 * Every variable a Cloud process reads is declared here or in an application's
 * `src/env.ts`; values are parsed lazily on access (see `define-env.ts`).
 */
import { z } from "zod";
import { DEFAULT_TRUSTED_PROXIES } from "../services/settings/validation";
import { defineEnv, envBoolean, envList } from "./define-env";
import { DEFAULT_WORKFLOW_AI_BUDGET, workflowAiBudgetSchema } from "./workflow-ai";

const syncReplicas = z
  .enum(["1", "3", "5"], { error: "must be 1, 3, or 5" })
  .transform((value): 1 | 3 | 5 => (value === "1" ? 1 : value === "3" ? 3 : 5));

const registry = defineEnv({
  // Process
  NODE_ENV: {
    schema: z.string(),
    doc: "Release images set `production`; `development` enables development-only behavior such as insecure cookies and HTTP issuers.",
  },
  CLOUD_DEV_APP_KEYS: {
    schema: envBoolean,
    default: false,
    scope: "development",
    doc: "Isolated Compose development installation only: enroll the public development fixture keys after Core migrations. Refused outside NODE_ENV=development.",
  },
  HOSTNAME: {
    schema: z.string(),
    doc: "Container or host name; the default instance identity in worker leases and gateway registration.",
  },

  // Infrastructure
  DATABASE_URL: {
    schema: z.string(),
    aliases: ["DATABASEURL", "TLS_DATABASE_URL", "POSTGRES_URL", "PGURL", "PG_URL", "TLS_POSTGRES_DATABASE_URL"],
    example: "postgresql://ipa:ipa@localhost:5432/ipa",
    doc: "Postgres connection read by Bun SQL and by application-owned pools.",
  },
  CLOUD_DATABASE_POOL_MAX: {
    schema: z.coerce
      .number()
      .int()
      .min(1)
      .max(2 ** 31 - 1),
    default: 10,
    doc: "Maximum connections in this process's global Cloud SQL pool; integer 1–2147483647 (Bun's signed 32-bit pool bound), default 10; restart to apply and size within the database's connection budget; separate createSql pools and Bun-global clients are independent.",
  },
  CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS: {
    schema: z.coerce
      .number()
      .int()
      .min(1)
      .max(2 ** 31 - 1),
    // Half the default ten-second request idle budget leaves room for a 503.
    default: 5_000,
    doc: "Maximum milliseconds each HTTP-request SQL pool acquisition may wait; default 5000. Applies to shared and createSql pools, including streamed requests; request disconnect cancels waiting acquisitions, not statements already executing. Background workers keep their own lifecycle and retry policy. Restart to apply.",
  },
  REDIS_URL: {
    schema: z.string(),
    aliases: ["VALKEY_URL"],
    example: "redis://localhost:6379",
    doc: "Valkey connection used by Bun Redis for caches and rate limits.",
  },
  NATS_SERVERS: {
    schema: envList,
    default: [],
    example: "nats://localhost:4222",
    doc: "Comma-separated NATS JetStream bootstrap servers; the client dials all of them.",
  },
  SYNC_NAMESPACE: {
    schema: z.string(),
    default: "",
    example: "dev",
    doc: "Sync namespace shared by every app of one installation; separates NATS resource names, not access. Use one NATS account per installation.",
  },
  SYNC_REPLICAS: {
    schema: syncReplicas,
    default: 3,
    example: "1",
    doc: "Persistent JetStream replica count (1, 3 or 5); keep it consistent across the installation and migrate existing resources before changing it.",
  },
  NATS_CREDS_FILE: {
    schema: z.string(),
    doc: "Path to a mounted NATS `.creds` file (JWT and NKey); unset means server-side no-auth.",
  },
  NATS_TLS_CA_FILE: {
    schema: z.string(),
    doc: "Path to a mounted CA certificate that enables TLS to NATS; unset means plain TCP.",
  },
  NATS_IGNORE_CLUSTER_UPDATES: {
    schema: envBoolean,
    default: true,
    example: "true",
    doc: "Only dial the listed servers and ignore cluster-advertised peer addresses; set to `false` when every advertised address is reachable.",
  },

  WORKFLOW_AI_BUDGET: {
    schema: z
      .string()
      .transform((value, ctx) => {
        try {
          return JSON.parse(value);
        } catch {
          ctx.addIssue({ code: "custom", message: "must be JSON" });
          return z.NEVER;
        }
      })
      .pipe(workflowAiBudgetSchema),
    default: DEFAULT_WORKFLOW_AI_BUDGET,
    doc: "Deprecated: bootstraps `ai.workflow_budget` once when no stored value exists; remove after `cld admin settings status --env` succeeds. JSON scoped workflow inference budget: active or successful logical requests per source/24h, token-bucket admission per minute and burst, distinct sources per rolling 24h, outstanding tasks per scope and globally; capacity/rate overload uses bounded workflow retries, daily/source limits fail visibly, and cache hits consume no reservation.",
  },

  // Workflow inference: p95 ~4s in the pilot; 60s bounds a whole attempt,
  // including admission and structured-output repair, not just stream idleness.
  WORKFLOW_AI_ATTEMPT_TIMEOUT_MS: {
    schema: z.coerce.number().int().positive(),
    default: 60_000,
    doc: "Deprecated: bootstraps `ai.workflow_attempt_timeout_ms` once when no stored value exists; remove after `cld admin settings status --env` succeeds. Absolute workflow AI attempt budget in milliseconds, including admission and repair; expiry aborts the provider and follows the bounded retry policy.",
  },
  WORKFLOW_AI_QUEUE_TIMEOUT_MS: {
    schema: z.coerce.number().int().positive(),
    default: 60_000,
    doc: "Deprecated: bootstraps `ai.workflow_queue_timeout_ms` once when no stored value exists; remove after `cld admin settings status --env` succeeds. Maximum workflow AI queue wait in milliseconds; recovery fails overdue or lost deliveries visibly so an operator can retry the workflow.",
  },

  // Installation
  APP_URL: {
    schema: z.string(),
    example: "localhost:3000",
    doc: "Public Cloud URL used to bootstrap the `app.url` setting; the stored setting wins once written.",
  },
  GOTENBERG_URL: {
    schema: z.string(),
    example: "http://localhost:3001",
    doc: "Deprecated: env only bootstraps `gotenberg.url`; remove after `cld admin settings status --env` succeeds. Internal Gotenberg base URL used to bootstrap the `gotenberg.url` PDF rendering setting; the stored setting wins once written.",
  },
  APP_SECRET: {
    schema: z.string(),
    default: "",
    scope: "secret",
    secretFile: true,
    example: "change-me-generate-with-openssl-rand-hex-32",
    doc: "Deployment-wide secret for at-rest settings encryption and signed cursors; generate once with `openssl rand -hex 32` and never change it after data has been written.",
  },
  ADMIN_LOGIN_TOKEN: {
    schema: z.string(),
    default: "",
    scope: "secret",
    secretFile: true,
    doc: "Core only: temporary first-administrator or recovery login token; remove it after normal administrator sign-in works.",
  },

  // Gateway trust boundary
  GATEWAY_TRUSTED_PROXIES: {
    schema: envList,
    default: DEFAULT_TRUSTED_PROXIES,
    doc: "Deprecated: bootstraps `gateway.trusted_proxies` once when no stored value exists; remove after `cld admin settings status --env` succeeds. Comma-separated IP addresses or CIDR ranges of the reverse proxies allowed to name the client in `X-Forwarded-For`; the default trusts loopback and private networks, which covers Traefik on a Docker network. Set the proxy's exact address or subnet when clients on private networks reach the gateway directly or through a proxy that appends to their `X-Forwarded-For`. Invalid bootstrap input with no stored row and invalid stored proxy lists stop gateway startup.",
  },

  // Outbound network
  OUTGOING_MAIL_ALLOWED_TARGETS: {
    schema: envList,
    default: [],
    scope: "runtime",
    doc: "Deprecated: bootstraps `outgoing_mail.allowed_targets` once when no stored value exists; remove after `cld admin settings status --env` succeeds. Comma-separated host names, IP addresses and CIDR ranges on internal networks allowed for outgoing mail SMTP and bounce IMAP connections; unset allows only public targets, an explicit value replaces this default, and invalid entries including `/0` are ignored with a bootstrap warning.",
  },

  // Identity and OAuth
  CLOUD_IDENTITY_KEY_ENCRYPTION_KEY: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    example: "change-me-generate-with-openssl-rand-hex-32",
    doc: "Core only: 64-hex KEK for platform identity signing keys stored in Postgres; generate once with `openssl rand -hex 32` and never distribute it to other apps.",
  },
  CLOUD_IDENTITY_NEXT_KEY: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    doc: "Core only: pre-distributed next KEK before promoting it to current; cannot be combined with `CLOUD_IDENTITY_PREVIOUS_KEY`.",
  },
  CLOUD_IDENTITY_PREVIOUS_KEY: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    doc: "Core only: old KEK set during an explicit rolling rewrap of stored identity signing keys, then removed.",
  },
  CLOUD_OAUTH_BROKER_SECRET: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    doc: "Deprecated: Core and OAuth legacy 64-hex broker secret, used only when OAuth has no app key. Configure an OAuth app key instead; retained for this release.",
  },
  CLOUD_APP_KEY: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    doc: "App Ed25519 private key for startup bootstrap, background calls and OAuth issuance; alternatively mount CLOUD_APP_KEY_FILE. Requires the direct Core origin. Core and Gateway refuse app keys. Built-in apps need only the key and direct Core origin; retain infrastructure env for Core and Gateway.",
  },
  CLOUD_CORE_INTERNAL_ORIGIN: {
    schema: z.string(),
    doc: "Direct Core listener origin for app connection bootstrap, OAuth issuance, mandate-backed background work and internal callbacks; never the gateway. Cross-host bootstrap requires verified TLS; install private CAs through NODE_EXTRA_CA_CERTS before the first fetch.",
  },
  CLOUD_APP_CREDENTIAL: {
    schema: z.string(),
    scope: "secret",
    secretFile: true,
    doc: "Deprecated: host-run override for the automatically delivered workload credential when no app key is configured; use CLOUD_APP_KEY or CLOUD_APP_KEY_FILE instead. Retained for this release.",
  },
  CLOUD_IDENTITY_JWKS_ORIGIN: {
    schema: z.string(),
    doc: "Deprecated: use `CLOUD_CORE_INTERNAL_ORIGIN`; the explicit old origin remains honored for this release. Optional private origin of the Core listener for session and invocation JWKS; unset uses `CLOUD_CORE_INTERNAL_ORIGIN`, then the public issuer origin.",
  },
  CLOUD_OAUTH_JWKS_ORIGIN: {
    schema: z.string(),
    doc: "Deprecated: explicit legacy OAuth JWKS origin, honored for this release. Unset uses Core internal OAuth JWKS through CLOUD_CORE_INTERNAL_ORIGIN, then the public issuer origin.",
  },

  // Build and standalone development
  APP_DIR: {
    schema: z.string(),
    scope: "development",
    doc: "Application directory for standalone consumers running `@k2b/cloud/scripts/build.ts` or the SSR dev server outside the monorepo; defaults to the package directory.",
  },

  // Desktop
  CLOUD_DESKTOP_SQLITE_PATH: {
    schema: z.string(),
    scope: "development",
    doc: "SQLite file used by `desktop.sql` in the Bun desktop process; defaults to `.local/desktop.sqlite` in the working directory.",
  },
});

type PlatformEnv = typeof registry & { readonly IS_DEVELOPMENT: boolean };

/** Platform environment; `IS_DEVELOPMENT` derives from `NODE_ENV === "development"`. */
export const env: PlatformEnv = Object.defineProperty(registry as PlatformEnv, "IS_DEVELOPMENT", {
  enumerable: true,
  get: () => registry.NODE_ENV === "development",
});
