# Develop and verify Cloud Login

For local startup, see [README](README.md). From the repository root:

```sh
bun run --cwd apps/cloud/pwas/pwa-auth typecheck
bun run --cwd apps/cloud/pwas/pwa-auth test
bun run --cwd apps/cloud/pwas/pwa-auth build
PORT=4189 bun apps/cloud/pwas/pwa-auth/scripts/serve.ts
# In another terminal:
bun apps/cloud/pwas/pwa-auth/scripts/check-http.ts
```

The production server listens on port 3000 unless `PORT` is set. It requires
only Bun and the built `dist/` directory. Use an isolated origin for production
worker tests so they do not affect development storage.

## Push notifications

`server/` holds the optional push service: `env.ts` (VAPID configuration
registry), `push.ts` (Postgres tables, rate limits, NATS queue and delivery),
`routes.ts` (`/push/*`) and `start.ts` (startup). `scripts/serve.ts` serves the
static app and mounts the routes; the image bundles it into one file.
`src/push-worker.ts` is bundled into `sw.js` and shows notifications;
`src/push.ts` and `src/Notifications.tsx` own permission, subscription and
the settings UI. The development server has no push routes, so the app shows
notifications as not supported there.

The service test runs against a fresh `_test` database and NATS, and delivers
through the real Web Push transport to a local fake push service:

```sh
CLOUD_TEST_DATABASE_URL=postgres://…/<name>_test CLOUD_TEST_NATS_SERVERS=nats://127.0.0.1:4222 \
  CLOUD_TEST_NATS_CREDS_FILE=/path/to/cloud/.local/nats/test.creds bun test apps/cloud/pwas/pwa-auth/server/push.integration.test.ts
```

`CLOUD_TEST_NATS_CREDS_FILE` is the absolute path of `.local/nats/test.creds` in
the checkout that runs the development stack.

It never contacts a real push service. Real delivery to iPhone, Android and
desktop browsers still needs device acceptance with a deployed HTTPS origin.

## UI and language

Use public `@k2b/ui` controls and tokens. English and German messages live in
`src/i18n.ts`, using Cloud's `i18n.define()` pattern and the inherited UI locale.
The menu groups account management, settings, notifications, and installation.
Sign-ins and Actions open as a sheet on phones and as a centered dialog from
tablet width (48rem), through `bottomSheetAdaptiveOptions`. A sign-in shows when
it started (its `createdAt`, on the device clock) and its code in groups of three,
and requires an explicit choice after comparing it.
Terminal sign-ins also show the client name in the title, the Cloud host, the
login lifetime and every scope in plain words (unknown codes verbatim).
A browser sign-in from a Cloud that announces `login-context` shows who asks
above the code: browser and system, approximate place and network operator
(only when GeoIP knows the address), the same-address hint, the start time and the known-browser
line, then Core's `hint` or `warn` note. `warn` makes **Deny** the main button
and keeps a denial in place. The rows are a snapshot of the request the sheet
opened with. A request without `context` shows the earlier sheet.
`src/decision.browser-harness.ts` holds a fixture per state;
`src/decision.browser.test.ts` checks that the sheet and the dialog keep their
height when an ending or the offline note replaces part of the request. The image build has no
browser and skips `*.browser.test.*`; the gate runs them in Chromium and WebKit.
Each Cloud card has one status line. While a request waits, the whole card is
one button over the card (`.auth-cloud__open`) that opens the oldest request;
the info button lies above it. `src/cards.browser.test.ts` checks the line,
the targets, the reload and that the pending glow moves nothing; with
`CLOUD_PWA_AUTH_SHOTS=<dir>` it also saves every state. Actions open a review
only on a tap or a tapped notification. A tap loads a fresh SDK-checked view
first and opens the review only with it, so it never grows after its first
frame; a load failure becomes the card's **Approval not loaded** line. A tapped notification names its
Cloud and loads the Action directly, also when the inbox left it out. The
review renders app text without HTML or links and arms approve/deny after
500 ms. Every ending of an Action (approved, denied, **Not applied** for HTTP
409, **Not confirmed** for an uncertain result, **Expired**) and of a sign-in
(**Not confirmed**, **Expired**, and **Denied** after a warning) replaces the request in place at the same
height, with a focused **Done** button. A 409 also removes the request from the card. An uncertain result
is never sent again, including from another tab. Language and theme
preferences are local.

New vaults use one local method without a PIN prompt. Legacy PIN installs
verify their PIN with the existing backoff, then atomically replace all
protection methods with one checked local method. Their encrypted records
remain intact. Passkey-only installs stay unsupported and offer explicit reset.
There are no app-lock timers or PIN setup/change controls.

## Browser verification

