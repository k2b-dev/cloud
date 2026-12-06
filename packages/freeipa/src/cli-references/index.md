# IPA Hosts CLI

## What IPA Hosts is

IPA Hosts mirrors FreeIPA hosts and hostgroups so administrators can inspect them, manage selected host data, and schedule synchronization with FreeIPA.

Use `cld freeipa` to manage FreeIPA hosts, hostgroups, and the Cloud-managed host synchronization schedule.

## Inspect hosts and hostgroups

```bash
cld freeipa hosts list --search "lab" --json
cld freeipa hosts get workstation.example.org --json
cld freeipa groups list --search "lab" --json
cld freeipa groups search "workstations" --json
```

Use fully qualified host names for host operations. List or search hostgroups before changing a membership.

## Update host membership and metadata

```bash
cld freeipa hosts update workstation.example.org --location "Office" --mac-address 00:11:22:33:44:55
cld freeipa hosts add-group workstation.example.org workstations
cld freeipa hosts remove-group workstation.example.org workstations --yes
cld freeipa groups create --name workstations --description "Managed workstations"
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
| Hostgroups | `groups list`, `groups search`, `groups create`, `groups update`, `groups delete` |
| Synchronization | `sync status`, `sync schedule`, `sync run` |
