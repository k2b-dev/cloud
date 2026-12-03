import { createHash } from "node:crypto";
import { capabilityPage, DiscussionContainersDataSchema, DiscussionContainersInputSchema } from "@k2b/cloud/contracts";
import { FilegateError } from "@k2b/filegate";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { apiError } from "./api/api-error";
import { errorMessage } from "./api/messages";
import { capabilityCall } from "./files-call";
import { FilesError, filesService } from "./service";
import { openCursor, readerOf, sealCursor } from "./service/cursor-seal";

const CursorSchema = z
  .object({
    v: z.literal(1),
    base: z.string().min(1).max(512),
    after: z.string().max(2048).optional(),
    offset: z.number().int().min(0).max(100),
    query: z.string().length(64),
  })
  .strict();

/** A continuation that does not open, whatever the reason, answers as a listing's does: `cursor_invalid` (409). */
const invalidCursor = (locale: string) => ({ code: "cursor_invalid", status: 409, message: errorMessage("cursor_invalid", locale) });

export const discussionQueries = {
  "folder.containers": {
    title: "List discussion folders",
    description: "List readable storage roots and folders. Follow the opaque cursor, including after an empty page.",
    input: DiscussionContainersInputSchema,
    data: DiscussionContainersDataSchema,
    openWorld: false,
    run: async (input: z.output<typeof DiscussionContainersInputSchema>, context: Parameters<typeof capabilityCall>[0]) => {
      let cursor: z.output<typeof CursorSchema> | undefined;
      const query = (input.query ?? "").trim().toLowerCase();
      const queryKey = createHash("sha256").update(query).digest("hex");
      const call = capabilityCall(context);
      // the whole continuation is sealed for its reader (`cursor-seal.ts`): a changed one, or another reader's, does not open
      const listing = JSON.stringify(["discussion.containers", readerOf(call.accessSubject, null)]);
      if (input.cursor) {
        const opened = CursorSchema.safeParse(openCursor(input.cursor, listing));
        if (!opened.success || opened.data.query !== queryKey) throw invalidCursor(context.locale);
        cursor = opened.data;
      }
      try {
        const bases = (await filesService.baseNames(call)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const base = cursor ? bases.find((base) => base.id === cursor.base) : bases[0];
        if (!base) {
          if (cursor) throw invalidCursor(context.locale);
          return ok({ data: { items: [], next: null }, page: capabilityPage(null) });
        }
        context.signal?.throwIfAborted();
        const page = await filesService.discussionFolderPage(call, { baseId: base.id, after: cursor?.after, signal: context.signal });
        const items = [];
        let offset = cursor?.offset ?? 0;
        if (offset > page.items.length) throw invalidCursor(context.locale);
        for (; offset < page.items.length; offset++) {
          const item = page.items[offset]!;
          if (!query || item.title.toLowerCase().includes(query)) items.push(item);
          if (items.length === input.limit) {
            offset++;
            break;
          }
        }
        const nextBase = bases.find((candidate) => candidate.id > base.id);
        const position =
          offset < page.items.length
            ? { base: base.id, after: cursor?.after, offset }
            : page.next
              ? { base: base.id, after: page.next, offset: 0 }
              : nextBase
                ? { base: nextBase.id, offset: 0 }
                : null;
        const next = position ? sealCursor({ v: 1, ...position, query: queryKey }, listing) : null;
        if (next && next.length > 2048) throw new FilesError("unavailable", 503);
        return ok({ data: { items, next }, page: capabilityPage(next) });
      } catch (error) {
        if (!(error instanceof FilesError || error instanceof FilegateError)) throw error;
        const { code, status } = apiError(error);
        throw { code, status, message: errorMessage(code, context.locale) };
      }
    },
  },
};
