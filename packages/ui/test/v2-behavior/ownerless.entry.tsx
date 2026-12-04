import { createMemo } from "solid-js";
import { mount } from "./mount";

// The guard's own check: a memo outside any owner before the mount, which every v2 browser test must fail on.
createMemo(() => 0);
mount(() => null);
