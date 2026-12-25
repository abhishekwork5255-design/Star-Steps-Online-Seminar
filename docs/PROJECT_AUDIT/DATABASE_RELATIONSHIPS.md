# Database Relationships

## Collections

| Model/collection | Key fields | Relationships |
|---|---|---|
| `Student` | studentId, names, normalized names, email | Referenced by Registration |
| `StudentCounter` | `_id` year, sequence | Supplies annual student ID sequence |
| `Registration` | student, studentId, contact, seminar details, status | Referenced by Payment and NotificationLog |
| `Payment` | registrationId, Razorpay IDs, amount, status, reminder fields, receipt flags | Belongs to Registration |
| `NotificationSettings` | channel enable flags, email/WhatsApp fields, event toggles | Singleton-like settings document |
| `NotificationLog` | registrationId, recipient, channel, status, message, error | Optional Registration reference |
| `PaymentSettings` | seminarFee, currency | Singleton-like settings document |

## Relationships

```text
Student 1 ─── N Registration
StudentCounter 1 ─── student ID sequences per year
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

- `status`: `registered`, `pending`, `cancelled`
- No deletion, archive, opt-out, or completion field
- No seminar scheduling relation

### Payment

- `status`: `created`, `paid`, `failed`, though normal client failure does not set `failed`
- `reminderTokenHash`: SHA-256 token, not raw token
- `reminderNextAt`, `reminderLeaseUntil`
- `reminderCount`
- `remindersStopped`
- receipt sent flags

### NotificationLog

- channels: `email` or `whatsapp`
- status: `sent` or `failed`
- no template name, event name, attempt number, retry fields, or provider message ID

## Deletion dependencies

- No delete routes or models for archival currently exist.
- Registration references Student, Payment, and NotificationLog but no cascade rules are implemented.
- Safe future deletion should archive the student/registration and suppress all automation before physical deletion.
- Payment and receipt/communication records should remain or be retained according to policy.

## Retention requirements

No explicit data retention policy is configured. Proposed policy should define:

- payment and tax/receipt retention;
- student personal-data retention;
- communication log retention;
- automation run log retention;
- archive/deletion/audit retention.
