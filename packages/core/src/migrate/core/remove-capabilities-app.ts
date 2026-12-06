import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { retireApp } from "./retire-app";

/** The inspector owned no schema; the platform capabilities schema stays. */
export const migrate = (db: SQL = sql): Promise<void> => retireApp(db, { appId: "capabilities" });
