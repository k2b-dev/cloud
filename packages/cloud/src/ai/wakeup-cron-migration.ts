import type { SQL } from "bun";
import { expandLegacyCronWeekdayRanges } from "../shared/cron-schedule-migration";

export const storedAlarmCron = (cron: string | null) => cron && expandLegacyCronWeekdayRanges(cron, { alarmSemantics: "legacy" });

type WakeupCron = { id: string; cron: string };

/** Preserve already-running alarm rhythms before the stricter shared parser reaches the tick. */
export async function migrateAiWakeupCronRanges(db: SQL) {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('ai.wakeup-cron-ranges-v1'))`;
    let cursor: string | null = null;
    for (;;) {
      const rows: WakeupCron[] = await tx<WakeupCron[]>`SELECT id,cron FROM ai.wakeups
        WHERE (${cursor}::uuid IS NULL OR id>${cursor}::uuid) AND split_part(cron,' ',5) ~ '(^|,)0*(1-0*0|2-0*[01]|3-0*[0-2]|4-0*[0-3]|5-0*[0-4]|6-0*[0-5]|7-0*[0-6]|[0-7]-0*7)(/|,|$)' ORDER BY id LIMIT 250`;
      if (!rows.length) return;
      for (const row of rows) {
        const cron = storedAlarmCron(row.cron);
        if (cron !== row.cron) await tx`UPDATE ai.wakeups SET cron=${cron} WHERE id=${row.id}::uuid AND cron=${row.cron}`;
      }
      cursor = rows.at(-1)!.id;
    }
  });
}
