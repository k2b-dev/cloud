import { invokeCapability } from "@k2b/cloud/capabilities/server";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { type Context, Hono } from "hono";
import type { ExampleApp } from "./definition";

/** The ordinary routes of the app, as its pages would call them. Everybody who signed in may water. */
export const exampleRoutes = ({ id, water }: Pick<ExampleApp, "id" | "water">) => {
  const requestId = (c: Context) => c.req.header("x-request-id");
  /** Waterings that somebody noted down. A later request reports them. */
  const noted: (() => Promise<unknown>)[] = [];

  const plants = new Hono<AuthContext>()
    .use(auth.requireRole("authenticated"))
    .post("/plants/:plant/water", async (c) => {
      const plant = await water(c.req.param("plant"), requestId(c));
      return c.json({ requestId: requestId(c) ?? null, waterings: plant.waterings });
    })
    // The app keeps the change with the ID of its request, and reports it when it gets to it.
    .post("/plants/:plant/note", (c) => {
      const [plant, noticed] = [c.req.param("plant"), requestId(c)];
      noted.push(() => water(plant, noticed));
      return c.json({ requestId: noticed ?? null });
    })
    // The work belongs to this request, but goes on after its answer.
    .post("/plants/:plant/finish-later", (c) => {
      const [plant, noticed] = [c.req.param("plant"), requestId(c)];
      const go = Promise.withResolvers<void>();
      const finished = go.promise.then(() => water(plant, noticed));
      noted.push(() => {
        go.resolve();
        return finished;
      });
      return c.json({ requestId: noticed ?? null });
    })
    .post("/report", async (c) => {
      for (const report of noted.splice(0)) await report();
      return c.json({ requestId: requestId(c) ?? null });
    })
    // One app calls another: with the sign-in and the ID of its own request.
    .post("/plants/:plant/water-at/:app", async (c) => {
      const answer = await invokeCapability(
        {
          appId: c.req.param("app"),
          kind: "action",
          capabilityId: "plant.water",
          input: { id: c.req.param("plant") },
          idempotencyKey: crypto.randomUUID(),
        },
        { authorization: c.req.header("authorization"), cookie: c.req.header("cookie"), requestId: requestId(c) },
      );
      return answer.ok ? c.json({ requestId: requestId(c) ?? null }) : c.json(answer.error, 502);
    });
  return new Hono().route(`/api/${id}`, plants).all("*", (c) => c.text("Not found", 404));
};
