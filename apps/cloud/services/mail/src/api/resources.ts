import { Hono } from "hono";
import addressRoutes from "./addresses";
import conversationAssignmentRoutes from "./conversation-assignment";
import conversationCompletionRoutes from "./conversation-completion";
import conversationReferenceRoutes from "./conversation-references";
import localTagRoutes from "./local-tags";
import type { MailApiContext } from "./public-resource-boundary";
import remoteContentRoutes from "./remote-content";

export default new Hono<MailApiContext>()
  .route("/", addressRoutes)
  .route("/", localTagRoutes)
  .route("/", conversationAssignmentRoutes)
  .route("/", conversationCompletionRoutes)
  .route("/", conversationReferenceRoutes)
  .route("/", remoteContentRoutes);
