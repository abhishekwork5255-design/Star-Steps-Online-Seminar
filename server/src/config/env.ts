type Env = Record<string, string | undefined>;

/** Settings that work only together. */
const FEATURES: Record<string, string[]> = {
  "Student seminar portal": ["SEMINAR_STUDENT_SESSION_SECRET", "SEMINAR_OTP_SECRET"],
  "Razorpay payments": ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_MODE"],
  "Resend email": ["RESEND_API_KEY", "EMAIL_FROM"],
  "Cloudflare R2": ["R2_ACCOUNT_ID", "R2_ENDPOINT", "R2_BUCKET_NAME", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"],
  LiveKit: ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"],
};
const WHATSAPP = [
  "META_WHATSAPP_ACCESS_TOKEN", "META_WHATSAPP_PHONE_NUMBER_ID", "META_WHATSAPP_API_VERSION",
  "META_WHATSAPP_APP_SECRET", "META_WHATSAPP_WEBHOOK_VERIFY_TOKEN",
];
const SIGNING_SECRETS = ["ADMIN_SESSION_SECRET", "SEMINAR_STUDENT_SESSION_SECRET", "SEMINAR_OTP_SECRET"];

/** Why these Razorpay credentials must not be used here, or null. */
export const razorpayModeProblem = (env: Env = process.env): string | null => {
  const live = env.RAZORPAY_KEY_ID?.startsWith("rzp_live_") ?? false;
  const test = env.RAZORPAY_KEY_ID?.startsWith("rzp_test_") ?? false;
  const mode = env.RAZORPAY_MODE;
  if (mode && mode !== "test" && mode !== "live") return "RAZORPAY_MODE must be test or live";
  if (live && env.NODE_ENV !== "production") return "Live Razorpay keys are allowed only with NODE_ENV=production";
  if ((mode === "test" && !test) || (mode === "live" && !live)) {
    return `RAZORPAY_KEY_ID does not belong to RAZORPAY_MODE=${mode}`;
  }
  return null;
};

/** Messages contain names only, never values. */
export const checkEnvironment = (env: Env = process.env): { errors: string[]; warnings: string[] } => {
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (name: string) => Boolean(env[name]?.trim());

  if (!has("MONGODB_URI")) errors.push("MONGODB_URI is missing");
  if (has("PORT") && !/^\d{1,5}$/.test(env.PORT!)) errors.push("PORT must be a number");
  const poll = env.SEAT_EXPIRY_POLL_SECONDS;
  if (poll && !(/^\d+$/.test(poll) && Number(poll) >= 10 && Number(poll) <= 600)) {
    errors.push("SEAT_EXPIRY_POLL_SECONDS must be a whole number from 10 to 600");
  }
  const mode = razorpayModeProblem(env);
  if (mode) errors.push(mode);
  if (env.NODE_ENV !== "production") return { errors, warnings };

  for (const name of ["ADMIN_FRONTEND_ORIGINS", "ADMIN_SESSION_SECRET"]) {
    if (!has(name)) errors.push(`${name} is missing`);
  }
  if (!has("ADMIN_PASSWORD_HASH")) {
    warnings.push("ADMIN_PASSWORD_HASH is not set, so only personal admin accounts can sign in (npm run admin:setup)");
  }
  for (const origin of (env.ADMIN_FRONTEND_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
    if (!/^https:\/\/[^/\s*]+$/.test(origin)) {
      errors.push("ADMIN_FRONTEND_ORIGINS must list https:// origins without a path or final slash");
      break;
    }
  }
  if (has("ADMIN_PASSWORD_HASH") && !/^\$2[aby]\$\d{2}\$.{53}$/.test(env.ADMIN_PASSWORD_HASH!)) {
    errors.push("ADMIN_PASSWORD_HASH is not a bcrypt hash (keep it in single quotes)");
  }
  const secrets = SIGNING_SECRETS.filter(has);
  for (const name of secrets) {
    if (env[name]!.length < 32) errors.push(`${name} must have at least 32 characters`);
  }
  if (new Set(secrets.map((name) => env[name])).size !== secrets.length) {
    errors.push(`${SIGNING_SECRETS.join(", ")} must all be different`);
  }
  if (has("RAZORPAY_WEBHOOK_SECRET") && env.RAZORPAY_WEBHOOK_SECRET === env.RAZORPAY_KEY_SECRET) {
    errors.push("RAZORPAY_WEBHOOK_SECRET must differ from RAZORPAY_KEY_SECRET");
  }
  if (has("MONGODB_URI") && !/^mongodb(\+srv)?:\/\/[^/]+\/[^/?]+/.test(env.MONGODB_URI!)) {
    errors.push("MONGODB_URI must include a database name");
  }

  // Services go live one at a time, so a missing group is allowed, a partial one is not.
  for (const [feature, names] of Object.entries(FEATURES)) {
    const missing = names.filter((name) => !has(name));
    if (missing.length === names.length) warnings.push(`${feature} is not configured`);
    else if (missing.length) errors.push(`${feature} is incomplete: ${missing.join(", ")}`);
  }
  if (env.WHATSAPP_DRY_RUN === "false") {
    const missing = WHATSAPP.filter((name) => !has(name));
    if (missing.length) errors.push(`WhatsApp is live but incomplete: ${missing.join(", ")}`);
  } else {
    warnings.push("WhatsApp is in dry-run mode, so no WhatsApp message is sent");
  }
  if (has("LIVEKIT_URL") && !env.LIVEKIT_URL!.startsWith("wss://")) errors.push("LIVEKIT_URL must start with wss://");
  if (env.ENABLE_SEAT_EXPIRY_SCHEDULER === "true" && env.ENABLE_RAZORPAY_WEBHOOK_WORKER === "false") {
    errors.push("ENABLE_SEAT_EXPIRY_SCHEDULER needs ENABLE_RAZORPAY_WEBHOOK_WORKER, which records late payments");
  }
  if (env.RAZORPAY_MODE === "test") warnings.push("Razorpay is in test mode, so no real payment is taken");
  return { errors, warnings };
};

/** Address used in links to the website, without a final slash. */
export const websiteUrl = () =>
  (process.env.ADMIN_FRONTEND_ORIGINS || "http://localhost:5173").split(",")[0].trim().replace(/\/+$/, "");
