export interface PaymentConfirmation {
  registrationId: string;
  studentId: string;
  studentName: string;
  email: string;
  phone: string;
  /** From the stored registration. Missing if an older API answered. */
  seminarName?: string;
  seminarSlot: string;
  registrationCancelled?: boolean;
  /** False if the seat was released before the payment arrived. Missing if an older API answered. */
  seatConfirmed?: boolean;
  amount: number;
  currency: string;
  paymentId: string;
  status: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isPaymentConfirmation(value: unknown): value is PaymentConfirmation {
  return (
    isRecord(value) &&
    isNonEmptyString(value.registrationId) &&
    typeof value.studentId === "string" &&
    typeof value.studentName === "string" &&
    typeof value.email === "string" &&
    typeof value.phone === "string" &&
    (value.seminarName === undefined || typeof value.seminarName === "string") &&
    typeof value.seminarSlot === "string" &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    isNonEmptyString(value.currency) &&
    isNonEmptyString(value.paymentId) &&
    isNonEmptyString(value.status)
  );
}
