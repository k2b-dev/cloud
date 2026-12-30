---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Whoever manages an object can give a service account that exists already access to it, change the level and take the access away. Every type that declares `serviceAccounts` with `grants` has the routes `GET`, `PUT` and `DELETE /<object>/access/<account>` for this, and an application changes nothing. Only a person can use them, in the browser or in the mobile app: a personal API key, `cld` and an agent are refused. The audit log says who gave which account access to which object.
