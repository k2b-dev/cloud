import type { AuthContext } from "@k2b/cloud/server";
import { accounts } from "@k2b/cloud/services";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";

/** Host the real checked version after the framework has resolved the visitor's session authority. */
export async function hostedTemplatePage(codeId: string, visitorId: string, options: RequestInit & { path?: string } = {}) {
  registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
  const { createCodeHostingRoutes } = await import("../src/code/hosting");
  const visitor = await accounts.users.get({ id: visitorId });
  if (!visitor) throw new Error("Missing template visitor");
  const router = new Hono<AuthContext>();
  router.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user: visitor });
    c.set("accessSubject", { type: "user", userId: visitor.id });
    c.set("credentialKind", "session");
    c.set("sessionToken", "native-template-session:" + visitorId);
    return next();
  });
  router.route("/", createCodeHostingRoutes());
  // This is the frame's raw fetch: it still crosses admission, the native runner and the real G1 read check.
  const { path = "/", ...request } = options;
  const headers = new Headers(request.headers);
  headers.set("X-Code-Page", "raw");
  return router.request(`https://cloud.example/code/${codeId}${path}`, { ...request, headers });
}
