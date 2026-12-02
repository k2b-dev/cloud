/** A host has established that credentials are missing, expired or rejected. */
export type CloudCliAuthRequiredError = Error & { readonly code: "cloud_cli_auth_required" };

/** Structural detection also works across independently bundled hosts and modules. */
export const isCloudCliAuthRequired = (error: unknown): error is CloudCliAuthRequiredError =>
  error instanceof Error && "code" in error && error.code === "cloud_cli_auth_required";
