# Sign-in and profiles

Use `cld login NAME --server URL --no-plugins` for a personal OAuth login. A successful login selects that profile. Without a name, login uses the global profile flag, the selected profile or `default`. Check the destination first. A new login can replace its credentials.

`--no-plugins` skips the plugin offer. The separate skill target prompt can still appear. Avoid `login --yes` unless the user approved both plugin installation and the default skill target.

## Sign-in forms

| Situation | Option to add |
| --- | --- |
| Local browser | None, or `--no-open` to print the URL |
| Paired Cloud Login | `--user USERNAME_OR_EMAIL` |
| Browser on another device | `--device` |
| Approved action requiring `admin` | Browser or device with `--scope`. See [Administrator operations](administration.md). |

Ask the person to approve only the matching code. Check the terminal result. A browser page alone cannot confirm the exchange.

`--scope` replaces the default `openid profile email offline_access read write`. Keep `offline_access` because login requires a refresh token. Keep `read` for served plugins.

## Browser sign-in

- Cloud requires a confirmed browser sign-in within the last ten minutes. Follow the confirmation prompt if it is older.
- If the exchange fails with `invalid_grant`, start a fresh login. Never reuse the code.
- A password reset by link or an administrator signing the account out everywhere ends the login.

## Device sign-in

- `cld` prints a URL and a code. The Cloud user opens the URL in a browser on another device, signs in, compares the code, and approves.
- The code expires after ten minutes. On denial or expiry, `cld` exits with status `1` and stores no new login.

## Cloud Login sign-in

- Do not combine `--user` with `--device` or `--no-open`. Cloud Login cannot approve `admin`.
- Compare all six digits and review the scopes and lifetime. The request expires after five minutes. A denial stores no new login.
- If pairing is unavailable or the request expires, check the suggested device command against the intended profile and scopes.

## Lifetime

- Browser and device logins default to 90 days. Cloud Login defaults to the session length, up to 90 days.
- `--ttl` can shorten any flow. Cloud caps it at the shorter of the session length and 90 days. Use positive seconds or a duration such as `30m`, `8h` or `2d`.
- Refresh does not extend the end. Check `auth status --json` for `loginExpiresAt`. After expiry sign in again.

## Personal credentials

- Creating a service account for oneself, creating or replacing its API key and changing SSH keys require a browser sign-in confirmed in the last ten minutes. No `cld` command does it. Send the person to `/me/security?view=keys`; `cld account service-accounts list` prints the full address.
- `cld account service-accounts` has `list`, `remove-key` and `delete`. `remove-key` ends the key and keeps the account with its access. Nobody can sign in with it until it gets a new key, but its mandates go on, because they do not use the key. `delete` ends all of it and cannot be undone. After both, an email that was scheduled with the key is not sent and goes back to the drafts when it is due, without a message; say so before you run them. Use the account ID from `list --json`, and pass `--yes` only for exactly the removal that the person requested.
- `status: "disabled"` in `list` means that an administrator disabled the account. Only an administrator can enable it.
- On `BROWSER_SIGN_IN_REQUIRED` use the browser. On `REAUTHENTICATE` sign in again there. Never retry automatically.

## Profiles

- Use a separate profile for each Cloud and account. OAuth credentials are bound to their server. Logging in to another server under an existing name can retain its plugin choices.
- Use `--fd0 NAME --fd0-scope SCOPE` at login to store the refresh token in fd0.
- Use `cld logout --profile NAME`. Login and logout attempt to revoke the previous OAuth refresh grant. Check warnings. Logout can remove local credentials despite failed revocation. Logout preserves tokens configured with `profile set`. A successful OAuth login removes the profile's token, token file, token command and fd0 token configuration.
- `cld profile rm NAME` signs out and removes the profile and its plugin lock. Select another profile first if others exist and this one is current. Without a terminal, removal requires `--yes`. Use it only for the exact removal requested.

## Profiles of service accounts

- An administrator provisions client credentials with [Administrator operations](administration.md). The profile uses the client-credentials grant without a browser or refresh token.
- `cld --profile NAME auth status --json` shows `kind: "client-credentials"` and `clientSecretStorage` (`config` or `fd0:NAME`).
- Verify the actor through `GET /api/identity`. A service account has `kind: "service_account"`. The user-backed `account whoami` route can reject it.
- Logout removes the credentials locally. An administrator can disable the account with `admin service-accounts disable` or rotate the secret with `admin service-accounts rotate-secret`. Report rejected credentials and check both possibilities.
