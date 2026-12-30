import type { InvocationAuthority } from "./invocation-token";

/**
 * On every answer to a call by an application that knows the forms below, also when its operation itself answers 401. An
 * application without it is older than Core, and its 401 then only says that it does not know the form of the call.
 */
export const INVOCATION_FORMS_HEADER = "x-cloud-invocation-forms";
export const INVOCATION_FORMS = "2";

/** Forms that an older application refuses: an account beside the session of its person, and the limit beside a mandate. */
const isNewForm = (authority: Pick<InvocationAuthority, "credential_kind" | "principal_type" | "sign_in_limit">): boolean =>
  authority.sign_in_limit !== undefined || (authority.credential_kind === "session" && authority.principal_type === "service_account");

/** Whether an application refused the call because it is older than Core. Every other refusal keeps its own reason. */
export const refusedAsUnknownForm = (authority: Parameters<typeof isNewForm>[0], response: Response): boolean =>
  response.status === 401 && isNewForm(authority) && !response.headers.has(INVOCATION_FORMS_HEADER);
