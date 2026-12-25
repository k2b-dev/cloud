<p align="center">
  <img src="../../packages/cloud/public/logo.svg" alt="Cloud" width="96" height="96">
</p>

<h1 align="center">Cloud</h1>

Cloud is a set of web apps that an organization runs on its own servers. It is
for organizations that want to decide where their data is kept. People use it in
the browser to answer email together, share files, write notes, plan tasks and
appointments, and keep records. They sign in once and see what they have access
to. Cloud is open source, and you can add apps of your own.

![The start page of Cloud after sign-in, with made-up data. A bar on the left and a row of shortcuts open the apps. Below, one box lists today's appointments and open tasks, and another the latest notes.](readme/start-page.png)

Read on if you want to [run Cloud](#run-cloud-for-your-organization),
[build an app for it](#build-an-app-for-cloud), or
[work on its code](#work-on-the-code).

## Apps

The links lead to the documentation on [cloud.k2b.dev](https://cloud.k2b.dev/en/apps).

### Daily work

- [Mail](https://cloud.k2b.dev/en/apps/mail): answer email together, assign conversations, and follow up on replies.
- [Files](https://cloud.k2b.dev/en/apps/filesv2): keep personal and shared files, and exchange files with people outside Cloud.
- [Notebooks](https://cloud.k2b.dev/en/apps/notebooks): write shared notes and handbooks.
- [Spaces](https://cloud.k2b.dev/en/apps/spaces): plan tasks on a board and appointments in a shared calendar.
- [Grids](https://cloud.k2b.dev/en/apps/grids): keep records, such as invoices or inventory, in tables.
- [Contacts](https://cloud.k2b.dev/en/apps/contacts): keep address books and choose who can see them.
- [Assistant](https://cloud.k2b.dev/en/apps/assistant): ask Gustav, the AI assistant, to draft a reply or compare documents. It needs an AI model that the operator connects.
- [Code](docs/code-content/en/index.md): automate work with short TypeScript programs.

### Everyday tools

- [Dashboard](https://cloud.k2b.dev/en/apps/dashboard): put shortcuts and summaries on your start page.
- [Venues](https://cloud.k2b.dev/en/apps/venue): plan shifts for a staffed place and publish its opening hours.
- [Weather](https://cloud.k2b.dev/en/apps/weather): save German cities and check their forecasts.
- [Tools](https://cloud.k2b.dev/en/apps/tools): convert images and documents, generate codes, and check a connection.
- [Quotes](https://cloud.k2b.dev/en/apps/quotes): show a quote on your dashboard.

### Accounts and administration

- [Core](https://cloud.k2b.dev/en/apps/core): sign in and manage your profile. Administrators manage settings for the whole Cloud.
- [Accounts](https://cloud.k2b.dev/en/apps/accounts): see your groups, manage members, and review account requests.
- [OAuth](https://cloud.k2b.dev/en/apps/oauth): let other applications sign people in with their Cloud account.
- [Proxy Auth](https://cloud.k2b.dev/en/apps/proxy-auth): use Cloud groups to control who can open another web service behind Traefik.
- [Hosts](https://cloud.k2b.dev/en/apps/ipa-hosts): administrators manage the machines registered in FreeIPA, a directory for accounts and machines.
- [Gateway](https://cloud.k2b.dev/en/apps/gateway-ops): check which app serves an address, and look into errors.
- [Pulse](https://cloud.k2b.dev/en/apps/pulse): collect measurements and get alerts.
- [API Docs](https://cloud.k2b.dev/en/apps/api-docs): look up the HTTP interface of each app.

### Separate programs

- [Cloud Login](https://cloud.k2b.dev/en/apps/cloud-login): approve sign-ins on your phone.
- [`cld`](cli/README.md): work with Cloud from a terminal.

### Not released yet

A normal installation does not start these two apps.

- Chat: chats and channels.
- Cloud app: Cloud as an app on a phone or tablet.

## Run Cloud for your organization

You install Cloud as containers, one for each app, and you choose the apps.
Cloud needs Postgres, Valkey, and NATS JetStream. Some features need more, such
as a mail server for Mail, object storage or a Filegate server for Files, or an
AI provider for Assistant. Accounts can be kept in Cloud or come from FreeIPA. People can choose
English or German. The version is still below 1.0, so read the
[release notes](https://github.com/k2b-dev/cloud/releases?q=cloud-v) before you
update.

Start with the [deployment requirements](docs/docs/en/operations/deployment-requirements.md).
They say how to
[bring up a new installation](docs/docs/en/operations/deployment-requirements.md#bring-up-a-fresh-installation).
[What each app needs](docs/docs/en/operations/deployment-services.md) is listed
separately. Then see
[how to roll out a release](docs/docs/en/operations/build-and-deploy.md#roll-out-a-release).

## Build an app for Cloud

Your app has its own repository and container image. It uses the
[`@k2b/cloud`](../../packages/cloud/README.md) package from npm and runs with
Bun. Cloud gives it sign-in, settings, search, email, and admin pages.

Open the [Cloud app starter](https://github.com/k2b-dev/cloud-app-starter), a
to-do app, and choose **Use this template**, or follow
[Your first Cloud application](docs/docs/en/build/getting-started.md) from an
empty folder. If you work with a coding agent,
[install the Cloud skills](docs/docs/en/build/getting-started.md#work-with-a-coding-agent).

<a name="quick-start"></a>

## Work on the code

Cloud is part of the [k2b monorepo](../../README.md). The apps are in
[`services`](services). Each runs in its own container, and a gateway forwards
every request to the app that owns its address. The
[platform model](docs/docs/en/overview.md) explains this.

Start with [CONTRIBUTING.md](../../CONTRIBUTING.md) for setup, checks, and pull
requests. [Monorepo development](docs/docs/en/operations/monorepo-development.md)
lists the commands for single apps. On a development stack, sign in at
`/auth/login?method=admin` with the token `dev-admin`. Coding agents can
[read the documentation of your checkout](docs/docs/en/contributing/document-cloud-core-changes.md#use-the-local-documentation).

## License

GNU Affero General Public License v3.0 or later — see [LICENSE](../../LICENSE).

Commercial use, hosting, modification, and redistribution are permitted under
the AGPL. If you modify Cloud and let users interact with it over a network,
you must provide those users access to the corresponding source code under the
same license.

Separate commercial licenses for proprietary, reseller, managed-service,
white-label, or embedded product use are available by contacting the maintainer.
