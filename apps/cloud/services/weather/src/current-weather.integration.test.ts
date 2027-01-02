import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { weatherService } from "@k2b/cloud/services";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { timingUser } from "../../../../../scripts/fixtures/widget-timing";
import { weatherCapabilities } from "./capabilities";

// What the weather tile costs and shows: a bounded read of the person's places, and one forecast per place it shows.
const suite = databaseSuite();
const current = {
  temperature: 14,
  icon: "rain",
  cloudCover: 80,
  windSpeed: 18,
  windGust: null,
  windDirection: null,
  humidity: 72,
  precipitation: 1,
  pressure: 1013,
  visibility: null,
  dewPoint: null,
  sunshine: null,
  stationName: "Hamburg",
  timestamp: "2026-12-02T10:00:00+00:00",
} as const;
suite("the weather tile", () => {
  // the forecast provider stands still for this suite alone
  let currentGet: ReturnType<typeof spyOn<typeof weatherService.forecast.current, "get">>;
  let fullGet: ReturnType<typeof spyOn<typeof weatherService.forecast, "get">>;
  let many: User;
  let one: User;

  beforeAll(async () => {
    currentGet = spyOn(weatherService.forecast.current, "get");
    fullGet = spyOn(weatherService.forecast, "get");
    many = await timingUser();
    one = await timingUser();
    for (const [user, count] of [
      [many, 9],
      [one, 1],
    ] as const)
      for (let index = 1; index <= count; index++)
        await sql`INSERT INTO weather_locations (short_id, user_id, name, lat, lon, created_at)
        VALUES (${testShortId()}, ${user.id}::uuid, ${`Place ${index}`}, 53.5, 10, now() - make_interval(hours => ${20 - index}))`;
    currentGet.mockImplementation(async () => current);
    fullGet.mockImplementation(async () => ({
      current,
      hourly: [],
      daily: [{ date: "2026-12-02", tempMin: 9, tempMax: 16, icon: "rain", precipitation: 1, precipitationProbability: 40, sunshine: 60 }],
    }));
  });

  afterEach(() => {
    currentGet.mockClear();
    fullGet.mockClear();
  });

  afterAll(async () => {
    currentGet.mockRestore();
    fullGet.mockRestore();
    await sql`DELETE FROM weather_locations WHERE user_id IN (${many.id}::uuid, ${one.id}::uuid)`;
    await sql`DELETE FROM auth.users WHERE id IN (${many.id}::uuid, ${one.id}::uuid)`;
  });

  const read = async (user: User, size?: DashboardWidgetSize) => {
    const signIn = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } };
    const context: CapabilityExecutionContext = {
      ...signIn,
      authority: { ...signIn, credentialKind: "session", scopes: [] },
      user,
      locale: "de",
      requestId: "current-weather",
      origin: "http",
      signal: new AbortController().signal,
      ...(size ? { widget: { size } } : {}),
    };
    const result = await weatherCapabilities.queries.current.run({}, context);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };

  test("each size asks for as many places as it shows, in the order they were saved", async () => {
    for (const [size, shown] of [
      ["small", 1],
      ["medium", 2],
      ["large", 7],
      [undefined, 7],
    ] as const) {
      const { data, widget } = await read(many, size);
      expect(data.places.map(({ name }) => name)).toEqual(Array.from({ length: shown }, (_, index) => `Place ${index + 1}`));
      expect(data.total).toBe(9);
      expect(widget?.note).toBe(`${shown} von 9`);
      expect(currentGet.mock.calls.length + fullGet.mock.calls.length).toBe(shown);
      currentGet.mockClear();
      fullGet.mockClear();
    }
  });

  test("a single saved place comes with today's range, and one the provider does not answer for stays in the list", async () => {
    expect((await read(one, "large")).data.places).toEqual([
      {
        id: expect.any(String),
        name: "Place 1",
        current: { temperature: 14, icon: "rain", windSpeed: 18, humidity: 72, pressure: 1013 },
        today: { low: 9, high: 16 },
      },
    ]);
    currentGet.mockImplementationOnce(async () => null);
    expect((await read(many, "medium")).data.places.map((place) => place.current)).toEqual([null, expect.any(Object)]);
  });

  test("the read costs the same two statements for one saved place and for many", async () => {
    const meter = await meterSql();
    try {
      await read(many, "large");
      for (const user of [many, one]) expect(await meter.during(() => read(user, "large"))).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  test("a tile whose places cannot be read says so; every other caller gets the failure", async () => {
    const list = spyOn(weatherService.location.saved, "list").mockRejectedValue(new Error("no database"));
    try {
      expect((await read(many, "small")).view?.blocks).toEqual([
        { kind: "Status", items: [{ tone: "error", text: "Gespeicherte Orte nicht geladen" }] },
      ]);
      await expect(read(many)).rejects.toThrow();
    } finally {
      list.mockRestore();
    }
  });
});
