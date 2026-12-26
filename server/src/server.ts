import {
  startRazorpayWebhookWorker,
  stopRazorpayWebhookWorker,
} from "./services/razorpayWebhookWorker.service.js";
import mongoose from "mongoose";
import "dotenv/config";

import express from "express";
import crypto from "crypto";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { connectDB } from "./config/db.js";
import registrationRoutes from "./routes/registration.routes.js";
import seminarRoutes, { publicSeminarRouter } from "./routes/seminar.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import paymentRoutes from "./routes/payment.routes.js";
import adminAuthRoutes from "./routes/adminAuth.routes.js";
import adminAccountRoutes, { auditLogRouter } from "./routes/adminAccounts.routes.js";
import adminAccessRoutes from "./routes/adminAccess.routes.js";
import studentJourneyRoutes from "./routes/studentJourney.routes.js";
import seminarPortalAuthRoutes from "./routes/seminarPortalAuth.routes.js";
import seminarLiveRoutes from "./routes/seminarLive.routes.js";
import seminarModerationRoutes from "./routes/seminarModeration.routes.js";
import {
  startPaymentReminderScheduler,
  stopPaymentReminderScheduler,
} from "./services/notifications/payment-reminder.service.js";
import {
  isReceiptRetryEnabled,
  startReceiptRetryScheduler,
  stopReceiptRetryScheduler,
} from "./services/notifications/receipt-retry.service.js";
import { recordWhatsAppStatuses } from "./services/notifications/whatsapp-status.service.js";
import { seedAutomations } from "./services/notifications/automation-defaults.service.js";
import {
  isNotificationRetryEnabled,
  notificationRetryScheduler,
  stopSeminarNotices,
} from "./services/notifications/notification-job.service.js";
import {
  isSeatExpiryEnabled,
  startSeatExpiryScheduler,
  stopSeatExpiryScheduler,
} from "./services/seminars/seat-hold.service.js";
import { checkEnvironment } from "./config/env.js";
import { installSafeLogging } from "./utils/safeLogging.js";


const app = express();
const PORT = process.env.PORT || 5001;
// Only programs on this server, such as Nginx, can connect.
const HOST = "127.0.0.1";

// Exactly one reverse proxy (Nginx) sits in front of the API. Rate limits need the
// visitor address it forwards; addresses added by the client are ignored.
app.set("trust proxy", 1);

app.use(helmet());

const allowedOrigins = (process.env.ADMIN_FRONTEND_ORIGINS || "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin) {
      return callback(null, true);
    }

    return callback(null, allowedOrigins.includes(origin));
  },
  credentials: true,
}));

app.use(cookieParser());
app.use(express.json({
  // LiveKit sends its webhooks as application/webhook+json.
  type: ["application/json", "application/webhook+json"],
  verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
    req.rawBody = Buffer.from(buf);
  },
}));

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "Star Steps Seminar API is running",
  });
});

app.get("/api/v1/health", (_req, res) => {
  res.json({
    success: true,
    status: "healthy",
    service: "Star Steps API",
  });
});

// Also covers the database, for monitoring. The answer above shows only that the process runs.
app.get("/api/v1/health/ready", async (_req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) throw new Error("not connected");
    await mongoose.connection.db!.admin().command({ ping: 1 }, { timeoutMS: 3000 });
    return res.json({ success: true, status: "ready" });
  } catch {
    return res.status(503).json({ success: false, status: "database unavailable" });
  }
});

app.get("/api/v1/notifications/whatsapp/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  const verifyToken = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (!verifyToken) {
    return res.sendStatus(503);
  }

  if (mode === "subscribe" && token === verifyToken) {
    return res.status(200).send(String(challenge || ""));
  }

  return res.sendStatus(403);
});

app.post("/api/v1/notifications/whatsapp/webhook", async (req, res) => {
  const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
  const signature = String(req.header("x-hub-signature-256") || "");
  const appSecret = process.env.META_WHATSAPP_APP_SECRET;

  if (!appSecret) {
    console.error("WhatsApp webhook rejected: META_WHATSAPP_APP_SECRET is not configured.");
    return res.sendStatus(503);
  }

  if (!rawBody || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
    return res.sendStatus(401);
  }

  const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);

  if (
    signatureBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
  ) {
    return res.sendStatus(401);
  }

  // An error reaches the final handler, so Meta sends the event again.
  await recordWhatsAppStatuses(req.body);

  return res.sendStatus(200);
});

