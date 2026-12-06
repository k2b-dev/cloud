import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { retireApp } from "./retire-app";

/** The FreeIPA application took over its hosts; its mirror schema rebuilds from FreeIPA on the first sync. */
export const migrate = (db: SQL = sql): Promise<void> =>
  retireApp(db, { appId: "ipa-hosts", schema: "ipa_hosts", counted: "ipa_hosts.hosts", movedTo: "freeipa" });
