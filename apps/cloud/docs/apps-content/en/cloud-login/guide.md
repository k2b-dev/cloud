---
title: Connect an account to Cloud Login
navTitle: User guide
section: Companion apps
order: 501
description: Pair your phone, check requests before approving them and recover if a device goes missing.
tags: [authentication, pwa, devices, guide]
updated: 2026-12-13
---

# Connect an account to Cloud Login

## Start using it

Sign in to your Cloud and open **Security & devices** (`/me/security`).
Under **Paired devices**, choose **Install app**. Open the suggested address
on your phone. On a new installation, choose **Continue in browser** if
prompted. You should see **No Cloud connected yet**. No account is paired
until you finish the steps below.

If **Pair a device** is missing or unavailable, ask your administrator to
check [app sign-in](/en/docs/accounts/app-sign-in). Keep another way to sign
in and protect your phone with a screen lock. Anyone who can open Cloud
Login on an unlocked phone can approve requests.

## Pair your phone

1. In Cloud, choose **Pair a device**. On the installation step, choose
   **Next** to see the pairing code. If prompted, choose **Confirm identity**
   and sign in again with the same account. Keep this page open.
2. In Cloud Login, choose **Add Cloud → Scan QR code**. Scan the pairing code
   on the Cloud page. Without a camera, choose **Copy pairing link** in Cloud,
   paste it into **Pairing link** in the app and choose **Continue**.
   Keep the link private. It expires after five minutes.
3. Check the Cloud address, **Account label**, and **Device name**. Safari may
   suggest only **iPhone** or **iPad**. Android may suggest a model number.
   Edit the names if needed, then choose **Trust Cloud and pair**.
4. Compare the six digits on both screens. If they differ, cancel the pairing.
   If they match, choose **The codes match — pair device** in Cloud. If you
   already have a paired device, approve the change on it as well.
5. In Cloud Login, choose **Both codes match.** Your account now has a card.
   Tap its info button to check the username and device name or choose
   **Copy username**. Offline, you may see details saved on an earlier visit.

To exit pairing, use **Close** or the ×. Tapping outside the dialog, swiping
down, or pressing Escape leaves it open.

Pair each account separately. Use **Menu → Manage accounts** to edit a
label, disconnect an account, or add another Cloud.

## Check a request

Open Cloud Login or tap the notification. A Cloud card opens its oldest
waiting request. Closing the request leaves it pending.

- **Browser sign-in**. Approve only a sign-in you started on your Cloud.
  Check the browser, time, and location when shown, and compare the code
  with the waiting page. Choose **Approve sign-in** only if everything
  matches. Otherwise choose **Deny**.
- **Terminal sign-in**. Check the client, Cloud, code, permissions, and
  duration. Compare the code with the one in your terminal. Deny a request
  you did not start or whose code differs. To grant less access, deny it
  and repeat [the terminal sign-in](/en/docs/operations/app-approval#approve-a-terminal-sign-in)
  with fewer scopes using `--scope`.
- **Approval request**. Read what the app wants to do and which chat
  requested it. **Approve** or **Deny** applies to this Action alone.
  For shortened details or more requests, open **Activity → Open approvals**
  at `/me/activity` on your Cloud.
- **Pair a device** or **Remove a device**. Check the name and approve only
  a change you started. A device can approve its own removal. Only another
  paired device can deny that removal.

A new browser in a country absent from your recent sign-in history can
trigger the warning **Did you start this sign-in?** If unsure, choose **Deny**.
Even a familiar browser or matching code cannot rule out phishing. A fake
page can relay the code. Use a passkey for phishing protection. See
[Read the request details](/en/docs/accounts/app-sign-in#read-the-request-details).

## Get notified

On iPhone or iPad, add Cloud Login to the Home Screen first and open it
there (iOS or iPadOS 16.4 or later). On the **Turn on notifications** card,
choose **Turn on**. Under **Menu → Notifications**, check for **Active**
and tap **Send test notification**. Request notifications show the Cloud
address and omit codes and account details.

If notifications are blocked, allow them in the browser or device settings.
If one is late, open the app to check pending requests directly.

## Install on Android

Open the configured address in Chrome and choose **Menu → Install app**.
In Samsung Internet, choose **Open in Chrome**. Android 14 and later may
block a package from Samsung Internet built for an older version of Android.
Cancel if you see that warning. Use Chrome or continue in the browser.

Each browser stores its own connections. If you switch to Chrome, pair each
account there first. In the old copy, choose **Manage accounts → Disconnect
Cloud → Revoke device** before uninstalling. If the old copy is gone,
remove its device in Cloud and approve removal in the new copy.

## Protect and recover

Cloud Login has no separate PIN. If you used one in an earlier version,
enter it once under **Remove app PIN** to keep your connections.

If your phone is lost or the app was reset, sign in to each Cloud another
way. [Remove the old device](/en/docs/accounts/devices#review-or-remove-a-device)
and approve removal on another paired device. If none remains, ask an
administrator to remove it. Resetting the app or choosing **Only remove from
this app** leaves the device registered in Cloud.

## Fix common problems

| What you see | What to do |
| --- | --- |
| Pairing stopped | Choose **Retry pairing**. After a reload, choose **Add Cloud** and paste the same link. If it expired, start again in Cloud. |
| The link belongs to a different Cloud Login address | Open the address from **Install app** on your Cloud and try again there. |
| **Waiting for connection.** | The app can open offline after an online visit. Reconnect to pair or approve. |
| **Not reachable** or **Approval not loaded** | Tap the info button for details, then **Check again** on the card. |
| **Device unavailable** | Check the account and paired device in Cloud, then reopen Cloud Login. |
| **Not confirmed** | Check the result in the original browser, terminal, or app before starting another request. Cloud Login does not resend the decision. |