app.use("/api/v1/registrations", registrationRoutes);
app.use("/api/v1/seminars", publicSeminarRouter);
app.use("/api/v1/admin/seminars", seminarRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/admin/auth", adminAuthRoutes);
app.use("/api/v1/admin/accounts", adminAccountRoutes);
app.use("/api/v1/admin/audit-log", auditLogRouter);
app.use("/api/v1/admin/access", adminAccessRoutes);
app.use("/api/v1/admin/student-journey", studentJourneyRoutes);
app.use("/api/v1/seminar-portal/auth", seminarPortalAuthRoutes);
app.use("/api/v1/seminar-portal/live", seminarLiveRoutes);
app.use("/api/v1/seminar-portal/live", seminarModerationRoutes);

// Requests that cannot be read. The body may hold personal data, so it is not logged.
app.use((error: { status?: number; type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error("Unhandled request error:", error);
  return res.status(status).json({
    success: false,
    message: status === 413 ? "The request is too large." : status < 500 ? "The request could not be read." : "Internal server error",
  });
});

/** Unique indexes prevent duplicates, so a failed build must not go unnoticed. */
const reportIndexFailures = async () => {
  for (const model of Object.values(mongoose.models)) {
    await model.init().catch((error) =>
      console.error(`Index build failed for ${model.modelName}:`, error instanceof Error ? error.message : error)
    );
  }
};

let httpServer: ReturnType<typeof app.listen> | null = null;
let shutdownPromise: Promise<void> | null = null;

const shutdown = (signal: string): Promise<void> => {
  if (shutdownPromise) return shutdownPromise;

  console.log(`${signal} received. Starting graceful shutdown...`);

  shutdownPromise = (async () => {
    // Keep HTTP and MongoDB alive while in-flight background work finishes.
    await Promise.all([
      stopPaymentReminderScheduler(),
      stopReceiptRetryScheduler(),
      notificationRetryScheduler.stop(),
      stopSeminarNotices(),
      stopSeatExpiryScheduler(),
      stopRazorpayWebhookWorker(),
    ]);

    if (httpServer) {
      await new Promise<void>((resolve, reject) => {
        httpServer!.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      httpServer = null;
    }

    await mongoose.disconnect();
    console.log("Graceful shutdown completed.");
  })().catch((error) => {
    console.error("Graceful shutdown failed:", error);
    process.exitCode = 1;
  });

  return shutdownPromise;
};

/** Resolves once connections are accepted. Express also calls back when listening fails. */
const listen = () =>
  new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const server = app.listen(Number(PORT), HOST, (error?: Error) => {
      if (error) reject(error);
      else resolve(server);
    });
  });

const startServer = async () => {
  installSafeLogging();

  const { errors, warnings } = checkEnvironment();
  for (const warning of warnings) console.warn(`Configuration: ${warning}.`);
  if (errors.length) {
    for (const error of errors) console.error(`Configuration error: ${error}.`);
    console.error("API failed to start: correct the settings above.");
    process.exit(1);
  }

  await connectDB();

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  try {
    httpServer = await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      console.error(
        `API failed to start: ${HOST}:${PORT} is already in use. Stop the other program or change PORT.`
      );
    } else {
      console.error(`API failed to start on ${HOST}:${PORT}:`, error);
    }

    await mongoose.disconnect().catch((disconnectError) => {
      console.error("Unable to close MongoDB:", disconnectError);
    });
    process.exit(1);
  }

  // A stop signal arrived while the port was being opened.
  if (shutdownPromise) {
    httpServer.close();
    return;
  }

  console.log(`Star Steps API running on http://${HOST}:${PORT}`);

  void reportIndexFailures();
  await seedAutomations().catch((error) => console.error("Preparing automations failed:", error));
  // A stop signal may have arrived meanwhile.
  if (shutdownPromise) return;

  // Background jobs start only after the API accepts connections.
  if (process.env.ENABLE_PAYMENT_REMINDER_SCHEDULER === "true") {
    startPaymentReminderScheduler();
  } else {
    console.log("Payment reminder scheduler disabled.");
  }

  if (isReceiptRetryEnabled()) {
    startReceiptRetryScheduler();
  } else {
    console.log("Receipt retry scheduler disabled.");
  }

  if (isNotificationRetryEnabled()) {
    notificationRetryScheduler.start();
  } else {
    console.log("Notification retry scheduler disabled.");
  }

  if (isSeatExpiryEnabled()) {
    startSeatExpiryScheduler();
  } else {
    console.log("Seat expiry scheduler disabled.");
  }

  if (process.env.ENABLE_RAZORPAY_WEBHOOK_WORKER !== "false") {
    startRazorpayWebhookWorker(Number(PORT));
  } else {
    console.log("Razorpay webhook recovery worker disabled.");
  }
};

export { app, startServer };

if (process.env.NODE_ENV !== "test") {
  void startServer();
}
