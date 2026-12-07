import { expect, test } from "bun:test";
import { accountSourceIssues } from "@k2b/cloud/contracts";
import { compileCapabilities } from "../../../scripts/fixtures/code-platform";
import { freeipaCapabilities } from "./capabilities";

test("Core accepts the FreeIPA account source: its sign-in Actions match the contract and only Core may call them", () => {
  const { manifest } = compileCapabilities("freeipa", freeipaCapabilities);
  expect(manifest.accountSource).toEqual({
    title: "FreeIPA",
    signIn: { verify: "signin.verify", changeExpired: "signin.change-expired" },
  });
  expect(accountSourceIssues(manifest)).toEqual([]);
});
