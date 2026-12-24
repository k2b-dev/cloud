import { fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { getProcessApplicationId, getProcessPlatformPermissions } from "../../_internal/process-identity";
import {
  MailAcceptWithinSchema,
  MailBatchSchema,
  type MailContent,
  type MailContentContext,
  type MailEnqueueOptions,
  type MailFilter,
  MailFilterSchema,
  type MailMessage,
  MailMessageSchema,
  type MailPage,
  type MailPageParams,
  MailPageParamsSchema,
  type MailProfile,
  type MailRecord,
  type MailSendOptions,
  type MailServiceError,
} from "../../contracts/outgoing-mail";
import { ServiceAccountSchema, UserSchema } from "../../contracts/shared";
import { type MailAcceptanceCall, startMailAcceptance } from "./acceptance";
import { cancelMailStreams } from "./attachments";
import { enqueueMail } from "./enqueue";
import { outgoingMailMessages, recordMailBatch, recordMailSend } from "./messages";
import { sendMail } from "./send";
import { OutgoingMailError, outgoingMailStore } from "./store";

const identity = (read = false): Result<string, MailServiceError> => {
  const appId = getProcessApplicationId();
  if (!appId) return fail({ code: "mail_unavailable", message: "Start the application before using outgoing mail.", status: 500 });
  if (!getProcessPlatformPermissions().includes("mail:send") && !(read && getProcessPlatformPermissions().includes("mail:read")))
    return fail({
      code: "mail_not_declared",
      message: read ? 'Declare "mail:send" or "mail:read" in platformPermissions.' : 'Declare platformPermissions: ["mail:send"].',
      status: 403,
    });
  return ok(appId);
};
const failure = (error: unknown): MailServiceError => {
  if (!(error instanceof OutgoingMailError))
    return { code: "mail_unavailable", message: "Outgoing mail storage is unavailable.", status: 500 };
  return {
    code: error.code,
    message: error.message,
    status: error.code === "mail_unavailable" || error.status === 502 || error.status === 503 ? 500 : error.status,
    ...("limit" in error && typeof error.limit === "number" ? { limit: error.limit } : {}),
    ...("used" in error && typeof error.used === "number" ? { used: error.used } : {}),
    ...("requested" in error && typeof error.requested === "number" ? { requested: error.requested } : {}),
  };
};
/** Every code except `mail_unavailable` is a definite refusal. */
const notAccepted = (error: MailServiceError, call: MailAcceptanceCall): MailServiceError => ({
  ...error,
  acceptance: error.code === "mail_unavailable" ? call.acceptance : "not_accepted",
});
/** An invalid limit starts no timer; the call is refused as `bad_input`. */
const startCall = (keyed: boolean, options?: MailEnqueueOptions) => {
  const limit = MailAcceptWithinSchema.safeParse(options?.acceptWithinMs);
  return { valid: limit.success, call: startMailAcceptance({ keyed, withinMs: limit.data }) };
};
const badLimit: MailServiceError = {
  code: "bad_input",
  message: "acceptWithinMs must be a whole number of milliseconds, at least 1.",
  status: 400,
};
// Runtime validation protects the transport boundary; authentication is owned by the caller's
// trusted server context. Unknown actor fields never reach the read audit.
const delegation = z.object({
  kind: z.literal("invocation"),
  callingAppId: z.string().min(1),
  credentialKind: z.enum(["session", "oauth", "api_key", "mandate"]),
  invocationId: z.string().min(1),
  requestId: z.string().nullable().optional(),
  mandateId: z.string().optional(),
  mandateRevision: z.int().positive().optional(),
  workloadType: z.string().optional(),
  workloadId: z.string().optional(),
});
const contentContext = z.object({
  actor: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("user"),
      user: UserSchema.refine((user) => z.uuid().safeParse(user.id).success && !!user.uid),
      delegation: delegation.optional(),
    }),
    z.object({
      kind: z.literal("service_account"),
      serviceAccount: ServiceAccountSchema.refine((account) => account.status === "active"),
      delegatedUser: UserSchema.nullable(),
      scopes: z.array(z.string()),
      delegation: delegation.optional(),
    }),
  ]),
  requestId: z.string().optional(),
});
export const mail = {
  async content(id: string, context: MailContentContext): Promise<Result<MailContent, MailServiceError>> {
    const caller = identity(true);
    if (!caller.ok) return caller;
    const parsedId = z.uuid().safeParse(id);
    const parsedContext = contentContext.safeParse(context);
    if (!parsedId.success || !parsedContext.success)
      return fail({ code: "bad_input", message: "Provide a valid mail ID and authenticated actor context.", status: 400 });
    try {
      return ok(
        await outgoingMailMessages.appContent(
          parsedId.data,
          caller.data,
          getProcessPlatformPermissions().includes("mail:read"),
          parsedContext.data,
        ),
      );
    } catch (error) {
      return fail(failure(error));
    }
  },
  async readableApps(): Promise<Result<string[], MailServiceError>> {
    const caller = identity(true);
    if (!caller.ok) return caller;
    try {
      const granted = getProcessPlatformPermissions().includes("mail:read") ? await outgoingMailStore.logAppsFor(caller.data) : [];
      return ok([caller.data, ...granted.filter((appId) => appId !== caller.data && appId !== "core").sort()]);
    } catch (error) {
      return fail(failure(error));
    }
  },
  async enqueue(
    messages: MailMessage[],
    options?: MailEnqueueOptions,
  ): Promise<Result<{ batchId: string; ids: string[] }, MailServiceError>> {
    const { valid, call } = startCall(Array.isArray(messages) && messages.some((message) => message?.key !== undefined), options);
    return call.run(async () => {
      const caller = identity();
      const parsed = caller.ok && valid ? MailBatchSchema.safeParse(messages) : undefined;
      const cancel = () => {
        if (Array.isArray(messages)) for (const message of messages) cancelMailStreams(message?.attachments);
      };
      if (!caller.ok || !parsed?.success) {
        cancel();
        const appId = getProcessApplicationId();
        const issue: MailServiceError = !caller.ok
          ? caller.error
          : valid
            ? { code: "bad_input", message: "Provide 1–1000 valid messages with distinct keys.", status: 400 }
            : badLimit;
        if (appId) await call.tidy(recordMailBatch(appId, Array.isArray(messages) ? messages : [], [], undefined, undefined, issue.code));
        return fail(notAccepted(issue, call));
      }
      try {
        return ok(await enqueueMail(caller.data, parsed.data, undefined, call));
      } catch (error) {
        cancel();
        const issue = notAccepted(failure(error), call);
        await call.tidy(recordMailBatch(caller.data, parsed.data, [], undefined, undefined, issue.code));
        return fail(issue);
      }
    });
  },
  async profiles(): Promise<Result<MailProfile[], MailServiceError>> {
    const caller = identity();
    if (!caller.ok) return caller;
    try {
      return ok(await outgoingMailStore.profilesForApp(caller.data));
    } catch {
      return fail(failure(undefined));
    }
  },
  async send(message: MailMessage, options?: MailSendOptions): Promise<Result<MailRecord, MailServiceError>> {
    const { valid, call } = startCall(message?.key !== undefined, options);
    return call.run(async () => {
      const caller = identity();
      if (!caller.ok) {
        cancelMailStreams(message?.attachments);
        const appId = getProcessApplicationId();
        if (appId) await call.tidy(recordMailSend(appId, message, undefined, undefined, caller.error.code));
        return fail(notAccepted(caller.error, call));
      }
      const parsed = MailMessageSchema.safeParse(message);
      if (!valid || !parsed.success) {
        cancelMailStreams(message?.attachments);
        await call.tidy(recordMailSend(caller.data, message, undefined, undefined, "bad_input"));
        return fail(notAccepted(valid ? { code: "bad_input", message: "Invalid outgoing mail message.", status: 400 } : badLimit, call));
      }
      try {
        return ok(await sendMail(caller.data, parsed.data, options?.signal, undefined, call));
      } catch (error) {
        cancelMailStreams(message?.attachments);
        const issue = notAccepted(failure(error), call);
        await call.tidy(recordMailSend(caller.data, parsed.data, undefined, undefined, issue.code));
        return fail(issue);
      }
    });
  },
  async list(filter: MailFilter = {}, page: MailPageParams = {}): Promise<Result<MailPage, MailServiceError>> {
    const caller = identity(true);
    if (!caller.ok) return caller;
    const parsedFilter = MailFilterSchema.safeParse(filter);
    const parsedPage = MailPageParamsSchema.safeParse(page);
    if (!parsedFilter.success || !parsedPage.success)
      return fail({ code: "bad_input", message: "Invalid outgoing mail filter or page.", status: 400 });
    try {
      const { apps = [caller.data], recipient, ...filter } = parsedFilter.data;
      const otherApps = apps.filter((appId) => appId !== caller.data);
      if (otherApps.length) {
        if (!getProcessPlatformPermissions().includes("mail:read"))
          return fail({
            code: "mail_not_declared",
            message: 'Declare "mail:read" in platformPermissions to read other apps’ mail logs.',
            status: 403,
          });
        const granted = await outgoingMailStore.logAppsFor(caller.data);
        const denied = otherApps.find((appId) => !granted.includes(appId));
        if (denied)
          return fail({ code: "app_not_allowed", message: `This application may not read the mail log of "${denied}".`, status: 403 });
      }
      return ok(await outgoingMailMessages.list({ ...filter, apps, recipientExact: recipient }, parsedPage.data, false, caller.data));
    } catch (error) {
      return fail(failure(error));
    }
  },
};
