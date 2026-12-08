import { documentNavigate } from "@k2b/ssr/nav";
import { z } from "zod";
import { invokeCapabilityWithDataSchema } from "../../capabilities/client";
import { CodeSecretBindingSchema } from "../../contracts/code-secrets";
import type { CodePageData, CodePageReady, CodePageSecret } from "./data";
import type { CodePageMessages } from "./messages";

/**
 * What the v1 secrets tab and the v2 Rights tab share about writing a secret: the destination draft and its errors, the
 * authoring routes, the page addresses that carry an outcome, and the delete. No UI, so each page keeps its own controls.
 */

/** The list shows this many secrets before "Show n more". */
export const SECRET_ROWS = 6;

/** Same-origin Core routes the CLI uses too; a check against a Runner may outlast an ordinary capability call. */
const authoring = async <T extends z.ZodType>(
  command: "secretCheck" | "resubmit",
  body: unknown,
  schema: T,
): Promise<{ ok: true; data: z.output<T> } | { ok: false; status: number | null }> => {
  try {
    const response = await fetch(`/api/code/authoring/${command}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) return { ok: false, status: response.status };
    const parsed = schema.safeParse(await response.json());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: null };
  } catch {
    return { ok: false, status: null };
  }
};
const SubmittedSchema = z.object({ submission: z.object({ version: z.object({ number: z.number() }) }) });
const DeletedSchema = z.object({ deleted: z.boolean() });

export const secretPageUrl = (data: CodePageData, params: Record<string, string>) =>
  `${data.href}?${new URLSearchParams({ tab: "secrets", ...params }).toString()}`;

/** Accepts a trailing slash and upper case in a host, since the stored form is exact. */
const normalizedOrigin = (text: string) => {
  try {
    const url = new URL(text.trim());
    return url.pathname === "/" && !url.search && !url.hash ? url.origin : text.trim();
  } catch {
    return text.trim();
  }
};
export type BindingDraft = { origin: string; path: string; header: string };
export type Binding = z.output<typeof CodeSecretBindingSchema>;
export type BindingErrors = Partial<Record<keyof BindingDraft, string>>;
export const parseBinding = (draft: BindingDraft) =>
  CodeSecretBindingSchema.safeParse({
    origin: normalizedOrigin(draft.origin),
    pathPrefix: draft.path.trim(),
    headers: draft.header
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  });
export const bindingErrors = (draft: BindingDraft, t: CodePageMessages): BindingErrors => {
  const parsed = parseBinding(draft);
  if (parsed.success) return {};
  const fields = new Set(parsed.error.issues.map((issue) => issue.path[0]));
  return {
    origin: fields.has("origin") ? t.secretOriginFormat : undefined,
    path: fields.has("pathPrefix") ? t.secretPathInvalid : undefined,
    header: fields.has("headers") ? t.secretHeaderInvalid : undefined,
  };
};

export const writeFailure = (status: number, t: CodePageMessages) =>
  status === 409 ? t.secretNameTaken : status === 403 ? t.secretSetRefused : status >= 500 ? t.secretSetUnknown : t.secretSetFailed;

/** A changed destination reaches a version only by submitting one; the outcome shows on the reloaded page. */
export const submitAndShow = async (data: CodePageData, state: CodePageReady, name: string) => {
  const latest = state.secrets?.latest;
  if (!latest) return documentNavigate(secretPageUrl(data, { secret: name, notice: "saved" }));
  const submitted = await authoring("resubmit", { codeId: state.code.id, baseVersionId: latest.id }, SubmittedSchema);
  documentNavigate(secretPageUrl(data, { secret: name, notice: submitted.ok ? "submitted" : "submit-failed" }));
};

/**
 * Submits the newest version again so an unsubmitted destination reaches a version: `null` when it went through,
 * `conflict` when a newer version exists (the page is behind), else `failed`.
 */
export const resubmitLatest = async (state: CodePageReady): Promise<"conflict" | "failed" | null> => {
  const latest = state.secrets?.latest;
  if (!latest) return null;
  const submitted = await authoring("resubmit", { codeId: state.code.id, baseVersionId: latest.id }, SubmittedSchema);
  return submitted.ok ? null : submitted.status === 409 ? "conflict" : "failed";
};

/** Deletes a secret at Core against the destination the person saw; `false` when Core did not confirm it. */
export const deleteSecret = async (state: CodePageReady, secret: CodePageSecret) => {
  const result = await invokeCapabilityWithDataSchema(
    {
      appId: "core",
      capabilityId: "code.secret.delete",
      kind: "action",
      target: { type: "core.code", id: state.code.id },
      input: { name: secret.name, binding_revision: secret.binding_revision },
      idempotencyKey: crypto.randomUUID(),
    },
    DeletedSchema,
  );
  return result.ok;
};

/**
 * A secret value on its way to Core: `put` right before the write starts, `take` once inside the running call, which
 * empties it. The value is never an argument of the mutation, so nothing the mutation keeps for a later call holds it;
 * a repeated call finds the slot empty and sends nothing. `clear` when the form goes away.
 */
export const secretValueSlot = () => {
  let held: string | null = null;
  return {
    put: (value: string) => {
      held = value;
    },
    take: () => {
      const value = held;
      held = null;
      return value;
    },
    clear: () => {
      held = null;
    },
  };
};

/** "api.example.com/v1": where a secret's value may go, in words. */
export const secretAddress = (secret: CodePageSecret) => {
  try {
    const url = new URL(secret.origin);
    return `${url.host}${secret.pathPrefix === "/" ? "" : secret.pathPrefix}`;
  } catch {
    return `${secret.origin}${secret.pathPrefix}`;
  }
};

/** The destination as one line, "https://api.example.com/v1 · authorization", to show what a change replaces. */
export const bindingLine = (binding: { origin: string; pathPrefix: string; headers: readonly string[] }) =>
  `${binding.origin}${binding.pathPrefix} · ${binding.headers.join(", ")}`;
