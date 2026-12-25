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
import notificationRoutes from "./routes/notification.routes.js";
import paymentRoutes from "./routes/payment.routes.js";
import adminAuthRoutes from "./routes/adminAuth.routes.js";
import studentJourneyRoutes from "./routes/studentJourney.routes.js";
import seminarPortalAuthRoutes from "./routes/seminarPortalAuth.routes.js";
import seminarLiveRoutes from "./routes/seminarLive.routes.js";
import seminarModerationRoutes from "./routes/seminarModeration.routes.js";
import { startPaymentReminderScheduler } from "./services/notifications/payment-reminder.service.js";
import CommunicationLog from "./models/CommunicationLog.js";


const app = express();
const PORT = process.env.PORT || 5001;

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

  const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];

    for (const change of changes) {
      const statuses = Array.isArray(change.value?.statuses)
        ? change.value.statuses
        : [];

      for (const statusEvent of statuses) {
        const providerMessageId = String(statusEvent.id || "");
        if (!providerMessageId) continue;

        let status: "sent" | "delivered" | "read" | "failed";

        if (statusEvent.status === "sent") status = "sent";
        else if (statusEvent.status === "delivered") status = "delivered";
        else if (statusEvent.status === "read") status = "read";
        else if (statusEvent.status === "failed") status = "failed";
        else continue;

        const error = statusEvent.errors?.[0];

        await CommunicationLog.updateOne(
          { providerMessageId },
          {
            $set: {
              status,
              ...(error
                ? {
                    error: `${error.code ? `Meta ${error.code}: ` : ""}${error.title || error.message || "WhatsApp delivery failed"}`,
                  }
                : {}),
            },
          }
        );
      }
    }
  }

  return res.sendStatus(200);
});

app.use("/api/v1/registrations", registrationRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/admin/auth", adminAuthRoutes);
app.use("/api/v1/admin/student-journey", studentJourneyRoutes);
app.use("/api/v1/seminar-portal/auth", seminarPortalAuthRoutes);
app.use("/api/v1/seminar-portal/live", seminarLiveRoutes);
app.use("/api/v1/seminar-portal/live", seminarModerationRoutes);

let httpServer: ReturnType<typeof app.listen> | null = null;
let shutdownPromise: Promise<void> | null = null;

const shutdown = (signal: string): Promise<void> => {
  if (shutdownPromise) return shutdownPromise;

  console.log(`${signal} received. Starting graceful shutdown...`);

  shutdownPromise = (async () => {
    // Keep HTTP alive while an in-flight worker task finishes.
    await stopRazorpayWebhookWorker();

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

const startServer = async () => {
  await connectDB();

  if (process.env.ENABLE_PAYMENT_REMINDER_SCHEDULER === "true") {
    startPaymentReminderScheduler();
  } else {
    console.log("Payment reminder scheduler disabled.");
  }

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  httpServer = app.listen(PORT, () => {
    console.log(`Star Steps API running on http://localhost:${PORT}`);

    if (process.env.ENABLE_RAZORPAY_WEBHOOK_WORKER !== "false") {
      startRazorpayWebhookWorker(Number(PORT));
    } else {
      console.log("Razorpay webhook recovery worker disabled.");
    }
  });
};

export { app, startServer };

if (process.env.NODE_ENV !== "test") {
  void startServer();
}
