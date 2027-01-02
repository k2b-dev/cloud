---
title: Coordinate deployment upgrades
navTitle: Coordinate deployment upgrades
section: Operations
order: 1133
description: Coordinate identity, Sync, search, and Filegate upgrades across existing services.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2027-01-02
---

# Coordinate deployment upgrades

Continue from [Deployment requirements](/en/docs/operations/deployment-requirements).

## Change over to one account for each API key

At its first start, the new Core converts the service accounts and API keys that are
there. [What happens to each of them](/en/docs/identity/service-accounts#accounts-and-keys-from-before-the-changeover)
is described for the people who use them. In the same start, it makes
[all chats threads of Gustav](#chats-become-threads-of-gustav). For you, five things matter:

- **All applications stop for the update.** An application of the release before
  cannot sign in a converted key.
- **The first start of Core can take several minutes**, and nobody may interrupt it.
  [Estimate the time and the disk space](#plan-time-and-disk-space) before you begin.
- **Four sorts of keys end:** keys that only open AI models, keys of people and
  of the organization with limited scopes, metrics tokens without the scope
  `metrics:read`, which could not read the metrics, and [keys of objects that are gone or in
  the trash](#find-the-keys-of-objects-that-are-gone-or-in-the-trash). The last sort ends later: at
  the earliest 10 minutes after the application of the object is ready, if it still does not find
  the object then. [Until then you can keep these keys](#when-an-application-takes-over-its-accounts).
- **Keys of a Space, a notebook or another object are refused** until their application has
  started and taken their accounts over. Contacts, Notebooks, Pulse, Spaces and Venue do this
  when they start. A program that calls before gets `401` and has to try again. An
  application from elsewhere needs a version that can do it. You do not have to wait for that: a
  key that you create after the update works right away.
  Metrics tokens with the scope `metrics:read` go on by themselves as soon as Gateway
  operations has started. An OAuth client that signs in as the account of an object is
  refused as well, until the application takes this account over or you link the client to
  another one.
- **Core does not start while a service account has chats.**
  [Find and delete them](#find-the-chats-of-service-accounts) during the update.

### If you skip releases

This page describes only what is new in this release. If you come from an older release, do
what the releases in between ask for, too:

- **Export first, while your old release still runs.** The update deletes the entries of the
  [FAQ application](/en/docs/operations/deployment-requirements#remove-the-faq-application-when-upgrading)
  and the databases of the old Studio apps. It also [stops the old Mail rules and
  routines](/en/docs/operations/upgrade-to-code#2-export-on-the-old-release) and switches off the
  [old Grids](/en/docs/operations/grids-cutover#export-before-you-upgrade) without carrying
  over its data.
- **Start Core first, then Mail, and the rest only when Mail is ready.** Mail does not start as
  long as work of the old rules is open, such as a command, or a message that a rule or an
  automatic reply still has to send. Messages that people scheduled do not matter here. Up to that
  point, nothing of Studio is lost.
  Assistant deletes the databases of the old Studio apps for good as soon as it starts, so it must
  not start before Mail. [Step 5 of the update](#update) has the command.

### Find the keys that end

Run the command that counts before you update. It only reads, and it works with the
release that runs now. Take `apps/cloud/services/core/scripts/count-service-accounts.ts`
from the new release:

```bash
docker compose -f compose.prod.yml exec -T app-core bun run - < count-service-accounts.ts
```

Part 3 lists every valid key that ends of people, of the organization and of the metrics, with its
owner and its last use. Tell the owners to create a new key after the update. It does not list
[the keys of objects that are gone or in the
trash](#find-the-keys-of-objects-that-are-gone-or-in-the-trash), which have a query of their own. Part 5 says how many OAuth clients use the account of an object. Part
6 says how many accounts Core disables. The output contains names of people, so only
administrators may see it.

### Find what is shared publicly with Edit or Manage

Until now, an API key of an object could change what is shared publicly with **Edit** or
**Manage**. After the update, such a key only reads what is public. This holds for every
key of an object that works, such as a new one. The keys of objects that your programs use
now are refused at first, also where they only read, as described at the top of this page. A
permission of their own does not change that. They work again when their application has
[taken over its accounts](#when-an-application-takes-over-its-accounts), and then they only
read what is public, too.

This query lists the public shares above **View**. It only reads. For each application that
never ran in your installation, remove the line that begins with `UNION ALL` and has its name:

```sql
SELECT share.permission, object.app, object.name, share.id AS share_id
FROM auth.access share
LEFT JOIN (
  SELECT NULL::text AS app, NULL::text AS name, NULL::uuid AS access_id WHERE false
  UNION ALL SELECT 'Contacts', book.name, link.access_id FROM contacts.book_access link JOIN contacts.books book ON book.id = link.book_id
  UNION ALL SELECT 'Grids', base.name, link.access_id FROM grids.base_access link JOIN grids.bases base ON base.id = link.base_id
  UNION ALL SELECT 'Notebooks', notebook.name, link.access_id FROM notebooks.notebook_access link JOIN notebooks.notebooks notebook ON notebook.id = link.notebook_id
  UNION ALL SELECT 'Pulse', base.name, link.access_id FROM pulse.base_access link JOIN pulse.bases base ON base.id = link.base_id
  UNION ALL SELECT 'Spaces', space.name, link.access_id FROM spaces.space_access link JOIN spaces.spaces space ON space.id = link.space_id
  UNION ALL SELECT 'Venue', venue.name, link.access_id FROM venue.venue_access link JOIN venue.venues venue ON venue.id = link.venue_id
) object ON object.access_id = share.id
WHERE share.user_id IS NULL AND share.group_id IS NULL AND share.service_account_id IS NULL
  AND NOT share.authenticated_only AND share.permission > 'read'
ORDER BY object.app, object.name;
```

A row without a name belongs to an application that Cloud does not ship, or it is left over
from an object that is already deleted. If no such application runs in your installation, all
rows without a name are left over. They need no action.

If the list is empty or holds only such leftovers, there is nothing to do here. Otherwise ask
the people who manage these objects whether a program writes there with a key of an object. If
it does, the account of this key needs **Edit** at the object that it changes, because it can
write only with a permission of its own. Give it to the account of a new key right after the
update, or to the account of the old key once its application has taken it over.

### Find the keys of objects that are gone or in the trash

An application that [takes over its accounts](#when-an-application-takes-over-its-accounts)
deletes every account whose object is gone or in the trash, with its keys. An object in the
trash counts as gone. If somebody restores it after the deletion, it needs new keys. An OAuth
client that signs in as such an account stays, but no longer has an account. Only the backup from
before the update brings the accounts and keys back.

A program that still uses such a key stops working with the update.

This query lists these accounts. It only reads. Run it before the update. For each
application that never ran in your installation, remove every line that begins with `UNION ALL`
and has its name:

```sql
SELECT account.app_id AS application, account.resource_type AS type, account.resource_id AS object, account.id AS account_id,
  account.name, count(key.id)::int AS valid_keys, max(key.last_used_at) AS last_used
FROM auth.service_accounts account
LEFT JOIN auth.service_account_credentials key ON key.service_account_id = account.id
  AND key.status = 'active' AND (key.expires_at IS NULL OR key.expires_at > now())
LEFT JOIN (
  SELECT NULL::text AS app, NULL::text AS type, NULL::text AS id WHERE false
  UNION ALL SELECT 'contacts', 'contact_book', book.id::text FROM contacts.books book
  UNION ALL SELECT 'contacts', 'contact_book', book.short_id FROM contacts.books book
  UNION ALL SELECT 'grids', 'base', base.id::text FROM grids.bases base WHERE base.deleted_at IS NULL
  UNION ALL SELECT 'mail', 'mailbox', mailbox.id::text FROM mail.mailboxes mailbox WHERE mailbox.deleted_at IS NULL
  UNION ALL SELECT 'notebooks', 'notebook', notebook.id::text FROM notebooks.notebooks notebook
  UNION ALL SELECT 'notebooks', 'notebook', notebook.short_id FROM notebooks.notebooks notebook
  UNION ALL SELECT 'pulse', 'pulse_base', base.short_id FROM pulse.bases base WHERE base.deletion_started_at IS NULL
  UNION ALL SELECT 'pulse', 'pulse_source', source.short_id FROM pulse.sources source JOIN pulse.bases base ON base.id = source.base_id WHERE NOT source.deleted AND source.kind = 'http_ingest' AND base.deletion_started_at IS NULL
  UNION ALL SELECT 'spaces', 'space', space.id::text FROM spaces.spaces space
  UNION ALL SELECT 'spaces', 'space', space.short_id FROM spaces.spaces space
  UNION ALL SELECT 'venue', 'venue', venue.id::text FROM venue.venues venue
  UNION ALL SELECT 'venue', 'venue', venue.short_id FROM venue.venues venue
) object ON object.app = account.app_id AND object.type = account.resource_type AND object.id = CASE
  WHEN account.resource_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN lower(account.resource_id) ELSE account.resource_id END
WHERE account.kind = 'resource_bound' AND object.id IS NULL
  AND (account.app_id, account.resource_type) IN (('contacts', 'contact_book'), ('grids', 'base'), ('mail', 'mailbox'),
    ('notebooks', 'notebook'), ('pulse', 'pulse_base'), ('pulse', 'pulse_source'), ('spaces', 'space'), ('venue', 'venue'))
GROUP BY account.id
ORDER BY account.app_id, account.resource_type, account.resource_id, account.id;
```

The query knows only the applications that Cloud ships. For an application from elsewhere,
ask its author. The names can contain the titles of deleted objects, so only administrators
may see the result.

If a program still needs such a key, restore the object from the trash before you update. The
old key works again once the application has taken over its account. If the object is deleted,
create a key at the object that the program really uses, but only after the update. A key that
you create before it is refused at first, like every old key of an object.

To find the OAuth clients, compare `account_id` with `serviceAccountId` in
`cld oauth clients list --json`. The command shows 100 clients at a time. If you have more, add
`--page 2` for the next ones, and go on until a page is empty. Link such a client to
[another account](#link-oauth-clients-of-objects-to-another-account) after the update, too.

### Find the scheduled mails that may not go out

Skip this if Mail never ran in your installation.

After the update, Mail refuses scheduled mails that somebody planned with an API key:

- with a key of the organization, also if the key itself goes on;
- with a personal key, if this person has several and it is not the one used last, or if
  the key ends;
- with a key of a mailbox.

Such a mail goes back to the drafts, and nobody gets a message about it. So look up all
mails that were planned with an API key before you stop Cloud. Run this in `psql` against
the database. It only reads:

```sql
SELECT mailbox.name AS mailbox, submission.requested_at AS send_at, draft.subject,
  COALESCE(person.display_name, account.name) AS planned_by, key.name AS key
FROM mail.outbox_submissions submission
JOIN mail.commands command ON command.id = submission.command_id
JOIN auth.service_account_credentials key ON key.id = command.credential_id
JOIN auth.service_accounts account ON account.id = key.service_account_id
JOIN mail.mailboxes mailbox ON mailbox.id = submission.mailbox_id
JOIN mail.drafts draft ON draft.id = submission.draft_id
LEFT JOIN auth.users person ON person.id = account.delegated_user_id
WHERE submission.state IN ('scheduled', 'undo_window')
ORDER BY submission.requested_at;
```

Write down the result. After you have stopped all applications, run the query once more:
somebody may have planned another mail meanwhile. Mails planned in the browser are not in
the list, because the update does not affect them.

Some of the mails in the list go out all the same. A mail of a person does if the person
planned it with a full-access key and used that key last. So check after the update which
mails are back in the drafts, and plan those again: open the draft in the mailbox, or send
it with a key that works. The result contains subjects of mails and names of people, so
only administrators may see it.

### Find the accounts of objects that have other access

An application takes over the accounts of its objects at a start after the update. After the
takeover, an account has access only at its own object, and it can still enter its own
application. The takeover removes every other permission of the account:

- at other objects, in the same application and in others;
- at AI models and Skills;
- in the lists of who may enter other applications.

This holds for every account that is taken over, also for one that an OAuth client uses or
that is disabled. The takeover does not ask first, so look up these accounts before the
update. This query only reads. It lists every account of an object that has more than
one permission. An account of metrics tokens or of a source in Pulse is listed from the first
one on, because it needs none at its object. The permission to enter its own application does
not count:

```sql
SELECT account.name, account.app_id AS application, account.resource_type AS type, account.resource_id AS object,
  count(*)::int AS grants
FROM auth.service_accounts account
JOIN auth.access granted ON granted.service_account_id = account.id AND granted.permission > 'none'
LEFT JOIN auth.app_access entry ON entry.access_id = granted.id AND entry.app_id = account.app_id
WHERE account.kind = 'resource_bound' AND account.resource_type <> 'cloud.app' AND entry.access_id IS NULL
GROUP BY account.id
HAVING count(*) > CASE WHEN (account.app_id, account.resource_type)
  IN (('gateway-ops', 'metrics'), ('pulse', 'pulse_source')) THEN 0 ELSE 1 END
ORDER BY account.app_id, account.resource_type, account.resource_id;
```

Any other account with a single permission is not in the list, because this is normally the one
at its own object. In two cases the single permission is for something else. The account then
loses it, and the query does not show it:

- Somebody removed the permission at its own object.
- The application does not come with Cloud and needs no permission at its object.

Ask the people who use these keys whether a program needs the other access. If it does, you
have two ways:

- Right after the update, create a new key at each object and give these keys to the program.
- After the takeover, [give the account the permission again](#give-an-account-other-access-again).
  It then stays.

Most Skills that an application brings are open to everybody who is signed in. The keys of
its objects go on reading them, because that needs no permission of the account.

### Plan time and disk space

The first start of the new Core can take several minutes, because it also changes the names of
accounts in old entries of the audit log. How long it takes depends mostly on how many entries
name a service account, and on how fast the disk of the database writes. This query counts all
entries and those about an account, and shows the size of the database. It only reads. Run it
before the update:

```sql
SELECT count(*) AS entries,
  count(*) FILTER (WHERE target_type = 'service_account' OR actor_provider = 'service_account'
    OR metadata ? 'serviceAccountId') AS about_an_account,
  pg_size_pretty(pg_database_size(current_database())) AS database_size
FROM audit.events;
```

For comparison, one measurement: with 5 million entries and 100,000 accounts, the conversion
took about 8 minutes on a disk that writes 40 MiB per second. The data was made up, so this
is no promise. An audit log that uses TimescaleDB was not measured.

Before the update, keep at least as much disk space free as the database is large. In the same
measurement, the database had 3.5 GB. Its volume, which also holds the write-ahead log, grew
to at most 5.7 GB.

If something starts a container again after a fixed time, such as a liveness check, switch it
off for this start or give it much more time than you expect. Otherwise the conversion may never
end.

### Update

1. Close Cloud with `cld admin maintenance on --quiesce` and stop all applications, also Core.
   These are steps 1 and 2 of [Make a backup](/en/docs/operations/back-up-and-restore#make-a-backup).
2. Back up the database and every other store with steps 3 and 4 of the same page. Leave out its
   step 5, because Cloud stays closed until step 7 here. This backup is the only way back,
   together with the old versions of Core and of all applications. Never take a single
   application back to an older version of Cloud, because it does not know that
   [access can be at rest](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own).
3. [Delete the chats of service accounts](#find-the-chats-of-service-accounts) if there are any.
4. Start the new Core alone, follow its log, and go through
   [Wait for the conversion](#wait-for-the-conversion):

   ```bash
   docker compose -f compose.prod.yml up -d app-core
   docker compose -f compose.prod.yml logs -f app-core
   ```

5. If your applications have separate database roles,
   [grant them access](#grant-access-to-separate-database-roles).
6. If you [skip releases](#if-you-skip-releases), start Mail on its own and go on only after this
   command succeeds:

   ```bash
   docker compose -f compose.prod.yml up -d --wait app-mail
   ```

   Then start the other applications of the same release:

   ```bash
   docker compose -f compose.prod.yml up -d
   ```

   Look at the log of each application as soon as it is ready. A warning says how many old
   accounts will end if their object is not back by then. **If this number cannot be right, stop
   all containers of the application within 10 minutes after the first of them became ready.** Go
   by the first container, because a later one can warn when most of this time is over. After that,
   [the deletion begins](#when-an-application-takes-over-its-accounts), and only the backup brings
   back what is deleted.

7. Read the logs of step 6 to the end, then open Cloud again with `cld admin maintenance off`. An
   application that `cld admin maintenance status` counts as quiet deletes no old account before
   that, but the deletion can begin as soon as you open Cloud.
8. [Replace the keys that still wait](#replace-a-key-that-still-waits). Your monitoring
   needs no new key, because [metrics tokens with the scope `metrics:read` go on by
   themselves](#metrics-tokens-go-on-by-themselves).
9. [Link the OAuth clients of objects to another account](#link-oauth-clients-of-objects-to-another-account).
10. Check the [mails that you wrote down](#find-the-scheduled-mails-that-may-not-go-out)
   and plan those again that are back in the drafts.

### Wait for the conversion

**Do not restart Core and do not remove its container**, also when Compose calls it `unhealthy`.
Either one stops the conversion, and the next start begins it from the start.

1. Leave the log open and wait for this line. The time is different for you:

   ```text
   [setup] service-account-changeover: The conversion is done and saved after 26.5 s.
   ```

   Core names each step before, but only this line is the end of this conversion. Core saves
   everything at once after the last step. The line comes only once: if an earlier start already
   showed it and then stopped at the chats, go on with the next point.
2. Wait for the line that begins with `✓ agents: chats`. With it, [the chats](#chats-become-threads-of-gustav)
   are converted and saved, too.
3. Close the log with `Ctrl+C`. Core goes on running and needs a moment until it is ready. Wait
   until this command shows `healthy`:

   ```bash
   docker compose -f compose.prod.yml ps app-core
   ```

4. Go on with the next step of [Update](#update).

**If Core is `healthy` and its log names no conversion,** it was done already, at an earlier
start. Go on with the next step.

**If Compose says `unhealthy` or that a dependency failed to start,** go on waiting in the same
way. Compose says this after about three minutes, also while Core still works. If you started
everything at once, run `docker compose -f compose.prod.yml up -d` once more when Core is
`healthy`. It starts the other applications. If you [skip releases](#if-you-skip-releases), start
Mail on its own before that, as step 6 of [Update](#update) says.

**If the log says that a step failed,** wait for the next lines. After a deadlock in the database
Core tries again by itself, and the log begins again with the first step. The conversion has
really failed only when the log shows both of these:

- A line names the failed step, or says `The conversion could not be saved.` For the chats, it
  begins with `The conversion to agents failed in the step`.
- After it comes `app-core-1 exited with code 1 (restarting)`. You see this line only while
  `logs -f app-core` is running. `ps` does not show it, because Compose starts Core again at once.

Then stop Core, so that it does not begin again and again:

```bash
docker compose -f compose.prod.yml stop app-core
```

Look for the cause in the log. After a failed step, the accounts and keys are as before. If the
chats failed, all chats are as before, and the accounts and keys stay converted. When the cause is
gone, start again with step 4 of [Update](#update).

### After the conversion

Core records that it converted, so a later start changes nothing. Of two Cores that start
together only one converts. Every key that ended, every new account and every disabled account
has an entry in the audit log with the reason "Changeover to one account for each API key".

In Spaces, a task that a personal key has taken over is assigned to the person of the key.
Whoever takes this person off the task also ends the claim of the key, so take them off only
when the key no longer works on the task.

Work that was stored before the update keeps the limit of the key that ordered it. A
permanent removal in Grids or a link to a file can be refused afterwards. It then shows as
failed, and you start it again with a key that works. A scheduled mail
[goes back to the drafts](#find-the-scheduled-mails-that-may-not-go-out). Work in the background that runs as the account of an object is refused
as long as this account waits.

### Messages to Gustav that waited, and answers that were running

Messages that people or their programs had queued in a chat with Gustav are answered after
the update, in their order and with their files. You do not have to do anything for them.
Each of them keeps the limit of the sign-in that sent it.

A message stays in the chat as **Not sent**, with the reason, if its sender may not go on:

- The person is locked, or their account has expired.
- The API key ended, such as a key with limited scopes.
- The account of the program is disabled or no longer acts for this person.

The person can edit such a message and send it themselves, or remove it. Both take the message
out of the queue, and the messages behind it go on. They do not wait until the person has sent
the edited message.

An answer that Gustav was still working on does not go on. Cloud does not start it again by
itself, because Gustav may already have changed something in it, for example sent a mail. What
the chat shows depends on how the answer ended:

- **Core stopped in an orderly way**, as in step 1 of [Update](#update): it is still the Core from
  before the update that ends its answers. Such an answer shows "You stopped.", although nobody
  did. Next to it is the button **Answer again**. If nothing of the answer was stored yet, the
  question stands there without an answer and without a notice.
- **The worker of the answer was gone**, for example after a crash: the update ends the answer as
  interrupted. The chat shows "The answer was interrupted." If it is the newest answer, **Try
  again** is there.

In both cases the chat keeps what was stored of the answer. So tell people to look at the last
steps before they have the question answered again. An answer that waited for an approval goes on
when the person decides. If somebody had just pressed **Send now**, their message is sent after the
interrupted answer. If its sender may not go on, it shows **Not sent** with the reason.

From this version on, an orderly stop of Core also ends its answers as interrupted.

### Grant access to separate database roles

If all applications share one database role, there is nothing to do. With separate
database roles, run this for each application role after the new Core has started and
before you start the other applications (replace `application_role`). These are only the
new rights. The role keeps those that it needed for the previous release:

```sql
GRANT USAGE ON SCHEMA auth TO application_role;
GRANT SELECT ON auth.service_accounts TO application_role;
GRANT SELECT ON auth.deleted_service_accounts TO application_role;
GRANT SELECT ON auth.changeover_disabled_accounts TO application_role;
GRANT SELECT (id, subject_service_account_id, owner_app_id, workload_type, workload_id, state, revision, confirmed_at, expires_at) ON auth.mandates TO application_role;
GRANT SELECT, INSERT, DELETE ON auth.ended_resources TO application_role;
GRANT USAGE ON SCHEMA code TO application_role;
GRANT SELECT (id, code_id, created_at, started_at) ON code.runs TO application_role;
GRANT SELECT ON auth.service_account_changeover TO application_role;
GRANT USAGE ON SCHEMA oauth TO application_role;
GRANT SELECT (service_account_id) ON oauth.clients TO application_role;
GRANT SELECT, INSERT ON auth.app_access TO application_role;
GRANT SELECT, INSERT ON events.outbox_accounts TO application_role;
GRANT DELETE ON auth.service_account_groups TO application_role;
```

Leave out the two lines with `oauth` if the application OAuth has never run in your installation.

Each table is needed for something else:

- **`auth.service_accounts`** exists already, so your roles may have this right. When
  something changes for a person, the database now also tells the open connections of
  the service accounts that this person owns. Without the grant, it refuses to change a
  permission of a person or the members of a group, to lock or delete a person, and to
  change when their account expires.
- **`auth.deleted_service_accounts`** is new and keeps the
  [name of a deleted service account](/en/docs/identity/service-accounts#after-an-account-is-deleted)
  for histories. Without the grant, Accounts cannot show or search entries of a service
  account in the audit log, and an application cannot show a history that names one. The
  log of outgoing mail still works in an application, but it shows no names of senders, and
  a warning in the log of the application says so. The same happens without the right on
  `auth.service_accounts`. An application also fails where it looks up what belongs to a person, such as their drafts
  and comments, or whether a repeated request ran already. Grids, Mail, Notebooks, Pulse
  and Spaces do this, and so does every application that calls `serviceAccounts.ownActors()`
  or `serviceAccounts.ownActorsSql()`.
  Deleting an account or a person needs no grant on it: the database keeps and removes
  the names itself.
- **`auth.changeover_disabled_accounts`** is new and lists the accounts that the
  changeover disabled. Without the grant, an application cannot find or create the
  account for the keys of an object.
- **`auth.mandates`** exists already and holds the permissions for
  [work in the background](/en/docs/identity/background-mandates). An application now checks some of
  them itself: when a service account with all rights of its person or an
  [agent](/en/docs/identity/background-mandates#the-mandate-of-an-agent) calls it in the background,
  and when it asks whether an agent may see an object, such as before it sends an event. Without the
  grant, it refuses such a call, every agent counts as stopped, and its log names the command that is
  missing. Files also needs it for every download or upload link that somebody creates in the
  background: without it, no such link opens. Everybody else works as before. Grant only these
  columns, unless the application declares a revision of a capability. Then it
  [needs more rights](/en/docs/operations/capability-revisions#database-grants).
- **`auth.ended_resources`** is new and lists the objects that are deleted, so that
  nobody can add a service account or Code to them. It holds only the type and the ID of
  each object. Without the grant, Contacts, Grids, Mail, Notebooks, Pulse, Spaces, Venue
  and every other application that calls `resourceEnded()` cannot delete or restore an
  object. Deleting an object also changes `auth.service_accounts` and `auth.access` and
  adds an entry to `events.outbox`. If you grant rights table by table, grant `SELECT`,
  `UPDATE` and `DELETE` on the first two.
- **`code.runs`** exists already. The list of the service accounts of an object names the
  last run of its Code. Without the grant, an application that
  [offers service accounts for its objects](/en/docs/identity/resource-api-keys#offer-service-accounts-for-your-objects)
  cannot list, create or change them. Grant only these four columns. The others hold what
  every Code of the installation received and answered.
- **`auth.service_account_changeover`** is new and records that Core has converted the
  accounts, and **`oauth.clients`** says which accounts an OAuth client uses. An
  application reads both when it
  [takes over the accounts of its objects](#when-an-application-takes-over-its-accounts).
- **`auth.app_access`** exists already and holds the lists of who may enter an application.
  An application that takes over its accounts lets them go on entering it.
- **`auth.service_account_groups`** exists already and holds the groups of the service
  accounts. An application that takes over its accounts needs the grant only to delete those
  [whose object is gone](#when-an-application-takes-over-its-accounts), after its start. The
  deletion also needs `DELETE` on `auth.service_accounts`. If PostgreSQL refuses the deletion, the
  application works all the same. Its log names the table, and it tries again every 10 minutes.

  A missing grant is no way to keep these accounts, because other rights of the role can be enough.
  To keep them, [stop all containers of the application in
  time](#when-an-application-takes-over-its-accounts).

  The takeover itself needs `SELECT`, `INSERT` and `UPDATE` on `auth.service_accounts`, `SELECT` and
  `UPDATE` on `auth.service_account_credentials`, and `SELECT`, `INSERT`, `UPDATE` and `DELETE` on
  `auth.access`. Your roles may have these rights from before.
- **`events.outbox_accounts`** is new and says which service account caused an
  [app event](/en/docs/platform/app-events#name-the-request-of-a-change) that still waits
  to be sent. Without the grant, all events go on as before, but Cloud does not know the
  account of an event, and the log of the application says so once. The grant counts at
  once, without a restart. An application needs no right to delete here: the database
  removes the account together with the event.
  With the grant, an application can read and write the accounts of the waiting events of
  all applications, because the database does not know which role belongs to which
  application. So give it only to applications that you run yourself.

**Grant all of them. A start without an error does not prove that they are there,** because
PostgreSQL checks a right only when a statement needs it. An application that takes over its accounts
reads `auth.service_account_changeover`, `auth.service_accounts` and
`auth.service_account_credentials` at every start. It needs the other rights only if old accounts
wait for it, and some only for certain accounts. If one is missing that the takeover needs, the
application does not start. If one is missing that only the deletion needs, the application works,
and its log says so only when the deletion begins.

The role of the Assistant needs three more rights (replace `assistant_role`):

```sql
GRANT SELECT (id, owner_user_id, is_default, private_chats) ON ai.agents TO assistant_role;
GRANT SELECT (agent_id, access_id) ON ai.agent_access TO assistant_role;
GRANT SELECT (conversation_id, size) ON ai.message_draft_files TO assistant_role;
```

All three tables are new:

- **`ai.agents`** holds the [agents](/en/docs/reference/migrations-ai#tables-for-agents) of all
  people. The Assistant needs it twice:
  - When it answers, it asks for which agent and which person the chat stands, because every agent
    [remembers for itself](/en/docs/ai/files-skills-and-personalization#to-which-agent-an-entry-belongs).
    Without the grant, the answer fails.
  - When somebody opens the Assistant, it looks whether they have an agent, and asks Core for one if
    not. Without the grant, opening the Assistant gives nobody an agent, and its log says "The
    Assistant could not find or create the agent of a person, or let it go on." Core then creates it
    only with their next message, or with the first memory that it stores for them. The agents of
    somebody who was locked stay stopped.
- **`ai.agent_access`** says who may use each shared agent. The Assistant needs it together with
  `ai.agents` to ask whether somebody may use a chat, because every chat belongs to an agent. Without
  one of these two grants, the Assistant does not open, its page in the mobile app shows no chats, the
  reminders of a chat are missing, and an AI call that names a chat but no person fails.
- **`ai.message_draft_files`** holds the
  [files of messages that are not sent yet](/en/docs/reference/migrations-ai#the-files-of-a-draft-belong-to-the-draft).
  When Code in a chat saves a file, the Assistant adds up the storage of the chat, and these files
  count too. Without the grant, Code cannot save files into a chat.

Grant only these columns. The others hold what people write into their agents, and the names and
the contents of the files.

Other applications need a right on these tables in only two cases:

- An application of yours calls the AI itself and names a chat in `attribution`. Name the person
  there, too. Otherwise Cloud looks for the person of the chat, and the application needs the two
  rights on `ai.agents` and `ai.agent_access`.
- An application of yours calls `createAiConversationArtifact()`, `createAiConversationView()`, or
  `writeAiConversationFile()`. It needs the right on `ai.message_draft_files`.

Do not grant write access to `auth.deleted_service_accounts` and
`auth.changeover_disabled_accounts`. Only an application from elsewhere
that enables accounts itself with `serviceAccounts.setStatus()` also needs
`GRANT UPDATE (enabled_at) ON auth.changeover_disabled_accounts TO application_role;`.

### Metrics tokens go on by themselves

When Gateway operations starts, each valid metrics token with the scope `metrics:read` gets a
service account of its own with the name of the token. Your monitoring goes on with the same
token, and so does a metrics source of Pulse that reads `/metrics`.

Every other metrics token ends, because it could not read the metrics.
[Part 3 of the counting](#find-the-keys-that-end) lists the valid ones before the update. If you
need a new key, see
[Scrape platform metrics](/en/docs/operations/observability#scrape-platform-metrics).

### Replace a key that still waits

If the account of an object still shows **Waiting for its app** after its application has started,
create a new key at this object, and enter it where the old one was used.

An old key works again when its application [takes over its
account](#when-an-application-takes-over-its-accounts), unless [its object is gone or in the
trash](#find-the-keys-of-objects-that-are-gone-or-in-the-trash). If you do not want that, revoke
it in **Accounts**, where its account shows **Waiting for its app**.

### Link OAuth clients of objects to another account

A program can sign in as the account of an object with an OAuth client instead of a key. After
the update this account waits, so Cloud refuses the program. It works again when the application
of the object [takes over its accounts](#when-an-application-takes-over-its-accounts), unless
[the object is gone or in the trash](#find-the-keys-of-objects-that-are-gone-or-in-the-trash).
Nobody can end the wait by hand. If the program cannot wait, link its client to the account of a
new key at the same object:

1. Find the clients. `serviceAccountId` in the list is the account that a client uses,
   and the second command says whether this account is waiting for its app:

   ```bash
   cld oauth clients list --json
   cld admin service-accounts show <account-id>
   ```

   The list shows 100 clients at a time. Add `--page 2` for the next ones.

2. Create a new key at the same object, with the permission that the program needs.
3. Look up the account of the new key. It is `serviceAccountId` in the answer:

   ```bash
   cld admin service-accounts keys list --search "<name of the key>" --json
   ```

4. Link the client to this account. The program keeps its client ID and its secret:

   ```bash
   cld oauth clients update <client> --service-account-id <account-id>
   ```

An account of the organization works too if the object can be shared with it, as a Space
or a notebook can. A source of Pulse accepts only accounts of its own, and the metrics accept
only an API key: give such a program a key instead.

### When an application takes over its accounts

A version of an application that can do this takes over all its accounts when it starts. You do
nothing. Its release notes say so. Afterwards every old key that still works has an
account of its own. The access of this account at the object is the same as before, or less. The
audit log says which keys ended.

After the takeover, an account has access only at its own object, and it can still enter its
own application. Every other permission is removed. The audit log says for each account how
many there were (`removedGrants`) and the highest level among them (`highestRemovedLevel`). If
a program needs such access again,
[give it to the account](#give-an-account-other-access-again) after the takeover. It then
stays, also at every further start.

Two more things are different from before:

- An old key only reads what is public. A key that could write only through a public share
  needs a [permission of its own](#find-what-is-shared-publicly-with-edit-or-manage).
- An old key that still works can also read what is public, even if its scopes opened nothing.
  Revoke a key that must not do this.

An account whose object is gone or in the trash is deleted with its keys, as when somebody
deletes an object today. This also holds for an account that is disabled, that has no valid key,
or that an OAuth client uses. [Find these
accounts](#find-the-keys-of-objects-that-are-gone-or-in-the-trash) before the update, because
only the backup brings them back. **Take an object that you still need out of the trash before the
update. If its accounts are already deleted, create new keys there.** An account that was created
after the update stays, because its key works.

The application deletes them 10 minutes after it is ready, so this holds up neither its start nor
another application. As soon as it is ready, a warning in its log says how many accounts of a
type will end if their object is not back by then (`accounts`). **If this number cannot be right,
stop all containers of the application within 10 minutes after the first of them became ready.**
Nothing is deleted then. Each container has its own 10 minutes, so one that was ready earlier
deletes the accounts earlier than the log of a later one says. The number is wrong, for example, if
a table of the application is empty because its data is not restored yet. Find the cause before you
start the application again: each container then warns again and waits another 10 minutes.

Right before the deletion, the application looks again: an account whose object is back by
then stays, and the next start takes it over with its old keys. An object that comes back while its
accounts are being deleted can lose them, as if it came back right after. It then works as usual
and needs new keys.

Each pass of the deletion writes one line for each old type that still has such accounts. The line
says how many of this type ended in this pass (`accounts`) and how many are left (`left`). So read
all these lines in the logs of all containers, not only the last one. Together, their `accounts` say
how many have ended.

If something else holds a lock for a moment, the application tries these accounts again in the same
pass. It makes up to 20 attempts in all. If all of them fail, or after any other error, they wait
for a later pass, and the application works all the same. Its log says why, for example that [a
grant that only the deletion needs](#grant-access-to-separate-database-roles) is missing. A pass
begins every 10 minutes. A failure does not start this time anew, so the next pass can begin soon
after it. A restart does no harm.

If a takeover failed in one container and this container started all the same, it deletes nothing
before its next start, and its log says why. Another container of the application in which all
takeovers succeeded still deletes the accounts whose object is gone. To keep them all, stop all
containers of the application.

The audit log has an entry for each account and each valid key that ended, with the reason.
Histories go on showing the account with the name of its key, or as "API key" if it had none,
several, or an OAuth client.

The application is not ready until it has taken over all its accounts. In our measurements with
made-up data this took about 10 to 25 ms for each key: a few seconds for some hundred keys, and
up to eight and a half minutes for 20,000. Your installation can be faster or slower. The log
says at the start how many accounts there are, then twice a minute how far it is. Its last line
says how long it took, how many permissions it removed (`removedGrants`), and for how many accounts
it found no object (`objectMissing`). Not all of these end: another takeover of the application can
know the object, and an account that was created after the update stays. [The warning after the
start](#when-an-application-takes-over-its-accounts) says how many will end if their object is not
back by then, and the lines of the deletion say how many have ended.

With several thousand keys, the health check can call the application unhealthy meanwhile.
Read its log. As long as the number grows, wait. You can also stop the application and
start it again at any time: that does no harm, and it goes on where it stopped.

After Core, you can start all other applications at the same time. Only if you
[skip releases](#if-you-skip-releases), Mail has to be ready before the rest. None of them waits until another one is done,
and if one hangs, the others finish all the same. If an application says nothing to the
database for five seconds in the middle of its work, the database takes back the last step,
the log says so, and the application does not start. If it was only slow for a moment, start it
again: it goes on where it stopped. Several containers of the same application
take turns. People can already work in the applications that are ready.

If the takeover fails, the application does not start, and its log names the account and the
object. If the cause is not a single account, the log names the application, the type and the
reason instead, for example that the connection to the database ended or that something else
blocked the accounts for five minutes. The accounts that it had already taken over work, all
others still wait, and other applications are not affected. Fix the cause and start the
application again. It goes on where it stopped.

An account that you disabled stays disabled if its object is there, also every account that its
other keys get. If
you disable an account while its application takes it over, you can get the answer that it was
just taken over. Then nothing is disabled. Search for the keys that you want to stop, because
each has an account of its own now, and disable these accounts.

An account that had no valid key left is disabled too, if its object is there and no OAuth client
uses it. You can still [show, disable and enable](#check-the-result) all these accounts. An account
without a key opens nothing after you enable it. Its keys do not come back, so create a new account with
a key at the object instead.

The only way back is the backup, as for the whole changeover.

### Give an account other access again

Do this after the application has taken over its accounts, because a takeover removes it:

- **Another object:** share the object with the account, if its application can do that.
  Otherwise create a key at that object.
- **An AI model:** open its provider and the model in **Admin > AI**. Add the account under
  **Access in Assistant**.
- **A Skill:** the dialog of a Skill offers only accounts of the organization. A platform
  administrator sends `POST /api/admin/core/ai-skills/<skill-id>/access` instead:

  ```json
  { "principal": { "type": "service_account", "serviceAccountId": "<account-id>" }, "permission": "read" }
  ```

  Use `write` instead of `read` if a program also changes the Skill. Cloud refuses `admin`,
  because such an account cannot manage a Skill.

- **Entering another application:** add the account to the list in the settings of that
  application.

Every key has an account of its own then. It is `serviceAccountId` in the answer of this
command:

```bash
cld admin service-accounts keys list --search "<name of the key>" --json
```

### Check the result

Run the command that counts again. It now says when the changeover ran, how many accounts wait
for each application, and which accounts it disabled. An application that you removed long ago
can stand there too. A disabled account in this list whose object is [gone or in the
trash](#find-the-keys-of-objects-that-are-gone-or-in-the-trash) is deleted later, also if you
enable it. To enable a disabled account:

```bash
cld admin service-accounts enable <account-id> --yes
```

### If an older Core starts by mistake

Stop it and start the new Core again. What happens until then depends on the service
accounts that act with all rights of their person, because the older Core creates the index
`uniq_service_accounts_user_delegated` again. Every personal API key has such an account, and
an account counts also if it has no key:

- **Somebody has more than one of these accounts:** the older Core cannot create the index
  and does not start.
- **Everybody has at most one:** the older Core starts. Creating a second one then fails
  with a database error until the new Core has started, because only its start removes the
  index.

The older Core does not finish its start: the conversion of the chats removed a column that it needs, so
its log says `column "created_by_user_id" does not exist`. All chats stay as they are, and the next start
of the new Core works as before.

### Go back

Stop all applications, [restore the backup of every
store](/en/docs/operations/back-up-and-restore) and start the previous release. Everything
that happened since the backup is lost: new content, messages, accounts and keys. The
previous release does not work with a converted database: signing in with a converted
key fails with an error there.

## Chats become threads of Gustav

In the same update, everybody who has a chat gets an agent called Gustav, and all of their chats
become threads of this agent. Nobody has to do anything. Each chat keeps its title, messages, files
and recordings, its place in an application and the time when it was last used. Archived chats stay
archived, and a text that was not sent yet stays in the input. Gustav also gets a new, empty main
chat.

Core does this once, at the end of its first start. It compares the person of each chat before and
after. If a single chat would belong to somebody else or be missing, Core changes nothing and does not
start.

Two kinds of chats have no person, and nobody can use them in the new release:

- **The chats of people and service accounts that were removed are deleted,** with their messages,
  files and recordings. Nobody could open them any more. Only the backup still has them.
- **The chats of service accounts that still exist stop the conversion.** You decide about them first.

To see how many chats will be deleted, run this query before the update. It only reads:

```sql
SELECT count(*) AS chats FROM ai.conversations
WHERE created_by_user_id IS NULL AND created_by_service_account_id IS NULL;
```

### Find the chats of service accounts

A service account has no chats any more. Until now, a program could start chats with
the key of such an account. Run this query before the update. It only reads:

```sql
SELECT account.name, count(*) AS chats, max(chat.last_used_at) AS last_used
FROM ai.conversations chat
JOIN auth.service_accounts account ON account.id = chat.created_by_service_account_id
GROUP BY account.id, account.name
ORDER BY last_used DESC;
```

If it returns no row, you have nothing to do. Otherwise:

1. Find out who runs the program behind each account. It cannot use these chats after the update, and
   it cannot start new ones.
2. If somebody needs what was written, save it. This query returns the messages of these chats and
   contains what people wrote, so only administrators may see it:

   ```sql
   SELECT account.name, chat.short_id, chat.title, message.created_at, message.role, message.search_text
   FROM ai.messages message
   JOIN ai.conversations chat ON chat.id = message.conversation_id
   JOIN auth.service_accounts account ON account.id = chat.created_by_service_account_id
   ORDER BY account.name, chat.short_id, message.seq;
   ```

3. In step 3 of [Update](#update), when everything is stopped and the backup is there, delete the chats:

   ```sql
   DELETE FROM ai.conversations WHERE created_by_service_account_id IS NOT NULL;
   ```

If you forget it, Core does not start, and its log says how many such chats there are. All chats are
as before, and the accounts and keys are already converted. Stop Core, delete these chats, and start
it again. This start does not convert the accounts again, so wait only for the line that begins with
`✓ agents: chats`.

### Plan the time for the chats

How long the conversion takes depends on the number of people and chats and on what is stored with them.
Cloud is not available while it runs. On a test machine, 20,000 chats of 1,000 people took 20 seconds. We
have not measured more than that. To know the time for your data, restore the backup on a second machine
and start the new Core there first. Its log says how many chats became threads.

## Move to the new deployment folder

The files that run an installation are now together in one folder of the
repository, `apps/cloud/deploy`. The services and your data stay the same. The
[migration note](/en/docs/reference/deprecations-and-migrations#clouds-deployment-files-are-in-one-folder)
lists the old and the new places.

Read the part that fits your installation. If you deploy with Kubernetes or with
Compose files of your own, you have nothing to move.

### If you run your own copy of the files

Your folder, its `.env`, `secrets/` and your own Compose files stay where they
are. Only the place that you copy from changes.

1. Copy `compose.prod.yml` and `seccomp.json` from `apps/cloud/deploy` of the new
   release into your folder. The two files now belong next to each other. Older
   releases read `seccomp.json` from the subfolder `apps/cloud/services/runner`.
   Keep that subfolder until you no longer need to go back.
2. [Check the installation before you start it](#check-the-installation-before-you-start-it).

### If you run from a checkout

Compose names an installation after the folder of its first Compose file. This
folder is now `deploy`. Under a new name, Compose starts every service a second
time, with new and empty volumes. Step 3 keeps the old name.

1. Before you check out the new release, note the name of your installation. It is
   usually the name of the checkout's folder, such as `cloud`:

   ```bash
   docker compose ls --all
   ```

   After `docker compose down`, your installation is missing from this list. Its
   volumes still carry the name, in the first column of:

   ```bash
   docker volume ls --format '{{.Label "com.docker.compose.project"}}  {{.Name}}'
   ```

2. Check out the new release. Then move `.env`, `secrets/` and your own Compose
   files from the top folder to `apps/cloud/deploy`:

   ```bash
   mv .env secrets apps/cloud/deploy/
   ```

   Compose reads the relative paths of all files from the folder of the first
   one. If your own Compose files mount a folder such as `./data`, stop the
   installation and move that folder too, or change the path. Otherwise Compose
   creates an empty folder in the new place.
3. Set the name from step 1 in `apps/cloud/deploy/.env`:

   ```bash
   COMPOSE_PROJECT_NAME=cloud
   ```

4. Change the folder in every script, timer and service unit that starts Compose
   or loads the AppArmor profile. The profile itself has not changed.
5. Change to `apps/cloud/deploy` and
   [check the installation before you start it](#check-the-installation-before-you-start-it).

### Check the installation before you start it

In the folder of `compose.prod.yml`, list the containers. Pass the same `-f`
options as for a start:

```bash
docker compose -f compose.prod.yml ps --all
```

The list must show the containers that run now. If it is empty, do not start.
Compose then uses another name than your installation. Find the right one with
`docker compose ls --all`, set it as `COMPOSE_PROJECT_NAME` in `.env` and list the
containers again.

If you removed the containers with `docker compose down`, the list stays empty, also
under the right name. Compare two names instead. The first command shows the one
that Compose uses, the second one the project of each volume in its first column:

```bash
docker compose -f compose.prod.yml config --no-interpolate | grep '^name:'
docker volume ls --format '{{.Label "com.docker.compose.project"}}  {{.Name}}'
```

If the volumes of your installation carry the name that Compose uses, you can start.

In a checkout with Bun, a command looks for the same mistake. Run it in the top
folder and name every Compose file that you start, with its path from there. In
this example, your own file is `compose.infra.yml`:

```bash
bun run release:preflight --project-only \
  --compose apps/cloud/deploy/compose.prod.yml \
  --compose apps/cloud/deploy/compose.infra.yml
```

It stops when Cloud is on this host under another name and nothing sets the name of
these files, or when the name you set has no containers or volumes yet. When both
names have some, it only tells you. It does not see data in a folder or in a volume
with a fixed name. What you compared above stays the proof.

A note that it cannot tell whether volumes of other projects belong to an
installation that was shut down is no failure: the files you named have no
volumes after the project, and nothing sets the name. Name every Compose file
that you start with `--compose` and run it again. If the note stays and you named
them all, compare the two names as above before you start.

Then start with your usual command. Compose replaces the existing containers.
Afterwards, `docker compose ls` shows your installation once and under its old
name, and Cloud opens with your data.

### If a second installation started

The first installation and its volumes are untouched. Remove the containers of
the second one with the same `-f` options as for the start. Then set
`COMPOSE_PROJECT_NAME` and check again:

```bash
docker compose -p deploy -f compose.prod.yml down
```

`-p` is the name of the second installation. Do not add `--volumes` before you
have seen your data in the first one.

### Go back to the previous release

Moving the files changes no data, so you can move them back. In your own copy,
restore the previous `compose.prod.yml`. In a checkout, check out the previous
release, move `.env`, `secrets/` and your own Compose files back to the top
folder, and start there. `COMPOSE_PROJECT_NAME` can stay in `.env`.

Whether the previous release can run with the database of the new one depends on the
release; see [Roll back](/en/docs/contributing/release-process#roll-back). After the
[changeover to one account for each API key](#change-over-to-one-account-for-each-api-key)
it cannot, so [restore the backup](#go-back) first.

## Upgrade Assistant Action policies

Upgrade Core and the services that read capability manifests before deploying
Spaces, Notebooks, or another app that declares `chat: "automatic"`. Older readers omit
Actions with an unknown policy field. When rolling back, restore the provider
first so that older readers can discover its Actions. The setting affects
signed-in personal Assistant turns only. It needs no database migration or
change to background grants.

## Coordinate an existing installation's identity upgrade

Use one maintenance window for the gateway, Core, OAuth, applications, and
background workers. Replacing images alone is insufficient when the old
installation lacks NATS or the identity secrets below. Record the actual image
digests and source revisions; an approximate installation date does not identify
which migrations apply. The identity checks do not replace the separate Sync,
Notebook, or application-schema upgrade checks.

### Prepare before stopping services

1. Pull a complete immutable release image set and retain the previous image
   digests and deployment configuration for recovery. Include independently
   deployed apps and workers in the inventory; old processes must not keep
   writing after the migration.
2. Preserve the existing `APP_SECRET`, database, and saved public `app.url`.
   If Core identity keys already exist, preserve their current KEK. If this is
   the installation's first Core identity release, provision an independent
   `CLOUD_IDENTITY_KEY_ENCRYPTION_KEY` for Core; Core creates its signing keys
   during startup. Do not replace a KEK protecting existing rows with a newly
   generated value.
3. When running OAuth, supply
   an enrolled `oauth` app key, or give the same legacy
   `CLOUD_OAUTH_BROKER_SECRET` to Core and OAuth. OAuth needs no workload-credential
   provisioning. Supply private Core/OAuth origins as described in
   [Runtime configuration](/en/docs/operations/runtime-configuration), and check
   NATS, database, cache, private-network, and clock prerequisites above.
4. Quiesce user writes and new background work while old workers finish accepted
   work. Close Notebook editing connections and prove that their final updates
   reached durable snapshots before stopping the old snapshot workers. For an
   existing NATS installation, use the applicable
   [snapshot cutover check](/en/docs/operations/notebooks-snapshot-cutover).
   That NATS check does not inspect Redis-backed Sync v5 history; a v5 upgrade
   needs snapshot coverage established against the old release first.
5. Stop all old application processes after their drain checks pass. Make a
   [complete backup](/en/docs/operations/back-up-and-restore). Verify the restore path
   before allowing new migrations to run. Keep ingress restricted.

### Start the new release and verify it

1. Check persistent infrastructure, then start updated Core alone. Wait for
   migrations, key initialization, and its private `/_cloud/ready` endpoint.
   Confirm that the private session and invocation JWKS endpoints respond.
2. Start updated OAuth and the other selected apps, then the gateway. OAuth
   checks Core's authority before its migrations. Check every service's private
   readiness and its registered public route; gateway health alone is not enough.
   The supplied Compose orders OAuth after Core, but does not impose that order
   on every other application. Core and OAuth must run the same new release;
   OAuth sign-ins and refreshes fail until both are updated. Update every
   application built on `@k2b/cloud` to enforce the live account-epoch check.
3. Sign in again with the installation's normal account method. Check logout
   and re-login, an authorized app page, global search, a dashboard widget, and
   a Notebook edit that survives reconnect and reload. If OAuth is used, test an
   existing client's authorization and refresh flow through the real HTTPS
   ingress. Old browser sessions and old OAuth access/ID tokens are rejected;
   client registrations and client secrets are retained. Existing OAuth sign-ins
   of people end once, including their refresh grants and unredeemed codes.
   Run `cld login` again and reconnect MCP clients and other apps. See
   [OAuth sign-ins end once on upgrade](/en/docs/reference/deprecations-and-migrations#oauth-sign-ins-end-once-on-upgrade)
   for rolling-update behavior.
4. Check startup logs and the
   [JSON metadata repairs](/en/docs/operations/repair-jsonb-containers). Those
   repairs run on startup; no blanket manual repair or database reset is needed.
   Apply each app's separate schema requirements before enabling it. Provision
   Mail's workload credential only if its background integrations are used;
   routines without a mandate require owner recreation. Neither is
   an OAuth startup prerequisite.
5. For the supplied platform Compose, run the read-only
   [fleet check](/en/docs/operations/build-and-deploy#deploy-the-service) against
   the new release. Review each app's Sync resources and failures, then reopen
   normal traffic. Keep backups and retired broker resources through acceptance.

If a startup or functional check fails, keep traffic restricted and inspect the
owning service. Do not restart old binaries against the migrated database or
flush shared Valkey/NATS state. Restore the coordinated pre-upgrade data,
secrets, and old image set if rollback is necessary. See the
[identity cutover contract](/en/docs/reference/deprecations-and-migrations#jwt-only-sessions-and-internal-invocations)
for token compatibility and [Identity key operations](/en/docs/operations/identity-key-operations)
for key recovery.

## Enable nested capability Queries

Upgrade Core and the applications taking part in a nested Query to the same
Cloud release before using `context.query()`. Older invocation verifiers reject
the child token's new parent binding. Core adds three nullable columns to
`capabilities.executions` during its normal migration; existing history remains
readable.

Set the existing `CLOUD_CORE_INTERNAL_ORIGIN` on the calling application and
allow its private requests to Core's
`POST /api/_internal/identity/v1/invoke-child` route. Core and the target
application need their shared Valkey connection. Core holds a short-lived
exchange lease there, containing revocation coordinates and turn metadata,
never the original session cookie or bearer credential. Optional lease setup
runs after signing commits and gets 1% of the 30-second parent-token window
(300 ms); a failed or stalled store disables nesting. Leases expire within
the parent's 30-second token lifetime. Cleanup starts when dispatch ends and
does not delay the original response; expiry bounds cleanup failures.
Unavailable or lost lease state disables nesting without failing the original
invocation. It denies the nested Query; do not substitute an
application permission cache.

The initial budget permits one child Query and no further nesting. Mandate
policies and Assistant tool restrictions must include that Query explicitly.
Check a permitted reader, a denied reader and cancellation before enabling the
consuming workflow. Use `requestId`, `parentInvocationId` and `viaAppId` in
capability execution history to inspect the chain. See
[App capabilities](/en/docs/platform/capabilities#read-from-another-capability-handler).

## Upgrade from Sync v5

The Redis-backed Sync v5 runtime cannot read or write Sync v6 state. Finish or
explicitly reconcile accepted work before switching all applications together.
Notebook updates must be fully snapshotted into Postgres before the cursor
schema changes. Follow the repository's Sync v6 migration runbook; backing up
Redis alone does not prove that a notebook snapshot includes its last update.

Use the Sync view in Gateway Ops to inspect each application's resources,
schedules and dead letters. Requeue and manual schedule runs are administrator
actions routed through Core with target-bound invocation credentials.
Use the separate NATS view for infrastructure diagnostics. Configure its
system-account credentials only on Gateway Ops and set up independent outage
monitoring as described in [NATS operations](/en/docs/operations/nats-operations).

## Upgrade from Sync 6.2.0

Deploy Cloud's pinned Sync 6.4.0 version after stopping every old producer and
worker. Old workers can overwrite or delete repaired coalescing claims, so
these versions must not share a running fleet. Keep Postgres, Valkey, and NATS
data and take backups before starting the new release. If readiness reports a
`ResourceDriftError`, repair only the named resource as the migration runbook
describes: a drifted consumer is deleted alone and its stream keeps the
retained work; a drifted stream is deleted only where the runbook lists its
work as ephemeral or recoverable from Postgres.

First quiesce new work while old workers can finish. Complete the
[notebook snapshot checks](/en/docs/operations/notebooks-snapshot-cutover) and
the [FreeIPA backfill checks](/en/docs/operations/freeipa#backfill-account-expiry-dates).
Keep retired broker resources through verification.

Grids requires a fresh schema when replacing an older Grids storage layout;
there is no in-place upgrade. See [Grids schema reset](/en/docs/reference/deprecations-and-migrations#grids-starts-with-a-fresh-schema).

If Sync reports a legacy pending claim without queued input, reconcile that
specific job against its application's durable state before clearing its
claim and resubmitting it. Do not clear claims in bulk or fabricate lost input.
After startup, verify each application's resources, schedules, and dead letters
through Core, plus normal domain reads and recovery.

Application authors remove calls to `syncOps.registerDeadLetters()` and
`syncOps.registerScheduler()`: Cloud discovers native handles automatically.
Custom administration clients must include `queue`, `job`, or `topic` in dead-letter
mutation paths, between `/dead-letters/` and the resource name.

## Exact Notebook source appends

Clients that save source in chunks require a Notebooks deployment whose
`note.edit` capability accepts `separator: "none"` on append operations.
Upgrade Notebooks before enabling those clients. Existing append calls retain
their paragraph behavior; capability request limits, permissions, and revision
checks are unchanged. See [Notebooks](/en/apps/notebooks) for chunk limits and
recovery after a lost response.

## Optional BM25 search ranking

Notebooks, Mail, Assistant conversations, AI memories, and AI Skills
search with native PostgreSQL full-text search. BM25 ranking with
`pg_textsearch` is optional; it changes the order of matches, not which
matches a user may see. This integration was verified with `pg_textsearch`
1.4.0 and 1.5.1 on PostgreSQL 17. The extension supports PostgreSQL 17 and 18;
check its [installation instructions](https://github.com/timescale/pg_textsearch)
against your operator-managed database before enabling it. Read
[Keep the library loaded while BM25 indexes exist](/en/docs/operations/deployment-requirements#keep-the-library-loaded-while-bm25-indexes-exist)
first: enabling BM25 is easy to undo only while the library is still loaded.

1. Install the extension package matching the database major version and architecture.
2. Add `pg_textsearch` to `shared_preload_libraries` and restart Postgres during
   an approved maintenance window.
3. Enable it in the Cloud database with `CREATE EXTENSION pg_textsearch`.
4. Restart Core, then Notebooks and Mail. Their setup creates the BM25 indexes.

| Application | BM25 indexes |
| --- | --- |
| Assistant conversations (Core) | `ai.conversations_search_bm25_idx`, `ai.messages_search_bm25_idx` |
| AI memories (Core) | `ai.memories_search_bm25_idx` |
| AI Skills (Core) | `ai.skills_search_bm25_idx` |
| Notebooks | `notebooks.notes_search_bm25_idx` |
| Mail | `mail.message_contents_bm25_idx`, built in the background; see [Optional Mail search ranking](/en/docs/operations/deployment-requirements#optional-mail-search-ranking) |

Step 3 can happen without you. On PostgreSQL 17 and later, Core's AI setup and
Notebooks setup run `CREATE EXTENSION IF NOT EXISTS pg_textsearch` when the
package is installed. Without the preload this fails and setup continues with
native search. With the preload and a database role that may create the
extension, it succeeds. A Postgres image that preloads `pg_textsearch`
therefore creates the extension and the AI and Notebooks indexes on the next
start, and from then on the database needs the library. Mail
builds its index on its first start after the extension exists. Run step 3
before restarting to create every index in one pass.

Mail checks extension and index availability on every search, so
running processes use the indexes once they are ready. Assistant
conversations, AI memories, AI Skills, and Notebooks check once per process
and use new indexes after Core or Notebooks restarts. If the extension or an
index is absent, native search remains active. Ordinary database failures are
still reported as errors.

Keep the existing database's storage and major version unchanged when testing
BM25 in a separate environment. Verify both search modes with real application
articles and the required language; a healthy Postgres container alone does
not prove that the optional indexes are usable.

### Keep the library loaded while BM25 indexes exist

BM25 is optional when you set it up, not afterwards. Once any index above
exists, Postgres rejects every statement on its table unless `pg_textsearch`
is in `shared_preload_libraries`. Reads, writes, `DROP INDEX`, and
`DROP EXTENSION pg_textsearch CASCADE` all fail:

```text
ERROR:  pg_textsearch must be loaded via shared_preload_libraries
HINT:  Add 'pg_textsearch' to shared_preload_libraries in postgresql.conf and restart the server.
```

When the package is missing from the server entirely, the same statements fail
with `could not access file "$libdir/pg_textsearch"`, and a server that still
lists `pg_textsearch` in `shared_preload_libraries` does not start.

Native search cannot take over, because it reads the same tables:

- Core setup stops with this error, so Core does not start. Notebooks setup
  fails the same way.
- Mail usually starts, but conversation lists, messages, search, and
  synchronization fail, because they read and write `mail.message_contents`.
  An upgrade whose Mail setup changes that table stops Mail setup too.

Treat the preloaded library as part of the database. Every server that runs it
needs the package installed and `pg_textsearch` in `shared_preload_libraries`:

- streaming replicas and standbys that serve reads or can be promoted;
- any server you restore a backup into;
- the new cluster of a major-version upgrade, which must be PostgreSQL 17 or
  later;
- a replacement Postgres image or configuration. The `postgres:17-alpine`
  image, for example, does not include the package.

#### Recover a server without the library

1. Install the package matching the server's major version.
2. Add `pg_textsearch` to `shared_preload_libraries` and restart Postgres.
3. Restart Core, then the other applications. Processes that kept running may
   have switched to native ranking and return to BM25 only after a restart.

The tables and BM25 indexes are intact; nothing needs to be rebuilt.

#### Return to native search

Remove BM25 while the library is still loaded:

1. Stop Core, Notebooks, and Mail, so that their setup cannot recreate the
   extension or its indexes.
2. In the Cloud database, remove the extension together with every BM25 index:

   ```sql
   DROP EXTENSION pg_textsearch CASCADE;
   ```

   Dropping only the indexes is not enough: while the extension remains, Core,
   Notebooks, and Mail create them again on their next start. Run the same
   statement in every other database on this server that has the extension.
3. Remove `pg_textsearch` from `shared_preload_libraries` and restart Postgres.
   Do this before starting Cloud again; otherwise setup can recreate the
   extension.
4. Start Core, then the other applications. Setup logs that the optional BM25
   indexes are unavailable and keeps native search.

Mailboxes set to `pg_textsearch` then search natively;
`cld mail operator status --mailbox <mailbox>` shows `search postgres (fallback)`.

#### Restore a backup without the library

With default options, `pg_restore` into a server without the library restores
every table and row, but exits with status 1: creating the extension and each
BM25 index fails. The restored database then searches natively. With
`--single-transaction` or `--exit-on-error`, the restore stops at the
extension before any table exists. To restore a custom-format dump without
these errors, with or without these options, leave the BM25 objects out:

```bash
pg_restore --list cloud.dump | grep -v -E 'pg_textsearch|_bm25_' > restore.list
pg_restore --use-list restore.list --dbname <target-database> cloud.dump
```

Compare the two lists first: only the extension, its comment, and the indexes
in the table above may be missing. To keep BM25, restore into a server that
preloads the library instead.

A plain-format dump restored with `psql` reports the same errors. By default
`psql` continues, restores the data, and exits with status 0; with
`ON_ERROR_STOP` it stops at the extension before any table exists. Check that
every error names `pg_textsearch` or `bm25`, or restore into a server that
preloads the library.

### Files capability downloads

The Filegate public origin must be reachable from the requesting user's browser
or CLI. See [private file lists and downloads](/en/apps/filesv2/automation#compose-private-file-lists-and-downloads)
for the capability flow, lease expiry, and access checks.

## Upgrade Filegate to 7.1.0

This Cloud release uses `@k2b/filegate` 7.1.0. Upgrade the Filegate server to
7.1.0 before starting the updated Files application. The development Compose
configuration uses `ghcr.io/k2b-dev/filegate:7.1.0`; production operators update
their independently managed Filegate service.

Stop Filegate and take a coordinated backup of its roots, including `.filegate`,
and its complete `state_dir`, preserving ownership, ACLs, and extended attributes.
A file copy
[does not bring back links and saved versions](/en/apps/filesv2/automation#check-root-capabilities-and-transfers).
Keep the root paths, configuration, token and state directory in place. The first 7.1.0 startup rebuilds each index still stored in format 2
once; allow additional startup time for large roots. File IDs, managed revisions,
versions and upload sessions are retained. Do not delete the state directory to
force a rebuild.

After startup, verify authorized browsing, filename search, upload and download,
and denied access on each storage area. Restart any paginated query that returns
`409 cursor_invalid`: the daemon restart invalidates old cursors. Search scans
have a ten-second server budget; if Files reports a search limit, narrow the
folder or query before retrying.

See the [Filegate 7.1.0 release notes](https://github.com/k2b-dev/filegate/releases/tag/v7.1.0).

## Optional Mail search ranking

Mail searches with native PostgreSQL full-text search on every supported
version. With `pg_textsearch` installed as described in
[Optional BM25 search ranking](/en/docs/operations/deployment-requirements#optional-bm25-search-ranking), Mail ranks with
BM25 once its index `mail.message_contents_bm25_idx` is valid. Mailboxes set
to `postgres` keep native ranking.

Mail creates the index itself. After its schema setup, every Mail start checks
for the extension and the index. If the index is missing or invalid, Mail
builds it in the background with `CREATE INDEX CONCURRENTLY`:

- Mail starts and searches natively while the index builds; mail keeps
  arriving.
- One Mail process builds at a time, coordinated through a NATS lease. A build
  that another process or an operator is still running is left alone. Postgres
  hides which index another database role builds, so while another role builds
  any index in the same database, Mail logs that and leaves the build to its
  next start. Every step is a single statement without session state, so the
  build also works behind a transaction pooler.
- The build has no time limit. With `pg_textsearch` 1.5.1, a build reacts to a
  cancel request or `statement_timeout` only after it has read every message,
  so a limit would only discard a finished build.
- A build that fails is removed, logged as a warning from `mail:migrate`, and
  tried again on the next start. An invalid index left by an interrupted build,
  or an index of another kind under the same name, is replaced on the next
  start.

Build time grows with the stored message text. With 92,000 invented messages
of about 1 KB of text each on PostgreSQL 17 and `pg_textsearch` 1.4.0, the
build took 18 to 24 seconds and the index used 34 MB. While it runs, the build
holds a lock that keeps autovacuum and other schema changes on Mail messages
waiting. The current Mail setup does not need that lock once its indexes exist,
but an older Mail image that starts during the build waits for it and can fail
its setup until the build finishes.

To decide when the build runs, create the index yourself before Mail starts,
for example in a maintenance window. Mail then finds the valid index and skips
its build:

```sql
SET statement_timeout = 0;
CREATE INDEX CONCURRENTLY IF NOT EXISTS message_contents_bm25_idx
  ON mail.message_contents
  USING bm25 ((COALESCE(subject, '') || ' ' || COALESCE(subject, '') || ' ' || COALESCE(plain_text, '')))
  WITH (text_config = 'simple');
```

Check a mailbox with `cld mail status --mailbox <mailbox> --json`:
`search.pgTextsearchInstalled` shows the extension, and `search.bm25Ready`
turns `true` once the index is valid. To return one mailbox to native ranking,
run `cld mail configure --mailbox <mailbox> --search-backend postgres`. To
remove BM25 ranking for every mailbox, drop the index:

```sql
DROP INDEX CONCURRENTLY IF EXISTS mail.message_contents_bm25_idx;
```

Mail builds the index again on its next start while the extension stays
installed, so set the mailboxes to `postgres` first if BM25 should stay off.
Dropping Mail's index does not remove the need for the preloaded library while
the other BM25 indexes exist; to stop using `pg_textsearch` entirely, follow
[Return to native search](/en/docs/operations/deployment-requirements#return-to-native-search). See [Mail search in large mailboxes](/en/apps/mail/guide#search-in-large-mailboxes)
for how search bounds its work.

### Browser map images in PDF

Map image exports reuse the browser's existing Cloud map and the isolated
print-image decoder. They require no new service, provider key, network access
for Gotenberg or credential forwarding. The application must bound its multipart
request before parsing, authorize the saved document and bind uploaded images to
its current revision. Headless exports without a browser capture retain an
explicit map-image omission or fail when images are required. See
[Upload browser map snapshots](/en/docs/platform/pdf-and-templates#upload-browser-map-snapshots).

### Assistant saved maps

AI Core's existing migration creates `ai.maps` in its PostgreSQL database.
Conversation deletion removes its maps. Map changes require the current owner
and an unchanged revision; concurrent edits are rejected before provider work.
No new service, environment variable, or browser credential is required. Configure
Geo in Core to enable provider queries; without configuration, Assistant keeps
the conversation and shows the unavailable state without requesting map assets.
Core reserves estimated routing costs from straight-line distance × 2.0.
Actual overruns are recorded and stop further paid steps until the person
explicitly continues. Geoapify does not guarantee a cap on its side.

### Named place searches

Core's `place.search` accepts an optional `name` filter within its required
categories and geographic controls. Assistant route searches expose this filter.
Existing category-only callers continue to work. There is no new configuration,
migration, or service requirement; searches use the existing Geoapify key and
credit budget. See [Places and maps](/en/docs/platform/places-and-maps).

### Administrative Cloud app pairing

Deploy Core and the `pwa` application from the same release before enabling
administrators to pair the Cloud app from Accounts. Core startup adds the
initiating administrator and device-confirmation hash to app pairings, extends
the existing pairing state constraint, and stores the setup administrator on
paired devices for notification retries. The migration is additive and retains
existing self-pairings and devices. It needs no new configuration, service or
secret. Allow Core's startup migration to finish before serving the new routes.

Administrative pairing pauses after the web code match until the claiming
device explicitly confirms its named account and setup administrator. Older
clients that only poll completion remain waiting and receive no credentials;
reload the installed app to use its current confirmation screen. Verify this
boundary with an administrator web sign-in less than ten minutes old and an
active test account: reject once and check that no device appears, then start
again and confirm on the device. Check the account's device list, paired-device
notice and audit identities. Self-pairing and Cloud Login keep their existing
flows. See [administrative Cloud app pairing](/en/docs/reference/account-administration#pair-the-cloud-app-for-another-account)
for endpoints and states.

## Capability content provenance after the upgrade

Capability Query, Action, review, and stream handlers receive the framework-derived `via`
metadata (`assistant`, `mcp`, or `null`). Application authors must persist and display it when implementing Actions that
create or change visible content. Existing stored content is not backfilled.
This adds no permission and needs no operator configuration. See
[App capabilities](/en/docs/platform/capabilities).

## Chat posting Action after the upgrade

Deploy Chat with `chat.message.post` to let authorized background callers post
results into existing Chat conversations and channels. It uses current write
access and the normal Chat rate limits; its explicit policy grants no access.
No new service, setting, secret or data migration is required. Existing item
discussions keep `chat.discussion.post`. See [Post a message to a Chat
conversation](/en/docs/platform/chat-discussions#post-a-message-to-a-chat-conversation).
