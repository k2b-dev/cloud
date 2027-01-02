import {
  type CapabilityActionDefinition,
  type CapabilityExecutionContext,
  type CapabilityQueryDefinition,
  capabilityPage,
  cloudResourceHref,
} from "@k2b/cloud/contracts";
import { err, fail, ok } from "@k2b/stdlib";
import { z } from "zod";
import {
  AnnotationAcceptSchema,
  AnnotationCreateSchema,
  AnnotationDataSchema,
  AnnotationEditSchema,
  AnnotationListSchema,
  AnnotationOperationSchema,
  AnnotationPageSchema,
  AnnotationProjectionSchema,
  AnnotationRejectSchema,
  AnnotationReplyDataSchema,
  AnnotationReplySchema,
} from "./lib/annotation-contracts";
import { capabilityPermissions } from "./permissions";
import * as annotations from "./service/annotations";
import * as notebooks from "./service/notebooks";

const NoteIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{6}$/)
  .describe("Public notebooks.note ID from note.read, note.search or the notebook tree.");
const TargetSchema = z
  .object({ noteId: NoteIdSchema, annotationId: z.uuid().describe("Comment ID returned by annotation.list or annotation.create.") })
  .strict();
const ReplyTargetSchema = TargetSchema.extend({
  replyId: z.uuid().optional().describe("Reply ID returned by annotation.reply or annotation.replies; omit to change the root comment."),
});
const MutationSchema = z.object({ id: z.uuid(), annotationId: z.uuid(), deleted: z.boolean() }).strict();
const OperationDataSchema = z
  .object({ id: z.uuid(), operationId: z.uuid(), status: z.literal("applied"), state: z.enum(["open", "resolved", "accepted"]) })
  .strict();
const ref = (id: string) => ({ type: "notebooks.annotation" as const, id });
const link = (id: string) => ({ rel: "open" as const, href: cloudResourceHref(ref(id)) });
const envelope = <T extends { id: string }>(data: T) => ({ data, refs: [ref(data.id)], links: [link(data.id)] });
const inputKey = (context: CapabilityExecutionContext) => context.idempotencyKey;
const noKey = () => fail(err.badInput("Idempotency-Key is required"));
const review = async (
  input: { noteId: string; annotationId?: string; body?: string; suggestion?: string | null; quote?: string },
  context: CapabilityExecutionContext,
) => {
  const access = await annotations.authorize(input.noteId, context, true);
  if (!access.ok) return access;
  const notebook = await notebooks.get({ id: access.data.note.notebookId });
  if (!notebook) return fail(err.notFound("Notebook"));
  const de = context.locale.startsWith("de");
  return ok({
    message: de ? `Kommentar in „${access.data.note.title}“ ändern` : `Change a comment in “${access.data.note.title}”`,
    details: [
      { label: de ? "Notiz" : "Note", value: access.data.note.title },
      ...(input.quote !== undefined ? [{ label: de ? "Textstelle" : "Passage", value: input.quote, display: "block" as const }] : []),
      ...(input.body !== undefined ? [{ label: de ? "Kommentar" : "Comment", value: input.body, display: "block" as const }] : []),
      ...(input.suggestion != null ? [{ label: de ? "Vorschlag" : "Suggestion", value: input.suggestion, display: "block" as const }] : []),
    ],
    links: [{ rel: "open" as const, href: cloudResourceHref({ type: "notebooks.note", id: input.noteId }) }],
    approvalScope: `notebook:${notebook.shortId}`,
  });
};
const reviewOperation =
  (kind: "accept" | "undo") =>
  async (input: { noteId: string; annotationId: string; expectedText?: string; replyId?: string }, entry: CapabilityExecutionContext) => {
    const context = { ...entry, permissions: capabilityPermissions(entry) };
    const base = await review(input, context);
    if (!base.ok) return base;
    const preview = await annotations.previewOperation(input.noteId, input.annotationId, kind, input.expectedText, context, input.replyId);
    if (!preview.ok) return preview;
    const de = context.locale.startsWith("de");
    return ok({
      ...base.data,
      details: [
        ...base.data.details,
        { label: de ? "Erwartete Textstelle" : "Expected passage", value: preview.data.before, display: "block" as const },
        { label: de ? "Ersetzen durch" : "Replace with", value: preview.data.after, display: "block" as const },
      ],
    });
  };
