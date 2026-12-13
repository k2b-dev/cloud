import { sql } from "@k2b/cloud";
import { CODE_CHECK_LIMITS } from "@k2b/cloud/code";
import type { codeOwnerProjectInstall } from "@k2b/cloud/contracts";
import type { z } from "zod";
import { type CodeContext, CodeDataError, readCodeOwner } from "./access";
import { codeAuthoringServices } from "./authoring";
import { createCodeResourceContext, requireCodeEdit } from "./permissions";
import { codeAuthor, codeSourceHash } from "./store";
import { CodeVersionError, listCodeVersions } from "./versions";

/** Reuses authoring's live owner checks, runner check and immutable submission; never grants, approves or activates. */
export async function installCodeOwnerProject(input: z.infer<typeof codeOwnerProjectInstall.input>, outer: CodeContext) {
  // One live owner read for this operation, reused by the authoring contract and its one child Query.
  const context: CodeContext = { ...outer, ownerReaderAnswer: null };
  codeAuthor(context);
  const owner = { kind: "resource" as const, ref: input.owner };
  const answer = await readCodeOwner(owner, context);
  if (!answer?.admin) throw new CodeDataError("NOT_FOUND", "Code owner not found.");
  const ownerContext: CodeContext = { ...context, ownerReaderAnswer: { ref: input.owner, ...answer } };
  if (
    Object.keys(input.files).length > CODE_CHECK_LIMITS.files ||
    Object.values(input.files).reduce((bytes, source) => bytes + Buffer.byteLength(source), 0) > CODE_CHECK_LIMITS.sourceBytes ||
    !Object.hasOwn(input.files, input.entry)
  )
    throw new CodeDataError("BAD_INPUT", "Invalid Code project source.");
  const find = async () =>
    (
      await sql<{ id: string }[]>`SELECT id FROM code.codes WHERE owner_kind='resource'
    AND owner_type=${input.owner.type} AND owner_id=${input.owner.id} AND state<>'deleting'`
    )[0]?.id;
  let codeId = await find();
  if (!codeId) {
    try {
      codeId = (await codeAuthoringServices.init({ owner, title: input.title }, ownerContext)).config.codeId;
    } catch (error) {
      if (!(error instanceof CodeDataError) || error.code !== "CONFLICT") throw error;
      codeId = await find();
      if (!codeId) throw error;
    }
  }
  const resolved = createCodeResourceContext(ownerContext);
  await requireCodeEdit(codeId, resolved);
  const existing = async () => {
    const latest = (await listCodeVersions({ codeId, limit: 1 }, resolved)).items[0];
    if (!latest) return null;
    if (latest.version.sourceHash !== codeSourceHash(input.files, input.entry))
      throw new CodeDataError("CONFLICT", "The owner already has different Code. Its source was kept.");
    return { codeId, versionId: latest.version.id };
  };
  const receipt = await existing();
  if (receipt) return receipt;
  try {
    const saved = await codeAuthoringServices.submit({ codeId, entry: input.entry, files: input.files, baseVersionId: null }, resolved);
    return { codeId, versionId: saved.submission.version.id };
  } catch (error) {
    if (error instanceof CodeVersionError && error.code === "code_version_conflict") {
      const saved = await existing();
      if (saved) return saved;
    }
    throw error;
  }
}
