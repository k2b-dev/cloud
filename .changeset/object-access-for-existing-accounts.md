---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Whoever manages an object can give a service account that exists already access to it, change the level and take the access away. Every type that declares `serviceAccounts` with `grants` has the routes `GET`, `PUT` and `DELETE /<object>/access/<account>` for this, and an application changes nothing. Only a person can use them, in the browser or in the mobile app: a personal API key, `cld` and an agent are refused. The audit log says who gave which account access to which object. For the account of another person, a manager can only take access away that is there. Every other request gets the same answer as for an account that does not exist.

`grants.write` and `grants.remove` of such a declaration take an object that only Cloud can make, after it has locked the object and seen that the caller manages it. The functions that your application writes stay as they are. The audit log now names a service account also where an entry holds only its ID, such as after a refused attempt.
