---
title: Check a Cloud sign-in request
navTitle: User guide
section: Platform
order: 321
description: Recognize your own request, confirm a device code or decline unexpected access.
tags: [oauth, oidc, identity]
updated: 2026-12-13
---

# Check a Cloud sign-in request

## Use OAuth

1. Open the app you want to connect and start signing in.
   Check the Cloud account, app name and requested access on the
   confirmation page.
2. For a device sign-in, open `/oauth/device` on your Cloud installation.
   Enter the **Code** from your device and select **Continue**.
3. Compare the code on both screens. Choose **Allow access** only if you
   started the request and the details match. Otherwise choose **Deny**.

When Cloud shows **Device connected**, return to the device. If the code
expired, start sign-in again there. Cloud may ask you to
[confirm new access](/en/docs/identity/oauth#confirm-new-access) by
signing in again.

## Check who can sign in

As an administrator, open **OAuth** at `/admin/oauth`. Use
**Search OAuth clients** and check **Who may**. An allowed person must
match both the account profile and any user or group restrictions.
**No user sign-in** blocks everyone, even people listed individually.

## Register a client

1. Select **New client**. Use a separate name for each environment.
2. Choose **Public** for software that cannot keep a secret. Enable
   **Device sign-in** if it needs to sign in without a local browser.
   Choose **Confidential** for a server that can store a secret.
3. Enter one exact callback per line in **Redirect URIs**. Leave it empty
   if the client has no browser sign-in. Add a **Logout URI** if needed.
4. Limit scopes and choose who can sign in. Select **Save**.

Cloud shows a new or regenerated secret once. Store it in the application's
secret store. If the list fails to reload, select **Try again** in the
completion dialog. The client already exists.

To remove someone's access, [disconnect them from the client](/en/docs/identity/oauth#disconnect-people-from-a-client)
and [restrict future sign-ins](/en/docs/identity/oauth#restrict-authorization).
