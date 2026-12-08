import { createMemo } from "solid-js";

// The guard's own check for an island that @k2b/ssr builds for a test page: a memo outside any owner as its module
// loads, which the launcher's guard must make a page error (follow-up of #5338).
createMemo(() => 0);

export default function Ownerless() {
  return null;
}
