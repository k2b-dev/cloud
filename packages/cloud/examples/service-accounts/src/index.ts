import { capabilities, setupBoards } from "./boards";
import { app } from "./config";
import { router } from "./routes";

export default await app.start({ fetch: router.fetch, capabilities, lifecycle: { setup: setupBoards } });
