## Summary

<!-- What was the problem, and what changes for a Cloud user, operator, or application author? -->

<!-- "Refs #n" if a part of the issue stays open; without an issue, one line that says why. -->
Closes #

## Evidence

<!-- For each acceptance criterion: what you did and what you saw. Pictures in light mode, with demo data only. Name what you could not check. -->

## How do we prevent this next time? (guard: check/test/convention, or why none)

<!-- A fix also adds its own apps/cloud/docs/docs/en/contributing/lessons/YYYY-MM-DD-<unique-slug>.md. Do not edit the shared lessons-learned.md page. -->

## Checklist

- [ ] The title is a Conventional Commit: `type(scope): outcome`
- [ ] A `.changeset/` entry names what the change ships and says what changes for its users (`bun scripts/check-changeset.ts` tells whether one is needed; a breaking change needs a yes from the maintainer before it is built)
- [ ] Each touched package's typecheck and `bun run test --filter <package>` pass (integration with `CLOUD_TEST_*` when server code changed; full `bun run check` and `bun run test` when repository checks, the build or test system, or many packages changed)
- [ ] Documentation updated under `apps/cloud/docs/docs/en`, or `docs: n/a`
