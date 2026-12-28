import { describe, expect, test } from "bun:test";
import { mailAccessDecision } from "@k2b/cloud/services/notifications/mail-access";
import { app } from "./config";

describe("Accounts notification definitions", () => {
  test("binds every notification to the Accounts app", () => {
    expect(Object.keys(app.notifications)).toEqual([
      "loginLink",
      "freeIpaWelcome",
      "localWelcome",
      "accountRequestDenied",
      "administrativeMessage",
      "deviceRevoked",
    ]);
    expect(app.notifications.loginLink.id).toBe("accounts.loginLink");
    expect(app.notifications.administrativeMessage.id).toBe("accounts.administrativeMessage");
  });

  test("every kind says whether its mail carries access to an account", () => {
    const decisions = Object.values(app.notifications).map((kind) => [kind.key, mailAccessDecision(kind)]);
    expect(Object.fromEntries(decisions)).toEqual({
      loginLink: true,
      freeIpaWelcome: true,
      localWelcome: false,
      accountRequestDenied: false,
      administrativeMessage: false,
      deviceRevoked: false,
    });
  });

  test("keeps account-access messages on required email", () => {
    expect(app.notifications.loginLink.recipient).toBe("email");
    expect(app.notifications.loginLink.delivery?.required).toEqual(["email"]);
    expect(app.notifications.freeIpaWelcome.delivery?.required).toEqual(["email"]);
    expect(app.notifications.localWelcome.delivery?.required).toEqual(["email"]);
    expect(app.notifications.accountRequestDenied.delivery?.required).toEqual(["email"]);
  });

  test("allows users to reroute normal administrative messages", () => {
    expect(app.notifications.administrativeMessage.delivery).toEqual({ recommended: ["email"], required: [] });
  });

  test("delivers device revocation notices over any available channel", () => {
    expect(app.notifications.deviceRevoked.recipient).toBe("user");
    // Recommended, not required: an account without email falls back to browser notifications.
    expect(app.notifications.deviceRevoked.delivery).toEqual({ recommended: ["email", "browser"], required: [] });
  });
});
