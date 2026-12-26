/** Complete settings with invented values, for tests that start the server as in production. */
export const productionEnv = {
  NODE_ENV: "production",
  ADMIN_FRONTEND_ORIGINS: "https://starsteps.example",
  ADMIN_PASSWORD_HASH: `$2b$12$${"a".repeat(53)}`,
  ADMIN_SESSION_SECRET: "a".repeat(40),
  RAZORPAY_MODE: "test",
  RAZORPAY_KEY_ID: "rzp_test_fake",
  RAZORPAY_KEY_SECRET: "fake-secret",
  RAZORPAY_WEBHOOK_SECRET: "fake-webhook-secret",
};
