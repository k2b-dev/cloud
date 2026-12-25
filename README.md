# k2b monorepo

This repository contains the k2b projects: Cloud, three standalone web apps, and the TypeScript libraries they use. All of them are open source.

## Products

| Product | What it is |
| --- | --- |
| [Cloud](apps/cloud/README.md) | A set of web apps for organizations, with mail, files, notebooks, calendars, tables, and an AI assistant. You run it on your own servers and can add your own apps. |
| [Cloud CLI](apps/cloud/cli/README.md) | `cld`, the command line program for working with a Cloud installation. |
| [Cloud Login](apps/cloud/pwas/pwa-auth/README.md) | A web app for your phone that approves sign-ins to Cloud. |
| [Cloud website](apps/cloud/docs/README.md) | The source of [cloud.k2b.dev](https://cloud.k2b.dev/en), with the documentation of Cloud and `@k2b/ui`. |
| [Notes](apps/notes/README.md) | A website for writing notes in the browser and sharing them by link, without an account. It has not been launched yet. |
| [Speedtest](apps/speedtest/README.md) | A website and a command line program that measure an internet connection. |
| [Tools](apps/tools/README.md) | A website with small tools that run in the browser, such as a color converter and QR codes. It has not been launched yet. |

## Libraries

| Package | What it is | License |
| --- | --- | --- |
| [`@k2b/ui`](packages/ui/README.md) | SolidJS components for forms, content, and application layouts. | AGPL-3.0-or-later |
| [`@k2b/editor`](packages/editor/README.md) | A Markdown editor for SolidJS. | AGPL-3.0-or-later |
| [`@k2b/ssr`](packages/ssr/README.md) | Server-side rendering for SolidJS on Bun, with interactive islands. | MIT |
| [`@k2b/stdlib`](packages/stdlib/README.md) | TypeScript functions for dates, money, finance formats, encryption, files, and text. | ISC |
| [`@k2b/cloud`](packages/cloud/README.md) | The library for building your own apps for Cloud. | AGPL-3.0-or-later |

The libraries are published on npm. Each one has a `CHANGELOG.md` in its folder. The products share one version, and their changes are in the [Cloud changelog](apps/cloud/CHANGELOG.md).

## Get started

- **Run Cloud for your organization.** Start with the [deployment requirements](apps/cloud/docs/docs/en/operations/deployment-requirements.md). Images and versions are listed in the [Cloud releases](https://github.com/k2b-dev/cloud/releases?q=cloud-v).
- **Build an app for Cloud.** You do not need this repository. Follow [Your first Cloud application](apps/cloud/docs/docs/en/build/getting-started.md).
- **Use a library.** Install it from npm as its README shows.
- **Work on the code.** Start Cloud on your computer as shown below.

You need [Bun](https://bun.sh) 1.4.4 or newer, Docker, and Docker Compose v2.

```bash
git clone https://github.com/k2b-dev/cloud.git
cd cloud
bun install --frozen-lockfile
bun run dev
```

Then open `http://localhost:3000`. The [Cloud README](apps/cloud/README.md#quick-start) has the sign-in for development and the commands for the other Cloud apps. The READMEs of Notes, Speedtest, Tools, and the Cloud website say how to start them.

## Get help or report something

| You want to | Go to |
| --- | --- |
| Ask a question | [Discussions](https://github.com/k2b-dev/cloud/discussions/categories/q-a) |
| Report a bug | [Bug form](https://github.com/k2b-dev/cloud/issues/new?template=bug.yml) |
| Request a feature or an improvement | [Feature form](https://github.com/k2b-dev/cloud/issues/new?template=feature.yml) |
| Report a security vulnerability | [Private report](https://github.com/k2b-dev/cloud/security/advisories/new). Please do not open a public issue. The [security policy](SECURITY.md) says what happens next. |
| Contribute a change | [CONTRIBUTING.md](CONTRIBUTING.md) |

Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

The code is licensed under the GNU Affero General Public License v3.0 or later, see [LICENSE](LICENSE). `@k2b/ssr` (MIT) and `@k2b/stdlib` (ISC) have their own licenses. The [Cloud README](apps/cloud/README.md#license) explains what the AGPL means for using and hosting Cloud, and how to get a commercial license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists included third-party work.
