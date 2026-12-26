# Admin accounts, permissions and audit log

## First Super Admin

Until the first Super Admin exists, the former shared password (`ADMIN_PASSWORD_HASH`) still works, so nobody is locked out. Sign in with an empty email field.

1. On the server, run this in a terminal from the `server` folder of a built release:

   ```bash
   set -a; . /srv/starsteps/shared/api.env; set +a      # production only; locally the command reads server/.env
   npm run admin:setup                                  # needs a build: npm run build
   ```

2. Check the database name it shows, then enter the email address, name and password. The password is typed hidden and is not logged or accepted as an argument.
3. Sign in at `/admin` with the email address.
4. Remove `ADMIN_PASSWORD_HASH` from the environment once a rollback to an older release is no longer needed.

From step 2 on, the shared password is refused and every session opened with it has ended. This does not come back if the Super Admin is deactivated later.

There is no web page for creating the first Super Admin, because anyone could reach it. The same command repairs access: for an existing address it sets a new password, the Super Admin role and the active status.

## Accounts

- A Super Admin creates accounts under **Administrators**. The new administrator receives a link by email, valid for 24 hours, and chooses the password. If the email fails, the account exists and the link can be sent again.
- Addresses are unique, without regard to upper or lower case.
- Passwords have at least 12 characters and at most 72 bytes, and are stored with bcrypt.
- Deactivating an account ends its sessions at once. Accounts are not deleted, so the audit log stays readable.
- The last active Super Admin cannot be deactivated or demoted, and nobody can change their own role.

## Permissions

A Super Admin may do everything. An Admin has only the permissions selected for the account:

| Permission | Allows |
|---|---|
| `seminars` | Create, change, publish and cancel seminars, and see their student lists |
| `registrations` | See registrations and student journeys |
| `registrations.delete` | Permanently delete registrations |
| `payments` | Payment reviews, receipts, duplicate and late payments |
| `messages` | Message history, resend and retry |
| `live` | Start and moderate live seminars, including the registration list |
| `access` | Grant or withdraw manual live access |
| `settings` | Seminar fee, notification settings and automations |

Accounts and the audit log are for Super Admins only. The API checks every request; the dashboard only hides what is not allowed. An automated test fails if an admin route has no permission. Changes apply to open sessions at once.

## Sessions

- The cookie holds a random value and is `HttpOnly`, `SameSite=Lax` and, in production, `Secure`. The database stores only a keyed hash of it (`AdminSession`). Nothing is kept in `localStorage`.
- Every request looks the session up. It ends after 8 hours, after 2 hours without use, and at once on sign-out, password change or reset, address change and deactivation.
- After sign-out, a copy of the cookie is refused. **Before that, a copied cookie works like the original**, as with any session cookie. Administrators can see and end their sessions under **My Account**.
- Ended sessions are removed after 30 days.
- Changes from another website are refused by the origin check. Sign-in allows 5 failures in 15 minutes per network address.

## Forgotten password

**Forgot password?** sends a link valid for 30 minutes. It works once and ends all sessions of the account. The answer is the same for unknown addresses. The link needs working email (Resend); without it, use `npm run admin:setup`.

## Audit log

`AuditLog` records sign-ins, failed sign-ins, sign-outs, account and permission changes, seminar changes, manual access, refund-related access changes, deletions, payment decisions, settings and automation changes, and live-seminar actions. Each entry has the administrator, action, target, time and a few details.

Passwords, codes, tokens, keys and card data are never stored, and email addresses and phone numbers in free text are replaced. The application cannot change or delete entries. Someone with write access to the database can.

Entries are written just after most changes, not in the same transaction. If the database fails at that moment, the change can be saved while the request reports an error. Account, access and refund changes are saved together with their entry.
