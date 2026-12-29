# Service accounts

A service account is an account for a program, and it belongs to one object: a
contact book, a board, any object whose app offers service accounts for its type.
`cld service-accounts` works for all of them. It reads and changes the same
accounts as the section "Service accounts" of that object.

Name the object with its type and its ID, or with its Cloud link:

```bash
cld service-accounts ls contacts.book 42
cld service-accounts ls https://cloud.example.org/app/contacts/42 --json
```

Only a person who manages the object can do this. With a personal API key you can
list accounts, change a name or a level, and create an account without a key
(`--no-key`). Creating, replacing and deleting a key and deleting an account need the
person's own sign-in with `cld login`.

## Create an account with a key

```bash
cld service-accounts add contacts.book 42 --name "Website form" --level write --out ./form.key
```

- `--level` is `read`, `write` or `admin`, as far as the type offers it. Leave it
  out when the type has only one level.
- The key works for 90 days. Choose another end with `--expires 30d`,
  `--expires 2027-06-30` or `--expires never`.
- `--no-key` creates the account without a key.

The key is in this one answer only. With `--out` it goes to a new file that only
you can read, and the output names the file instead of the key. An existing file
is refused before anything is created. Without `--out` the key is on standard
output; with `--json` it is `key.token`. Never copy that output into a log.

## Change and delete

```bash
cld service-accounts set contacts.book 42 <account-id> --level read
cld service-accounts set contacts.book 42 <account-id> --name "Order form"
cld service-accounts replace-key contacts.book 42 <account-id> --out ./form-new.key --yes
cld service-accounts rm contacts.book 42 <account-id> --yes
```

`replace-key` stops the old key at once and keeps its end unless `--expires` says
otherwise. An account without a key gets its first one. `rm` deletes the account
with its key and all its access. Both ask for `--yes`.

`ls` shows accounts that a Code project or the app itself takes care of, with the
type of that thing under "KEPT BY". They cannot be changed here. For an account of
Code, "LAST USED" is the last run of the Code.

## Messages

| Message | What to do |
| --- | --- |
| No running application has the type | Check the type, and whether you may use that app |
| Objects of the type cannot have service accounts | The app does not offer them for this type |
| Only people who manage this object … | Ask somebody who manages the object |
| The application does not answer | Try again when the app runs |
| "…" is not the ID of a service account | Take the ID from `ls`; a name does not work |
| No answer arrived … | The change may have been made. Look with `ls` before you try again, and use `replace-key` for a key that nobody has seen |
