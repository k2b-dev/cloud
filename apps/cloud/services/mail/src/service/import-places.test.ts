import { expect, test } from "bun:test";
import { type ImportPlace, importPlace } from "./import-places";
import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

const now = () => importPlace({ everyMs: 1, waits: async () => false });
const patient = () => importPlace({ everyMs: 60_000, waits: async () => true });
/** Takes every place that is free. */
const takeAll = async (): Promise<ImportPlace[]> => {
  const places: ImportPlace[] = [];
  for (let place = await now(); place; place = await now()) places.push(place);
  return places;
};
const expectAllFree = async (): Promise<void> => {
  const places = await takeAll();
  expect(places).toHaveLength(MAIL_PROVIDER_JOB_CONCURRENCY);
  for (const place of places) place.leave();
};

test("a place that becomes free goes to whoever waited longest", async () => {
  const places = await takeAll();
  expect(places).toHaveLength(MAIL_PROVIDER_JOB_CONCURRENCY);
  const got: string[] = [];
  const wait = async (name: string) => {
    const place = await patient();
    got.push(name);
    return place!;
  };
  const first = wait("first");
  const second = wait("second");
  places[0]!.leave();
  places[0]!.leave();
  expect(await now()).toBeNull();
  const firstPlace = await first;
  expect(got).toEqual(["first"]);
  firstPlace.leave();
  (await second).leave();
  for (const place of places) place.leave();
  await expectAllFree();
});

test("a job that is lost while it waits gives up its turn", async () => {
  const places = await takeAll();
  const lost = importPlace({
    everyMs: 1,
    waits: async () => {
      throw new Error("The job was lost");
    },
  });
  await expect(lost).rejects.toThrow("The job was lost");
  for (const place of places) place.leave();
  await expectAllFree();
});

test("a job that is lost in the moment it gets its place passes the place on", async () => {
  const places = await takeAll();
  const lost = importPlace({
    everyMs: 1,
    waits: async () => {
      places[0]!.leave();
      throw new Error("The job was lost");
    },
  });
  await expect(lost).rejects.toThrow("The job was lost");
  for (const place of places) place.leave();
  await expectAllFree();
});
