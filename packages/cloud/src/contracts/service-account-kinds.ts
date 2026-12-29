/**
 * Whether an account has one of the two stored kinds of an account of the organization. Apps that do not read the owner
 * yet use it; both kinds go with the last wave of #6930.
 *
 * A leaf module without imports, so browser code can use it through `@k2b/cloud/contracts/service-account-kinds`
 * without pulling the contract schemas into its bundle.
 */
export const isAgentServiceAccountKind = (kind: string | null | undefined): kind is "agent" | "standalone" =>
  kind === "agent" || kind === "standalone";
