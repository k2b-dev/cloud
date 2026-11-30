import { validateNetworkAllowlist } from "../services/settings/validation";

/** One operator-owned connection, registered in every application process. */
export const RSQL_SETTINGS = {
  "rsql.url": {
    kind: "string",
    default: "",
    label: "Application database server URL",
    description: "Shared RSQL server for application databases. Changing this URL does not move existing databases.",
    presentation: {
      translations: {
        de: {
          label: "Datenbankserver für Apps",
          description: "Gemeinsamer RSQL-Server für App-Datenbanken. Eine geänderte URL zieht vorhandene Datenbanken nicht um.",
        },
      },
    },
    validate: (value: unknown) => {
      if (value === "") return undefined;
      if (typeof value === "string") {
        try {
          const url = new URL(value);
          if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return undefined;
        } catch {}
      }
      return "Use an HTTP or HTTPS RSQL server URL without credentials, query or fragment.";
    },
  },
  "rsql.api_token": {
    kind: "secret",
    default: "",
    label: "Application database server token",
    description: "Server-wide RSQL credential. Keep the server private; never send this token to users or Code.",
    presentation: {
      translations: {
        de: {
          label: "Datenbanktoken für Apps",
          description: "Serverweite RSQL-Zugangsdaten. Server privat betreiben; Token nie an Nutzer oder Code senden.",
        },
      },
    },
  },
  "rsql.allowed_targets": {
    kind: "string_list",
    default: Array.of("rsql"),
    label: "Application database allowed targets",
    description: "Exact internal RSQL hosts, IPs or CIDRs allowed by the operator.",
    validate: validateNetworkAllowlist,
    presentation: {
      translations: {
        de: { label: "Erlaubte Datenbankziele für Apps", description: "Vom Betreiber erlaubte interne RSQL-Hosts, IPs oder CIDRs." },
      },
    },
  },
} as const;
