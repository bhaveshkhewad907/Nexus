import { Response } from "express";
import { AuthRequest } from "../middlewares/authMiddleware";
import { Chat, IChat } from "../models/chatModel";
import { User } from "../models/userModel";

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

// @route   POST /api/chat
// @desc    Access or create a 1-on-1 chat
export const accessChat = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  const { userId } = req.body;

  if (!req.user) {
    res.status(401).json({ message: "Not authorized" });
    return;
  }

  if (typeof userId !== "string" || !userId) {
    res.status(400).json({ message: "UserId param not sent with request" });
    return;
  }

  const currentUserId = req.user._id.toString();
  const targetUserId = userId.toLowerCase();

  if (currentUserId === targetUserId) {
    res.status(400).json({ message: "Cannot create a chat with yourself" });
    return;
  }

  const targetUserExists = await User.exists({ _id: targetUserId });

  if (!targetUserExists) {
    res.status(404).json({ message: "Target user not found" });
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
          },
        },
        {
          new: true,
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
      res.status(500).json({ message: "Unable to access direct chat" });
      return;
    }

    const populatedChat = await populateDirectChat(chat);
    res.status(200).json(populatedChat);
  } catch (error: any) {
    res.status(500).json({
      message: "Unable to access direct chat",
      error: error.message,
    });
  }
};

// @route   GET /api/chat
// @desc    Fetch all chats for the logged-in user
export const fetchChats = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const results = await Chat.find({
      users: req.user?._id,
    })
      .populate("users", "-password")
      .populate("groupAdmin", "-password")
      .populate({
        path: "latestMessage",
        populate: {
          path: "sender",
          select: "name pic email",
        },
      })
      .sort({ updatedAt: -1 });

    res.status(200).send(results);
  } catch (error: any) {
    res.status(400);
    throw new Error(error.message);
  }
};

// @route   POST /api/chat/group
// @desc    Create a new group chat
export const createGroupChat = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  if (!req.user) {
    res.status(401).send({ message: "Not authorized" });
    return;
  }

  // Request validation has already normalized either an array or the legacy
  // JSON-string payload into a unique string array.
  const creatorId = req.user._id.toString();
  const users = (req.body.users as string[]).filter(
    (userId) => userId !== creatorId,
  );

  if (users.length < 2) {
    res
      .status(400)
      .send({ message: "At least two other users are required" });
    return;
  }

  // Add the currently logged-in user (the creator) to the group
  users.push(creatorId);

  try {
    const groupChat = await Chat.create({
      chatName: req.body.name,
      users: users,
      isGroupChat: true,
      groupAdmin: req.user._id, // Pass the _id here, not the whole user object
    });

    // Fetch the newly created group and populate the user data
    const fullGroupChat = await Chat.findOne({ _id: groupChat._id })
      .populate("users", "-password")
      .populate("groupAdmin", "-password");

    res.status(200).json(fullGroupChat);
  } catch (error: any) {
    res.status(400);
    throw new Error(error.message);
  }
};
