import { coreClient } from "@k2b/cloud/clients/core";
import { type AiProvider, AiProviderSchema } from "@k2b/cloud/shared";
import { swapPage } from "@k2b/ssr/nav";

export const aiAdminApi = coreClient.admin.core.ai;

/**
 * Someone else saved first. `current` is the stored entry as the API returns it, and `provider` the one that runs the
 * model it is or belongs to.
 */
export class AiAdminConflict<T = unknown> extends Error {
  constructor(
    readonly current: T,
    readonly changedBy: { id: string; name: string } | null,
    readonly changedAt: string,
    readonly provider: AiProvider | null = null,
  ) {
    super("conflict");
  }
}

export class AiAdminError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /** The server's own sentence, when its answer has one. */
    readonly reason?: string,
  ) {
    super(message);
  }
}

const field = (body: unknown, key: string): unknown =>
  body && typeof body === "object" && key in body ? (body as Record<string, unknown>)[key] : undefined;

const failureOf = async (response: { status: number; json(): Promise<unknown> }, fallback: string): Promise<Error> => {
  const body: unknown = await response.json().catch(() => null);
  const code = field(body, "code");
  const message = field(body, "message");
  if (response.status === 409 && code === "conflict") {
    const by = field(body, "changedBy");
    const name = field(by, "name");
    const id = field(by, "id");
    const changedAt = field(body, "changedAt");
    return new AiAdminConflict(
      field(body, "current"),
      typeof name === "string" && typeof id === "string" ? { id, name } : null,
      typeof changedAt === "string" ? changedAt : "",
      AiProviderSchema.safeParse(field(body, "provider")).data ?? null,
    );
  }
  const reason = typeof message === "string" && message ? message : undefined;
  return new AiAdminError(reason ?? fallback, response.status, typeof code === "string" ? code : undefined, reason);
};

/** Reads an API answer: the JSON body on success, a conflict on 409, otherwise an error with the server's message. */
export const readAiAdmin = async <T>(response: { ok: boolean; status: number; json(): Promise<T> }, fallback: string): Promise<T> => {
  if (response.ok) return response.json();
  throw await failureOf(response, fallback);
};

/** Like `readAiAdmin` for answers whose body the caller does not need. */
export const assertAiAdmin = async (
  response: { ok: boolean; status: number; json(): Promise<unknown> },
  fallback: string,
): Promise<void> => {
  if (!response.ok) throw await failureOf(response, fallback);
};

/** The conflict with its stored entry checked against the API contract, or `null` for any other failure. */
export const asAiConflict = <T>(
  failure: unknown,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): AiAdminConflict<T> | null => {
  if (!(failure instanceof AiAdminConflict)) return null;
  const parsed = schema.safeParse(failure.current);
  return parsed.success ? new AiAdminConflict(parsed.data, failure.changedBy, failure.changedAt, failure.provider) : null;
};

/** The conflict of a model or a variant; `null` as well when the answer does not say which provider runs it now. */
export const asAiModelConflict = <T>(failure: unknown, schema: Parameters<typeof asAiConflict<T>>[1]) => {
  const conflict = asAiConflict(failure, schema);
  return conflict?.provider ? { conflict, provider: conflict.provider } : null;
};

/** A stable id from a name: lower case, letters, digits, dots, dashes. */
export const aiSlug = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 120);

export const reloadAiArea = (href?: string): Promise<void> => swapPage(href ?? `${window.location.pathname}${window.location.search}`);
