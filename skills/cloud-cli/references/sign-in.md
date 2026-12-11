# Sign-in and profiles

`cld login` signs in with the account of the Cloud user and stores a refreshable OAuth login in a profile.

After a sign-in, `cld` offers to install the plugins that the Cloud serves. The first time, it asks where to write this skill. `--yes` accepts both defaults. `--no-plugins` skips the plugin offer.

## Sign-in forms

| Situation | Command |
| --- | --- |
| Desktop with a browser | `cld login --server <url>` |
| No browser, the Cloud user has paired Cloud Login | `cld login --server <url> --user <username or email>` |
| No browser, no Cloud Login | `cld login --server <url> --device` |
| An approved action needs the `admin` scope | Browser or `--device` with `--scope`; see [Administrator operations](administration.md) |

- `cld login <profile> --server <url>` names the profile. Without a name, `cld` uses the current profile, or `default`.
- The agent MUST tell the Cloud user to approve only the code that the terminal shows.
- The agent MUST trust the output and the exit code of `cld`, not the browser tab.
- `--scope` signs in with fewer rights. `cld login --help` lists every option.

## Browser sign-in

- `cld` offers to open the browser and receives the result on a loopback callback. `--no-open` only prints the URL.
- The Cloud user confirms on the consent page. If the browser sign-in is older than ten minutes, Cloud asks for a new sign-in first.
- If the browser denies the request, `cld` stores no login.
- If the code exchange fails with `invalid_grant`, the agent MUST run `cld login` again and MUST NOT retry the old code.
- A password reset by link, or an administrator who signs the account out everywhere, ends the sign-in.

## Device sign-in

- `cld` prints a URL and a code. The Cloud user opens the URL in a browser on another device, signs in, compares the code, and approves.
- The session of the Cloud app cannot approve the code.
- The code expires after ten minutes. A denied or expired code exits with status `1` and stores nothing.

## Cloud Login sign-in

- `--user` takes the username or the email of the Cloud user. Cloud sends the sign-in to the paired phone.
- `cld` prints six digits. The Cloud user compares them in Cloud Login, checks the listed rights and the lifetime, and approves.
- `--user` cannot be combined with `--device` or `--no-open`. Cloud Login does not approve the `admin` scope.
- The request expires after 5 minutes. Ctrl+C exits with status `130`. A denied request exits with status `1` and stores nothing.
- `cld` cannot tell whether the account exists or has a paired phone. Without an approval in time, and on a Cloud without this feature, it prints the matching `--device` command.

## Lifetime

- `--ttl` works with every sign-in form. It takes `30m`, `8h`, `2d`, or a whole number of seconds.
- `--ttl` can only shorten a login. The Cloud caps it at its session length. A Cloud without this feature refuses `--ttl`.
- `cld auth status` shows `Login expires` or `Login expired`.
- A refresh never extends the end. After the end, a command fails before it sends a request and prints the `cld login` command to use.
- Without `--ttl`, a `--user` login lasts the session length of the Cloud. Browser and `--device` logins last 90 days.

## Personal API keys

- A personal key is created in the browser at `<server>/me/security`, within ten minutes after a sign-in.
- `cld account api-keys create` cannot create a personal key with an OAuth login or with another API key. Cloud answers `BROWSER_SIGN_IN_REQUIRED` and the command prints the browser URL.
- On `REAUTHENTICATE`, the Cloud user signs in again in the browser first. The agent MUST NOT retry automatically.

## Profiles

```bash
cld profile list
cld profile use portal
cld auth status
cld logout --profile portal
cld profile rm portal
cld login --server https://cloud.example --fd0 my-cloud-refresh --fd0-scope work
```

- An OAuth profile stays bound to the server of its sign-in. `cld login <profile> --server <url>` moves it.
- A new login and `cld logout` revoke the previous refresh grant.
- `cld profile rm <name>` signs the profile out, deletes it with its installed plugins, and rewrites the module table of this skill. Plugin versions that another profile uses stay.
- `cld profile rm` refuses the current profile while other profiles exist.
- `cld profile rm` asks for confirmation. Without a terminal, it requires `--yes`. The agent MUST pass `--yes` only when the Cloud user asked to remove that exact profile.
- `--fd0` keeps the refresh token in fd0 instead of the configuration file.

## Agent profiles

- An administrator creates an agent account with `cld admin agents create <name> --profile <profile>`. The profile holds the OAuth client ID and secret of the agent.
- `cld` gets its access token through the client-credentials grant. No browser step and no refresh token exist.
- `cld --profile <profile> auth status` reports `client-credentials` and the place of the secret (`config` or `fd0:<name>`). `profile show` masks the secret.
- `logout` removes the credentials locally only. The administrator revokes the agent with `cld admin agents revoke` or rotates its secret with `cld admin agents rotate-secret`.
- A rejected credential means that the agent was disabled or its secret was rotated. `cld` reports this and does not retry.
