---
title: Check hosts and manage FreeIPA groups
navTitle: User guide
section: Operations
order: 411
description: Find ungrouped machines, update host details, and check whether FreeIPA accepted a change.
tags: [freeipa, hosts, hostgroups, guide]
updated: 2026-12-13
---

# Check hosts and manage FreeIPA groups

## Use Hosts

You need Cloud administrator access. These steps only read Cloud's copy of
the directory. If you see **No hosts from FreeIPA yet**, start with
[the first sync](#check-a-missing-host-or-an-old-value).

1. Open **Administration → Hosts**. Check when the list last synced.
2. Choose **Filter → Without a group**. The list now shows only machines
   with no recorded group. **No host matches** means none match your current
   search and filter.
3. If a machine appears, open it and check its full name. **Host groups**
   should show zero. Choose **Close**, then **Reset** to return to the list.

To check a specific machine, use **Search hosts** or press `/` and enter its
full name. Choose **No grouping** to see each machine once per page, even
if it belongs to several groups.

## Change a host or its groups

Check the full hostname first. Changes go straight to FreeIPA. Deleting a
host or group is permanent. To take a machine out of one group, use **Remove**
beside that group and confirm.

- To add a membership, open the host, choose **Add to hostgroup**, search for
  the group, select it, and choose **Add**. Reopen the host to check the list.
- To correct a description, locality, location, or MAC address, choose **Edit**
  and then **Save**. Enter each MAC address once, as in `AA:BB:CC:DD:EE:FF`.
- To create a group, choose **New hostgroup**, enter a name and optional
  description, and choose **Create**. Open a group to edit its description
  or check **Nested groups**. Manage nesting in FreeIPA.

If **Not added to** names some groups, the others may already have succeeded.
Check the names and directory permissions. Choosing **Add** again in the
same dialog retries only the outstanding groups. If Cloud says FreeIPA
already added the host, wait for the next sync or retry the addition to
refresh the local copy.

## Check a missing host or an old value

Clear the search and filters first. If you see **No hosts from FreeIPA yet**,
wait for the scheduled sync or choose **Sync now**. For **Sync overdue**,
open **Logs** to find the cause, then use **Sync again** after correcting it.

A sync refreshes Cloud's copy. It makes no changes in FreeIPA. Check the logs
for completion, reload Hosts, and look for the machine again. If a value
reverts, compare it with FreeIPA and check whether the original edit succeeded.
Cloud skips synchronization when FreeIPA is disabled. Incomplete configuration
causes the run to fail.

## Change the sync schedule

Select the schedule beside the last sync, or **Change schedule** on an empty
list. In **Sync schedule (cron)**, check the displayed time zone. Enter a
five-field expression such as `0 * * * *` for the start of every hour and
choose **Save**. Reopen the schedule to verify it. If the current schedule
could not load, retry the read before editing.
