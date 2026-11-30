import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import { connectDB } from "./config/db.js";
import registrationRoutes from "./routes/registration.routes.js";

dotenv.config();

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

const startServer = async () => {
  await connectDB();

  app.listen(PORT, () => {
    console.log(`Star Steps API running on http://localhost:${PORT}`);
  });
};

startServer();
