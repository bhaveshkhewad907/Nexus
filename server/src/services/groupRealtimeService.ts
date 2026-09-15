import type { Server } from "socket.io";
import type { IChat } from "../models/chatModel";

let socketServer: Server | null = null;
export const configureGroupRealtime = (io: Server): void => { socketServer = io; };

export const publishGroupChange = async (
  type: string,
  chat: IChat,
  removedUserIds: string[] = [],
): Promise<void> => {
  if (!socketServer) return;
  const chatId = chat._id.toString();
  for (const user of chat.users) {
    const id = user._id?.toString?.() ?? user.toString();
    socketServer.to(`user:${id}`).emit("group changed", { type, chatId, chat });
  }
  for (const userId of removedUserIds) {
    await socketServer.in(`user:${userId}`).socketsLeave(`chat:${chatId}`);
    socketServer.to(`user:${userId}`).emit("group removed", { chatId, type });
  }
};
