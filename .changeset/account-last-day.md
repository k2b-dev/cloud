---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

An account lasts until the end of the last day that Cloud shows for it, 23:59:59 UTC, also when Cloud worked out that day itself: for a new account with the preset lifetime, after an extension and after a change into another kind. Before, such an account ended at the time of day at which it was created or extended, and Cloud could delete it on the day it still showed as the last one. Cloud now deletes an account only after its last day is over. The exception is a FreeIPA account with the policy “Delete account”: as before, Cloud deletes it at the time that its end in FreeIPA gives, also during its last day. Only an end set in FreeIPA itself or by an older Cloud version can have such a time. An existing account keeps the end it has until someone extends or changes it. The list of people says when an account ends instead of when it is deleted, and the notices about the own account name the same day in every time zone.