const reviewReject = async (input: z.output<typeof RejectInputSchema>, entry: CapabilityExecutionContext) => {
  const context = { ...entry, permissions: capabilityPermissions(entry) };
  const { noteId, annotationId, ...value } = input;
  const allowed = await annotations.previewReject(noteId, annotationId, value, context);
  return allowed.ok ? review(input, context) : allowed;
};
const ListSchema = AnnotationProjectionSchema.omit({ text: true }).extend({
  items: z.array(AnnotationDataSchema.extend({ ref: z.object({ type: z.literal("notebooks.annotation"), id: z.uuid() }) })),
});
export const annotationQueries = {
  "annotation.list": {
    title: "List comments on the text",
    description:
      "Read comments on one note, including resolved and accepted comments, source offsets, orphan state and headingPath. Filter by exact thread state (all by default) and root author UUID or me before pagination. The contentHash and cursor identify one Markdown state; read the text with note.read and check its hash. Follow nextCursor; each thread has independently paged replies.",
    input: AnnotationListSchema.extend({ noteId: NoteIdSchema }),
    data: ListSchema,
    openWorld: false,
    run: async (input: z.output<typeof AnnotationListSchema> & { noteId: string }, context: CapabilityExecutionContext) => {
      const result = await annotations.list(
        input.noteId,
        { cursor: input.cursor, limit: input.limit, state: input.state, author: input.author },
        context,
        { compact: true },
      );
      if (!result.ok) return result;
      const { text: _text, ...projection } = result.data;
      return ok({
        data: { ...projection, items: projection.items.map((item) => ({ ...item, ref: ref(item.id) })) },
        page: capabilityPage(projection.nextCursor),
      });
    },
  },
  "annotation.read": {
    title: "Read comment on the text",
    description:
      "Read a notebooks.annotation resource with its current passage, replies and permissions. Follow repliesNextCursor with annotation.replies.",
    input: z.object({ id: z.uuid().describe("notebooks.annotation ref.id from annotation.list or annotation.create.") }).strict(),
    data: AnnotationDataSchema,
    openWorld: false,
    run: async (input: { id: string }, entry: CapabilityExecutionContext) => {
      const context = { ...entry, permissions: capabilityPermissions(entry) };
      const result = await annotations.readResource(input.id, context);
      if (!result.ok) return result;
      const access = await annotations.authorize(result.data.noteId, context);
      if (!access.ok) return access;
      const notebook = await notebooks.get({ id: access.data.note.notebookId });
      if (!notebook) return fail(err.notFound("Notebook"));
      return ok({
        data: result.data,
        refs: [ref(result.data.id)],
        links: [
          { rel: "open" as const, href: `/app/notebooks/${notebook.shortId}/notes/${result.data.noteId}?annotation=${result.data.id}` },
        ],
      });
    },
  },
  "annotation.replies": {
    title: "List comment replies",
    description:
      "Continue replies from annotation.read or annotation.list using repliesNextCursor. Returns complete reply text and current edit/delete permissions.",
    input: AnnotationPageSchema.extend(TargetSchema.shape),
    data: z.object({ items: z.array(AnnotationReplyDataSchema), nextCursor: z.string().nullable() }),
    openWorld: false,
    run: async (input: z.output<typeof AnnotationPageSchema> & z.infer<typeof TargetSchema>, context: CapabilityExecutionContext) => {
      const result = await annotations.replies(input.noteId, input.annotationId, { cursor: input.cursor, limit: input.limit }, context);
      return result.ok ? ok({ data: result.data, page: capabilityPage(result.data.nextCursor) }) : result;
    },
  },
} satisfies Record<string, CapabilityQueryDefinition>;

