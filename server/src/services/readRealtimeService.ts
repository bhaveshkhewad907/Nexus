import type { Server } from "socket.io";
import type { IChat } from "../models/chatModel";

let io: Server | null = null;
export const configureReadRealtime = (server: Server): void => { io = server; };

const covers = (state: NonNullable<IChat["readStates"]>[number], createdAt: Date, messageId: string): boolean =>
  Boolean(state.lastReadCreatedAt && (state.lastReadCreatedAt > createdAt ||
    (state.lastReadCreatedAt.getTime() === createdAt.getTime() && (state.lastReadMessage?.toString() ?? "") >= messageId)));

export const publishReadUpdate = async (
  chat: IChat,
  readerId: string,
  message: { _id: unknown; createdAt: Date; sender: unknown },
): Promise<void> => {
  if (!io) return;
  const chatId = chat._id.toString();
  const messageId = String(message._id);
  const payload = chat.isGroupChat
    ? {
        chatId,
        messageId,
        aggregateReadCount: (chat.readStates ?? []).filter((state) =>
          state.user.toString() !== String(message.sender) && covers(state, message.createdAt, messageId)).length,
      }
    : { chatId, messageId, readerId };
  for (const user of chat.users) {
    const userId = user.toString();
    if (userId !== readerId) io.to(`user:${userId}`).emit("read-state:update", payload);
  }
};
