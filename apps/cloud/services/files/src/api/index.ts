import { MessageResponseSchema } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  jsonResponse,
  rateLimit,
  requiresAdmin,
  requiresAuth,
  respond,
  respondMessage,
  v,
} from "@k2b/cloud/server";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  AccessEntrySchema,
  ChangeStorageAccessSchema,
  ErrorResponseSchema,
  GrantStorageAccessSchema,
  HandoverSchema,
  NameManagerSchema,
  PageQuerySchema,
  StorageAccessParamSchema,
  StorageListQuerySchema,
  StorageListSchema,
  StorageNameSchema,
  StorageOverviewListSchema,
  StorageParamSchema,
  StorageSchema,
} from "../contracts";
import { admitCaller, callerOf } from "../permissions";
import { storagesService } from "../service";

const refused = (description: string) => jsonResponse(ErrorResponseSchema, description);
const invalid = { 400: refused("Invalid request") };
const signedIn = { 401: refused("Not signed in"), 403: refused("The account or its credential may not do this") };
const oneStorage = { ...signedIn, 404: refused("No such storage, or none the caller may know about") };
const changed = { ...oneStorage, 409: refused("The storage cannot be changed this way now") };

const app = new Hono<AuthContext>()
  .use(rateLimit())
  .use(auth.requireRole("authenticated"))
  .use(admitCaller)

  .get(
    "/storages",
    describeRoute({
      tags: ["Storages"],
      summary: "List storages",
      description:
        "The storages the caller can read, each once and with the caller's own permission: My files first, then the oldest storage first. My files is created when it does not exist yet. With state=deleted, the deleted storages the caller manages.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageListSchema, "One page of storages"), ...invalid, ...signedIn },
    }),
    v("query", StorageListQuerySchema),
    async (c) => respond(c, storagesService.list(callerOf(c), c.req.valid("query"))),
  )
  .post(
    "/storages",
    describeRoute({
      tags: ["Storages"],
      summary: "Create a storage",
      description: "The caller manages the new storage.",
      ...requiresAuth,
      responses: { 201: jsonResponse(StorageSchema, "The new storage"), ...invalid, ...signedIn },
    }),
    v("json", StorageNameSchema),
    async (c) => respond(c, storagesService.create(callerOf(c), c.req.valid("json")), 201),
  )
  .get(
    "/storages/personal",
    describeRoute({
      tags: ["Storages"],
      summary: "Get My files",
      description:
        "The personal storage of the person behind the request, created when it does not exist yet. A service account with permissions of its own has none.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageSchema, "The personal storage"), ...oneStorage },
    }),
    async (c) => respond(c, storagesService.personal(callerOf(c))),
  )
  .get(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Get a storage",
      description: "A deleted storage is found only by those who manage it.",
      ...requiresAuth,
      responses: { 200: jsonResponse(StorageSchema, "The storage"), ...oneStorage },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.get(callerOf(c), c.req.valid("param").id)),
  )
  .patch(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Rename a storage",
      description: "Needs Manage.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage renamed"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", StorageNameSchema),
    async (c) => respondMessage(c, storagesService.rename(callerOf(c), c.req.valid("param").id, c.req.valid("json")), "Storage renamed"),
  )
  .delete(
    "/storages/:id",
    describeRoute({
      tags: ["Storages"],
      summary: "Delete a storage",
      description: "Needs Manage. Those who manage it can restore it for 30 days; then it is removed for good.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage deleted"), ...changed },
    }),
    v("param", StorageParamSchema),
    async (c) => respondMessage(c, storagesService.delete(callerOf(c), c.req.valid("param").id), "Storage deleted"),
  )
  .post(
    "/storages/:id/restore",
    describeRoute({
      tags: ["Storages"],
      summary: "Restore a deleted storage",
      description: "Needs Manage. Everyone has the permission back that they had, unless their account or group is gone.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage restored"), ...changed },
    }),
    v("param", StorageParamSchema),
    async (c) => respondMessage(c, storagesService.restore(callerOf(c), c.req.valid("param").id), "Storage restored"),
  )

  .get(
    "/storages/:id/access",
    describeRoute({
      tags: ["Storage access"],
      summary: "List who has access",
      description: "Needs Manage.",
      ...requiresAuth,
      responses: { 200: jsonResponse(z.array(AccessEntrySchema), "The access list"), ...oneStorage },
    }),
    v("param", StorageParamSchema),
    async (c) => respond(c, storagesService.access.list(callerOf(c), c.req.valid("param").id)),
  )
  .post(
    "/storages/:id/access",
    describeRoute({
      tags: ["Storage access"],
      summary: "Give access",
      description: "Needs Manage. Gives a person, a group, or a service account read, write, or admin, which is Manage.",
      ...requiresAuth,
      responses: { 201: jsonResponse(AccessEntrySchema, "The new entry"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", GrantStorageAccessSchema),
    async (c) => respond(c, storagesService.access.grant(callerOf(c), c.req.valid("param").id, c.req.valid("json")), 201),
  )
  .patch(
    "/storages/:id/access/:accessId",
    describeRoute({
      tags: ["Storage access"],
      summary: "Change a permission",
      description: "Needs Manage. The last manager who can act keeps Manage.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Access changed"), ...invalid, ...changed },
    }),
    v("param", StorageAccessParamSchema),
    v("json", ChangeStorageAccessSchema),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respondMessage(c, storagesService.access.change(callerOf(c), id, accessId, c.req.valid("json").permission), "Access changed");
    },
  )
  .delete(
    "/storages/:id/access/:accessId",
    describeRoute({
      tags: ["Storage access"],
      summary: "Remove access",
      description: "Needs Manage. Managers leave a storage by removing their own entry; the last manager who can act cannot.",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Access removed"), ...changed },
    }),
    v("param", StorageAccessParamSchema),
    async (c) => {
      const { id, accessId } = c.req.valid("param");
      return respondMessage(c, storagesService.access.change(callerOf(c), id, accessId, null), "Access removed");
    },
  )

  .get(
    "/admin/storages",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "List every storage",
      description:
        "For administrators: name and managers of every storage, deleted ones included, whether each manager can act now, and whose My files a personal storage is. It opens none of them.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(StorageOverviewListSchema, "One page of storages"), ...invalid, ...signedIn },
    }),
    v("query", PageQuerySchema),
    async (c) => respond(c, storagesService.administration.list(callerOf(c), c.req.valid("query"))),
  )
  .post(
    "/admin/storages/:id/manager",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "Name a manager",
      description:
        "For administrators, and only while the storage has no manager who can act, such as when the only one is locked or an empty group. Earlier managers keep their entries. Never for My files. Administrators cannot name themselves or a group they belong to. Recorded.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(MessageResponseSchema, "Manager named"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", NameManagerSchema),
    async (c) =>
      respondMessage(
        c,
        storagesService.administration.nameManager(callerOf(c), c.req.valid("param").id, c.req.valid("json").principal),
        "Manager named",
      ),
  )
  .post(
    "/admin/storages/:id/handover",
    auth.requireRole("admin"),
    describeRoute({
      tags: ["Storage administration"],
      summary: "Hand over My files of a deleted account",
      description:
        "For administrators, until the storage is removed 30 days after Cloud noticed the deletion. It becomes a normal storage with the given name, and the given person manages it. Administrators cannot choose themselves. Recorded.",
      ...requiresAdmin,
      responses: { 200: jsonResponse(MessageResponseSchema, "Storage handed over"), ...invalid, ...changed },
    }),
    v("param", StorageParamSchema),
    v("json", HandoverSchema),
    async (c) =>
      respondMessage(
        c,
        storagesService.administration.handOver(callerOf(c), c.req.valid("param").id, c.req.valid("json")),
        "Storage handed over",
      ),
  );

export default app;
export type ApiType = typeof app;
