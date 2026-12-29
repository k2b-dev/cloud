import { type AuthContext, auth, expectUserBackedActor, middleware, respond, v } from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";
import { changeNotice, createBoard, deleteBoard, readBoard } from "./boards";

const BoardParams = z.object({ id: z.uuid() });

/** People and programs use the same routes. A service account signs in with `Authorization: Bearer <API key>`. */
export const api = new Hono<AuthContext>()
  .use("*", middleware.ratelimit())
  .post("/boards", auth.requireRole("user"), v("json", z.object({ title: z.string().trim().min(1).max(120) })), async (c) =>
    respond(c, createBoard(c.req.valid("json").title, expectUserBackedActor(c).id), 201),
  )
  .get("/boards/:id", auth.requireRole("authenticated"), v("param", BoardParams), async (c) =>
    respond(c, readBoard(c.req.valid("param").id, c.get("accessSubject"))),
  )
  .put(
    "/boards/:id/notice",
    auth.requireRole("authenticated"),
    v("param", BoardParams),
    v("json", z.object({ notice: z.string().trim().min(1).max(2000) })),
    async (c) => {
      const actor = c.get("actor");
      const writtenBy = actor.kind === "user" ? actor.user.displayName : actor.serviceAccount.name;
      return respond(c, changeNotice(c.req.valid("param").id, c.get("accessSubject"), c.req.valid("json").notice, writtenBy));
    },
  )
  .delete("/boards/:id", auth.requireRole("authenticated"), v("param", BoardParams), async (c) =>
    respond(c, deleteBoard(c.req.valid("param").id, c.get("accessSubject"))),
  );
export type Api = typeof api;
