import { NextFunction, Response } from "express";
import { AuthRequest } from "../middlewares/authMiddleware";
import mongoose, { Types } from "mongoose";
import { Chat, IChat, type GroupRole } from "../models/chatModel";
import { User } from "../models/userModel";
import { sendApiError } from "../lib/apiError";
import { GroupAuditEvent, type IGroupAuditEvent } from "../models/groupAuditEventModel";
import { getEnvironment } from "../config/environment";
import { publishGroupChange } from "../services/groupRealtimeService";
import { Message } from "../models/messageModel";
import { publishReadUpdate } from "../services/readRealtimeService";
import { createGovernanceNotifications, suppressRevokedChatNotifications } from "../services/notificationService";
import { dispatchCommittedNotifications } from "../services/notificationRuntimeService";
import type { NotificationType } from "../models/notificationModel";
import { logger } from "../config/logger";

const publishGovernanceNotifications = async (chat: IChat, actorId: string, type: NotificationType): Promise<void> => {
  try {
    const eventKey = `group:${chat._id}:${type}:${chat.updatedAt?.getTime() ?? Date.now()}`;
    const notifications = await createGovernanceNotifications(chat, actorId, type, eventKey);
    await dispatchCommittedNotifications(notifications.map((entry) => String(entry._id)), notifications.map((entry) => String(entry.recipient)));
  } catch (error) { logger.error("notification.governance.create_failed", { chatId: String(chat._id), type, errorName: error instanceof Error ? error.name : "UnknownError", errorCode: typeof error === "object" && error && "code" in error ? String(error.code) : undefined }); }
};

export const buildDirectChatKey = (
  firstUserId: string,
  secondUserId: string,
): string =>
  [firstUserId, secondUserId]
    .map((userId) => userId.toLowerCase())
    .sort()
    .join(":");

const isDuplicateKeyError = (error: unknown): error is { code: number } =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: unknown }).code === 11000;

const populateDirectChat = async (chat: IChat): Promise<IChat> => {
  await chat.populate("users", "-password");
  await chat.populate({
    path: "latestMessage",
    populate: {
      path: "sender",
      select: "name pic email",
    },
  });

  return chat;
};

const populateGroup = async (chat: IChat): Promise<IChat> => {
  await chat.populate("users", "name email pic");
  await chat.populate("memberships.user", "name email pic");
  await chat.populate({ path: "latestMessage", populate: { path: "sender", select: "name pic email" } });
  return chat;
};

const membershipRole = (chat: IChat, userId: string): GroupRole | undefined => {
  const explicit = chat.memberships?.find((membership) => membership.user.toString() === userId)?.role;
  if (explicit) return explicit;
  if (!chat.users.some((member) => member.toString() === userId)) return undefined;
  return chat.groupAdmin?.toString() === userId ? "owner" : "member";
};

const ensureMemberships = (chat: IChat): NonNullable<IChat["memberships"]> => {
  if (!chat.memberships?.length) {
    const ownerId = chat.groupAdmin?.toString() ?? chat.users[0]?.toString();
    chat.memberships = chat.users.map((user) => ({ user, role: user.toString() === ownerId ? "owner" : "member", joinedAt: chat.createdAt ?? new Date() }));
  }
  return chat.memberships;
};

type GroupAction = "rename" | "add" | "remove" | "leave" | "transfer" | "role";
const canManage = (actor: GroupRole, action: GroupAction, target?: GroupRole): boolean => {
  if (action === "leave") return true;
  if (actor === "owner") return true;
  if (actor !== "admin") return false;
  if (action === "rename" || action === "add") return true;
  return action === "remove" && target === "member";
};

const loadGroup = async (groupId: string, session?: mongoose.ClientSession): Promise<IChat | null> =>
  Chat.findOne({ _id: groupId, isGroupChat: true }).session(session ?? null);

const writeAudit = async (event: Omit<IGroupAuditEvent, "createdAt">, session: mongoose.ClientSession): Promise<void> => {
  await GroupAuditEvent.create([event], { session });
};

