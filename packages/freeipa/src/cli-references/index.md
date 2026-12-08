# FreeIPA CLI

## What IPA Hosts is

IPA Hosts mirrors FreeIPA hosts and hostgroups so administrators can inspect them, manage selected host data, and schedule synchronization with FreeIPA.

Use `cld freeipa` to manage FreeIPA hosts, hostgroups, and the Cloud-managed host synchronization schedule.

## Inspect hosts and hostgroups

```bash
cld freeipa hosts list --search "lab" --json
cld freeipa hosts get workstation.example.org --json
cld freeipa hostgroups list --search "lab" --json
cld freeipa hostgroups search "workstations" --json
```

Use fully qualified host names for host operations. List or search hostgroups before changing a membership.

## Update host membership and metadata

```bash
cld freeipa hosts update workstation.example.org --location "Office" --mac-address 00:11:22:33:44:55
cld freeipa hosts add-group workstation.example.org workstations
cld freeipa hosts remove-group workstation.example.org workstations --yes
cld freeipa hostgroups create --name workstations --description "Managed workstations"
```

Hostgroup removal and deleting a host or hostgroup require `--yes`. Inspect the host and its existing hostgroups first, especially before removing access-related memberships.

## Synchronization

```bash
cld freeipa sync status --json
cld freeipa sync schedule --cron "0 * * * *"
cld freeipa sync run --yes
```

Changing the schedule changes when FreeIPA host data is synchronized. Trigger a manual run only when the user requested it or after confirming the schedule and expected impact.

## Complete command catalogue

Run `cld freeipa <command> --help` for flags and argument order.

| Area | Commands |
| --- | --- |
| Hosts | `hosts list`, `hosts get`, `hosts update`, `hosts delete`, `hosts add-group`, `hosts remove-group` |
| Hostgroups | `hostgroups list`, `hostgroups search`, `hostgroups create`, `hostgroups update`, `hostgroups delete` |
| Synchronization | `sync status`, `sync schedule`, `sync run` |
| Account source | `source preview`, `source switch`, `source switch status` |

## Take over Core's FreeIPA accounts

`source preview` prints what the takeover would change, the accounts and
groups it writes with the time one attempt needs against the most it may
take, the fingerprint and Core's confirmation link. An administrator confirms in the browser and gets a
ticket. `source switch --yes --stdin` reads the ticket from standard input
(`--ticket-file` from a file); the command refuses it as a value. Without a
ticket it only finishes a takeover that already committed. `source switch
status <id>` reports `running`, `switched` or `failed` with the reason in
words; when a switched takeover's first sync did not start, it says to run
`source switch --yes` without a ticket. Never retry `too_large_for_one_attempt`. After
`pending_requests`, the open account requests in Core must be accepted or denied first; then the same ticket
works while it lasts. Start the takeover only when
the user asked for it.

## Directory groups

After the operator makes this application the account-source owner, use
`cld freeipa groups list|get|create|update|make-posix|delete`. The group argument
is its exact handle or directory entry ID. `groups list --scope managed` lists
the groups the caller manages; other scopes are `all`, `member` and `direct`.
Use the returned `--after` cursor for the next page.

`groups members list|add|remove` and `groups managers list|add|remove` take the
group argument. For add/remove, pass exactly one of `--user <handle-or-id>` or
`--group <handle-or-id>`. Removing a member or manager, deleting a group and
converting it to POSIX require `--yes`. A delete without `--yes` reports its
Cloud grants before refusing the change.

Full users may read all groups. Effective managers may change the members of
their groups; other writes require a Cloud administrator. A removal affecting
a usable administrator is refused with `remove_admin_first` and the accounts.
A complete current sync is required; `not_owner` means the operator has not
switched this source to the application.

A directory write may succeed while Cloud is still applying the change. Read
`groups get <group> --json` for pending counts and failures. After deletion use
`GET /api/freeipa/groups/:id/pending`. Do not report a revocation as complete
until the outstanding change count is zero. Conflicts keep their pending row;
resolve the reported directory or administrator conflict and let delivery retry.
