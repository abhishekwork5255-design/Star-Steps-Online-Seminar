import Razorpay from "razorpay";
import { razorpayModeProblem } from "../config/env.js";

/** The SDK has no time limit. Without one, a stalled request would hold a payment lock. */
const REQUEST_TIMEOUT_MS = 20 * 1000;

export const getRazorpay = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) throw new Error("Razorpay configuration is incomplete");
  const problem = razorpayModeProblem();
  if (problem) throw new Error(problem);

  const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  const http = (instance as unknown as { api?: { rq?: { defaults?: { timeout?: number } } } }).api?.rq;
  if (http?.defaults) http.defaults.timeout = REQUEST_TIMEOUT_MS;
  return { instance, keyId, keySecret };
};