const mutateGroup = async (
  groupId: string,
  actorId: string,
  mutate: (chat: IChat, actorRole: GroupRole, session: mongoose.ClientSession) => Promise<{ type: string; removed?: string[] }>,
): Promise<{ chat: IChat; type: string; removed: string[] } | null> => {
  const session = await mongoose.startSession();
  let result: { chat: IChat; type: string; removed: string[] } | null = null;
  try {
    await session.withTransaction(async () => {
      const chat = await loadGroup(groupId, session);
      if (!chat) return;
      const role = membershipRole(chat, actorId);
      if (!role) return;
      ensureMemberships(chat);
      const change = await mutate(chat, role, session);
      chat.users = chat.memberships!.map((membership) => membership.user);
      chat.groupAdmin = chat.memberships!.find((membership) => membership.role === "owner")!.user;
      const memberIds = new Set(chat.users.map((user) => user.toString()));
      chat.readStates = (chat.readStates ?? []).filter((state) => memberIds.has(state.user.toString()));
      for (const user of chat.users) {
        if (!chat.readStates.some((state) => state.user.toString() === user.toString())) {
          chat.readStates.push({ user, ...(chat.latestMessage ? { lastReadMessage: chat.latestMessage, lastReadCreatedAt: new Date() } : {}) });
        }
      }
      await chat.save({ session });
      result = { chat, type: change.type, removed: change.removed ?? [] };
    });
  } finally {
    await session.endSession();
  }
  const completed = result as { chat: IChat; type: string; removed: string[] } | null;
  if (completed) await populateGroup(completed.chat);
  return completed;
};

// @route   POST /api/chat
// @desc    Access or create a 1-on-1 chat
export const accessChat = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { userId } = req.body;

  if (!req.user) {
    sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return;
  }

  if (typeof userId !== "string" || !userId) {
    sendApiError(res, 400, "VALIDATION_FAILED", "A target user is required");
    return;
  }

  const currentUserId = req.user._id.toString();
  const targetUserId = userId.toLowerCase();

  if (currentUserId === targetUserId) {
    sendApiError(res, 400, "SELF_CHAT_NOT_ALLOWED", "You cannot create a chat with yourself");
    return;
  }

  const targetUserExists = await User.exists({ _id: targetUserId });

  if (!targetUserExists) {
    sendApiError(res, 404, "USER_NOT_FOUND", "The target user was not found");
    return;
  }

  const directChatKey = buildDirectChatKey(currentUserId, targetUserId);
  const memberIds = directChatKey.split(":");
  const directChatFilter = {
    $or: [
      { directChatKey },
      {
        isGroupChat: false,
        directChatKey: { $exists: false },
        users: { $all: memberIds, $size: 2 },
      },
    ],
  };

  try {
    let chat;

    try {
      chat = await Chat.findOneAndUpdate(
        directChatFilter,
        {
          $set: { directChatKey },
          $setOnInsert: {
            chatName: "sender",
            isGroupChat: false,
            users: memberIds,
            readStates: memberIds.map((member) => ({ user: member })),
          },
        },
        {
          returnDocument: "after",
          upsert: true,
          runValidators: true,
          setDefaultsOnInsert: true,
        },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      // Another request inserted the same pair after this request began.
      // The unique index selected the winner, so return that canonical chat.
      chat = await Chat.findOne({ directChatKey });
    }

    if (!chat) {
      sendApiError(res, 500, "CHAT_ACCESS_FAILED", "The direct chat could not be opened");
      return;
    }

    const populatedChat = await populateDirectChat(chat);
    res.status(200).json(populatedChat);
  } catch (error) {
    next(error);
  }
};

