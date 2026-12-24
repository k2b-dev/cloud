import { getLocale, v } from "@k2b/cloud/server";
import { Hono } from "hono";
import { assignConversationsSchema } from "../contracts";
import { conversationAssignments } from "../service";
import { internalMailboxId, type MailApiContext, mailboxParamSchema, requestContext, respondPublic } from "./public-resource-boundary";

// Mounted with the resource routes, before `conversations/:conversationId` would claim `assign` as an id.
export default new Hono<MailApiContext>().post(
  "/mailboxes/:mailboxId/conversations/assign",
  v("param", mailboxParamSchema),
  v("json", assignConversationsSchema),
  async (c) => {
    const input = c.req.valid("json");
    return respondPublic(
      c,
      conversationAssignments.assignConversations({
        context: requestContext(c),
        mailboxId: internalMailboxId(c),
        conversationIds: input.conversationIds,
        assigneeUserIds: input.assigneeUserIds,
        mode: input.mode,
        onlyIfUnassigned: input.onlyIfUnassigned,
        expectedRevision: input.expectedRevision,
        locale: getLocale(c),
      }),
    );
  },
);
