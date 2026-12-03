// The bundle test's baseline: a page that shows formatted Markdown and nothing else (field.bundle.test.ts).
import { Prose } from "@k2b/ui/v2";

(globalThis as { k2Prose?: unknown }).k2Prose = Prose;
