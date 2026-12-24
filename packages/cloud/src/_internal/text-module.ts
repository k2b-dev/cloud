/**
 * The source text of a TypeScript file imported as `import * as module from "./file.ts" with { type: "text" }`. Bun puts
 * the text into the default export. TypeScript 7.0 types such an import by the file it names, 7.1 as plain text, so take
 * it as unknown: application authors compile these sources with a compiler of their choice.
 */
export const textModule = (module: unknown, name: string): string => {
  if (typeof module !== "object" || module === null || !("default" in module) || typeof module.default !== "string")
    throw new Error(`Expected the source text of ${name}`);
  return module.default;
};