// @route   GET /api/chat
// @desc    Fetch all chats for the logged-in user
export const fetchChats = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const results = await Chat.find({
      users: req.user?._id,
    })
      .select("chatName isGroupChat users latestMessage updatedAt +readStates")
      .populate("users", "name email pic")
      .populate({
        path: "latestMessage",
        populate: {
          path: "sender",
          select: "name pic email",
        },
      })
      .sort({ updatedAt: -1 });

    const viewerId = req.user!._id.toString();
    const response = await Promise.all(results.map(async (chat) => {
      const state = chat.readStates?.find((entry) => entry.user.toString() === viewerId);
      const newer = state?.lastReadCreatedAt ? {
        $or: [
          { createdAt: { $gt: state.lastReadCreatedAt } },
          { createdAt: state.lastReadCreatedAt, _id: { $gt: state.lastReadMessage ?? new Types.ObjectId("000000000000000000000000") } },
        ],
      } : {};
      const unreadCount = await Message.countDocuments({ chat: chat._id, sender: { $ne: req.user!._id }, ...newer });
      const value = chat.toObject() as unknown as Record<string, unknown> & { latestMessage?: { _id?: unknown; sender?: { _id?: unknown } } };
      delete value.readStates;
      let receipt: { seen?: boolean; aggregateReadCount?: number } | undefined;
      const latest = chat.latestMessage as unknown as { _id?: unknown; createdAt?: Date; sender?: { _id?: unknown } } | undefined;
      if (latest?._id && String(latest.sender?._id) === viewerId) {
        const coversLatest = (entry: NonNullable<IChat["readStates"]>[number]) => Boolean(latest.createdAt && entry.lastReadCreatedAt &&
          (entry.lastReadCreatedAt > latest.createdAt || (entry.lastReadCreatedAt.getTime() === latest.createdAt.getTime() && String(entry.lastReadMessage) >= String(latest._id))));
        const readers = (chat.readStates ?? []).filter((entry) => entry.user.toString() !== viewerId && coversLatest(entry)).length;
        receipt = chat.isGroupChat ? { aggregateReadCount: readers } : { seen: readers > 0 };
      }
      return { ...value, unreadCount, ...(receipt ? { receipt } : {}) };
    }));
    res.status(200).send(response);
  } catch (error) {
    next(error);
  }
};

// @route   POST /api/chat/group
// @desc    Create a new group chat
export const createGroupChat = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  if (!req.user) {
    sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return;
  }

  const creatorId = req.user._id.toString();
  const requested = (req.body.users as string[]).map((id) => id.toLowerCase()).filter((id) => id !== creatorId);
  const users = [...new Set([creatorId, ...requested])];
  if (users.length < 2) {
    sendApiError(res, 400, "GROUP_MEMBERS_REQUIRED", "A group requires at least two distinct users including its creator");
    return;
  }
  if (users.length > getEnvironment().groupMaxMembers) {
    sendApiError(res, 400, "GROUP_MEMBER_LIMIT", `A group can contain at most ${getEnvironment().groupMaxMembers} members`);
    return;
  }

  const existingUserCount = await User.countDocuments({ _id: { $in: users } });
  if (existingUserCount !== users.length) {
    sendApiError(res, 400, "GROUP_MEMBER_NOT_FOUND", "One or more group members do not exist");
    return;
  }

  try {
    const session = await mongoose.startSession();
    let groupChat: IChat | undefined;
    try {
      await session.withTransaction(async () => {
        [groupChat] = await Chat.create([{ chatName: req.body.name, users, isGroupChat: true, groupAdmin: creatorId,
          memberships: users.map((userId) => ({ user: userId, role: userId === creatorId ? "owner" : "member" })),
          readStates: users.map((userId) => ({ user: userId })) }], { session });
        await writeAudit({ chat: groupChat._id as Types.ObjectId, actor: req.user!._id, action: "created", targetUsers: users.map((id) => new Types.ObjectId(id)) }, session);
      });
    } finally { await session.endSession(); }
    if (!groupChat) throw new Error("Group transaction did not produce a chat");
    await populateGroup(groupChat);
    await publishGroupChange("created", groupChat);
    await publishGovernanceNotifications(groupChat, creatorId, "group_created");
    res.status(201).json(groupChat);
  } catch (error) {
    next(error);
  }
};

export const getGroupDetails = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const chat = await Chat.findOne({ _id: req.params.groupId, isGroupChat: true, users: req.user?._id });
    if (!chat) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    ensureMemberships(chat);
    await populateGroup(chat);
    res.json(chat);
  } catch (error) { next(error); }
};

export const renameGroup = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const result = await mutateGroup(String(req.params.groupId), req.user!._id.toString(), async (chat, role, session) => {
      if (!canManage(role, "rename")) throw Object.assign(new Error("Only owners and admins can rename groups"), { status: 403 });
      if (chat.chatName === req.body.name) return { type: "renamed" };
      chat.chatName = req.body.name;
      await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "renamed", targetUsers: [] }, session);
      return { type: "renamed" };
    });
    if (!result) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    await publishGroupChange(result.type, result.chat); await publishGovernanceNotifications(result.chat, String(req.user!._id), "renamed"); res.json(result.chat);
  } catch (error) { if ((error as {status?: number}).status === 403) sendApiError(res, 403, "GROUP_PERMISSION_DENIED", (error as Error).message); else next(error); }
};

