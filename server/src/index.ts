import express, { Application } from "express";
import { createServer } from "http";
import { Server, Socket } from "socket.io";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";

// Route Imports
import userRoutes from "./routes/userRoutes";
import chatRoutes from "./routes/chatRoutes";
import messageRoutes from "./routes/messageRoutes";

// Middleware Imports
import { errorHandler, notFound } from "./middlewares/errorMiddleware";

// Initialize environment variables
dotenv.config();

const app: Application = express();
const httpServer = createServer(app);

/**
 * ==========================================
 * MIDDLEWARE & SECURITY CONFIGURATION
 * ==========================================
 */

// In production, restrict CORS to the exact frontend domain (e.g., process.env.CLIENT_URL)
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);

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
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  },
});

io.on("connection", (socket: Socket) => {
  console.log(`⚡ [Socket] Client connected: ${socket.id}`);

  // 1. User Initialization
  // Creates a dedicated, private room for the logged-in user to receive targeted notifications
  socket.on("setup", (userData) => {
    if (!userData?._id) return;
    socket.join(userData._id);
    socket.emit("connected");
    console.log(`[Socket] User ${userData._id} initialized`);
  });

  // 2. Chat Room Subscription
  // Joins the specific chat room when a user opens a conversation UI
  socket.on("join chat", (room: string) => {
    socket.join(room);
    console.log(`[Socket] User joined room: ${room}`);
  });

  // 3. Message Broadcasting
  // Receives a new message and selectively broadcasts it to the recipients
  socket.on("new message", (newMessageReceived) => {
    const chat = newMessageReceived.chat;

    // Defensive check: Ensure the chat document is populated with users
    if (!chat?.users) {
      console.error(
        "[Socket Error] chat.users not defined on message emission",
      );
      return;
    }

    // Broadcast to all users in the chat EXCEPT the sender
    chat.users.forEach((user: any) => {
      if (user._id === newMessageReceived.sender._id) return;

      // Emit precisely to the target user's private room
      socket.in(user._id).emit("message received", newMessageReceived);
    });
  });

  // 4. Teardown
  socket.on("disconnect", () => {
    console.log(`🔌 [Socket] Client disconnected: ${socket.id}`);
  });
});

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
  .then(() => {
    console.log("✅ MongoDB Connection Established");

    httpServer.listen(PORT, () => {
      console.log(
        `🚀 Server running in ${process.env.NODE_ENV || "development"} mode on port ${PORT}`,
      );
    });
  })
  .catch((error) => {
    console.error("❌ MongoDB Connection Failed:", error.message);
    process.exit(1); // Kill the container/process if the database is unreachable
  });