`test/server.ts` uses the real Cloud service and HTTP routes with two issuers.
It refuses any database/cache outside the dedicated loopback test endpoints.
Run the existing guarded platform integration suite first to migrate that test
DB and initialize its test signing key. Then start the fixture with the same
`APP_ID=core`, `CLOUD_APP_APPROVAL_TEST=1`, `DATABASE_URL` and `REDIS_URL`:

```sh
bun test packages/cloud/src/services/app-approval.integration.test.ts
bun run apps/cloud/pwas/pwa-auth/test/server.ts
```

The database must be `cloud_app_approval_test` on `127.0.0.1:55449`; the isolated
cache must be on `127.0.0.1:56399`. The fixture binds only `43220` and `43221` on
loopback and expects this PWA on port `4178`. Never deploy the fixture.

`test/browser-flow.js` is a Playwright CLI `run-code` function. With both servers
running, execute it in an isolated browser session. It creates and closes its
own context and exercises real pairing, reload recovery, non-exportability,
two-Cloud isolation, decisions, lost-response protection across tabs, independent
failures, foreground polling and revocation. It creates disposable test accounts
when the fixture starts. Tests never enable a live Cloud installation.

`test/qr-flow.js` runs the real worker decoder over a synthetic camera stream
with QR images from `test/fixtures/`. These encode a transport-only pairing with
no backend enrollment and a non-pairing URL. The test checks decoding without
automatic trust, invalid QR input, permission denial, late permission resolution,
stop, page hiding and page exit. It never opens a physical camera.

Physical camera scanning, installed iOS/Safari and Android same-device handoff still
need device acceptance. Desktop browser tests do not establish those guarantees.

`test/auto-unlock.js` checks pairing without PIN setup and direct opening after
reload or window activation. `test/vault-errors.js` checks explicit legacy and
corrupt-data reset, failed setup, and staying open after background/inactivity.
Account, UI, native and real-service browser flows use local vaults directly.

`test/vault-flow.js` seeds a real PIN-protected SDK vault with an encrypted
connected Cloud. It checks wrong-PIN rejection and backoff, one-time migration,
preserved connections, and reopening after reload without a PIN. Before running
it through Playwright CLI, bundle the test-only SDK entry:

```sh
bun build apps/cloud/pwas/pwa-auth/test/vault-sdk.ts --target browser --outfile /tmp/cloud-login-test-sdk.js
```

The flow intercepts a fixture-only URL to load that bundle; it is never shipped
with Cloud Login. Its Cloud requests are intercepted too, so it needs only the
isolated PWA origin. The real-service browser flow still needs the dedicated
fixture stack above.

Run behavior tests separately with the repository's browser conditions and
Solid DOM preload, for example:

```sh
bun test --conditions=browser --preload ./packages/ui/test/solid-dom-preload.ts apps/cloud/pwas/pwa-auth/src/Clouds.behavior.test.tsx
```

`test/native-flow.js` checks mobile target sizes, Back/Close behavior and theme
initialization while the app module is blocked. Manifest screenshots are real
390×844 captures of the welcome and pairing views plus a 1280×720 desktop view.

To verify a production worker without affecting the dev origin, run a production
build, then `bun run apps/cloud/pwas/pwa-auth/test/offline-server.ts`. This loopback-only
fixture serves a private snapshot on `127.0.0.1:4179` and simulates two releases.
Run `test/offline-flow.js` with Playwright CLI. It checks offline startup, a
static-only cache, waiting updates, and activation after old windows close.
Playwright blocks network access separately from its simulated offline indicator.
Stop the fixture after testing; never deploy it.

## Icons

The build extracts literal Tabler names from all emitted JavaScript chunks and
subsets the existing font using `subset-font`. It keeps Tabler's public CSS
classes without shipping the whole icon catalog. Use literal icon names in this
app so they remain discoverable by the build. The build also copies the one-em
icon box from `@k2b/ui/icons/tabler.css`: the inlined font can still decode
after the first frame, and until then each icon already has its final width.

`ti ti-cloud-lock-open` comes from Tabler 3.46.0 (MIT). `public/favicon.svg`
was generated with the repository's Cloud favicon renderer in
`packages/cloud/scripts/app-favicon.ts`, including its light/dark gradient.
`public/icons/app-icon.svg` contains the same mark on a fixed light background
with inset space for Home Screen masks. Keep the Tabler license with the icons.

Regenerate the checked-in PNGs with librsvg:

```sh
rsvg-convert -w 192 -h 192 public/icons/app-icon.svg -o public/icons/icon-192.png
rsvg-convert -w 512 -h 512 public/icons/app-icon.svg -o public/icons/icon-512.png
rsvg-convert -w 180 -h 180 public/icons/app-icon.svg -o public/icons/apple-touch-icon.png
```
