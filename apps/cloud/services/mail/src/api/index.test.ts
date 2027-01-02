import { describe, expect, test } from "bun:test";
import api from "./index";

describe("Mail API composition", () => {
  test("exposes the received attachment thumbnail behind the attachment parameter resolver", () => {
    const prefix = "/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId";
    const resolver = api.routes.findIndex((route) => route.method === "ALL" && route.path === `${prefix}/*`);
    const thumbnail = api.routes.findIndex((route) => route.method === "GET" && route.path === `${prefix}/thumbnail`);
    expect(resolver).toBeGreaterThanOrEqual(0);
    expect(thumbnail).toBeGreaterThan(resolver);
  });
  test("exposes mailbox signature logo read, upload and remove routes", () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      expect(api.routes.some((route) => route.method === method && route.path === "/mailboxes/:mailboxId/compose-logo")).toBe(true);
    }
  });
  test("exposes bodyless conversation keep read, mark and release routes", () => {
    const path = "/mailboxes/:mailboxId/conversations/:conversationId/keep";
    for (const method of ["GET", "PUT", "DELETE"])
      expect(api.routes.some((route) => route.method === method && route.path === path)).toBeTrue();
  });
  test("scopes the platform-admin guard to admin routes", () => {
    const adminGuard = api.routes.find((route) => route.method === "ALL" && route.path === "/admin/*");
    const mailboxRoute = api.routes.find((route) => route.method === "GET" && route.path === "/mailboxes");

    expect(adminGuard).toBeDefined();
    expect(mailboxRoute).toBeDefined();
  });

  test("reaches bulk assignment and completion before the conversation id resolver", () => {
    const conversationResolver = api.routes.findIndex(
      (route) => route.method === "ALL" && route.path === "/mailboxes/:mailboxId/conversations/:conversationId",
    );
    for (const segment of ["assign", "completion"]) {
      const route = api.routes.findIndex(
        (route) => route.method === "POST" && route.path === `/mailboxes/:mailboxId/conversations/${segment}`,
      );
      expect(route).toBeGreaterThanOrEqual(0);
      expect(conversationResolver).toBeGreaterThan(route);
    }
  });

  test("reaches every static path segment before an earlier route can claim it as an ID", () => {
    // Hono runs matching routes in registration order. A resolver middleware runs for every later route
    // its pattern matches, and an earlier handler of the same method answers first; either would read a
    // static segment in its ID position (`/mailboxes/deleted`) as an ID and answer 404.
    // The sender identity resolver passes `default` through to `default/setup` on its own.
    const passedThrough = new Set(["/mailboxes/:mailboxId/sender-identities/:senderIdentityId/* default"]);
    const segments = (path: string) => path.split("/").filter(Boolean);
    const claimedSegment = (earlierPath: string, routePath: string): string | null => {
      const pattern = segments(earlierPath);
      const route = segments(routePath);
      const open = pattern.at(-1) === "*";
      const fixed = open ? pattern.slice(0, -1) : pattern;
      if (open ? route.length < fixed.length : route.length !== fixed.length) return null;
      let claimed: string | null = null;
      for (const [index, part] of fixed.entries()) {
        const segment = route[index] ?? "";
        if (!part.startsWith(":")) {
          if (part !== segment) return null;
        } else if (!segment.startsWith(":")) claimed ??= segment;
      }
      return claimed;
    };
    const shadowed = api.routes.flatMap((route, index) =>
      route.method === "ALL"
        ? []
        : api.routes.slice(0, index).flatMap((earlier) => {
            if ((earlier.method !== "ALL" && earlier.method !== route.method) || !earlier.path.includes("/:")) return [];
            const segment = claimedSegment(earlier.path, route.path);
            return segment === null || passedThrough.has(`${earlier.path} ${segment}`)
              ? []
              : [`${route.method} ${route.path} <- ${earlier.method} ${earlier.path}`];
          }),
    );
    expect([...new Set(shadowed)]).toEqual([]);
  });

  test("no handler of a route without a mailbox in the address calls an internal* helper itself", () => {
    // `internalInput`, `internalMailboxId` and the other `internal*` helpers ask for the mailbox of the request and
    // throw without one, so a route without `:mailboxId` that calls one answers every request with 500.
    // Limit: this reads each handler's own source. A call through a function with another name is not seen.
    const usesMailbox = (route: (typeof api.routes)[number]) => /\binternal[A-Z]\w*\(/.test(route.handler.toString());
    const [scoped, unscoped] = [true, false].map((named) => api.routes.filter((route) => route.path.includes(":mailboxId") === named));
    // The handler sources still name the helpers, so the empty list below means something.
    expect(scoped!.filter(usesMailbox).length).toBeGreaterThan(100);
    expect(unscoped!.filter(usesMailbox).map((route) => `${route.method} ${route.path}`)).toEqual([]);
  });

  test("exposes explicit platform-admin mailbox recovery routes", () => {
    expect(api.routes.some((route) => route.method === "GET" && route.path === "/admin/mailboxes/:mailboxId/operations")).toBe(true);
    expect(api.routes.some((route) => route.method === "GET" && route.path === "/admin/mailboxes/:mailboxId/access")).toBe(true);
    expect(api.routes.some((route) => route.method === "POST" && route.path === "/admin/mailboxes/:mailboxId/access")).toBe(true);
    expect(api.routes.some((route) => route.method === "PATCH" && route.path === "/admin/mailboxes/:mailboxId/access/:accessId")).toBe(
      true,
    );
    expect(api.routes.some((route) => route.method === "DELETE" && route.path === "/admin/mailboxes/:mailboxId/access/:accessId")).toBe(
      true,
    );
  });

  test("exposes mailbox-scoped subscription routes", () => {
    expect(api.routes.some((route) => route.method === "GET" && route.path === "/mailboxes/:mailboxId/subscriptions")).toBe(true);
    expect(api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/subscriptions/unsubscribe")).toBe(
      true,
    );
    expect(api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/subscriptions/disposition")).toBe(
      true,
    );
  });

  test("exposes mailbox-scoped sender disposition", () => {
    expect(api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/senders/disposition")).toBe(true);
  });

  test("retires rule admission, automatic replies and Undo while preserving reads and export", () => {
    expect(api.routes.filter((route) => /incoming-automations|automatic-replies|\/workflows(?:\/|$)/.test(route.path))).toEqual([]);
    expect(api.routes.filter((route) => /automation-log/.test(route.path) && route.method !== "GET" && route.method !== "ALL")).toEqual([]);
    for (const path of [
      "/mailboxes/:mailboxId/automation-log",
      "/mailboxes/:mailboxId/retired-runs",
      "/mailboxes/:mailboxId/automation-export",
    ]) {
      expect(
        api.routes.some((route) => route.method === "GET" && route.path === path),
        path,
      ).toBe(true);
    }
  });

  test("exposes the editable conversation summary boundary", () => {
    const path = "/mailboxes/:mailboxId/conversations/:conversationId/summary";
    expect(api.routes.some((route) => route.method === "GET" && route.path === path)).toBe(true);
    expect(api.routes.some((route) => route.method === "PUT" && route.path === path)).toBe(true);
  });

  test("exposes an explicit mailbox-scoped provider limit refresh", () => {
    expect(
      api.routes.some(
        (route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/connections/:connectionId/limits/refresh",
      ),
    ).toBe(true);
  });

  test("exposes a delivery-scoped recovery draft route", () => {
    expect(
      api.routes.some(
        (route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/scheduled-sends/:scheduledSendId/recovery-draft",
      ),
    ).toBe(true);
  });

  test("exposes the bounded composer calendar facade", () => {
    expect(api.routes.some((route) => route.method === "GET" && route.path === "/mailboxes/:mailboxId/calendar-events")).toBe(true);
    expect(api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/calendar-events")).toBe(true);
    expect(
      api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/drafts/:draftId/calendar-invitation"),
    ).toBe(true);
  });

  test("exposes a read-only request for an opened message's body", () => {
    expect(
      api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/messages/:messageId/body-request"),
    ).toBe(true);
  });

  test("exposes user reporting and platform-admin Mail security operations", () => {
    expect(
      api.routes.some((route) => route.method === "POST" && route.path === "/mailboxes/:mailboxId/messages/:messageId/security-report"),
    ).toBe(true);
    for (const [method, path] of [
      ["GET", "/admin/security/reports"],
      ["PATCH", "/admin/security/reports/:reportId"],
      ["GET", "/admin/security/policies"],
      ["POST", "/admin/security/policies"],
      ["PATCH", "/admin/security/policies/:policyId"],
      ["DELETE", "/admin/security/policies/:policyId"],
      ["GET", "/admin/security/protected-identities"],
      ["POST", "/admin/security/protected-identities"],
      ["DELETE", "/admin/security/protected-identities/:identityId"],
      ["GET", "/admin/security/settings"],
      ["PATCH", "/admin/security/settings"],
    ] as const) {
      expect(api.routes.some((route) => route.method === method && route.path === path)).toBe(true);
    }
  });
});
