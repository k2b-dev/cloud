import type { SQL } from "bun";
import { expandLegacyCronWeekdayRanges } from "../shared/cron-schedule-migration";

type WakeupCron = { id: string; cron: string };

/** Preserve already-running alarm rhythms before the stricter shared parser reaches the tick. */
export async function migrateAiWakeupCronRanges(db: SQL) {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('ai.wakeup-cron-ranges-v1'))`;
    await tx`CREATE TABLE IF NOT EXISTS ai.migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`.simple();
    const applied = await tx`INSERT INTO ai.migrations(name) VALUES ('wakeup-cron-ranges-v1') ON CONFLICT DO NOTHING RETURNING name`;
    if (!applied.length) return;
    let cursor: string | null = null;
    for (;;) {
      const rows: WakeupCron[] = await tx<WakeupCron[]>`SELECT id,cron FROM ai.wakeups
        WHERE (${cursor}::uuid IS NULL OR id>${cursor}::uuid) AND cron IS NOT NULL ORDER BY id LIMIT 250`;
      if (!rows.length) return;
      for (const row of rows) {
        let cron = expandLegacyCronWeekdayRanges(row.cron);
        // Cloud's former alarm parser treated both endpoints of 0-7 as Sunday.
        // Broker-backed settings never used that parser; preserve this only for stored alarms.
        const fields = cron.trim().split(/\s+/u);
        if (fields.length === 5) {
          const weekdays = fields[4]!
            .split(",")
            .map((item) => {
              const sunday = /^0+-0*7(?:\/(\d+))?$/u.exec(item);
              const step = Number(sunday?.[1] ?? 1);
              return sunday && Number.isSafeInteger(step) && step > 0 ? "0" : item;
            })
            .join(",");
          if (weekdays !== fields[4]) {
            fields[4] = weekdays;
            cron = fields.join(" ");
          }
        }
        if (cron !== row.cron) await tx`UPDATE ai.wakeups SET cron=${cron} WHERE id=${row.id}::uuid AND cron=${row.cron}`;
      }
      cursor = rows.at(-1)!.id;
    }
  });
}
