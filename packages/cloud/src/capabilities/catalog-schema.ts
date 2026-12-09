// The catalog schema alone: a dynamic import of it keeps the namespace small, so the capability contracts a page
// imports statically stay tree-shaken (#3504).
export { CapabilityCatalogSchema } from "../contracts/capabilities";
