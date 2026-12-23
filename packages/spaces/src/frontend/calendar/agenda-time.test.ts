import { expect, test } from "bun:test";
import { agendaTime } from "./agenda-time";
import { calendarViewMessages } from "./messages";

test("overnight agenda rows report only the occupied hours, including across a clock change", () => {
  const part = (day: string, end = "2026-10-26T01:00:00Z") =>
    agendaTime("2026-10-24T20:00:00Z", end, day, calendarViewMessages.resolve(["en"]).t, { timeZone: "Europe/Berlin" });
  expect(part("2026-10-24").time).toBe("from 22:00");
  expect(part("2026-10-25").time).toBe("all day");
  expect(part("2026-10-26").time).toBe("until 02:00");
  expect(part("2026-10-24", "2026-10-24T22:00:00Z").time).toBe("from 22:00");
});
