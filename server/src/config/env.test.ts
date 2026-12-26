import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEnvironment, razorpayModeProblem } from "./env.js";
import { redact } from "../utils/safeLogging.js";

const secret = (letter: string) => letter.repeat(40);
const valid = {
  NODE_ENV: "production", MONGODB_URI: "mongodb+srv://u:p@cluster.example/starsteps_production?w=majority",
  ADMIN_FRONTEND_ORIGINS: "https://starsteps.in", ADMIN_PASSWORD_HASH: `$2b$12$${"a".repeat(53)}`,
  ADMIN_SESSION_SECRET: secret("a"), SEMINAR_STUDENT_SESSION_SECRET: secret("b"), SEMINAR_OTP_SECRET: secret("c"),
  RAZORPAY_MODE: "live", RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "k", RAZORPAY_WEBHOOK_SECRET: "w",
};
const errorsWith = (changes: Record<string, string | undefined>) => checkEnvironment({ ...valid, ...changes }).errors;

test("a complete production configuration is accepted, and unused services are only mentioned", () => {
  const { errors, warnings } = checkEnvironment(valid);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((item) => /LiveKit is not configured/.test(item)));
  assert.ok(warnings.some((item) => /dry-run/.test(item)));
});

test("unsafe production settings are refused without showing their values", () => {
  for (const [changes, expected] of [
    [{ MONGODB_URI: undefined }, /MONGODB_URI is missing/],
    [{ MONGODB_URI: "mongodb+srv://u:p@cluster.example/?w=majority" }, /database name/],
    [{ ADMIN_FRONTEND_ORIGINS: "http://starsteps.in" }, /https/],
    [{ ADMIN_FRONTEND_ORIGINS: "https://starsteps.in/" }, /final slash/],
    [{ ADMIN_PASSWORD_HASH: "plain-password" }, /bcrypt/],
    [{ ADMIN_SESSION_SECRET: "short" }, /32 characters/],
    [{ SEMINAR_OTP_SECRET: secret("a") }, /different/],
    [{ RAZORPAY_WEBHOOK_SECRET: "k" }, /must differ/],
    [{ RAZORPAY_MODE: undefined }, /RAZORPAY_MODE/],
    [{ RESEND_API_KEY: "re_x" }, /Resend email is incomplete: EMAIL_FROM/],
    [{ WHATSAPP_DRY_RUN: "false" }, /WhatsApp is live but incomplete/],
    [{ PORT: "/tmp/socket" }, /PORT/],
  ] as const) {
    const errors = errorsWith(changes).join("\n");
    assert.match(errors, expected);
    assert.doesNotMatch(errors, /plain-password|u:p@|aaaa/);
  }
});

test("test and live Razorpay keys cannot be mixed up", () => {
  assert.equal(razorpayModeProblem({ RAZORPAY_KEY_ID: "rzp_test_x" }), null);
  assert.match(razorpayModeProblem({ RAZORPAY_KEY_ID: "rzp_live_x" })!, /only with NODE_ENV=production/);
  assert.match(razorpayModeProblem({ ...valid, RAZORPAY_MODE: "test" })!, /does not belong/);
  assert.match(razorpayModeProblem({ ...valid, RAZORPAY_KEY_ID: "rzp_test_x" })!, /does not belong/);
  assert.match(razorpayModeProblem({ ...valid, RAZORPAY_MODE: "sandbox" })!, /must be test or live/);
});

test("log lines lose personal data and secrets, but keep IDs", () => {
  const env = { RAZORPAY_KEY_SECRET: "super-secret-value" };
  const line = redact(
    `E11000 dup { email: "asha.rao+1@example.co.in" } phone 9876543210 +919876543210 919876543210 ` +
    `Bearer abc.def-123 mongodb+srv://user:pa55@cluster.mongodb.net/x super-secret-value /pay/${"a1".repeat(32)} ` +
    `payment 6b2e46705ee1dfc3da734cd8 order_UGF8kmxfygimig at 1798000000 1798000000000`, env);
  assert.doesNotMatch(line, /asha|9876543210|abc\.def|pa55|super-secret|a1a1/);
  assert.match(line, /6b2e46705ee1dfc3da734cd8 order_UGF8kmxfygimig at 1798000000 1798000000000/);
});
