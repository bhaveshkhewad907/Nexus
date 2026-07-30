import { Request, Response } from "express";
import mongoose from "mongoose";

const DATABASE_STATES: Record<number, string> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
  99: "uninitialized",
};

export const getHealth = (_req: Request, res: Response): void => {
  const databaseReadyState = mongoose.connection.readyState;

  res.status(200).json({
    status: databaseReadyState === 1 ? "ok" : "degraded",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: {
      status: DATABASE_STATES[databaseReadyState] ?? "unknown",
      readyState: databaseReadyState,
    },
  });
};
