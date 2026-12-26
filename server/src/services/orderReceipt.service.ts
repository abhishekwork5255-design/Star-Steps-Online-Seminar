/** Razorpay rejects orders with a longer `receipt` (400 BAD_REQUEST_ERROR). */
export const RAZORPAY_RECEIPT_MAX_LENGTH = 40;

/**
 * Returns the receipt unchanged or throws. It is never shortened: a cut
 * identifier could match another record.
 */
export const validateOrderReceipt = (receipt: string): string => {
  if (receipt.length > RAZORPAY_RECEIPT_MAX_LENGTH) {
    throw new Error("Razorpay order receipt is too long");
  }
  // Razorpay recommends letters, digits, underscores and hyphens.
  if (!/^[A-Za-z0-9_-]+$/.test(receipt)) {
    throw new Error("Razorpay order receipt contains unsupported characters");
  }
  return receipt;
};

let lastTime = 0;
/** The current millisecond, or the next one that is still unused. */
const uniqueTime = () => (lastTime = Math.max(Date.now(), lastTime + 1));

/**
 * Our reference on a Razorpay order: `sem_<registration ID>_<time>` for a new
 * order, `res_<payment ID>_<time>` when a payment link replaces the order of
 * that payment. Base 36 keeps the time at 8 characters until 2059.
 */
export const createOrderReceipt = (
  kind: "sem" | "res",
  recordId: unknown,
  time = uniqueTime()
): string => validateOrderReceipt(`${kind}_${String(recordId)}_${time.toString(36)}`);
