import { env } from "../../config/env";
import { RSQL_SETTINGS } from "../../config/rsql";
import { DEFAULT_WORKFLOW_AI_BUDGET, validateWorkflowAiBudget } from "../../config/workflow-ai";
import { GEO_MAX_CREDITS, GEO_MAX_RPS } from "../../contracts/geo-admin";
import { DEFAULT_TRUSTED_PROXIES, validateNetworkAllowlist, validateTrustedProxies } from "./validation";

/**
 * Platform-owned settings, declared in the `defineApp({ settings: ... })` shape.
 *
 * These live in the framework, not in the core app, because every container
 * needs them registered: `settings.get("app.url")` and the per-request snapshot
 * resolve through `SETTINGS_MAP`, which is per-process. `defaults.ts` derives
 * its legacy entries from this object, and the core app passes it straight to
 * `defineApp({ settings })` so `app.settings.get/set` and `c.get("settings")`
 * keep their literal-type inference.
 *
 * Conventions:
 *   - omit `key` (it's the object key)
 *   - omit `group` (derived from the key prefix in the admin UI)
 *   - keep `description`, `label`, `placeholder`, `default`, `kind` complete
 */

const IPA_MATCH_MODE_OPTIONS = [
  { value: "ignore", label: "Ignore local match" },
  { value: "migrate", label: "Propose matching local account" },
] as const;

const IPA_ACCOUNT_TRANSITION_OPTIONS = [
  { value: "delete", label: "Delete account" },
  { value: "demote_to_local", label: "Make local (keep profile)" },
  { value: "demote_to_local_guest", label: "Make local guest" },
  { value: "demote_to_local_user", label: "Make local user" },
] as const;

