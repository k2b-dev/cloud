import { describe, expect, test } from "bun:test";
import app from ".";

describe("Mail resource API composition", () => {
  test("resolves the mailbox once across the mounted API", () => {
    expect(app.routes.filter((route) => route.method === "ALL" && route.path === "/mailboxes/:mailboxId/*")).toHaveLength(1);
  });
});
