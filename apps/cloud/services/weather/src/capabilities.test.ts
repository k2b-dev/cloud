import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  type CapabilityActionDefinition,
  CapabilityActionReviewSchema,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityResultSchema,
  type User,
} from "@k2b/cloud/contracts";
import { audit, weatherService } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { decodeWeatherCapabilityCursor, weatherCapabilities } from "./capabilities";
import { CurrentWeatherSchema } from "./contracts";

const userId = "11111111-1111-4111-8111-111111111111";
const locationId = "Wthr01";
const legacyLocationUuid = "22222222-2222-4222-8222-222222222222";

test("remembers only bounded saved-location creation", () => {
  const rememberable = (Object.entries(weatherCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
    .filter(([, action]) => action.approval === "rememberable")
    .map(([localId]) => localId);
  expect(rememberable).toEqual(["location.create"]);
});

const user = {
  id: userId,
  uid: "weather-user",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Weather",
  sn: "User",
  displayName: "Weather User",
  mail: "weather@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

/** A context as Cloud builds it: the sign-in is the same one in every field. */
const signedIn = (sign: Pick<NonNullable<CapabilityExecutionContext["authority"]>, "actor" | "accessSubject" | "credentialKind">) => ({
  actor: sign.actor,
  accessSubject: sign.accessSubject,
  authority: { ...sign, scopes: ["read", "write"] },
});

const userContext = {
  ...signedIn({ actor: { kind: "user", user }, accessSubject: { type: "user", userId }, credentialKind: "session" }),
  user,
  locale: "en",
  requestId: "req-test",
  target: { type: "weather.location", id: locationId },
  origin: "app",
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext;

const serviceAccountContext = {
  ...signedIn({
    actor: {
      kind: "service_account",
      serviceAccount: {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Weather resource account",
        owner: { kind: "resource", ref: { type: "weather.location", id: legacyLocationUuid } },
        access: "own",
        managedBy: null,
        status: "active",
        appId: "weather",
        resourceType: "location",
        resourceId: legacyLocationUuid,
        createdBy: null,
        createdAt: "2026-08-01T00:00:00.000Z",
      },
      delegatedUser: null,
      scopes: ["read"],
    },
    accessSubject: {
      type: "service_account",
      serviceAccountId: "33333333-3333-4333-8333-333333333333",
    },
    credentialKind: "api_key",
  }),
  user: null,
  locale: "en",
  requestId: "req-test",
  origin: "app",
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext;

const germanUserContext = { ...userContext, locale: "de-CH" } satisfies CapabilityExecutionContext;

const location = {
  id: locationId,
  name: "Ulm",
  state: "Baden-Württemberg",
  lat: 48.4,
  lon: 9.99,
};

const currentWeather = {
  temperature: 22,
  icon: "clear-day" as const,
  cloudCover: 10,
  windSpeed: 8,
  windGust: null,
  windDirection: 180,
  humidity: 55,
  precipitation: 0,
  pressure: 1015,
  visibility: 20_000,
  dewPoint: 12,
  sunshine: 60,
  stationName: "Ulm",
  timestamp: "2026-08-01T12:00:00.000Z",
};

afterEach(() => mock.restore());

describe("weather capabilities", () => {
  test("declares the complete local v1 surface", () => {
    expect(Object.keys(weatherCapabilities.types)).toEqual(["location"]);
    expect(Object.keys(weatherCapabilities.queries).sort()).toEqual([
      "current",
      "forecast.current",
      "forecast.get",
      "location.list",
      "location.read",
      "location.search",
    ]);
    expect(Object.keys(weatherCapabilities.actions).sort()).toEqual(["location.create", "location.delete"]);
    const createAction = weatherCapabilities.actions["location.create"];
    expect(createAction).toMatchObject({
      destructive: false,
      openWorld: false,
      idempotency: "required",
    });
    expect("target" in createAction).toBeFalse();
    expect(weatherCapabilities.actions["location.delete"]).toMatchObject({
      destructive: true,
      openWorld: false,
      idempotency: "required",
    });
    expect(weatherCapabilities.actions["location.create"].review).toBeFunction();
    expect(weatherCapabilities.actions["location.delete"].review).toBeFunction();
    expect(weatherCapabilities.queries["location.list"].description).toContain("Normal entry for browsing all saved locations");
    expect(weatherCapabilities.queries["location.search"].description).toContain("when its ID is unknown");
    expect(weatherCapabilities.queries["forecast.current"].description).toContain("Use forecast.get");
  });

  test("keeps inputs closed and bounded", () => {
    expect(weatherCapabilities.queries["location.list"].input.safeParse({ limit: 101 }).success).toBeFalse();
    expect(
      weatherCapabilities.queries["forecast.get"].input.safeParse({
        source: { kind: "coordinates", lat: 48.4, lon: 9.99, unexpected: true },
      }).success,
    ).toBeFalse();
    expect(
      weatherCapabilities.queries["forecast.get"].input.safeParse({
        source: { kind: "saved", locationId },
      }).success,
    ).toBeTrue();
    expect(weatherCapabilities.queries["location.read"].input.safeParse({ id: legacyLocationUuid }).success).toBeFalse();
    expect(weatherCapabilities.actions["location.delete"].input.safeParse({ locationId: legacyLocationUuid }).success).toBeFalse();
    expect(
      weatherCapabilities.actions["location.create"].input.safeParse({
        name: location.name,
        lat: location.lat,
        lon: location.lon,
        unexpected: true,
      }).success,
    ).toBeFalse();
  });

  test("reviews location deletion without removing it", async () => {
    spyOn(weatherService.location.saved, "get").mockResolvedValue(location);
    const remove = spyOn(weatherService.location.saved, "remove");
    const review = weatherCapabilities.actions["location.delete"].review;
    if (!review) throw new Error("Location delete review missing");

    const result = await review({ locationId }, userContext);

    expect(result).toMatchObject({ ok: true, data: { message: "Permanently delete saved weather location Ulm." } });
    expect(remove).not.toHaveBeenCalled();
  });

  test("returns a valid app-owned scope from every rememberable action review", async () => {
    const review = await weatherCapabilities.actions["location.create"].review!(
      { name: location.name, state: location.state ?? undefined, lat: location.lat, lon: location.lon },
      userContext,
    );
    const results = [review];

    expect(results).toHaveLength(
      (Object.values(weatherCapabilities.actions) as CapabilityActionDefinition[]).filter((action) => action.approval === "rememberable")
        .length,
    );
    expect(review).toMatchObject({ ok: true, data: { approvalScope: "locations" } });
    for (const result of results) {
      expect(result.ok).toBeTrue();
      if (result.ok) expect(CapabilityActionReviewSchema.safeParse(result.data).success).toBeTrue();
    }
  });

  test("accepts only opaque v1 page cursors", () => {
    const cursor = Buffer.from(JSON.stringify({ v: 1, page: 3, limit: 20 }), "utf8").toString("base64url");
    const excessive = Buffer.from(JSON.stringify({ v: 1, page: 502, limit: 20 }), "utf8").toString("base64url");
    expect(decodeWeatherCapabilityCursor(cursor, 20)).toEqual({ ok: true, data: 3 });
    expect(decodeWeatherCapabilityCursor(cursor, 10).ok).toBeFalse();
    expect(decodeWeatherCapabilityCursor(excessive, 20).ok).toBeFalse();
    expect(decodeWeatherCapabilityCursor("not-a-cursor", 20).ok).toBeFalse();
  });

  test("lists only the access-subject user's page", async () => {
    const list = spyOn(weatherService.location.saved, "list").mockResolvedValue({
      items: [location],
      page: 2,
      perPage: 1,
      total: 3,
      hasNext: true,
    });
    const cursor = Buffer.from(JSON.stringify({ v: 1, page: 2, limit: 1 }), "utf8").toString("base64url");

    const result = await weatherCapabilities.queries["location.list"].run({ limit: 1, cursor }, userContext);

    expect(list).toHaveBeenCalledWith({ userId, pagination: { page: 2, perPage: 1 } });
    expect(result).toMatchObject({
      ok: true,
      data: {
        data: [
          {
            ...location,
            ref: { type: "weather.location", id: locationId },
            links: [{ rel: "open", href: `/app/weather/${locationId}` }],
          },
        ],
        refs: [{ type: "weather.location", id: locationId }],
        page: { hasMore: true },
      },
    });
  });

  test("fails unsupported actors closed before reading saved locations", async () => {
    const get = spyOn(weatherService.location.saved, "get");

    const result = await weatherCapabilities.queries["location.read"].run({ id: locationId }, serviceAccountContext);

    expect(get).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "ONLY_FOR_PEOPLE",
        status: 400,
        message: "Saved places belong to a person. Sign in as a person, or use an API key with all rights of a person.",
      },
    });
    const german = await weatherCapabilities.queries["location.list"].run({ limit: 5 }, { ...serviceAccountContext, locale: "de" });
    expect(german).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Gespeicherte Orte gehören einer Person.") },
    });
  });

  test("does not distinguish a missing location from another user's location", async () => {
    const get = spyOn(weatherService.location.saved, "get").mockResolvedValue(null);

    const result = await weatherCapabilities.queries["location.read"].run({ id: locationId }, userContext);

    expect(get).toHaveBeenCalledWith({ id: locationId, userId });
    expect(result).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "Location not found", status: 404 },
    });
  });

  test("reads a saved location with a human-readable summary", async () => {
    const get = spyOn(weatherService.location.saved, "get").mockResolvedValue(location);

    const result = await weatherCapabilities.queries["location.read"].run({ id: locationId }, userContext);

    expect(get).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, data: { summary: "Read saved weather location “Ulm”." } });
  });

  test("localizes capability outcomes from the caller locale without changing stable codes", async () => {
    const get = spyOn(weatherService.location.saved, "get").mockResolvedValue(location);
    const current = spyOn(weatherService.forecast.current, "get").mockResolvedValue(currentWeather);

    const read = await weatherCapabilities.queries["location.read"].run({ id: locationId }, germanUserContext);
    const forecast = await weatherCapabilities.queries["forecast.current"].run(
      { source: { kind: "saved", locationId } },
      germanUserContext,
    );
    const review = await weatherCapabilities.actions["location.delete"].review!({}, germanUserContext);

    expect(get).toHaveBeenCalled();
    expect(current).toHaveBeenCalled();
    expect(read).toMatchObject({ ok: true, data: { summary: "Gespeicherten Wetterort „Ulm“ gelesen." } });
    expect(forecast).toMatchObject({ ok: true, data: { summary: "Aktuelles Wetter für „Ulm“ gelesen: 22 °C." } });
    expect(review).toMatchObject({
      ok: true,
      data: {
        message: "Den gespeicherten Wetterort Ulm endgültig löschen.",
        details: [{ label: "Ort", value: "Ulm" }],
      },
    });

    get.mockResolvedValue(null);
    const missing = await weatherCapabilities.queries["location.read"].run({ id: locationId }, germanUserContext);
    expect(missing).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Ort nicht gefunden", status: 404 } });
  });

  test("resolves an owned saved location through the existing forecast service", async () => {
    const getLocation = spyOn(weatherService.location.saved, "get").mockResolvedValue(location);
    const getCurrent = spyOn(weatherService.forecast.current, "get").mockResolvedValue(currentWeather);

    const result = await weatherCapabilities.queries["forecast.current"].run({ source: { kind: "saved", locationId } }, userContext);

    expect(getLocation).toHaveBeenCalledWith({ id: locationId, userId });
    expect(getLocation).toHaveBeenCalledTimes(1);
    expect(getCurrent).toHaveBeenCalledWith({ lat: String(location.lat), lon: String(location.lon) });
    expect(getCurrent).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      data: {
        summary: "Read current weather for “Ulm”: 22 °C.",
        refs: [{ type: "weather.location", id: locationId }],
        links: [{ rel: "open", href: `/app/weather/${locationId}` }],
      },
    });
  });

  test("allows service accounts to use coordinate forecasts without reading saved locations", async () => {
    const getLocation = spyOn(weatherService.location.saved, "get");
    const getCurrent = spyOn(weatherService.forecast.current, "get").mockResolvedValue(currentWeather);

    const result = await weatherCapabilities.queries["forecast.current"].run(
      { source: { kind: "coordinates", lat: location.lat, lon: location.lon } },
      serviceAccountContext,
    );

    expect(getLocation).not.toHaveBeenCalled();
    expect(getCurrent).toHaveBeenCalledWith({ lat: String(location.lat), lon: String(location.lon) });
    expect(result).toMatchObject({ ok: true, data: { data: currentWeather } });
  });

  test("bounds external forecast output and falls back for unknown icons", async () => {
    spyOn(weatherService.forecast.current, "get").mockResolvedValue({
      ...currentWeather,
      icon: "future-weather-icon",
      stationName: `  ${"x".repeat(200)}  `,
    } as never);

    const result = await weatherCapabilities.queries["forecast.current"].run(
      { source: { kind: "coordinates", lat: location.lat, lon: location.lon } },
      userContext,
    );

    expect(result).toMatchObject({ ok: true, data: { data: { icon: "cloudy" } } });
    if (result.ok) expect(CurrentWeatherSchema.parse(result.data.data).stationName).toHaveLength(160);
  });

  test("audits location writes and returns schema-valid user outcomes from every action", async () => {
    const create = spyOn(weatherService.location.saved, "create").mockResolvedValue(ok(location));
    spyOn(weatherService.location.saved, "get").mockResolvedValue(location);
    spyOn(weatherService.location.saved, "remove").mockResolvedValue(ok(undefined));
    const recordAllowed = spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
    const recordDenied = spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);

    const created = await weatherCapabilities.actions["location.create"].run(
      { name: location.name, state: location.state ?? undefined, lat: location.lat, lon: location.lon },
      userContext,
    );
    const denied = await weatherCapabilities.actions["location.delete"].run({}, serviceAccountContext);
    const deleted = await weatherCapabilities.actions["location.delete"].run({}, userContext);

    expect(create).toHaveBeenCalledWith({
      userId,
      data: { name: location.name, state: location.state, lat: location.lat, lon: location.lon },
    });
    expect(created).toMatchObject({ ok: true, data: { data: location, summary: "Saved Ulm for weather forecasts." } });
    expect(denied).toMatchObject({ ok: false, error: { code: "ONLY_FOR_PEOPLE" } });
    expect(deleted).toMatchObject({
      ok: true,
      data: { data: { locationId, deleted: true }, summary: "Deleted Ulm from your saved weather locations." },
    });
    const successful = [
      ["location.create", created],
      ["location.delete", deleted],
    ] as const;
    expect(successful).toHaveLength(Object.keys(weatherCapabilities.actions).length);
    for (const [localId, result] of successful) {
      expect(result.ok).toBeTrue();
      if (result.ok) {
        expect(result.data.summary?.length).toBeGreaterThan(0);
        expect(capabilityResultSchema(weatherCapabilities.actions[localId].data).safeParse(result.data).success).toBeTrue();
      }
    }
    expect(recordAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "weather.capability.location.create",
        actor: { userId, uid: user.uid, provider: "local", roles: ["user"], account: { kind: "person", id: userId } },
        requestId: userContext.requestId,
        metadata: { capability: "weather.location.create", origin: userContext.origin },
      }),
    );
    expect(recordDenied).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "weather.capability.location.delete",
        actor: expect.objectContaining({ account: { kind: "service_account", id: "33333333-3333-4333-8333-333333333333" } }),
        requestId: serviceAccountContext.requestId,
      }),
    );
  });

  test("compiles the declared capability manifest", () => {
    expect(() => compileCapabilityManifest("weather", weatherCapabilities)).not.toThrow();
  });
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  spyOn(weatherService.location.saved, "get").mockResolvedValue(location);
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    location: {
      reader: "location.read",
      read: async () => weatherCapabilities.queries["location.read"].run({ id: locationId }, userContext),
    },
  };
  expect(Object.keys(cases).sort()).toEqual(Object.keys(weatherCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(weatherCapabilities.types)) {
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    assertResourceOpenLink(result.data);
  }
});

test("location deletion uses only its declared target and rejects a second location selector", async () => {
  const action = weatherCapabilities.actions["location.delete"];
  const manifest = compileCapabilityManifest("weather", weatherCapabilities);
  expect(manifest.actions.find((item) => item.localId === "location.delete")?.target).toBe("location");
  expect(action.input.safeParse({ locationId: "Other1" }).success).toBe(false);
  const get = spyOn(weatherService.location.saved, "get").mockResolvedValue(null);
  const remove = spyOn(weatherService.location.saved, "remove");
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const target = { ...userContext, target: { type: "weather.location", id: "Other1" } };
  expect(await action.review!({}, target)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  expect(await action.run({}, target)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  expect(get).toHaveBeenCalledWith({ id: "Other1", userId });
  expect(remove).not.toHaveBeenCalled();
});