const CreateInputSchema = z.object(AnnotationCreateSchema.shape).omit({ idempotencyKey: true }).extend({ noteId: NoteIdSchema }).strict();
const ReplyInputSchema = AnnotationReplySchema.omit({ idempotencyKey: true }).extend(TargetSchema.shape);
const EditInputSchema = AnnotationEditSchema.extend(ReplyTargetSchema.shape);
const ResolveInputSchema = TargetSchema.extend({
  resolved: z.boolean().describe("True resolves the comment; false reopens it. Accepted suggestions require annotation.undo-accept."),
});
const OperationInputSchema = AnnotationOperationSchema.extend(TargetSchema.shape);
const AcceptInputSchema = AnnotationAcceptSchema.extend(TargetSchema.shape);
const RejectInputSchema = AnnotationRejectSchema.extend(TargetSchema.shape);
export const annotationActions = {
  "annotation.create": {
    target: "notebook",
    title: "Comment on a passage",
    description:
      "Add a comment or replacement suggestion to a known writable note. Quote up to 2,000 UTF-16 characters and provide occurrence (1-based), surrounding context or an offsetHint. Missing quotes return ANNOTATION_PASSAGE_NOT_FOUND; ambiguous quotes return ANNOTATION_PASSAGE_AMBIGUOUS with details.matches. Requires an Idempotency-Key; retry the same payload with the same key.",
    input: CreateInputSchema,
    data: AnnotationDataSchema,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    approval: "rememberable",
    review,
    run: async (input: z.output<typeof CreateInputSchema>, context: CapabilityExecutionContext) => {
      const idempotencyKey = inputKey(context);
      if (!idempotencyKey) return noKey();
      const { noteId, ...value } = input;
      const result = await annotations.create(noteId, { ...value, idempotencyKey }, context);
      return result.ok ? ok(envelope(result.data)) : result;
    },
  },
  "annotation.reply": {
    target: "notebook",
    title: "Reply to a comment",
    description:
      "Reply to any writer's thread as the authenticated user or service account, with body and/or replacement suggestion. Requires write access and an Idempotency-Key. Agents: never accept your own suggestion unless the person explicitly asked you to; propose it as a reply suggestion and let the person accept or reject it.",
    input: ReplyInputSchema,
    data: AnnotationReplyDataSchema,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    review,
    run: async (input: z.output<typeof ReplyInputSchema>, context: CapabilityExecutionContext) => {
      const idempotencyKey = inputKey(context);
      if (!idempotencyKey) return noKey();
      const result = await annotations.reply(
        input.noteId,
        input.annotationId,
        { body: input.body, suggestion: input.suggestion, idempotencyKey },
        context,
      );
      return result.ok ? ok({ data: result.data, refs: [ref(input.annotationId)], links: [link(input.annotationId)] }) : result;
    },
  },
  "annotation.edit": {
    target: "notebook",
    title: "Edit your recent comment",
    description:
      "Edit the root comment or a reply by replyId. Only its author within ten minutes, with current write access. Omit suggestion to preserve it; null removes it.",
    input: EditInputSchema,
    data: MutationSchema,
    destructive: false,
    openWorld: false,
    idempotency: "none",
    review,
    run: async (input: z.output<typeof EditInputSchema>, context: CapabilityExecutionContext) => {
      const { noteId, annotationId, ...value } = input;
      const result = await annotations.mutate(noteId, annotationId, { kind: "edit", ...value }, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.delete": {
    target: "notebook",
    title: "Delete your recent comment",
    description:
      "Soft-delete an author-owned comment or reply within ten minutes. A root with live replies cannot be deleted. Requires write access.",
    input: ReplyTargetSchema,
    data: MutationSchema,
    destructive: true,
    openWorld: false,
    idempotency: "required",
    review,
    run: async (input: z.infer<typeof ReplyTargetSchema>, context: CapabilityExecutionContext) => {
      const result = await annotations.mutate(input.noteId, input.annotationId, { kind: "delete", replyId: input.replyId }, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.restore": {
    target: "notebook",
    title: "Restore your recent deleted comment",
    description:
      "Undo a soft deletion before the author's original ten-minute window expires. Use replyId for a reply. Requires write access.",
    input: ReplyTargetSchema,
    data: MutationSchema,
    destructive: false,
    openWorld: false,
    idempotency: "none",
    review,
    run: async (input: z.infer<typeof ReplyTargetSchema>, context: CapabilityExecutionContext) => {
      const result = await annotations.mutate(input.noteId, input.annotationId, { kind: "restore", replyId: input.replyId }, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.resolve": {
    target: "notebook",
    title: "Resolve or reopen a comment",
    description: "Any writer can resolve or reopen a comment, including on a locked note. Accepted suggestions must be undone instead.",
    input: ResolveInputSchema,
    data: MutationSchema,
    destructive: false,
    openWorld: false,
    idempotency: "none",
    review,
    run: async (input: z.infer<typeof ResolveInputSchema>, context: CapabilityExecutionContext) => {
      const result = await annotations.mutate(input.noteId, input.annotationId, { kind: input.resolved ? "resolve" : "reopen" }, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.reject": {
    target: "notebook",
    title: "Reject or reopen a passage suggestion",
    description:
      "Any writer may reject a root or reply suggestion, or clear its rejection with rejected false; a service account that a person gave rights of its own clears only its own. Idempotent; changes neither thread state nor note text. Accepted suggestions require undo-accept.",
    input: RejectInputSchema,
    data: MutationSchema,
    destructive: false,
    openWorld: false,
    idempotency: "none",
    review: reviewReject,
    run: async (input: z.output<typeof RejectInputSchema>, context: CapabilityExecutionContext) => {
      const { noteId, annotationId, ...value } = input;
      const result = await annotations.reject(noteId, annotationId, value, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.accept": {
    target: "notebook",
    title: "Accept a passage suggestion",
    description:
      "Choose the root suggestion or replyId; both thread and suggestion must be open. Replace only the anchored passage on an unlocked note. operationId is a caller-stable UUID: retry it after an uncertain result. expectedText defaults to the quoted text. Conflicts include details.currentText and operationId.",
    input: AcceptInputSchema,
    data: OperationDataSchema,
    destructive: true,
    openWorld: false,
    idempotency: "required",
    review: reviewOperation("accept"),
    run: async (input: z.output<typeof AcceptInputSchema>, context: CapabilityExecutionContext) => {
      const { noteId, annotationId, ...value } = input;
      const result = await annotations.operate(noteId, annotationId, "accept", value, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
  "annotation.undo-accept": {
    target: "notebook",
    title: "Undo an accepted passage suggestion",
    description:
      "Restore only the accepted range if its inserted text is unchanged. Requires an unlocked note and write access; a service account that a person gave rights of its own undoes only what it accepted. Retry uncertain outcomes with the same operationId UUID.",
    input: OperationInputSchema,
    data: OperationDataSchema,
    destructive: true,
    openWorld: false,
    idempotency: "required",
    review: reviewOperation("undo"),
    run: async (input: z.output<typeof OperationInputSchema>, context: CapabilityExecutionContext) => {
      const { noteId, annotationId, ...value } = input;
      const result = await annotations.operate(noteId, annotationId, "undo", value, context);
      return result.ok ? ok({ data: result.data }) : result;
    },
  },
} satisfies Record<string, CapabilityActionDefinition>;
