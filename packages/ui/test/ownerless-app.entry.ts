import { createMemo } from "solid-js";

// An app harness's own entry, built with a plain `Bun.build` as the apps build theirs: a memo outside any owner, which
// the browser test bundles of every app must fail on (follow-up of #5338).
createMemo(() => 0);
