import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import type { RequestOptions } from "node:https";
import { request as httpsRequest } from "node:https";
import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { pinnedNetworkLookup } from "@k2b/cloud/services/network-security";
import { awaitNetworkOperation, readNetworkResponse, withNetworkDeadline } from "@k2b/cloud/services/network-transport";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { RemoteContentRuleInput, RemoteContentRuleScope } from "../contracts";
import { admitMailbox, mailboxRule, requireMailboxAccess, requireVisibleMessages, withOneAccessRead } from "./access";
import { normalizeEmailAddress, normalizeEmailDomain } from "./address-normalization";
import { auditActorFromRequest, type MailRequestContext, type PersonalPrincipal, personalPrincipal } from "./auth";
import { resolvePublicEndpoint } from "./connectors/endpoint-policy";
import { resolveMailExecution } from "./execution";
import { assessMessage } from "./security";

const MAX_REMOTE_IMAGE_BYTES = 5 * 1024 * 1024;
const REMOTE_IMAGE_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_REMOTE_CONTENT_RULES = 500;
const ALLOWED_IMAGE_TYPES = new Set(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]);

type RemoteImageRow = {
  id: string;
  message_id: string;
};

type StoredRemoteImage = {
  source_url: string;
};

type RemoteContentRuleRow = {
  id: string;
  mailbox_id: string;
  scope: RemoteContentRuleScope;
  value: string;
  created_at: Date | string;
};

export type RemoteContentRule = {
  id: string;
  mailboxId: string;
  scope: RemoteContentRuleScope;
  value: string;
  createdAt: string;
};

/** One of the reader's own rules that allows a message's remote images. */
export type RemoteContentAllowRule = {
  id: string;
  scope: RemoteContentRuleScope;
  value: string;
};

export type MessageRemoteContent = {
  imageIds: string[];
  allowedByRule: boolean;
  /**
   * The reader's own rules in this mailbox that together allow the images, sender rules first; empty when no rule
   * allows them. Removing all of them stops loading the images automatically.
   */
  allowRules: RemoteContentAllowRule[];
  sender: string | null;
  domain: string | null;
};

export type RemoteImagePayload = {
  bytes: Uint8Array;
  contentType: string;
};

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const mapRule = (row: RemoteContentRuleRow): RemoteContentRule => ({
  id: row.id,
  mailboxId: row.mailbox_id,
  scope: row.scope,
  value: row.value,
  createdAt: toIso(row.created_at),
});

export const normalizeRemoteContentRule = (input: RemoteContentRuleInput): Result<{ scope: RemoteContentRuleScope; value: string }> => {
  const value = input.scope === "sender" ? normalizeEmailAddress(input.value) : normalizeEmailDomain(input.value);
  return value ? ok({ scope: input.scope, value }) : fail(err.badInput(`Invalid remote-content ${input.scope}`));
};

const listRulesForPrincipal = async (mailboxId: string, principal: PersonalPrincipal): Promise<RemoteContentRuleRow[]> =>
  sql<RemoteContentRuleRow[]>`
    SELECT id, mailbox_id, scope, value, created_at
    FROM mail.remote_content_rules
    WHERE mailbox_id = ${mailboxId}::uuid
      AND actor_kind = ${principal.kind}
      AND actor_id = ${principal.id}::uuid
    ORDER BY scope, value, id
  `;

export const listRemoteContentRules = async (context: MailRequestContext, mailboxId: string): Promise<Result<RemoteContentRule[]>> => {
  const access = await resolveMailExecution({ mailboxId, operation: "actorRead", context });
  if (!access.ok) return access;
  return ok((await listRulesForPrincipal(mailboxId, personalPrincipal(context))).map(mapRule));
};

