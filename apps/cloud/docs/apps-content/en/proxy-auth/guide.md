---
title: Open a protected service
navTitle: User guide
section: Platform
order: 331
description: Check your Cloud account and find out why a service denied access.
tags: [proxy-auth, forward-auth, traefik]
updated: 2026-12-13
---

# Open a protected service

## Use Proxy Auth

1. Open the link to the service you want to use.
2. If Cloud asks you to sign in, use the account that belongs to the
   service's allowed group.
3. Check that the service opens. If you see **Forbidden**, ask an
   administrator to check your group membership. Include the service
   address and your Cloud username.

The **Verify URL** belongs in Traefik. Ask for the service address if
someone sent you that URL by mistake.

## Check a blocked client

As an administrator, open **Proxy Auth** at `/admin/proxy-auth`. Use
**Search clients** to find the service. Compare **Allowed groups** with
the person's [group membership](/en/apps/accounts/guide#use-accounts).

A **Blocked** client has no allowed group. Under **Nobody gets through**,
select **Choose groups** and add the group that should have access.
Ask the person to open the service again.
