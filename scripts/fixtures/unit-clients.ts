import { afterEach, beforeEach } from "bun:test";
import { RedisClient, SQL } from "bun";
import { bindPlatformClients } from "../../packages/cloud/src/runtime/clients";

/** Opt-in native test doubles for unit tests that spy on client methods or
 * construct lazy SQL fragments. No platform startup or infrastructure access.
 * Accidental execution reaches only a closed loopback port. */
export const useUnitClients = () => {
  let restore: (() => Promise<void>) | undefined;
  beforeEach(() => {
    const sql = new SQL("postgres://127.0.0.1:1/unused_test");
    const redis = new RedisClient("redis://127.0.0.1:1", { autoReconnect: false, enableOfflineQueue: false });
    const unbind = bindPlatformClients({ sql, redis });
    restore = async () => {
      unbind();
      try {
        await sql.close();
      } finally {
        redis.close();
      }
    };
  });
  afterEach(async () => {
    const cleanup = restore;
    restore = undefined;
    await cleanup?.();
  });
};
