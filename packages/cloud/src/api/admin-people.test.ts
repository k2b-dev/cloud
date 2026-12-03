import { expect, mock, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import type { AuthContext } from "../server";
import { buildProjectedUser } from "../services/session/user";
import { createAdminPeopleRoutes } from "./admin-people";

// The deeds on Core accounts pass the administrator, the account and Core's own mails to the one service.
const actorId = "33333333-3333-4333-8333-333333333333";
const person = "22222222-2222-4222-8222-222222222222";
const group = "44444444-4444-4444-8444-444444444444";

const pass: MiddlewareHandler<AuthContext> = async (c, next) => {
  const user = buildProjectedUser({ id: actorId, provider: "local", profile: "user", effective_admin: true });
  c.set("actor", { kind: "user", user });
  c.set("user", user);
  return next();
};

const routes = () => {
  const user = {
    create: mock(async () => ok({ id: person, uid: "nopet", accountExpires: null, notificationSent: true })),
    update: mock(async () => ok(undefined)),
    setProfile: mock(async () => ok(undefined)),
    setExpiry: mock(async () => ok(undefined)),
    sendLoginLink: mock(async () => ok(undefined)),
    createLoginToken: mock(async () => ok({ token: "t", magicLink: "https://cloud.example/auth/t", expiresInSeconds: 900 })),
    remove: mock(async () => ok(undefined)),
  };
  const mails = { sendLoginLink: mock(), sendFreeIpaWelcome: mock(), sendLocalWelcome: mock(), sendDeviceRevoked: mock() };
  const app = createAdminPeopleRoutes({ user, people: {} } as never, mails as never, pass);
  const send = (method: string, path: string, body?: object) =>
    app.request(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { user, mails, send };
};

test("a new guest comes with its groups, its last day and the welcome mail of Core", async () => {
  const { user, mails, send } = routes();
  const response = await send("POST", "/", {
    kind: "guest",
    givenname: "Olaf",
    sn: "Lindqvist",
    email: "olaf@lindqvist.example",
    groupIds: [group],
    lastDay: "2027-03-02",
  });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: person, uid: "nopet", invited: true });
  expect(user.create).toHaveBeenCalledWith(
    expect.objectContaining({
      notificationSender: mails,
      data: expect.objectContaining({
        provider: "local",
        profile: "guest",
        groupIds: [group],
        accountExpires: "2027-03-02",
        autoSendNotification: true,
      }),
    }),
  );
  // a day that is no day is refused before anything happens
  expect((await send("POST", "/", { kind: "guest", givenname: "O", sn: "L", lastDay: "02.03.2027" })).status).toBe(400);
});

test("an edit changes names and address, and the kind after them", async () => {
  const { user, send } = routes();
  expect((await send("PATCH", `/${person}`, { givenname: "Nora", sn: "Petersen", email: null, kind: "guest" })).status).toBe(200);
  expect(user.update).toHaveBeenCalledWith(
    expect.objectContaining({ id: person, data: { givenname: "Nora", sn: "Petersen", mail: null } }),
  );
  expect(user.setProfile).toHaveBeenCalledWith(expect.objectContaining({ id: person, profile: "guest" }));
});

test("the last day, a sign-in link, a token and the deletion reach the service with the account", async () => {
  const { user, mails, send } = routes();
  expect((await send("PUT", `/${person}/last-day`, { lastDay: null })).status).toBe(200);
  expect(user.setExpiry).toHaveBeenCalledWith(expect.objectContaining({ id: person, expiryDate: null }));
  expect((await send("POST", `/${person}/login-link`)).status).toBe(200);
  expect(user.sendLoginLink).toHaveBeenCalledWith(expect.objectContaining({ id: person, notificationSender: mails }));
  const token = await send("POST", `/${person}/login-token`);
  expect(token.headers.get("cache-control")).toContain("no-store");
  expect(await token.json()).toMatchObject({ magicLink: "https://cloud.example/auth/t" });
  expect((await send("DELETE", `/${person}`)).status).toBe(200);
  expect(user.remove).toHaveBeenCalledWith(expect.objectContaining({ id: person }));
});
