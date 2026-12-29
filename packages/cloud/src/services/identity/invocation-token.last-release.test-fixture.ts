// Frozen from the release cloud-v0.102.0: what an application of this release accepts as the claims of a call. Do not
// bring it up to date. It shows which calls such an application refuses.
import { z } from "zod";
import { AppEventEnvelopeSchema } from "../../contracts/app-events";

const CLOUD_INVOCATION_PROTOCOL_VERSION = 1;
const CLOUD_INVOCATION_TOKEN_TTL_SECONDS = 30;

const OperationSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z][a-z0-9:._-]*$/);
const SchemaHashSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .nullable();
const ScopeSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9:._*-]+$/);
const BoundedIdentifierSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/);

/** Only immutable occurrence coordinates, never message content or caller-selected hints. */
const WorkloadTriggerSchema = AppEventEnvelopeSchema.pick({ type: true, subject: true, place: true });

const InvocationPayloadBaseSchema = z
  .object({
    iss: z.string().url(),
    aud: z.string().regex(/^app:[a-z][a-z0-9-]{0,79}$/),
    token_use: z.literal("invocation"),
    sub: z.string().uuid(),
    principal_type: z.enum(["user", "service_account"]),
    access_subject_type: z.enum(["user", "service_account"]),
    access_subject_id: z.string().uuid(),
    delegated_user_id: z.string().uuid().optional(),
    act: z.object({ sub: z.string().regex(/^app:[a-z][a-z0-9-]{0,79}$/) }).strict(),
    credential_kind: z.enum(["session", "oauth", "api_key", "mandate"]),
    /** Only for an app session of the mobile app, which never acts as an administrator. */
    session_kind: z.literal("app").optional(),
    credential_id: BoundedIdentifierSchema.optional(),
    oauth_client_id: z.string().min(1).max(200).optional(),
    credential_expires_at: z.iso.datetime().optional(),
    scopes: z
      .array(ScopeSchema)
      .max(100)
      .refine((scopes) => new Set(scopes).size === scopes.length, "Scopes must be unique"),
    op: OperationSchema,
    schema_hash: SchemaHashSchema,
    ver: z.literal(CLOUD_INVOCATION_PROTOCOL_VERSION),
    request_id: BoundedIdentifierSchema.optional(),
    mandate_id: z.string().uuid().optional(),
    mandate_revision: z.number().int().positive().optional(),
    workload_type: BoundedIdentifierSchema.optional(),
    workload_id: BoundedIdentifierSchema.optional(),
    workload_run: BoundedIdentifierSchema.optional(),
    workload_generation: z.number().int().positive().safe().optional(),
    workload_event: z.uuid().optional(),
    workload_trigger: WorkloadTriggerSchema.nullable().optional(),
    parent_invocation_id: z.uuid().optional(),
    jti: z.string().uuid(),
    iat: z.number().int().nonnegative(),
    nbf: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
  })
  .strict();

const validateInvocationClaims = (claims: z.infer<typeof InvocationPayloadBaseSchema>, context: z.RefinementCtx, subjectProbe = false) => {
  if (
    (claims.parent_invocation_id
      ? claims.exp <= claims.iat ||
        claims.exp - claims.iat > CLOUD_INVOCATION_TOKEN_TTL_SECONDS ||
        !claims.op.startsWith("capability.query:")
      : claims.exp - claims.iat !== CLOUD_INVOCATION_TOKEN_TTL_SECONDS) ||
    claims.nbf !== claims.iat
  ) {
    context.addIssue({ code: "custom", message: "Invocation lifetime is invalid" });
  }

  if (claims.principal_type === "user") {
    if (claims.access_subject_type !== "user" || claims.access_subject_id !== claims.sub || claims.delegated_user_id !== undefined) {
      context.addIssue({ code: "custom", message: "User invocation authority is inconsistent" });
    }
    if (claims.credential_kind === "api_key") {
      context.addIssue({ code: "custom", message: "An API key must act through a service account" });
    }
  } else if (claims.delegated_user_id) {
    if (claims.access_subject_type !== "user" || claims.access_subject_id !== claims.delegated_user_id) {
      context.addIssue({ code: "custom", message: "Delegated invocation authority is inconsistent" });
    }
  } else if (claims.access_subject_type !== "service_account" || claims.access_subject_id !== claims.sub) {
    context.addIssue({ code: "custom", message: "Service-account invocation authority is inconsistent" });
  }
  if (claims.credential_kind === "session" && claims.principal_type !== "user") {
    context.addIssue({ code: "custom", message: "A session invocation must use a user principal" });
  }
  if (claims.session_kind && claims.credential_kind !== "session") {
    context.addIssue({ code: "custom", message: "Only a session invocation has a session kind" });
  }
  if (claims.credential_kind === "session" && claims.scopes.length > 0) {
    context.addIssue({ code: "custom", message: "A session invocation cannot carry credential scopes" });
  }
  if (claims.credential_kind === "api_key" && !claims.credential_id) {
    context.addIssue({ code: "custom", message: "An API-key invocation requires credential provenance" });
  }

  if (
    claims.workload_event &&
    (claims.credential_kind !== "mandate" ||
      !!claims.workload_run ||
      !claims.workload_id ||
      !(claims.op.startsWith("capability.query:") || (subjectProbe && claims.op === "app-access.check")))
  )
    context.addIssue({ code: "custom", message: "Event visibility proofs permit only mandate-bound queries" });
  if (
    claims.workload_trigger !== undefined &&
    (claims.credential_kind !== "mandate" || claims.workload_type !== "code.version" || !claims.workload_run || claims.workload_event)
  )
    context.addIssue({ code: "custom", message: "A workload trigger requires a Code run" });
  if (
    claims.workload_generation !== undefined &&
    (claims.credential_kind !== "mandate" || claims.workload_type !== "code.version" || !claims.workload_run || claims.parent_invocation_id)
  )
    context.addIssue({ code: "custom", message: "A generation requires a direct Code run invocation" });
  const mandateFields = [claims.mandate_id, claims.mandate_revision, claims.workload_type, claims.workload_id];
  const mandateFieldCount = mandateFields.filter((value) => value !== undefined).length;
  if (
    claims.credential_kind === "mandate"
      ? mandateFieldCount !== mandateFields.length && !(subjectProbe && mandateFieldCount === 0)
      : mandateFieldCount !== 0
  ) {
    context.addIssue({ code: "custom", message: "Mandate provenance is incomplete or unexpected" });
  }
  if (claims.workload_run && !claims.workload_type) {
    context.addIssue({ code: "custom", message: "A workload run requires a mandate workload" });
  }
};

const InvocationPayloadSchema = InvocationPayloadBaseSchema.superRefine((claims, context) => validateInvocationClaims(claims, context));

export const acceptedByLastRelease = (claims: unknown): boolean => InvocationPayloadSchema.safeParse(claims).success;