export const addGroupMembers = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ids = (req.body.users as string[]).map((id) => id.toLowerCase());
    if (await User.countDocuments({ _id: { $in: ids } }) !== new Set(ids).size) { sendApiError(res, 400, "GROUP_MEMBER_NOT_FOUND", "One or more group members do not exist"); return; }
    const result = await mutateGroup(String(req.params.groupId), req.user!._id.toString(), async (chat, role, session) => {
      if (!canManage(role, "add")) throw Object.assign(new Error("Only owners and admins can add members"), { status: 403 });
      const existing = new Set(chat.memberships!.map((m) => m.user.toString()));
      const additions = ids.filter((id) => !existing.has(id));
      if (chat.memberships!.length + additions.length > getEnvironment().groupMaxMembers) throw Object.assign(new Error("The configured group member limit would be exceeded"), { status: 400 });
      chat.memberships!.push(...additions.map((id) => ({ user: new Types.ObjectId(id), role: "member" as const, joinedAt: new Date() })));
      chat.readStates ??= [];
      chat.readStates.push(...additions.map((id) => ({ user: new Types.ObjectId(id), ...(chat.latestMessage ? { lastReadMessage: chat.latestMessage, lastReadCreatedAt: new Date() } : {}) })));
      if (additions.length) await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "members_added", targetUsers: additions.map((id) => new Types.ObjectId(id)) }, session);
      return { type: "members_added" };
    });
    if (!result) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    await publishGroupChange(result.type, result.chat); await publishGovernanceNotifications(result.chat, String(req.user!._id), "members_added"); res.json(result.chat);
  } catch (error) { const status = (error as {status?: number}).status; if (status) sendApiError(res, status, status === 403 ? "GROUP_PERMISSION_DENIED" : "GROUP_MEMBER_LIMIT", (error as Error).message); else next(error); }
};

export const markChatRead = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const session = await mongoose.startSession();
  let committed: { chatId: string; messageId: string; advanced: boolean } | null = null;
  try {
    await session.withTransaction(async () => {
      const chat = await Chat.findOne({ _id: req.params.chatId, users: req.user!._id }).select("+readStates users isGroupChat").session(session);
      if (!chat) throw Object.assign(new Error("You are not authorized to access this chat"), { status: 403 });
      const message = await Message.findOne({ _id: req.body.messageId, chat: chat._id }).session(session);
      if (!message) throw Object.assign(new Error("The read message does not belong to this chat"), { status: 400 });
      chat.readStates ??= [];
      let state = chat.readStates.find((entry) => entry.user.toString() === req.user!._id.toString());
      if (!state) { state = { user: req.user!._id }; chat.readStates.push(state); }
      const advances = !state.lastReadCreatedAt || message.createdAt > state.lastReadCreatedAt ||
        (message.createdAt.getTime() === state.lastReadCreatedAt.getTime() && String(message._id) > String(state.lastReadMessage ?? ""));
      if (advances) {
        state.lastReadMessage = message._id as Types.ObjectId;
        state.lastReadCreatedAt = message.createdAt;
        await chat.save({ session });
      }
      committed = { chatId: chat._id.toString(), messageId: String(message._id), advanced: advances };
    });
    const result = committed as { chatId: string; messageId: string; advanced: boolean } | null;
    if (!result) throw new Error("Read transaction did not complete");
    if (result.advanced) {
      const chat = await Chat.findById(result.chatId).select("+readStates users isGroupChat");
      const message = await Message.findById(result.messageId).select("sender createdAt");
      if (chat && message) await publishReadUpdate(chat, req.user!._id.toString(), message);
    }
    res.json({ chatId: result.chatId, lastReadMessageId: result.messageId, unreadCount: 0, advanced: result.advanced });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status) sendApiError(res, status, status === 403 ? "CHAT_ACCESS_DENIED" : "INVALID_READ_CURSOR", (error as Error).message);
    else next(error);
  } finally { await session.endSession(); }
};

