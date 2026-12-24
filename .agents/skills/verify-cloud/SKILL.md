---
name: verify-cloud
description: >
  Try a change to this repository in the running Cloud and record evidence: start a stack of your own, check that it
  runs your code, load made-up data, sign in, act like a person, record a video and a picture, clean up. Use it before
  you say that a change works, and to show a bug before and after its fix.
metadata:
  internal: true
---

# Verify Cloud

You need Bun 1.4.4 or newer, Docker with Compose v2, and about 67 GB of free disk space for Docker, because NATS
reserves it. Run every command from the root of a clone or Git worktree that nobody else uses: each one gets its own
project name, ports, database and volumes, so several can run side by side.

## Start

```bash
bun install --frozen-lockfile && bun run --cwd packages/ui build
bun run playwright install chromium            # once per machine; a new Linux also needs --with-deps
bun run dev:instance start <app...>            # the apps you changed, for example: notebooks mail
```

This builds and starts the infrastructure, the gateway, Core, Dashboard and the named apps, waits until they are
ready, and prints the address. The first time takes several minutes. Apps are named like their folder in
`apps/cloud/services`. Run it again to add an app, or when a download breaks off.

## Check the version

```bash
bun run dev:instance check
```

It fails when an app holds other code than your checkout or started before your last edit, and names the command that
fixes it. Containers do not notice an edit by themselves.

## Load made-up data

```bash
bun run dev:seed
```

It fills the running apps among Notebooks, Spaces, Grids and Mail, and leaves alone what is already there.

## Sign in

`dev:record` signs in by itself, as the local administrator. In a browser of your own, open
`/auth/login?method=admin` and enter the token `dev-admin`.

## Act and record

```bash
bun run dev:record /app/notebooks --steps .agents/skills/verify-cloud/steps/notebooks.ts
```

It writes `video.webm` and `page.png` to `.local/verify/` and fails when a step, the page or the server fails. A
failed step prints what the page shows, which names what the next try can click. `--width 390` is a phone, where the
navigation differs, so the steps may need other clicks. `--help` lists the rest. Look at the picture and the video
yourself before you hand them on.

The five features people use most:

| Feature | Path | Steps file in `.agents/skills/verify-cloud/steps/` | It works when |
| --- | --- | --- | --- |
| Sign-in | `/auth/login?method=admin`, with `--signed-out` | `sign-in.ts` | the Dashboard greets Admin |
| Notebooks | `/app/notebooks` | `notebooks.ts` | the line typed into the note is there after a reload |
| Spaces | `/app/spaces` | `spaces.ts` | the new task is there after a reload and leaves the list when it is checked off |
| Grids | `/app/grids` | `grids.ts` | the saved record is in the table when it is opened again |
| Mail | `/app/mail` | `mail.ts` | the reply is there as a draft after a reload |

For your own change, write a steps file like these: act as a person does, then wait for what proves the result. A
reload proves that it was saved.

To look without changing anything, add `--read-only`. It drops every request but `GET`, `HEAD` and `OPTIONS`, and
every message the page sends over a WebSocket, because the editors save through it.

## Show the version before a change

Commit your work, then put the code and the dependencies of the apps back to the old state and record it on the same
data. Your steps files stay. The old `package.json` may lack the commands above, so call the scripts directly:

```bash
old=$(git merge-base HEAD origin/main)
git restore --source "$old" --staged --worktree -- apps/cloud/services packages patches styles.css bun.lock '*package.json'
bun scripts/dev-instance.ts start <app...> && bun scripts/dev-instance.ts check
bun scripts/dev-record.ts <path> --steps <file> --out .local/verify/before
git restore --source HEAD --staged --worktree -- apps/cloud/services packages patches styles.css bun.lock '*package.json'
```

Start the apps again to get back to your version. When your change migrates the database, record "before" first:
migrations only run forward.

## Clean up

```bash
bun run dev:instance remove
```

It deletes this checkout's containers, volumes, network and built images, and nothing else. Your recordings stay, and
so do the downloaded images and the build cache, which every stack on the machine shares.
Never stop or prune what you did not start.
