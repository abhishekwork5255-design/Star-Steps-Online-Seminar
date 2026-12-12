import "dotenv/config";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import { connectDB } from "./config/db.js";
import registrationRoutes from "./routes/registration.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import paymentRoutes from "./routes/payment.routes.js";
import { startPaymentReminderScheduler } from "./services/notifications/payment-reminder.service.js";


const app = express();
const PORT = process.env.PORT || 5001;

app.use(helmet());
app.use(cors());
app.use(express.json());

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

app.use("/api/v1/registrations", registrationRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/payments", paymentRoutes);

const startServer = async () => {
  await connectDB();

  if (process.env.ENABLE_PAYMENT_REMINDER_SCHEDULER === "true") {
    startPaymentReminderScheduler();
  } else {
    console.log("Payment reminder scheduler disabled.");
  }

  app.listen(PORT, () => {
    console.log(`Star Steps API running on http://localhost:${PORT}`);
  });
};

startServer();



