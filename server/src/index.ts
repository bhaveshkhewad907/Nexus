import express, { Application } from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";

// Route Imports
import userRoutes from "./routes/userRoutes";
import chatRoutes from "./routes/chatRoutes";
import messageRoutes from "./routes/messageRoutes";
import { Chat } from "./models/chatModel";
import { Message } from "./models/messageModel";
import { getHealth } from "./controllers/healthController";

// Middleware Imports
import { errorHandler, notFound } from "./middlewares/errorMiddleware";
import {
  apiRateLimiter,
  authRateLimiter,
} from "./middlewares/rateLimiters";
import { createGracefulShutdown } from "./operations/gracefulShutdown";
import {
  createSocketAuthenticator,
  registerSocketHandlers,
} from "./socket/socketSecurity";

// Initialize environment variables
dotenv.config();

const app: Application = express();
const httpServer = createServer(app);
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";
const JWT_SECRET = process.env.JWT_SECRET;
const TRUST_PROXY = process.env.TRUST_PROXY;

if (TRUST_PROXY) {
  const numericTrustProxy = Number(TRUST_PROXY);
  app.set(
    "trust proxy",
    Number.isInteger(numericTrustProxy) ? numericTrustProxy : TRUST_PROXY,
  );
}

if (!JWT_SECRET) {
  console.error(
    "FATAL ERROR: JWT_SECRET is not defined in environment variables.",
  );
  process.exit(1);
}

/**
 * ==========================================
 * MIDDLEWARE & SECURITY CONFIGURATION
 * ==========================================
 */

app.use(helmet());

// In production, restrict CORS to the exact frontend domain (e.g., process.env.CLIENT_URL)
app.use(
  cors({
    origin: CLIENT_URL,
    credentials: true,
  }),
);

// Public liveness endpoint for load balancers and deployment monitors.
app.get("/health", getHealth);

// Authentication attempts consume both the strict auth budget and the global
// API budget. Health checks remain outside rate limiting.
app.use("/api/user/register", authRateLimiter);
app.use("/api/user/login", authRateLimiter);
app.use("/api", apiRateLimiter);

// Parse incoming JSON payloads
app.use(express.json());

/**
 * ==========================================
 * REST API ROUTES
 * ==========================================
 */
app.use("/api/user", userRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/message", messageRoutes);

/**
 * ==========================================
 * REAL-TIME ENGINE (SOCKET.IO)
 * ==========================================
 */
const io = new Server(httpServer, {
  pingTimeout: 60000, // Closes idle connections after 60s to prevent memory leaks
  cors: {
    origin: CLIENT_URL,
    credentials: true,
  },
});

io.use(createSocketAuthenticator(JWT_SECRET));
io.on("connection", registerSocketHandlers);

const closeTraffic = (): Promise<void> =>
  new Promise((resolve, reject) => {
    void io.close((error) => {
      const errorCode = (error as NodeJS.ErrnoException | undefined)?.code;

      if (error && errorCode !== "ERR_SERVER_NOT_RUNNING") {
        reject(error);
        return;
      }

      resolve();
    });
  });

const shutdown = createGracefulShutdown({
  closeTraffic,
  disconnectDatabase: () => mongoose.disconnect(),
});

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

/**
 * ==========================================
 * ERROR HANDLING PIPELINE
 * ==========================================
 * Must be declared after all standard routes.
 */
app.use(notFound);
app.use(errorHandler);

/**
 * ==========================================
 * DATABASE CONNECTION & SERVER BOOTSTRAP
 * ==========================================
 */
const PORT = process.env.PORT || 5000;

// Enforce MongoDB URI existence
if (!process.env.MONGO_URI) {
  console.error(
    "❌ FATAL ERROR: MONGO_URI is not defined in environment variables.",
  );
  process.exit(1);
}

// Initialize Database before opening the HTTP port
mongoose
  .connect(process.env.MONGO_URI)
  .then(async () => {
    console.log("✅ MongoDB Connection Established");

    // Do not accept traffic until the unique direct-chat key and query indexes
    // exist. createIndexes() is idempotent and does not drop unrelated indexes.
    await Promise.all([Chat.createIndexes(), Message.createIndexes()]);

    httpServer.listen(PORT, () => {
      console.log(
        `🚀 Server running in ${process.env.NODE_ENV || "development"} mode on port ${PORT}`,
      );
    });
  })
  .catch((error) => {
    console.error("❌ Server Startup Failed:", error.message);
    process.exit(1); // Kill the container/process if the database is unreachable
  });
