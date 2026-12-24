import { createSignal } from "solid-js";

// Rules the person removed on this page. A message snapshot can still list them until the server sends a new one, and a
// message body mounts again when its format changes. Removed rule ids never return, so one page-wide set keeps every
// open or remounted message from loading images through them. Only the browser writes it.
export const [revokedRuleIds, setRevokedRuleIds] = createSignal<ReadonlySet<string>>(new Set());
