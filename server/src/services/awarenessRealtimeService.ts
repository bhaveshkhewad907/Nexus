import type { Server, Socket } from "socket.io";
import { Chat } from "../models/chatModel";
import type { PresenceService } from "./presenceService";

export const sharedParticipantIds = async (userId: string): Promise<string[]> => {
  const ids = await Chat.distinct("users", { users: userId });
  return [...new Set(ids.map(String).filter((id) => id !== userId))];
};

export const publishPresenceTransition = async (io: Server, userId: string, online: boolean): Promise<void> => {
  for (const recipientId of await sharedParticipantIds(userId)) {
    // Re-check immediately before disclosure so a concurrent membership removal
    // cannot turn presence into a user-discovery channel.
    if (await Chat.exists({ users: { $all: [userId, recipientId] } })) {
      io.to(`user:${recipientId}`).emit("presence:update", { userId, online });
    }
  }
};

export const emitPresenceSnapshot = async (socket: Socket, presence: PresenceService, userId: string): Promise<void> => {
  const participants = await sharedParticipantIds(userId);
  socket.emit("presence:snapshot", { onlineUserIds: await presence.onlineUsers(participants) });
};
