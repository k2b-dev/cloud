import type { connectRsql } from "./rsql";

/** Tests inject a Code adapter, so the connection must never reach a real database. */
export function rsqlHandleFixture(serverUrl: string | (() => string)): ReturnType<typeof connectRsql> {
  const database = async () => {
    throw new Error("Unexpected RSQL database access in an injected adapter test.");
  };
  return {
    snapshot: async () => ({ serverUrl: typeof serverUrl === "string" ? serverUrl : serverUrl(), database }),
    database,
    objects: async () => {
      throw new Error("Unexpected RSQL object listing in an injected adapter test.");
    },
  };
}
