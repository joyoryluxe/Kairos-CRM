import "express-async-errors";
import express, { Application } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import http from "http";

import { connectDB } from "./config/db";
import { env } from "./config/env";
import router from "./routes";
import { errorHandler } from "./middleware/errorHandler";
import { notFound } from "./middleware/notFound";
import { cronService } from "./services/cronService";
import { ensureAdmin } from "./controllers/authController";
import { mcpRouter } from "./mcp";

const app: Application = express();
const server = http.createServer(app);

// ─── Connect DB ───────────────────────────────────────────────────────────────
// Requests that arrive while it is connecting simply wait.
connectDB()
  .then(ensureAdmin)
  .catch((error) => console.error("Startup check failed:", error.message));

cronService.init();

// ─── Security Middleware ───────────────────────────────────────────────────────
// The hosting service sits in front of this app; this lets rate limits see each visitor separately.
app.set("trust proxy", 1);
app.use(helmet());

// CORS configuration to allow multiple origins
const allowedOrigins = env.CLIENT_ORIGIN.split(",").map(origin => origin.trim().replace(/\/$/, ""));

app.use(
  cors({
    origin: (origin, callback) => {
      // No origin = not a browser page. Local addresses are only for development.
      const local = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/;
      if (
        !origin ||
        allowedOrigins.includes(origin) ||
        origin === env.APP_URL ||
        (env.NODE_ENV !== "production" && local.test(origin))
      ) {
        return callback(null, true);
      }

      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: env.NODE_ENV === "development" ? 5000 : 1000, // Much higher limit for dev
    message: { success: false, message: "Too many requests, slow down!" },
    standardHeaders: true,
    legacyHeaders: false,
  })
);

// ─── General Middleware ────────────────────────────────────────────────────────
// The connector address contains a secret, so it is never written to the logs.
app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev", { skip: (req) => req.url.startsWith("/mcp") || req.url.includes("resetpassword") }));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use("/api", router);
app.use("/mcp", mcpRouter);

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => {
  res.json({
    status: "OK",
    service: "KAIROS CRM API",
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (req, res) => res.send("✅ KAIROS CRM API is running"));

// ─── Error Handling ───────────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`\n🚀  KAIROS CRM running on http://localhost:${PORT} [${env.NODE_ENV}]\n`);
});

