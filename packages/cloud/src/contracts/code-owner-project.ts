import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";

/** Portable source only. Owners, accounts, target grants and activation never travel with a template. */
export const CodeSourceFilesSchema = z.record(
  z
    .string()
    .min(1)
    .max(512)
    .refine(
      (path) =>
        !path.startsWith("/") &&
        !/[\\\u0000-\u001f\u007f]/.test(path) &&
        path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
      "Expected a relative source path",
    ),
  z.string(),
);
export const CodeProjectSourceSchema = z.strictObject({
  entry: z.string().min(1).max(512).describe("Relative entry path present in files."),
  files: CodeSourceFilesSchema.describe("Complete relative-path source files for the project."),
});
export type CodeProjectSource = z.infer<typeof CodeProjectSourceSchema>;

/** Save a resource's first checked version. Repeating identical source reads the receipt; different saved source refuses. */
export const codeOwnerProjectInstall = {
  input: CodeProjectSourceSchema.extend({
    owner: CloudResourceRefSchema.describe("Resource managed by the caller that owns this project."),
    title: z.string().min(1).max(200).describe("Initial human-readable project title."),
  }),
  data: z.strictObject({ codeId: z.string(), versionId: z.uuid() }),
};
