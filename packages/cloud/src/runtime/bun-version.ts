/** The native SQL queue contract is verified from this stable Bun release. */
export const assertSupportedBun = (version = Bun.version): void => {
  if (!Bun.semver.satisfies(version, ">=1.4.4"))
    throw new Error(`Cloud requires Bun >=1.4.4 for bounded SQL pool acquisition; running ${version}`);
};
