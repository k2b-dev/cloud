import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { retireApp } from "./retire-app";

export const migrate = (db: SQL = sql): Promise<void> => retireApp(db, { appId: "faq", schema: "faq", counted: "faq.entries" });
