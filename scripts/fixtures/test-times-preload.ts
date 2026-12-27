/**
 * Preload of `scripts/run-tests.ts`, given in `BUN_OPTIONS` so that a `bun test` which a test starts itself times its
 * tests too. Every other process that inherits the variable is left alone.
 */
import { testTimesEnv } from "./test-times";
import { observeTestWork } from "./test-work";

if (process.env[testTimesEnv] && /\.(test|spec)\.[tj]sx?$/.test(Bun.main)) observeTestWork();
