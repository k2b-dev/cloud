import { type CapabilityCodeDefinition, codeOwnerLookup } from "@k2b/cloud/contracts";

/** Schema and declaration example from Code owner lifecycle. The owning app supplies the permission-aware Query. */
export const code = { owners: ["item"], ownerLookup: "code.owner.lookup" } satisfies CapabilityCodeDefinition;
export const lookupSchemas = {
  input: codeOwnerLookup.input,
  data: codeOwnerLookup.data,
};
