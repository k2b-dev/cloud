import type { InvocationAuthority } from "./invocation-token";

type MandateIdentity = {
  subject: { type: "user" | "service_account"; id: string };
  /** The person whose rights count, or null for an account with rights of its own. */
  personId: string | null;
};

/**
 * Who acts under a mandate, and whose access counts. An account that acts with all rights of its person stays the one who
 * acts, while the access is that of the person. The policy of the mandate is the limit, so there are no scopes.
 */
export const mandatePrincipal = ({ subject, personId }: MandateIdentity) => ({
  sub: subject.id,
  principal_type: subject.type,
  ...(subject.type === "service_account" && personId !== null
    ? { access_subject_type: "user" as const, access_subject_id: personId, delegated_user_id: personId }
    : { access_subject_type: subject.type, access_subject_id: subject.id }),
  credential_kind: "mandate" as const,
  scopes: [] as string[],
});

export const invocationAuthorityFromMandate = (
  authority: MandateIdentity & {
    mandateId: string;
    mandateRevision: number;
    workloadType: string;
    workloadId: string;
    trigger?: InvocationAuthority["workload_trigger"];
  },
): InvocationAuthority => ({
  ...mandatePrincipal(authority),
  mandate_id: authority.mandateId,
  mandate_revision: authority.mandateRevision,
  workload_type: authority.workloadType,
  workload_id: authority.workloadId,
  ...(authority.trigger !== undefined ? { workload_trigger: authority.trigger } : {}),
});
