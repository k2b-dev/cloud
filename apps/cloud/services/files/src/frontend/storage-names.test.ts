import { expect, test } from "bun:test";
import { nameStorages } from "./storage-names";

const at = { locale: "de", timeZone: "Europe/Berlin" };
const storage = (id: string, name: string, createdAt = "2027-01-04T08:00:00.000Z") => ({ id, name, createdAt });
const labels = (...storages: ReturnType<typeof storage>[]) => nameStorages(storages, at).map(({ label }) => label);

test("storages stand in the order people read names in, and one of its kind keeps its plain name", () => {
  expect(labels(storage("1", "Raum 10"), storage("2", "Ärzte"), storage("3", "Raum 2"), storage("4", "Bau"))).toEqual([
    "Ärzte",
    "Bau",
    "Raum 2",
    "Raum 10",
  ]);
});

test("storages with the same name differ by the day, then the time, then the end of the ID", () => {
  expect(labels(storage("1", "Archiv", "2027-01-04T08:00:00.000Z"), storage("2", "archiv", "2026-11-02T08:00:00.000Z"))).toEqual([
    "archiv · 02.11.2026",
    "Archiv · 04.01.2027",
  ]);
  const sameDay = labels(storage("1", "Archiv", "2027-01-04T08:00:00.000Z"), storage("2", "Archiv", "2027-01-04T09:00:00.000Z"));
  expect(sameDay).toEqual(["Archiv · 04.01.2027, 09:00:00", "Archiv · 04.01.2027, 10:00:00"]);
  expect(labels(storage("aaaaaa111111", "Archiv"), storage("aaaaaa222222", "Archiv"))).toEqual(["Archiv · 111111", "Archiv · 222222"]);
});