export const createRemoteContentRule = async ({
  ...params
}: {
  context: MailRequestContext;
  mailboxId: string;
  input: RemoteContentRuleInput;
}): Promise<Result<RemoteContentRule>> => {
  const access = await admitMailbox(params.context, params.mailboxId, "read");
  if (!access.ok) return access;
  const target = authorizedId(access.data.proof, mailboxRule, "read");
  const normalized = normalizeRemoteContentRule(params.input);
  if (!normalized.ok) return normalized;
  const principal = personalPrincipal(params.context);
  const result = await sql.begin(async (tx): Promise<Result<RemoteContentRuleRow>> => {
    await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`mail.remote-content-rules:${target}:${principal.kind}:${principal.id}`}, 0)
      )
    `;
    const current = await admitMailbox(params.context, target, "read", tx);
    if (!current.ok) return current;
    const mailboxId = authorizedId(current.data.proof, mailboxRule, "read");
    const [existing] = await tx<RemoteContentRuleRow[]>`
      SELECT id, mailbox_id, scope, value, created_at
      FROM mail.remote_content_rules
      WHERE mailbox_id = ${mailboxId}::uuid
        AND actor_kind = ${principal.kind}
        AND actor_id = ${principal.id}::uuid
        AND scope = ${normalized.data.scope}
        AND value = ${normalized.data.value}
    `;
    if (existing) return ok(existing);
    const [usage] = await tx<{ count: string | number }[]>`
      SELECT count(*) AS count
      FROM mail.remote_content_rules
      WHERE mailbox_id = ${mailboxId}::uuid
        AND actor_kind = ${principal.kind}
        AND actor_id = ${principal.id}::uuid
    `;
    if (Number(usage?.count ?? 0) >= MAX_REMOTE_CONTENT_RULES) {
      return fail(err.badInput(`At most ${MAX_REMOTE_CONTENT_RULES} remote-content rules may be stored per mailbox`));
    }
    const [inserted] = await tx<RemoteContentRuleRow[]>`
      INSERT INTO mail.remote_content_rules (mailbox_id, actor_kind, actor_id, scope, value)
      VALUES (
        ${mailboxId}::uuid,
        ${principal.kind},
        ${principal.id}::uuid,
        ${normalized.data.scope},
        ${normalized.data.value}
      )
      ON CONFLICT (mailbox_id, actor_kind, actor_id, scope, value) DO NOTHING
      RETURNING id, mailbox_id, scope, value, created_at
    `;
    if (!inserted) throw new Error("Remote-content rule insert returned no row");
    await audit.record(
      {
        action: "mail.remote_content_rule.create",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "remote_content_rule", id: inserted.id, label: inserted.value },
        requestId: params.context.requestId,
        metadata: { mailboxId, scope: inserted.scope },
      },
      tx,
    );
    return ok(inserted);
  });
  return result.ok ? ok(mapRule(result.data)) : result;
};

export const deleteRemoteContentRule = async ({
  ...params
}: {
  context: MailRequestContext;
  mailboxId: string;
  ruleId: string;
}): Promise<Result<{ id: string }>> => {
  const principal = personalPrincipal(params.context);
  return sql.begin(async (tx): Promise<Result<{ id: string }>> => {
    const access = await admitMailbox(params.context, params.mailboxId, "read", tx);
    if (!access.ok) return access;
    const mailboxId = authorizedId(access.data.proof, mailboxRule, "read");
    const [deleted] = await tx<RemoteContentRuleRow[]>`
      DELETE FROM mail.remote_content_rules
      WHERE id = ${params.ruleId}::uuid
        AND mailbox_id = ${mailboxId}::uuid
        AND actor_kind = ${principal.kind}
        AND actor_id = ${principal.id}::uuid
      RETURNING id, mailbox_id, scope, value, created_at
    `;
    if (!deleted) return fail(err.notFound("Remote-content rule"));
    await audit.record(
      {
        action: "mail.remote_content_rule.delete",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "remote_content_rule", id: deleted.id, label: deleted.value },
        requestId: params.context.requestId,
        metadata: { mailboxId, scope: deleted.scope },
      },
      tx,
    );
    return ok({ id: deleted.id });
  });
};

const senderDomain = (sender: string): string | null => sender.slice(sender.lastIndexOf("@") + 1) || null;

/**
 * The rules that allow remote images for a message from `senders` (normalized addresses): each sender needs its own
 * sender rule or a rule for its domain. Returns every rule that matches when all senders are covered, sender rules
 * first, and none otherwise, so revoking the returned rules always stops the automatic loading.
 */
export const matchRemoteContentRules = (
  senders: readonly string[],
  rules: readonly { id: string; scope: RemoteContentRuleScope; value: string }[],
): RemoteContentAllowRule[] => {
  const matches = new Map<string, RemoteContentAllowRule>();
  for (const sender of senders) {
    const domain = senderDomain(sender);
    const matching = rules.filter((rule) => (rule.scope === "sender" ? rule.value === sender : rule.value === domain));
    if (matching.length === 0) return [];
    for (const rule of matching) matches.set(rule.id, { id: rule.id, scope: rule.scope, value: rule.value });
  }
  return [...matches.values()].sort((left, right) => (left.scope === right.scope ? 0 : left.scope === "sender" ? -1 : 1));
};

export const resolveMessagesRemoteContent = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  messages: Array<{ id: string; from: Array<{ address: string }> }>;
}): Promise<Result<Map<string, MessageRemoteContent>>> => {
  const access = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!access.ok) return access;
  const result = new Map<string, MessageRemoteContent>();
  if (params.messages.length === 0) return ok(result);
  const messageIds = params.messages.map((message) => message.id);
  const visible = await requireVisibleMessages(access.data, messageIds);
  if (!visible.ok) return visible;
  const images = await sql<RemoteImageRow[]>`
    SELECT image.id, image.message_id
    FROM mail.message_remote_images image
    JOIN mail.message_contents content ON content.id = image.message_id
    WHERE content.mailbox_id = ${params.mailboxId}::uuid
      AND image.message_id = ANY(${toPgUuidArray(messageIds)}::uuid[])
    ORDER BY image.message_id, image.position
  `;
  const imagesByMessage = new Map<string, string[]>();
  for (const image of images) {
    const current = imagesByMessage.get(image.message_id) ?? [];
    current.push(image.id);
    imagesByMessage.set(image.message_id, current);
  }
  // Only the reader's own rules in this mailbox: another reader's choices never show or apply here.
  const rules = await listRulesForPrincipal(params.mailboxId, personalPrincipal(params.context));
  for (const message of params.messages) {
    const normalizedSenders = [
      ...new Set(message.from.map((address) => normalizeEmailAddress(address.address)).filter((value) => value !== null)),
    ];
    const allowRules = matchRemoteContentRules(normalizedSenders, rules);
    const sender = normalizedSenders.length === 1 ? normalizedSenders[0]! : null;
    result.set(message.id, {
      imageIds: imagesByMessage.get(message.id) ?? [],
      allowedByRule: allowRules.length > 0,
      allowRules,
      sender,
      domain: sender ? senderDomain(sender) : null,
    });
  }
  return ok(result);
};

const remoteImageSource = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
  imageId: string;
}): Promise<Result<string>> => {
  const access = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!access.ok) return access;
  const visible = await requireVisibleMessages(access.data, [params.messageId]);
  if (!visible.ok) return visible;
  const [image] = await sql<StoredRemoteImage[]>`
    SELECT image.source_url
    FROM mail.message_remote_images image
    JOIN mail.message_contents content ON content.id = image.message_id
    WHERE image.id = ${params.imageId}::uuid
      AND image.message_id = ${params.messageId}::uuid
      AND content.mailbox_id = ${params.mailboxId}::uuid
  `;
  return image ? ok(image.source_url) : fail(err.notFound("Remote image"));
};

const imageContentType = (value: string | undefined): string | null => {
  const type = value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_IMAGE_TYPES.has(type) ? type : null;
};

export const matchesRemoteImageSignature = (contentType: string, bytes: Uint8Array): boolean => {
  if (contentType === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png")
    return (
      bytes.length >= 8 && bytes.slice(0, 8).every((value, index) => value === [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][index])
    );
  if (contentType === "image/gif")
    return (
      bytes.length >= 6 &&
      (new TextDecoder().decode(bytes.slice(0, 6)) === "GIF87a" || new TextDecoder().decode(bytes.slice(0, 6)) === "GIF89a")
    );
  if (contentType === "image/webp")
    return (
      bytes.length >= 12 &&
      new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP"
    );
  if (contentType === "image/avif")
    return (
      bytes.length >= 12 &&
      new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp" &&
      /^avi[fs]$/u.test(new TextDecoder().decode(bytes.slice(8, 12)))
    );
  return false;
};

type RemoteImageOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  resolveEndpoint?: typeof resolvePublicEndpoint;
  request?: (options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
};

const requestRemoteImage = (url: URL, options: RemoteImageOptions = {}): Promise<RemoteImagePayload> =>
  withNetworkDeadline(
    options.timeoutMs ?? REMOTE_IMAGE_TIMEOUT_MS,
    options.signal,
    new Error("Remote image request timed out"),
    async (signal) => {
      const deadline = Date.now() + (options.timeoutMs ?? REMOTE_IMAGE_TIMEOUT_MS);
      const follow = async (url: URL, redirectCount = 0): Promise<RemoteImagePayload> => {
        const secure = url.protocol === "https:";
        if ((!secure && url.protocol !== "http:") || url.username || url.password) throw new Error("Remote image URL is not allowed");
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new Error("Remote image request timed out");
        const port = url.port ? Number(url.port) : secure ? 443 : 80;
        const endpoint = await awaitNetworkOperation(
          (options.resolveEndpoint ?? resolvePublicEndpoint)(
            {
              host: url.hostname,
              port,
              tlsMode: secure ? "implicit" : "starttls",
            },
            Math.min(5_000, remainingMs),
            signal,
          ),
          signal,
        );
        signal.throwIfAborted();
        const response = await readNetworkResponse<RemoteImagePayload | URL>({
          request: options.request ?? (secure ? httpsRequest : httpRequest),
          signal,
          options: {
            protocol: url.protocol,
            hostname: endpoint.host,
            port,
            path: `${url.pathname}${url.search}`,
            method: "GET",
            lookup: pinnedNetworkLookup(endpoint.addresses),
            // A default agent may route through an environment proxy, which would resolve the name again.
            agent: false,
            servername: secure ? endpoint.host : undefined,
            headers: {
              Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif",
              "Accept-Encoding": "identity",
              "User-Agent": "Cloud-Mail-Remote-Image/1.0",
            },
          },
          read: (response, resolve, reject) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
              if (redirectCount >= MAX_REDIRECTS || !response.headers.location) {
                reject(new Error("Remote image redirected too many times"));
                return;
              }
              let target: URL;
              try {
                target = new URL(response.headers.location, url);
              } catch {
                reject(new Error("Remote image redirect is invalid"));
                return;
              }
              resolve(target);
              return;
            }
            if (status < 200 || status >= 300) {
              reject(new Error("Remote image request failed"));
              return;
            }
            const contentType = imageContentType(response.headers["content-type"]);
            const rawLength = response.headers["content-length"];
            const declaredLength = rawLength === undefined ? null : Number(rawLength);
            if (
              !contentType ||
              (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") ||
              (declaredLength !== null &&
                (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > MAX_REMOTE_IMAGE_BYTES))
            ) {
              reject(new Error("Remote image response is not allowed"));
              return;
            }
            const chunks: Buffer[] = [];
            let total = 0;
            response.on("data", (chunk: Buffer | Uint8Array) => {
              total += chunk.byteLength;
              if (total > MAX_REMOTE_IMAGE_BYTES) {
                reject(new Error("Remote image is too large"));
                return;
              }
              chunks.push(Buffer.from(chunk));
            });
            response.on("end", () => {
              const bytes = Buffer.concat(chunks, total);
              if (!matchesRemoteImageSignature(contentType, bytes)) {
                reject(new Error("Remote image content does not match its type"));
                return;
              }
              resolve({ bytes, contentType });
            });
          },
        });
        return response instanceof URL ? follow(response, redirectCount + 1) : response;
      };
      return follow(url);
    },
  );

const transport = { requestRemoteImage };

export { transport as __test };

export const loadRemoteImage = async ({
  ...params
}: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
  imageId: string;
  signal?: AbortSignal;
}): Promise<Result<RemoteImagePayload>> => {
  const source = await remoteImageSource(params);
  if (!source.ok) return source;
  // The browser hides the load action for a quarantined message; the API must refuse it as well,
  // otherwise a direct request still fetches attacker-controlled URLs on the reader's behalf.
  const assessment = await assessMessage(params.mailboxId, params.messageId);
  if (!assessment.ok) return assessment;
  if (assessment.data.linksDisabled) return fail(err.forbidden("Remote content is blocked for this message"));
  try {
    const image = await transport.requestRemoteImage(new URL(source.data), { signal: params.signal });
    const currentSource = await remoteImageSource({ ...params, context: withOneAccessRead(params.context) });
    if (!currentSource.ok) return currentSource;
    if (currentSource.data !== source.data) return fail(err.notFound("Remote image"));
    return ok(image);
  } catch {
    return fail(err.badInput("This remote image could not be loaded safely"));
  }
};
