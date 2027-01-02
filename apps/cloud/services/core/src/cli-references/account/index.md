# Account CLI

## What Account is

Account is the signed-in person's self-service area for profile data, service accounts, SSH keys, and account extension.

Use `cld account` to work with the account of the signed-in user. It does not manage other users.

## Inspect and update the profile

```bash
cld account whoami --json
cld account profile show --json
cld account profile set --display-name "Ada Lovelace" --city "Berlin"
cld account activity --days 30 --json
```

Read `cld account profile set --help` for the available contact and address fields.

## Profile picture

```bash
cld account avatar show --json
cld account avatar set hair=curly hairColor=red glasses=round
cld account avatar random
cld account avatar photo ./portrait.webp
cld account avatar use avatar
cld account avatar delete-photo --yes
```

The profile picture is a photo, a built avatar, or initials; exactly one shows. `avatar set` changes parts of the built
avatar and shows it; an unknown part or value lists the choices. `avatar random` keeps the skin tone. `avatar photo`
takes a square PNG, JPEG, or WebP of at most 48 KiB; the web dialog crops larger images. A stored photo stays until
`delete-photo`, even while the avatar or initials show, and only the shown picture is visible to others.

## Service accounts and their API keys

```bash
cld account service-accounts list --json
cld account service-accounts remove-key <account-id> --yes
cld account service-accounts delete <account-id> --yes
```

A program signs in to Cloud with the API key of a service account. `list` shows the accounts that the signed-in person
created. `access` is `own` for an account that reaches only what the person added it to, and `owner` for one that may do
everything the person may do. `key.state` says whether the key works, and `key` is `null` for an account without one.

- `remove-key` stops the key at once. The account keeps its access, but nobody can sign in with it until it gets a new key.
- `delete` removes the account with its key and all its access. This cannot be undone.
- Mandates of the account go on after `remove-key`, because they do not use the key. `delete` deletes them.
- After `remove-key` and `delete`, an email that was scheduled with the key is not sent. When it is due, it goes back to
  the drafts, and nobody gets a message. Tell the person before you run one of the two.

`cld` creates neither an account nor a key, because both need a sign-in that was just confirmed in the browser. The page
`/me/service-accounts` on this Cloud creates an account with or without a key and gives an existing account a new key.
`list` prints its full address.

When `status` is `disabled`, an administrator disabled the account, and only an administrator can enable it again. The
person can still delete it. All three commands need the person's own sign-in: an API key cannot run them.

For the service accounts of an object, use `cld service-accounts`.

## SSH keys and account actions

```bash
cld account ssh-keys list --json
cld account ssh-keys add --file ~/.ssh/id_ed25519.pub
cld account ssh-keys remove <fingerprint-or-key-prefix>
cld account extend
```

SSH key commands are available for FreeIPA accounts. To change a password, provide both passwords from files rather than putting them in shell history:

```bash
cld account password change \
  --current-password-file ./current-password.txt \
  --new-password-file ./new-password.txt
```

## Complete command catalogue

Run `cld account <command> --help` for flags and argument order.

| Area | Commands |
| --- | --- |
| Current account | `whoami`, `activity`, `extend` |
| Profile | `profile show`, `profile set` |
| Profile picture | `avatar show`, `avatar set`, `avatar random`, `avatar photo`, `avatar use`, `avatar delete-photo` |
| Service accounts | `service-accounts list`, `service-accounts remove-key`, `service-accounts delete` |
| SSH keys | `ssh-keys list`, `ssh-keys add`, `ssh-keys remove` |
| Password | `password change` |
