import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { Hono } from "hono";
import { z } from "zod";
import { api } from "./api";
import BoardScreen from "./BoardScreen.island";
import BoardsScreen from "./BoardsScreen.island";
import { listBoards, readBoard } from "./boards";
import { ssr } from "./config";

const boardsPage = ssr<AuthContext>(async (c) => {
  const boards = await listBoards(c.get("accessSubject"));
  return () => (
    <Layout c={c} fullWidth ui="v2" title="Notice boards">
      <BoardsScreen boards={boards} />
    </Layout>
  );
});
const boardPage = ssr<AuthContext>(async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  const board = id.success ? await readBoard(id.data, c.get("accessSubject")) : null;
  if (!board?.ok) return ssr.error(c, 404);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={board.data.title}>
      <BoardScreen board={board.data} />
    </Layout>
  );
});

export const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/notice-boards", api)
  .get("/app/notice-boards", auth.requireRole("user", ssr.access), ...boardsPage)
  .get("/app/notice-boards/:id", auth.requireRole("user", ssr.access), ...boardPage)
  .get("/app/notice-boards/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
