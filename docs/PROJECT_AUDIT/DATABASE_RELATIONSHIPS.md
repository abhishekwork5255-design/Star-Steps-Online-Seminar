# Database Relationships

## Collections

| Model/collection | Key fields | Relationships |
|---|---|---|
| `Student` | studentId, names, normalized names, email | Referenced by Registration |
| `StudentCounter` | `_id` year, sequence | Supplies annual student ID sequence |
| `Seminar` | title, description, date, start/end time, timezone, capacity, published, registrationOpen, status | Referenced by Registration, Payment and SeminarSession |
| `Registration` | student, studentId, contact, seminar reference, copy of the seminar details, status | Referenced by Payment and NotificationLog |
| `Payment` | registrationId, Razorpay IDs, amount, status, reminder fields, receipt flags | Belongs to Registration |
| `NotificationSettings` | channel enable flags, email/WhatsApp fields, event toggles | Singleton-like settings document |
| `NotificationLog` | registrationId, recipient, channel, status, message, error | Optional Registration reference |
| `CommunicationLog` | automationKey, registrationId, paymentId, template, status, attempt | Optional Registration and Payment references |
| `NotificationJob` | key, kind, registrationId, paymentId, status, attempts, nextAttemptAt, lastError | One message to a student; deleted with the registration |
| `PaymentSettings` | seminarFee, currency | Singleton-like settings document |
| `Admin` | email, passwordHash, role, permissions, active, reset token hash | Referenced by AdminSession |
| `AdminSession` | tokenHash, admin, expiresAt, lastUsedAt, revokedAt | Removed 30 days after it ends |
| `AuditLog` | actor, action, target, metadata | Never changed by the application |
| `AccessGrant` | registrationId, reason, granted and revoked by/at, active | Belongs to Registration |
| `SchedulerLease` | name, owner, expiry | One process per scheduler |

## Relationships

```text
Student 1 ─── N Registration
StudentCounter 1 ─── student ID sequences per year
Seminar 1 ─── N Registration
Seminar 1 ─── N Payment
Seminar 1 ─── 0..1 SeminarSession
Registration 1 ─── N Payment
Registration 1 ─── N NotificationLog
PaymentSettings 1 ─── current fee/currency
NotificationSettings 1 ─── current notification configuration
```

Student identity uniqueness is based on normalized email plus normalized name. Email alone is not unique.

## Important fields

### Student

- `studentId`: immutable and unique
- `idYear`: immutable

### Registration

- `status`: `registered`, `pending`, `cancelled`, `expired` (not paid in time; kept, without a seat)
- `holdExpiresAt`: end of the unpaid hold; empty once paid. `holdCheckAt`: next check
- No archive, opt-out, or completion field
- `seminar`: the managed seminar; missing on older registrations
- `seminarName`, `seminarDate`, `seminarTime`, `seminarSlot`, `seminarStartsAt`: a copy that is updated in the same transaction as the seminar

### Seminar

- Seats are counted from registrations that are neither cancelled nor expired; there is no separate counter
- `bookingVersion` is written by every booking and change, so these cannot overlap
- A seminar with registrations, payments or attendance cannot be deleted
- Cancelling cancels its registrations and leaves payments unchanged

### Unique indexes

| Collection | Fields | Applies to |
|---|---|---|
| Seminar | title, startsAt | Scheduled seminars |
| Registration | seminar, student | Registrations with a managed seminar and status `registered` |
| SeminarSession | seminarId | Sessions of managed seminars |
| Payment | razorpayPaymentId | Payments with a Razorpay payment. One payment cannot settle two orders |
| SeminarAttendance | sessionId, runId, participant and join time | One record per visit |
| NotificationJob | key | One job per message |
| Admin | email | Normalized to lower case |
| AdminSession | tokenHash | |
| AccessGrant | registrationId | Active grants |

The API builds all indexes at startup. Before the first real seminar, confirm them with `npm run db:check-indexes`. No index has to be created by hand, unless old duplicates prevented it.

### Payment

- `status`: `created`, `paid`, `failed`; `failed` is set through the Razorpay webhook worker
- `reminderTokenHash`: SHA-256 token, not raw token
- `reminderNextAt`, `reminderLeaseUntil`
- `reminderCount`
- `remindersStopped`
- `refundStatus`: empty, `pending`, `partial`, `refunded`, `failed`; `status` stays `paid`
- `lateReviewStatus`: `pending` while a payment without a seat waits for a decision
- receipt sent flags, delivery leases and undelivered-receipt review status

### NotificationLog

- channels: `email` or `whatsapp`
- status: `sent` or `failed`
- no template name, event name, attempt number, retry fields, or provider message ID

## Deletion dependencies

- Permanent registration deletion is implemented and runs in one MongoDB transaction; archiving is not implemented.
- Journey events, attendance, notification logs and non-payment communication logs of the registration are deleted.
- Payment records are kept with reminders stopped; payment-linked communication logs are kept without personal details.
- A Student, with their private chat and group memberships, is deleted only when no registration remains.
- Chat attachment storage keys are recorded for later cleanup; storage objects are not deleted.

## Retention requirements

No explicit data retention policy is configured. Proposed policy should define:

- payment and tax/receipt retention;
- student personal-data retention;
- communication log retention;
- automation run log retention;
- archive/deletion/audit retention.