export const CORE_SETTINGS = {
  ...RSQL_SETTINGS,
  "outgoing_mail.allowed_targets": {
    kind: "string_list",
    default: [],
    label: "Outgoing mail allowed targets",
    description: "Exact internal SMTP and IMAP hosts, IPs or CIDRs. Changes apply to new connections.",
    envVariable: "OUTGOING_MAIL_ALLOWED_TARGETS",
    envBootstrap: () => env.$readPresent("OUTGOING_MAIL_ALLOWED_TARGETS"),
    validate: validateNetworkAllowlist,
    presentation: {
      translations: {
        de: {
          label: "Erlaubte Ziele für ausgehende E-Mails",
          description: "Exakte interne SMTP- und IMAP-Hosts, IPs oder CIDRs. Änderungen gelten für neue Verbindungen.",
        },
      },
    },
  },
  "gateway.ingress_cert_resolver": {
    kind: "string",
    default: "le",
    label: "App domain certificate resolver",
    description:
      "Traefik certificate resolver used by app domain routers. Must name a configured ACME resolver; changes apply within five seconds.",
    validate: (value: unknown) =>
      typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value)
        ? undefined
        : "Use a Traefik certificate resolver name (letters, digits, underscores or hyphens).",
    presentation: {
      translations: {
        de: {
          label: "Zertifikatsresolver für App-Domains",
          description:
            "Traefik-Zertifikatsresolver der App-Domains. Muss einen konfigurierten ACME-Resolver benennen; Änderungen wirken innerhalb von fünf Sekunden.",
        },
      },
    },
  },
  "gateway.trusted_proxies": {
    kind: "string_list",
    default: DEFAULT_TRUSTED_PROXIES,
    label: "Trusted gateway proxies",
    description: "IP addresses or CIDRs allowed to supply forwarded client addresses. Changes take effect after gateway restart.",
    envVariable: "GATEWAY_TRUSTED_PROXIES",
    envBootstrap: () => env.$readPresent("GATEWAY_TRUSTED_PROXIES"),
    validate: validateTrustedProxies,
    presentation: {
      translations: {
        de: {
          label: "Vertrauenswürdige Gateway-Proxys",
          description:
            "IP-Adressen oder CIDRs, die weitergeleitete Client-Adressen liefern dürfen. Änderungen wirken nach einem Gateway-Neustart.",
        },
      },
    },
  },
  "ai.workflow_budget": {
    kind: "text",
    default: JSON.stringify(DEFAULT_WORKFLOW_AI_BUDGET),
    label: "Workflow AI budget",
    description:
      "JSON limits for source, rate and concurrency admission. Changes apply to new work; globalConcurrent also sets worker capacity and requires restarting all AI workers.",
    envVariable: "WORKFLOW_AI_BUDGET",
    envBootstrap: () => {
      const value = env.$readPresent("WORKFLOW_AI_BUDGET");
      return value === undefined ? undefined : JSON.stringify(value);
    },
    validate: validateWorkflowAiBudget,
    presentation: {
      translations: {
        de: {
          label: "KI-Workflow-Budget",
          description:
            "JSON-Grenzen für Quellen, Rate und gleichzeitige Arbeit. Änderungen gelten für neue Arbeit; globalConcurrent bestimmt auch die Worker-Kapazität und erfordert den Neustart aller KI-Worker.",
        },
      },
    },
  },
  "ai.workflow_attempt_timeout_ms": {
    kind: "number",
    default: 60000,
    label: "Workflow AI attempt timeout (ms)",
    description: "Absolute attempt deadline including admission and repair. Changes apply to new attempts.",
    envVariable: "WORKFLOW_AI_ATTEMPT_TIMEOUT_MS",
    envBootstrap: () => env.$readPresent("WORKFLOW_AI_ATTEMPT_TIMEOUT_MS"),
    integer: true,
    min: 1,
    presentation: {
      translations: {
        de: {
          label: "Zeitlimit je KI-Workflow-Versuch (ms)",
          description: "Absolute Frist einschließlich Zulassung und Reparatur. Änderungen gelten für neue Versuche.",
        },
      },
    },
  },
  "ai.workflow_queue_timeout_ms": {
    kind: "number",
    default: 60000,
    label: "Workflow AI queue timeout (ms)",
    description: "Maximum queue wait before visible failure. Changes apply to new requests and the next recovery scan.",
    envVariable: "WORKFLOW_AI_QUEUE_TIMEOUT_MS",
    envBootstrap: () => env.$readPresent("WORKFLOW_AI_QUEUE_TIMEOUT_MS"),
    integer: true,
    min: 1,
    presentation: {
      translations: {
        de: {
          label: "Wartezeitlimit für KI-Workflows (ms)",
          description:
            "Maximale Wartezeit bis zum sichtbaren Fehler. Änderungen gelten für neue Anfragen und den nächsten Wiederherstellungslauf.",
        },
      },
    },
  },

  "storage.endpoint": {
    kind: "url",
    label: "Garage S3 endpoint",
    description: "Garage S3 API origin, such as https://s3.example.org.",
    default: "",
    presentation: {
      translations: { de: { label: "Garage-S3-Endpunkt", description: "Origin der Garage-S3-API, etwa https://s3.example.org." } },
    },
  },
  "storage.region": {
    kind: "string",
    label: "Signing region",
    description: "Must match the Garage S3 region.",
    default: "garage",
    presentation: { translations: { de: { label: "Signaturregion", description: "Muss der S3-Region von Garage entsprechen." } } },
  },
  "storage.bucket": {
    kind: "string",
    label: "Bucket",
    description: "One private Garage bucket for application objects; keep website mode disabled.",
    default: "",
    presentation: {
      translations: {
        de: { label: "Bucket", description: "Ein privater Garage-Bucket für App-Dateien; Website-Modus ausgeschaltet lassen." },
      },
    },
  },
  "storage.access_key_id": {
    kind: "secret",
    label: "Access key ID",
    description: "Installation-wide key with read and write access to the configured bucket.",
    default: "",
    presentation: {
      translations: {
        de: {
          label: "Access-Key-ID",
          description: "Installationsweiter Schlüssel mit Lese- und Schreibzugriff auf den eingetragenen Bucket.",
        },
      },
    },
  },
  "storage.secret_access_key": {
    kind: "secret",
    label: "Secret access key",
    description: "Secret belonging to the installation-wide Garage key.",
    default: "",
    presentation: {
      translations: {
        de: { label: "Geheimer Zugriffsschlüssel", description: "Geheimer Teil des installationsweiten Garage-Schlüssels." },
      },
    },
  },
  "storage.max_object_bytes": {
    kind: "number",
    label: "Maximum object size (bytes)",
    description:
      "Default 32 MiB covers 25 MB documents and 1–5 MB images; at most 64 GiB. Streamed writes and copies hold at most two parts in memory.",
    default: 32 * 1024 ** 2,
    min: 1,
    max: 64 * 1024 ** 3,
    integer: true,
    presentation: {
      translations: {
        de: {
          label: "Maximale Objektgröße (Bytes)",
          description:
            "32 MiB reichen für Dokumente bis 25 MB und Bilder von 1–5 MB; höchstens 64 GiB. Gestreamte Schreibvorgänge und Kopien halten höchstens zwei Teile im Speicher.",
        },
      },
    },
  },

  "storage.deleted_object_retention_days": {
    kind: "number",
    label: "Keep deleted objects (days)",
    description:
      "Apps that keep object references in the database apply this delay before they delete an unused object, so a restored database backup still finds its objects. Mail applies it to retired files. Set it at least to the age of the oldest database backup you might restore. A change applies to objects deleted afterwards; earlier deletions keep their date.",
    default: 30,
    min: 1,
    max: 3650,
    integer: true,
    presentation: {
      translations: {
        de: {
          label: "Gelöschte Objekte aufbewahren (Tage)",
          description:
            "Apps, die Verweise auf Objekte in der Datenbank führen, warten diese Frist ab, bevor sie ein ungenutztes Objekt löschen. So findet eine zurückgespielte Datenbanksicherung ihre Objekte noch. Mail verwendet sie für ausgemusterte Dateien. Mindestens so lang wie das Alter der ältesten Datenbanksicherung, die Sie zurückspielen könnten. Eine Änderung gilt für Objekte, die danach gelöscht werden; frühere Löschungen behalten ihren Termin.",
        },
      },
    },
  },

  "previews.max_bytes": {
    kind: "number",
    label: "Preview storage budget (bytes)",
    description: "Default 2 GiB across all applications. Maintenance removes the least recently shown previews first.",
    default: 2 * 1024 ** 3,
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    integer: true,
    presentation: {
      translations: {
        de: {
          label: "Speicherbudget für Vorschauen (Bytes)",
          description:
            "Standard: 2 GiB für alle Anwendungen. Die Bereinigung entfernt zuerst die am längsten nicht angezeigten Vorschauen.",
        },
      },
    },
  },
  "outgoing_mail.content_retention_days": {
    kind: "number",
    label: "Mail content retention (days)",
    description: "Purge message bodies and custom headers after this many days.",
    default: 90,
    min: 1,
    max: 36500,
    integer: true,
  },
  "outgoing_mail.record_retention_days": {
    kind: "number",
    label: "Mail record retention (days)",
    description: "Delete send log records after this many days.",
    default: 365,
    min: 1,
    max: 36500,
    integer: true,
  },
  "observability.web_vitals.enabled": {
    kind: "boolean",
    label: "Record browser page performance",
    description:
      "Collect LCP, INP and CLS from authenticated pages in the existing logs. Enable temporarily for performance diagnosis; each metric adds a log entry.",
    default: false,
  },
  "user.app_approval.enabled": {
    kind: "boolean",
    label: "Enable app sign-in",
    description:
      "Show setup under Security. Pairing and sign-in also require a valid app origin. Does not enable Linux login or replace existing sign-in methods.",
    default: false,
  },
  "user.app_approval.origin": {
    kind: "string",
    label: "App website address (origin)",
    description:
      "Trusted HTTPS origin of the authenticator, used for app installation and pairing links. Changing this origin requires reviewing existing devices; never use a wildcard.",
    default: "https://cloud-login.pwa.k2b.dev",
  },
  "user.app_approval.label": {
    kind: "string",
    label: "Name in Cloud Login",
    description:
      "Suggested label for new Cloud Login connections. Empty uses the application display name. People can change it; existing connections keep their names.",
    default: "",
    presentation: {
      translations: {
        de: {
          label: "Name in Cloud Login",
          description:
            "Namensvorschlag für neue Cloud-Login-Verbindungen. Leer übernimmt den Anzeigenamen der Anwendung. Bestehende Verbindungen behalten ihren Namen; Nutzer können den Vorschlag ändern.",
        },
      },
    },
  },
  "user.app_approval.admin_pairing": {
    kind: "boolean",
    label: "Allow administrator-assisted pairing",
    description:
      "Allow recently authenticated administrators to enroll a device for another account, with explicit confirmation and audit.",
    default: false,
  },
  "user.category.guest.enabled": {
    adminWrite: "application",
    kind: "boolean",
    label: "Guest accounts allowed",
    description: "Allow Guest sign-in and user-bound credentials. Disabling retains accounts and their data.",
    default: true,
  },
  "user.category.guest.visible": {
    adminWrite: "application",
    kind: "boolean",
    label: "Show Guest in login",
    description: "Hidden allowed accounts can still use direct login links. This does not enable self-registration.",
    default: true,
  },
  "user.category.login.enabled": {
    adminWrite: "application",
    kind: "boolean",
    label: "Login accounts allowed",
    description: "Allow passwordless local full accounts to sign in and use user-bound credentials.",
    default: true,
  },
  "user.category.login.visible": {
    adminWrite: "application",
    kind: "boolean",
    label: "Show Login in login",
    description: "Show this category in the general login page. Direct entry remains available when hidden but allowed.",
    default: true,
  },
  "user.category.login.label": {
    adminWrite: "application",
    kind: "string",
    label: "Login account label",
    description: "Name used for local full accounts, for example Company account. Empty uses Login.",
    default: "Login",
  },
  "user.category.freeipa.enabled": {
    adminWrite: "application",
    kind: "boolean",
    label: "FreeIPA accounts allowed",
    description: "Allow FreeIPA-backed accounts to sign in and use user-bound credentials. Directory synchronization is not stopped.",
    default: true,
  },
  "user.category.freeipa.visible": {
    adminWrite: "application",
    kind: "boolean",
    label: "Show FreeIPA in login",
    description: "The FreeIPA connection must also be enabled to offer this login method.",
    default: true,
  },
  "linux.identity_config": {
    kind: "text",
    label: "Local Linux identities",
    description: "Managed through the Linux identity setup in Administration. Does not enable computer login.",
    default: '{"enabled":false,"rangeStart":0,"rangeEnd":0,"homeTemplate":"/home/{username}","loginShell":"/bin/bash"}',
  },
  // ── App ─────────────────────────────────────────────────────────────────
  "app.documentation_url": {
    kind: "url",
    label: "Documentation website",
    description:
      "Base URL for administration help links. Use your own Cloud documentation mirror or a local Fibel server; this does not configure app sign-in.",
    default: "https://cloud.k2b.dev",
    placeholder: "https://cloud.k2b.dev",
  },
  "app.url": {
    kind: "string",
    label: "URL",
    default: "localhost:3000",
    description:
      "Public-facing application URL used for links in emails, OAuth redirects, and WebSocket connections (with or without scheme)",
    placeholder: "e.g. https://cloud.example.org",
    envFallback: () => env.APP_URL,
    envBootstrap: () => env.APP_URL,
    envVariable: "APP_URL",
  },
  "app.home_path": {
    kind: "string",
    label: "Home path",
    default: "/app/dashboard",
    description: "Local path opened after login and when visiting the Cloud root. It must be available to all signed-in users.",
    placeholder: "/app/dashboard",
  },
  "app.name": {
    kind: "string",
    label: "Name",
    default: "My App",
    description: "Application display name",
    placeholder: "e.g. MyCloud",
  },
  "app.contact_email": {
    kind: "email",
    label: "Contact Email",
    default: "",
    description: "Support contact email",
    placeholder: "e.g. support@example.org",
  },
  "app.copyright": {
    kind: "string",
    label: "Copyright",
    default: "",
    description: "Copyright holder name shown in footer",
    placeholder: "e.g. MyCompany",
  },
  "app.logo": {
    kind: "image",
    label: "Logo",
    default: "",
    description: "Logo image",
  },
  "app.favicon": {
    kind: "image",
    label: "Favicon",
    default: "",
    description: "Favicon",
  },
  "app.locale": {
    kind: "string",
    label: "Locale",
    default: "en",
    description:
      "Default BCP 47 locale for requests without a locale preference; drives the document language, date/number formatting, and opt-in app message catalogs. It does not translate built-in product copy.",
    placeholder: "e.g. de-CH",
  },
  "app.timezone": {
    kind: "timezone",
    label: "Timezone",
    default: "Europe/Berlin",
    description: "IANA timezone used for all scheduler-based jobs and time-based operations",
    placeholder: "e.g. Europe/Berlin",
  },
  "app.cleanup_schedule": {
    kind: "cron",
    label: "Cleanup Schedule",
    default: "0 4 * * *",
    description: "Five-field cron schedule used by all automatic cleanup jobs in app.timezone",
  },

  // ── Places and addresses ──────────────────────────────────────────────
  "geo.api_key": {
    adminWrite: "application",
    kind: "secret",
    label: "Geoapify API key",
    description: "Used only for HTTPS requests to the fixed EU endpoint.",
    default: "",
    presentation: {
      translations: { de: { label: "Geoapify-Schlüssel", description: "Nur für HTTPS-Anfragen an den festen EU-Endpunkt." } },
    },
  },
  "geo.plan": {
    kind: "enum",
    label: "Geoapify plan",
    description: "Sets requests per second and the provider daily allowance.",
    default: "free",
    options: [
      { value: "free", label: "Free" },
      { value: "api10", label: "API 10" },
      { value: "api25", label: "API 25" },
      { value: "api50", label: "API 50" },
      { value: "api100", label: "API 100" },
      { value: "api250", label: "API 250" },
      { value: "custom", label: "Custom" },
    ],
    presentation: {
      translations: {
        de: {
          label: "Geoapify-Tarif",
          description: "Bestimmt Anfragen pro Sekunde und das Tageskontingent des Anbieters.",
          options: { custom: "Eigener" },
        },
      },
    },
  },
  "geo.custom_rps": {
    kind: "number",
    label: "Custom requests per second",
    description: "Used only with the custom plan.",
    default: 5,
    integer: true,
    min: 1,
    max: GEO_MAX_RPS,
    presentation: { translations: { de: { label: "Eigene Anfragen pro Sekunde", description: "Gilt nur beim eigenen Tarif." } } },
  },
  "geo.custom_daily_credits": {
    kind: "number",
    label: "Custom daily provider credits",
    description: "Provider allowance; used only with the custom plan.",
    default: 3000,
    integer: true,
    min: 1,
    max: GEO_MAX_CREDITS,
    presentation: {
      translations: { de: { label: "Eigene tägliche Anbieter-Credits", description: "Anbieterkontingent; gilt nur beim eigenen Tarif." } },
    },
  },
  "geo.monthly_budget_credits": {
    kind: "number",
    label: "Monthly geo budget (credits)",
    description: "Cloud-wide hard limit per calendar month in app.timezone.",
    default: 90000,
    integer: true,
    min: 0,
    max: GEO_MAX_CREDITS,
    presentation: {
      translations: { de: { label: "Monatsbudget Geo (Credits)", description: "Harte Cloud-Grenze je Kalendermonat in app.timezone." } },
    },
  },

  // ── AI ──────────────────────────────────────────────────────────────────
  "ai.enabled": {
    kind: "boolean",
    label: "Enable AI",
    default: false,
    description: "Enable Cloud AI features including personal conversations, Assistant, and app Capabilities.",
  },
  "ai.live_dictation_concurrency": {
    kind: "number",
    integer: true,
    default: 4,
    min: 1,
    max: 1024,
    label: "Concurrent live dictations",
    description:
      "Installation-wide live model capacity. Each session uses one model connection; load-test before increasing (maximum 1024 connections).",
    presentation: {
      translations: {
        de: {
          label: "Gleichzeitige Live-Diktate",
          description:
            "Modellkapazität der Installation. Jede Sitzung belegt eine Modellverbindung; vor Erhöhungen einen Lasttest durchführen (höchstens 1024 Verbindungen).",
        },
      },
    },
  },
  "ai.live_dictation_minutes_per_day": {
    kind: "number",
    integer: true,
    default: 60,
    min: 1,
    max: 1440,
    label: "Live dictation minutes per person per day",
    description: "Resets at the installation's local midnight. At most 1440 minutes (24 hours). Separate from chat allowances.",
    presentation: {
      translations: {
        de: {
          label: "Live-Diktat-Minuten pro Person und Tag",
          description:
            "Zurücksetzen um Mitternacht in der Zeitzone der Installation. Höchstens 1440 Minuten (24 Stunden). Unabhängig vom Chatkontingent.",
        },
      },
    },
  },
  "ai.enrich_cron": {
    kind: "cron",
    label: "Chat Enrichment Schedule",
    default: "*/10 * * * *",
    description: "How often dirty chats get an AI-generated summary, keywords, and title refresh for search.",
  },
  "ai.memory_learning_cron": {
    kind: "cron",
    label: "Personalization Learning Schedule",
    default: "*/10 * * * *",
    description: "How often completed private-chat turns and repeated Cloud workflows are checked for durable personalization.",
  },
  "ai.memory_learning_monthly_token_budget": {
    kind: "number",
    label: "Personalization Monthly Token Budget",
    default: 100000,
    min: 10000,
    max: 10000000,
    description: "Maximum accounted background-personalization tokens per user and calendar month.",
  },
  "ai.chat_enrichment_instructions": {
    kind: "text",
    label: "Additional Chat Enrichment Instructions",
    default: "",
    description: "Optional organization guidance added to the fixed chat enrichment task and output contract.",
    placeholder: "Prefer organization-specific terminology when it is present in the chat.",
  },
  "ai.memory_learning_instructions": {
    kind: "text",
    label: "Additional Personalization Instructions",
    default: "",
    description: "Optional organization guidance added to the fixed personalization learning task and privacy contract.",
    placeholder: "Keep learned preferences concise and use the user's language.",
  },
  "ai.global_instructions": {
    kind: "template",
    label: "Global Instructions",
    default: "",
    description:
      "Optional instructions applied to every Cloud AI conversation after platform guardrails. Supports Liquid: {{ user.displayName }}, {{ user.uid }}, {{ user.mail }}, {{ chatId }}, {{ appId }}, {{ now }}, {{ today }}, {{ time }}, {{ locale }}, {{ timeZone }}.",
    placeholder: "Keep answers concise. The current user is {{ user.displayName }} and today is {{ today }}.",
    templateVars: ["user.displayName", "user.uid", "user.mail", "chatId", "appId", "now", "today", "time", "locale", "timeZone"],
  },
  "ai.local_client_instructions": {
    kind: "text",
    label: "Instructions for local clients",
    default: "",
    description:
      "Added to turns from local clients such as cld after the organization instructions. Leave empty to use the built-in text, which improves with each release.",
  },
  "ai.compaction_instructions": {
    kind: "text",
    label: "Additional Compaction Instructions",
    default: "",
    description: "Optional organization guidance added to the fixed long-chat compaction task and completeness contract.",
    placeholder: "Preserve internal ticket ids and use the organization's canonical team names.",
  },
  "ai.turn_timeout_minutes": {
    kind: "number",
    label: "Run time limit (minutes)",
    integer: true,
    default: 30,
    min: 0,
    description:
      "Maximum running time per AI turn. In the last tenth, the Assistant stops using tools and answers. Zero or an empty field disables this limit. Existing turns keep their original budget; request and tool timeouts still apply.",
  },
  "ai.max_tool_result_chars": {
    kind: "number",
    label: "Tool Result Ceiling",
    default: 2000000,
    min: 500,
    max: 4000000,
    description:
      "Operator ceiling for one tool result. The runtime uses a smaller budget automatically when the selected model has less context.",
  },
  "ai.firecrawl_api_key": {
    kind: "secret",
    label: "Firecrawl API Key",
    default: "",
    description: "Firecrawl API key used by Cloud AI web_search and web_extract tools.",
    placeholder: "fc-...",
  },
  "ai.openai_api_enabled": {
    kind: "boolean",
    label: "OpenAI-compatible API",
    default: false,
    description:
      "Let external programs use AI models with the API key of a service account. A service account of a person uses the models and the usage limit of the person, one of the organization uses the models that are shared with it. Checked on every request: turning this off stops existing keys too. Models without reference prices have no usage limit; only the rate limit and the concurrent request limit protect them.",
  },
  // Default 4: one process runs at most 8 chat turns at once (AI_TURN_WORKER_CONCURRENCY in ai/runtime.ts), and this
  // synchronous API bypasses that queue, so one person, or one account of the organization, may hold at most half of it. Typical clients need 1-2 (one
  // request after another plus a connection test); 4 leaves room for a second client without letting a script in a
  // loop crowd out everyone else. Operators with more provider capacity raise it.
  "ai.openai_api_max_concurrent_requests": {
    kind: "number",
    label: "OpenAI API concurrent requests",
    integer: true,
    min: 1,
    max: 64,
    default: 4,
    description:
      "Maximum simultaneous OpenAI-compatible API requests across all Cloud instances: for each person with all their service accounts, and for each service account of the organization.",
  },
  // ── PDF rendering ─────────────────────────────────────────────────────
  "gotenberg.url": {
    kind: "url",
    label: "Gotenberg URL",
    default: "",
    description: "Internal base URL of the Gotenberg service used for HTML-to-PDF rendering.",
    placeholder: "e.g. http://gotenberg:3000",
    envBootstrap: () => env.GOTENBERG_URL,
    envVariable: "GOTENBERG_URL",
  },
  "gotenberg.username": {
    kind: "string",
    label: "Basic Auth Username",
    default: "",
    description: "Optional Gotenberg Basic Auth username.",
    placeholder: "Gotenberg username",
  },
  "gotenberg.password": {
    kind: "secret",
    label: "Basic Auth Password",
    default: "",
    description: "Optional Gotenberg Basic Auth password.",
    placeholder: "Gotenberg password",
  },
  "gotenberg.timeout_ms": {
    kind: "number",
    label: "Timeout",
    default: 10000,
    min: 100,
    max: 120000,
    description:
      "Maximum time in milliseconds for one Gotenberg render request. Gotenberg's own --api-timeout (default 30 s) also caps it.",
  },
  "gotenberg.max_html_bytes": {
    kind: "number",
    label: "Max input bytes",
    default: 1048576,
    min: 1024,
    max: 10485760,
    description: "Maximum size of one render request: HTML, header, footer, images and fonts together.",
  },
  "gotenberg.max_pdf_bytes": {
    kind: "number",
    label: "Max PDF Bytes",
    default: 10485760,
    min: 1024,
    max: 104857600,
    description: "Maximum PDF output size accepted from Gotenberg.",
  },

  // ── FreeIPA ─────────────────────────────────────────────────────────────
  "freeipa.enable": {
    kind: "boolean",
    label: "Enable FreeIPA",
    default: false,
    description: "Enable FreeIPA-backed login, sync, account management, and IPA groups.",
  },
  "freeipa.url": {
    kind: "string",
    label: "Server Host",
    default: "freeipa.ipa.example.com",
    description: "FreeIPA host name used for RPC and login requests (without protocol).",
    placeholder: "e.g. ipa.example.org",
  },
  "freeipa.ca_cert": {
    adminWrite: "application",
    kind: "text",
    label: "CA Certificate (PEM)",
    default: "",
    description:
      "Paste the FreeIPA root CA in PEM format to trust self-signed/private-CA servers without disabling validation. Preferred over allow_insecure.",
    placeholder: "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  },
  "freeipa.allow_insecure": {
    kind: "boolean",
    label: "Allow Insecure TLS",
    default: false,
    description:
      "Skip TLS certificate validation entirely. Use only for local dev — disables MITM protection. Ignored when ca_cert is set.",
  },
  "freeipa.service_user": {
    kind: "string",
    label: "Service User",
    default: "svc-cloud",
    description: "FreeIPA service account username used for internal admin operations.",
    placeholder: "e.g. svc-cloud",
  },
  "freeipa.service_password": {
    kind: "secret",
    label: "Service Password",
    default: "",
    description: "FreeIPA service account password used for internal admin operations.",
  },
  "freeipa.groups.admin": {
    kind: "string_list",
    label: "Administrator compatibility projection",
    default: ["cloud:admin"] as readonly string[],
    description: "Reserved for older Cloud versions during the account administrator upgrade.",
  },
  "freeipa.admin_groups": {
    validate: (value: unknown) => (Array.isArray(value) && value.length > 0 ? undefined : "Choose at least one administrator group."),
    kind: "string_list",
    label: "Admin Groups",
    default: ["admins"] as readonly string[],
    description: "FreeIPA groups reported as administrators by the account source.",
    placeholder: "admins,cloud-admins",
  },
  "freeipa.groups.base_sync": {
    kind: "string_list",
    label: "Base Sync Groups",
    default: [] as readonly string[],
    description:
      "Required. FreeIPA groups whose members get a Cloud account at all. There is no safe default — leaving this empty keeps FreeIPA incomplete rather than syncing your whole directory.",
    placeholder: "e.g. ipausers",
  },
  "freeipa.groups.base_ipa_realm": {
    kind: "string_list",
    label: "Base Realm Groups",
    default: [] as readonly string[],
    description:
      "Required. FreeIPA groups whose members become full users; everyone else in the sync scope becomes a guest. There is no safe default — leaving this empty keeps FreeIPA incomplete rather than demoting every account to guest.",
    placeholder: "e.g. staff",
  },
  "freeipa.groups.excluded": {
    kind: "string_list",
    label: "Excluded Groups",
    default: ["editors", "trust admins", "admins"] as readonly string[],
    description: "FreeIPA groups excluded from mirrored memberships and hierarchy logic.",
    placeholder: "editors,trust admins,admins",
  },
  "freeipa.user_match_mode": {
    kind: "enum",
    label: "User Match Mode",
    default: "ignore",
    description: "How IPA sync handles a unique local account match by email.",
    options: IPA_MATCH_MODE_OPTIONS,
  },
  "freeipa.account_transition_policy": {
    kind: "enum",
    label: "Account Transition Policy",
    default: "demote_to_local_guest",
    description: "What happens when an IPA-backed account expires or disappears from sync scope.",
    options: IPA_ACCOUNT_TRANSITION_OPTIONS,
  },
  "freeipa.sync_cron": {
    kind: "cron",
    label: "Sync Cron",
    default: "*/5 * * * *",
    description: "Five-field cron schedule for the FreeIPA sync job in app.timezone.",
  },
  "freeipa.sync_guard.max_user_changes": {
    adminWrite: "application",
    kind: "number",
    label: "Max User Changes",
    default: 10,
    min: 0,
    description: "Maximum users one sync may remove from scope or demote. Zero blocks every destructive user change.",
  },
  "freeipa.sync_guard.max_user_change_percent": {
    kind: "number",
    label: "Max User Change Percent",
    default: 20,
    min: 0,
    max: 100,
    description: "Maximum percentage of existing IPA users one sync may remove from scope or demote.",
  },
  "freeipa.sync_guard.max_group_deletions": {
    adminWrite: "application",
    kind: "number",
    label: "Max Group Deletions",
    default: 5,
    min: 0,
    description: "Maximum mirrored IPA groups one sync may delete. Zero blocks every group deletion.",
  },
  "freeipa.sync_guard.max_group_deletion_percent": {
    kind: "number",
    label: "Max Group Deletion Percent",
    default: 20,
    min: 0,
    max: 100,
    description: "Maximum percentage of existing IPA groups one sync may delete.",
  },

  // ── User ────────────────────────────────────────────────────────────────
  "user.account_requests.enabled": {
    kind: "boolean",
    label: "Allow account requests",
    default: false,
    description:
      "Allow local accounts to request FreeIPA access. Requires enabled FreeIPA access. Existing requests remain available for processing when disabled.",
  },
  "user.action_notice": {
    kind: "template",
    label: "Notice after account or group changes",
    default: "",
    templateVars: ["action", "id", "uid", "name", "email", "provider", "profile", "category", "firstName", "lastName", "relatedId"],
    description:
      "Optional Liquid-Markdown follow-up for the person changing an account or group, not a user notification. Branch on action, for example user.create or group.delete. Empty output shows no notice. Only the documented non-secret context is available.",
  },
  "user.allow_self_registration": {
    kind: "boolean",
    label: "Allow Self-Registration",
    default: false,
    description: "Allow creating a local guest account automatically during first email sign-in when no local account exists yet.",
  },
  "user.local_email_optional": {
    kind: "boolean",
    label: "Allow local accounts without email",
    default: false,
    description:
      "Administrators may create local full accounts without an email address or remove it later. These accounts sign in with a paired app or a passkey; email sign-in links, welcome emails and email notifications are unavailable to them. Guests and FreeIPA accounts still need an email address. Turning this off leaves existing accounts unchanged.",
  },
  "user.abbr_length": {
    kind: "number",
    label: "Username Abbreviation Length",
    default: 5,
    min: 1,
    description: "Length of randomly generated username abbreviations for new accounts",
  },
  "user.session.expiry_hours": {
    kind: "number",
    label: "Session Expiry Hours",
    default: 8,
    min: 1,
    description: "How long a login session stays valid (in hours)",
  },
  "user.session.shared_workstation_idle_minutes": {
    kind: "number",
    label: "Shared workstation idle minutes",
    default: 10,
    min: 2,
    max: 240,
    integer: true,
    description:
      "Minutes without typing, clicking, scrolling or touching after which a browser marked as a shared workstation signs out. Background updates do not count. Applies to every marked browser and to sessions already running there.",
  },
  "user.account.ipa_expires_days": {
    kind: "number",
    label: "IPA Account Expiry Days",
    default: 365,
    min: 0,
    description: "IPA accounts expire after this many days (0 = never expires)",
  },
  "user.account.local_user_expires_days": {
    kind: "number",
    label: "Local User Expiry Days",
    default: 0,
    min: 0,
    description: "Local user accounts expire after this many days (0 = never expires)",
  },
  "user.account.local_guest_expires_days": {
    kind: "number",
    label: "Local Guest Expiry Days",
    default: 365,
    min: 0,
    description: "Local guest accounts expire after this many days (0 = never expires)",
  },
  "user.account.reminder_days": {
    kind: "number_list",
    label: "Reminder Days",
    default: [30, 7] as readonly number[],
    description: "Days before expiry to send reminder emails.",
  },
  "user.account.reminder_cron": {
    kind: "cron",
    label: "Reminder Cron",
    default: "0 9 * * *",
    description: "Five-field cron schedule for account expiry reminder runs in app.timezone",
  },
  "user.account.deleted_accounts_retention_days": {
    kind: "number",
    label: "Deleted Accounts Retention Days",
    default: 365,
    min: 0,
    description: "How many days deleted account history is kept before cleanup (0 = keep forever)",
  },
  "user.account.reminder_history_retention_days": {
    kind: "number",
    label: "Reminder History Retention Days",
    default: 365,
    min: 0,
    description: "How many days reminder history is kept before cleanup (0 = keep forever)",
  },

  // Internal Web Push identity. Generated once and encrypted with all other
  // settings; intentionally not exposed as an editable admin settings tab.
  "notifications.web_push_public_key": {
    kind: "string",
    label: "Web Push Public Key",
    default: "",
    description: "Generated VAPID public key for browser notification subscriptions.",
  },
  "notifications.web_push_private_key": {
    kind: "secret",
    label: "Web Push Private Key",
    default: "",
    description: "Generated VAPID private key for browser notification delivery.",
  },

  // ── Mail (templates + SMTP) ─────────────────────────────────────────────
  "mail.user_welcome_freeipa": {
    kind: "template",
    label: "FreeIPA Welcome Template",
    default: `<p>Your account has been created.</p>
<p><strong>Login credentials:</strong></p>
<p>Username: <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px;">{{USERNAME}}</code></p>
<p>Temporary password: <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px;">{{PASSWORD}}</code></p>
{% if EXPIRY != blank %}<p>Your account is valid until: <strong>{{EXPIRY}}</strong></p>{% endif %}
<p><a href="{{LOGIN_URL}}">Click here to login</a></p>
<p style="margin-top:24px;padding:12px;background:#f4f4f5;border-radius:6px;"><strong>Your username:</strong> <code style="font-size:16px;">{{USERNAME}}</code></p>
{% if CONTACT_EMAIL != blank %}<p>If you have any questions, please contact us at <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "FreeIPA welcome email template (HTML). Subject: Welcome to {{APP_NAME}}",
    templateVars: ["USERNAME", "PASSWORD", "EXPIRY", "LOGIN_URL", "CONTACT_EMAIL", "APP_NAME"] as readonly string[],
  },
  "mail.user_welcome_local": {
    kind: "template",
    label: "Local Welcome Template",
    default: `<p>Your account has been created.</p>
<p>Sign in with your email address: <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px;">{{EMAIL}}</code></p>
{% if EXPIRY != blank %}<p>Your account is valid until: <strong>{{EXPIRY}}</strong></p>{% endif %}
<p><a href="{{LOGIN_URL}}">Open the login page</a> and choose email sign-in.</p>
{% if CONTACT_EMAIL != blank %}<p>If you have any questions, please contact us at <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "Local welcome email template (HTML). Subject: Welcome to {{APP_NAME}}",
    templateVars: ["EMAIL", "EXPIRY", "LOGIN_URL", "CONTACT_EMAIL", "APP_NAME"] as readonly string[],
  },
  "mail.magic_link_login": {
    kind: "template",
    label: "Magic Link Template",
    default: `<p style="text-align:center;margin:0 0 24px 0;">
  <code style="background:#f4f4f5;padding:8px 16px;border-radius:8px;letter-spacing:2px;font-weight:600;">{{TOKEN}}</code>
</p>
<p style="text-align:center;margin:0 0 24px 0;">
  <a href="{{MAGIC_LINK}}" target="_blank" style="color:#3b82f6;text-decoration:underline;">Click here to log in directly</a>
</p>
<p style="text-align:center;color:#71717a;font-size:12px;margin:0 0 8px 0;">This code expires in 5 minutes. Never share this code or link with anyone. If you didn't request this, please ignore this email.</p>`,
    description: "Magic link login email template (HTML). Subject: {{APP_NAME}} Login Code",
    templateVars: ["TOKEN", "MAGIC_LINK", "APP_NAME"] as readonly string[],
  },
  "mail.ipa_email_login_hint": {
    kind: "template",
    label: "FreeIPA Email Login Hint Template",
    default: `<p>A sign-in link was requested for <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px;">{{EMAIL}}</code>.</p>
<p>This email address belongs to a FreeIPA-managed account. Please sign in with your FreeIPA username and password. If your email address is unique in FreeIPA, you can also use it instead of your username.</p>
<p style="text-align:center;margin:24px 0;">
  <a href="{{LOGIN_URL}}" target="_blank" style="color:#3b82f6;text-decoration:underline;">Open FreeIPA sign-in</a>
</p>
<p style="color:#71717a;font-size:12px;margin:0 0 8px 0;">No email login code was created. If you didn't request this, please ignore this email.</p>
{% if CONTACT_EMAIL != blank %}<p style="color:#71717a;font-size:12px;margin:0;">If you need help, contact <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "FreeIPA email-login hint template (HTML). Subject: {{APP_NAME}} FreeIPA Sign In",
    templateVars: ["EMAIL", "LOGIN_URL", "CONTACT_EMAIL", "APP_NAME"] as readonly string[],
  },
  "mail.password_reset": {
    kind: "template",
    label: "Password Reset Template",
    default: `<p>You requested a password reset for your {{APP_NAME}} account.</p>
<p style="text-align:center;margin:24px 0;">
  <a href="{{RESET_LINK}}" target="_blank" style="color:#3b82f6;text-decoration:underline;">Set a new password</a>
</p>
<p style="color:#71717a;font-size:12px;margin:0 0 8px 0;">This link expires in 15 minutes. Never share this link with anyone. If you didn't request this, you can ignore this email.</p>
{% if CONTACT_EMAIL != blank %}<p style="color:#71717a;font-size:12px;margin:0;">If you need help, contact <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "Password reset email template (HTML). Subject: {{APP_NAME}} Password Reset",
    templateVars: ["RESET_LINK", "APP_NAME", "CONTACT_EMAIL"] as readonly string[],
  },
  "mail.account_expiry_reminder": {
    kind: "template",
    label: "Account Expiry Reminder Template",
    default: `<p>Hi {{FIRST_NAME}},</p>
<p>Your {{APP_NAME}} account ({{ACCOUNT_KIND}}) will expire on <strong>{{EXPIRY}}</strong>.</p>
<p>You can extend your account here: <a href="{{EXTEND_URL}}">{{EXTEND_URL}}</a></p>
{% if CONTACT_EMAIL != blank %}<p>If you need help, contact <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "Account expiry reminder email template (HTML). Subject: {{APP_NAME}} Account Expiry",
    templateVars: ["FIRST_NAME", "DISPLAY_NAME", "EXPIRY", "EXTEND_URL", "APP_NAME", "CONTACT_EMAIL", "ACCOUNT_KIND"] as readonly string[],
  },
  "mail.account_request_denial": {
    kind: "template",
    label: "Account Request Denial Template",
    default: `<p>Hi {{FIRST_NAME}},</p>
<p>Your request for an account has been reviewed and unfortunately cannot be approved at this time.</p>
<p><strong>Reason:</strong> {{REASON}}</p>
{% if CONTACT_EMAIL != blank %}<p>If you have questions, please contact <a href="mailto:{{CONTACT_EMAIL}}">{{CONTACT_EMAIL}}</a>.</p>{% endif %}`,
    description: "Account request denial email template (HTML). Subject: Account Request Update",
    templateVars: ["FIRST_NAME", "REASON", "CONTACT_EMAIL", "APP_NAME"] as readonly string[],
  },
  // ── Security ────────────────────────────────────────────────────────────
  "security.rate_limit_per_second": {
    kind: "number",
    label: "Requests Per Second",
    default: 60,
    min: 1,
    description: "Maximum API and public storage requests per second per IP address, with separate budgets",
  },

  // ── Command line ────────────────────────────────────────────────────────
  "cli.plugins.access": {
    kind: "enum",
    label: "Who may install cld plugins",
    default: "full_users",
    options: [
      { value: "full_users", label: "Full accounts" },
      { value: "all_users", label: "All accounts, including guests" },
    ],
    description:
      "Applies to the plugin list and every plugin download. Signed-out requests never get plugins. Commands stay authorized by the server either way.",
  },

  // ── Legal documents (Imprint, Privacy, Terms) ──────────────────────────
  // mode = "local"    → render markdown from `legal.<kind>.content`
  // mode = "external" → 302-redirect to `legal.<kind>.url`
  "legal.terms.mode": {
    kind: "enum",
    label: "Terms of Service Source",
    default: "local",
    options: [
      { value: "local", label: "Local content (markdown)" },
      { value: "external", label: "External URL (redirect)" },
    ],
    description: "How the Terms of Service page (/legal/terms) is served.",
  },
  "legal.terms.content": {
    kind: "text",
    label: "Terms of Service Content",
    default: "",
    description: "Markdown rendered at /legal/terms when source = local.",
    placeholder: "# Terms of Service\n\nYour terms here…",
  },
  "legal.terms.url": {
    kind: "url",
    label: "Terms of Service URL",
    default: "",
    description: "External URL redirected to from /legal/terms when source = external.",
    placeholder: "https://example.org/terms",
  },
  "legal.terms.changes": {
    kind: "text",
    label: "Terms of Service changes",
    default: "",
    description:
      "What is new in the terms of service, one point per line. People who agreed before see it when they confirm the changed terms of service at their next sign-in.",
    placeholder: "Groups get 50 GB of storage instead of 20 GB (section 4).",
    presentation: {
      translations: {
        de: {
          label: "Nutzungsbedingungen: Das ist neu",
          description:
            "Was sich in den Nutzungsbedingungen geändert hat, ein Punkt pro Zeile. Wer schon zugestimmt hat, sieht es bei der nächsten Anmeldung, wenn die Änderung zu bestätigen ist.",
          placeholder: "Gruppen bekommen 50 GB Speicher statt 20 GB (Abschnitt 4).",
        },
      },
    },
  },
  "legal.privacy.mode": {
    kind: "enum",
    label: "Privacy Policy Source",
    default: "local",
    options: [
      { value: "local", label: "Local content (markdown)" },
      { value: "external", label: "External URL (redirect)" },
    ],
    description: "How the Privacy Policy page (/legal/privacy) is served.",
  },
  "legal.privacy.content": {
    kind: "text",
    label: "Privacy Policy Content",
    default: "",
    description: "Markdown rendered at /legal/privacy when source = local.",
    placeholder: "# Privacy Policy\n\nYour privacy policy here…",
  },
  "legal.privacy.url": {
    kind: "url",
    label: "Privacy Policy URL",
    default: "",
    description: "External URL redirected to from /legal/privacy when source = external.",
    placeholder: "https://example.org/privacy",
  },
  "legal.privacy.changes": {
    kind: "text",
    label: "Privacy Policy changes",
    default: "",
    description:
      "What is new in the privacy policy, one point per line. People who agreed before see it when they confirm the changed privacy policy at their next sign-in.",
    placeholder: "Groups get 50 GB of storage instead of 20 GB (section 4).",
    presentation: {
      translations: {
        de: {
          label: "Datenschutzerklärung: Das ist neu",
          description:
            "Was sich in der Datenschutzerklärung geändert hat, ein Punkt pro Zeile. Wer schon zugestimmt hat, sieht es bei der nächsten Anmeldung, wenn die Änderung zu bestätigen ist.",
          placeholder: "Gruppen bekommen 50 GB Speicher statt 20 GB (Abschnitt 4).",
        },
      },
    },
  },
  "legal.imprint.mode": {
    kind: "enum",
    label: "Imprint Source",
    default: "local",
    options: [
      { value: "local", label: "Local content (markdown)" },
      { value: "external", label: "External URL (redirect)" },
    ],
    description: "How the Imprint page (/impressum) is served. Required by §5 TMG (German law).",
  },
  "legal.imprint.content": {
    kind: "text",
    label: "Imprint Content",
    default: "",
    description: "Markdown rendered at /impressum when source = local.",
    placeholder: "# Imprint\n\n**Operator**: Example Org\n\nAddress, contact, …",
  },
  "legal.imprint.url": {
    kind: "url",
    label: "Imprint URL",
    default: "",
    description: "External URL redirected to from /impressum when source = external.",
    placeholder: "https://example.org/imprint",
  },
} as const;
