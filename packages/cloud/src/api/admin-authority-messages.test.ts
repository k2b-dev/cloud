import { expect, test } from "bun:test";
import { Hono } from "hono";
import { adminAuthorityErrorMessage } from "../shared/admin-authority-messages";
import { localizeAdminAuthorityErrors } from "./admin-authority-messages";

const codes = [
  "LAST_ADMIN",
  "ADMIN_REMOVE_FIRST",
  "ADMIN_SCOPE_UNCERTAIN",
  "ADMIN_PREVIEW_CHANGED",
  "ADMIN_SOURCE_MANAGED",
  "ADMIN_UPGRADE_PENDING",
];
test.each(codes)("Core translates %s without changing its code, status or affected accounts", async (code) => {
  const affectedAccounts = [{ id: "person", uid: "alex", displayName: "Alex" }];
  const app = new Hono()
    .use(localizeAdminAuthorityErrors)
    .get("/", (c) => c.json({ code, message: "Raw service text", affectedAccounts }, 409));
  const [en, de] = await Promise.all(
    ["en", "de-CH"].map(async (locale) => {
      const response = await app.request("/", { headers: { "x-cloud-locale": locale } });
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body.code).toBe(code);
      expect(body.affectedAccounts).toEqual(affectedAccounts);
      expect(body.message).toContain(adminAuthorityErrorMessage(code, locale));
      expect(body.message).toContain("Alex (alex)");
      return body.message;
    }),
  );
  expect(en).not.toBe(de);
  expect(adminAuthorityErrorMessage("UNRELATED", "de")).toBeUndefined();
});
