# Cloud

Cloud is an open-source platform of independently deployed applications that an
operator runs on their own infrastructure. This repository also holds the libraries it
is built on and two standalone web apps.

Read first:

- [CONTRIBUTING.md](CONTRIBUTING.md): folders, setup, checks, release entry, pull request.
- The skill [`cloud-dev`](skills/cloud-dev/SKILL.md) for every change to Cloud, and
  [`cloud-ui`](skills/cloud-ui/SKILL.md) for pages and browser code. Built-in and
  third-party applications follow the same contract.
- [Document Cloud core changes](apps/cloud/docs/docs/en/contributing/document-cloud-core-changes.md):
  which page describes what you change, and how to search the local documentation.

## Software factory

The skill [`software-factory`](https://github.com/k2b-dev/software-factory) defines the
roles, the terms, and the way from an issue to `main`. Rules in this file take precedence.

- **Who you work for:** the roles and `gh-agent` are for the maintainer's agents. If you
  help anyone else, follow CONTRIBUTING.md and use that person's own GitHub account.
- **Roles:** the product lead is the maintainer of this repository, who is also the only
  client. The project lead is the T3 thread "Cloud · Projektleitung", the dispatcher
  "Cloud · Bauleitung".
- **GitHub:** the maintainer's agents use `gh-agent` for everything. It is `gh` with the
  agents' own account. Never use a person's account, because it may bypass the rules of
  `main`. Only two things go through `gh` instead: private security reports, and repository
  settings after the maintainer said yes to exactly that setting. Everything else on GitHub
  is public: write no names of people or customers, host names, local paths, or real data.
  A new issue that did not come from a form gets the labels `new` and `bug` or `feature`.
- **While building:** run the format, typecheck, and test commands from
  [Make a change and check it](CONTRIBUTING.md#make-a-change-and-check-it) for every folder
  you changed. Do not open a draft, because its `gate` always fails.
- **Evidence:** show a changed screen in a real browser, in light mode, 1440 and 390 px
  wide. See [Browser testing](apps/cloud/docs/docs/en/contributing/testing-browsers.md).
  To start, use and record the applications you changed, follow the skill
  [`verify-cloud`](.agents/skills/verify-cloud/SKILL.md).
- **Critical changes** need an approval of exactly the commit that lands.
  [`factory.json`](factory.json) lists the paths of these kinds: the `AGENTS.md` and
  `CLAUDE.md` of every folder, the
  workflows, and the scripts that decide what is checked, tested, and released; sign-in,
  accounts, sessions, and identity, including the sign-in pages of Core, the vault of Cloud
  Login, the credential of an application process, and child invocations; permissions and
  approvals, including the files of an application that decide access; the whole gateway;
  secrets and service accounts, including those of Code projects; migrations of stored
  data. Of the repository checks in `scripts/checks/`, only those that
  guard CI (`ci-*`) are critical. Screens, texts, and commands for access are not, because
  the server decides, unless they lie in a folder that the list names as a whole, such as
  the access dialogs in `packages/cloud/src/access/`. If no path matches such a change, say
  so in the pull request.
- **Who approves:** the approver of the factory run approves a critical change; the skill
  `software-factory` says how. The project lead decides instead in these cases:
  - a doubt remains, or the approver cannot prove that the change is safe;
  - rules, issues or earlier decisions contradict each other;
  - a business rule changes, and no decision in the issue says so;
  - someone gets more rights or access;
  - a migration changes or deletes existing data;
  - the rules for critical changes, reviews, approvals or the queue change.

  The project lead also approves the release pull request and every critical change that no
  factory run handles, such as a fix in a private security advisory.
- **Breaking changes** need a yes from the product lead before they are built.
- **Release:** the [release process](apps/cloud/docs/docs/en/contributing/release-process.md#decide-on-a-release)
  says who decides. It replaces the go for a deploy. Never create or move a tag.

## What needs judgment

Checks enforce most rules, and `bun scripts/check.ts --help` lists them. These need you:

- Name the lowest layer that owns the behavior before you choose files. Protections that
  the platform supplies are on by default; an application never has to switch them on.
- Public exports, their types, and their tests are the contract. Real applications are only
  examples.
- The platform supplies mechanisms, and the application decides what to store, share, and
  suggest. Do not build a second way beside a mechanism that exists.
- Search every caller before you change or delete a contract, including the CLI, skills,
  and documentation. Change a shared look in the shared part and in every place that
  shows the old one. Do not keep the old look as a variant.
- A new or rebuilt screen needs an approved mockup. The approval is a decision in the issue
  before it becomes `ready`.
- Before you call a change done, name the boundaries it touches: routing, identity and
  access, public contract, server and browser, text and locale, data and effects, shared
  UI, release. `cloud-dev`, `cloud-ui`, and
  [the conventions](apps/cloud/docs/docs/en/conventions/index.md) hold their rules.
- Build nothing in advance: no unused hooks or options, aliases, compatibility paths,
  placeholders, or side cleanups. Do not silence a type error with a cast; fix the type.
- Change an identity, permission, lifecycle, data ownership, or deployment boundary only
  when the issue asks for it.
- When people notice a difference, its documentation page changes in the same pull request.
- Leave other people's uncommitted work alone. Start a development stack of your own with
  the skill `verify-cloud`, and stop only what you started.
