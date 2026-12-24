import { beforeAll, expect, test } from "bun:test";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { createMailRuleBrokerRetirement } from "./retired-rule-broker";

suiteFor("database")("Mail retirement query budget", () => {
  beforeAll(async () => {
    await useMigratedDatabase("mail_retirement");
  });
  test("reads one history page and does not rescan it while scheduler cleanup retries", async () => {
    let attempts = 0;
    const retire = createMailRuleBrokerRetirement({
      retireSchedules: async () => {
        if (++attempts < 3) throw new Error("scheduler unavailable");
      },
      cancel: async () => {},
    });
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          await expect(retire()).rejects.toThrow("scheduler unavailable");
        }),
      ).toHaveLength(1);
      expect(
        await meter.during(async () => {
          await expect(retire()).rejects.toThrow("scheduler unavailable");
        }),
      ).toHaveLength(0);
      expect(
        await meter.during(async () => {
          expect(await retire()).toBeTrue();
        }),
      ).toHaveLength(0);
      expect(
        await meter.during(async () => {
          expect(await retire()).toBeTrue();
        }),
      ).toHaveLength(0);
    } finally {
      await meter.close();
    }
  });
});
