"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const db_js_1 = require("./config/db.js");
const registration_routes_js_1 = __importDefault(require("./routes/registration.routes.js"));
const notification_routes_js_1 = __importDefault(require("./routes/notification.routes.js"));
const payment_routes_js_1 = __importDefault(require("./routes/payment.routes.js"));
const payment_reminder_service_js_1 = require("./services/notifications/payment-reminder.service.js");
const app = (0, express_1.default)();
const PORT = process.env.PORT || 5001;
app.use((0, helmet_1.default)());
app.use((0, cors_1.default)());
app.use(express_1.default.json());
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
app.use("/api/v1/registrations", registration_routes_js_1.default);
app.use("/api/v1/notifications", notification_routes_js_1.default);
app.use("/api/v1/payments", payment_routes_js_1.default);
const startServer = async () => {
    await (0, db_js_1.connectDB)();
    if (process.env.ENABLE_PAYMENT_REMINDER_SCHEDULER === "true") {
        (0, payment_reminder_service_js_1.startPaymentReminderScheduler)();
    }
    else {
        console.log("Payment reminder scheduler disabled.");
    }
    app.listen(PORT, () => {
        console.log(`Star Steps API running on http://localhost:${PORT}`);
    });
};
startServer();