export const removeGroupMember = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const targetId = String(req.params.userId);
    const result = await mutateGroup(String(req.params.groupId), req.user!._id.toString(), async (chat, role, session) => {
      const target = chat.memberships!.find((m) => m.user.toString() === targetId);
      if (!target) return { type: "member_removed" };
      if (targetId === req.user!._id.toString()) throw Object.assign(new Error("Use the leave endpoint to leave a group"), { status: 400 });
      if (!canManage(role, "remove", target.role)) throw Object.assign(new Error("You cannot remove this group member"), { status: 403 });
      chat.memberships = chat.memberships!.filter((m) => m.user.toString() !== targetId);
      await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "member_removed", targetUsers: [new Types.ObjectId(targetId)], fromRole: target.role }, session);
      return { type: "member_removed", removed: [targetId] };
    });
    if (!result) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    await suppressRevokedChatNotifications(String(result.chat._id), result.removed ?? []); await publishGroupChange(result.type, result.chat, result.removed); await publishGovernanceNotifications(result.chat, String(req.user!._id), "member_removed"); res.json(result.chat);
  } catch (error) { const status = (error as {status?: number}).status; if (status) sendApiError(res, status, status === 403 ? "GROUP_PERMISSION_DENIED" : "INVALID_GROUP_ACTION", (error as Error).message); else next(error); }
};

export const leaveGroup = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const actorId = req.user!._id.toString();
    const result = await mutateGroup(String(req.params.groupId), actorId, async (chat, role, session) => {
      if (role === "owner") throw Object.assign(new Error("Transfer ownership before leaving the group"), { status: 409 });
      chat.memberships = chat.memberships!.filter((m) => m.user.toString() !== actorId);
      await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "member_left", targetUsers: [req.user!._id], fromRole: role }, session);
      return { type: "member_left", removed: [actorId] };
    });
    if (!result) { res.status(204).send(); return; }
    await suppressRevokedChatNotifications(String(result.chat._id), result.removed ?? []); await publishGroupChange(result.type, result.chat, result.removed); await publishGovernanceNotifications(result.chat, actorId, "member_left"); res.status(204).send();
  } catch (error) { const status = (error as {status?: number}).status; if (status) sendApiError(res, status, "OWNER_TRANSFER_REQUIRED", (error as Error).message); else next(error); }
};

export const transferGroupOwnership = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const targetId = req.body.userId as string;
    const result = await mutateGroup(String(req.params.groupId), req.user!._id.toString(), async (chat, role, session) => {
      if (!canManage(role, "transfer")) throw Object.assign(new Error("Only the owner can transfer ownership"), { status: 403 });
      const target = chat.memberships!.find((m) => m.user.toString() === targetId);
      if (!target) throw Object.assign(new Error("Ownership can only be transferred to an existing member"), { status: 400 });
      if (target.role === "owner") return { type: "ownership_transferred" };
      const previous = target.role;
      const owner = chat.memberships!.find((m) => m.role === "owner")!;
      owner.role = "admin"; target.role = "owner";
      await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "ownership_transferred", targetUsers: [target.user], fromRole: previous, toRole: "owner" }, session);
      return { type: "ownership_transferred" };
    });
    if (!result) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    await publishGroupChange(result.type, result.chat); await publishGovernanceNotifications(result.chat, String(req.user!._id), "ownership_transferred"); res.json(result.chat);
  } catch (error) { const status = (error as {status?: number}).status; if (status) sendApiError(res, status, status === 403 ? "GROUP_PERMISSION_DENIED" : "INVALID_GROUP_ACTION", (error as Error).message); else next(error); }
};

export const changeGroupRole = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const targetId = String(req.params.userId); const desired = req.body.role as "admin" | "member";
    const result = await mutateGroup(String(req.params.groupId), req.user!._id.toString(), async (chat, role, session) => {
      if (!canManage(role, "role")) throw Object.assign(new Error("Only the owner can change administrative roles"), { status: 403 });
      const target = chat.memberships!.find((m) => m.user.toString() === targetId);
      if (!target || target.role === "owner") throw Object.assign(new Error("The selected member role cannot be changed"), { status: 400 });
      const previous = target.role;
      if (previous !== desired) { target.role = desired; await writeAudit({ chat: chat._id as Types.ObjectId, actor: req.user!._id, action: "role_changed", targetUsers: [target.user], fromRole: previous, toRole: desired }, session); }
      return { type: "role_changed" };
    });
    if (!result) { sendApiError(res, 404, "GROUP_NOT_FOUND", "The group was not found"); return; }
    await publishGroupChange(result.type, result.chat); await publishGovernanceNotifications(result.chat, String(req.user!._id), "role_changed"); res.json(result.chat);
  } catch (error) { const status = (error as {status?: number}).status; if (status) sendApiError(res, status, status === 403 ? "GROUP_PERMISSION_DENIED" : "INVALID_GROUP_ACTION", (error as Error).message); else next(error); }
};
