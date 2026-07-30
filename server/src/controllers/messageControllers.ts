import { Response } from "express";
import mongoose from "mongoose";
import { AuthRequest } from "../middlewares/authMiddleware";
import { Message } from "../models/messageModel";
import { Chat } from "../models/chatModel";
import { MAX_MESSAGE_LENGTH, MAX_PAGE_SIZE } from "../config/limits";

// @route   POST /api/message
// @desc    Send a new message
export const sendMessage = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  const { content, chatId } = req.body;

  if (
    typeof content !== "string" ||
    !content.trim() ||
    content.trim().length > MAX_MESSAGE_LENGTH ||
    typeof chatId !== "string"
  ) {
    res.status(400).send({ message: "Invalid data passed into request" });
    return;
  }

  if (!req.user) {
    res.status(401).send({ message: "Not authorized" });
    return;
  }

  if (!mongoose.isValidObjectId(chatId)) {
    res.status(400).send({ message: "Invalid chat ID" });
    return;
  }

  try {
    const chatMembership = await Chat.exists({
      _id: chatId,
      users: req.user._id,
    });

    if (!chatMembership) {
      res
        .status(403)
        .send({ message: "Not authorized to access this chat" });
      return;
    }

    const message = await Message.create({
      sender: req.user._id,
      content: content.trim(),
      chat: chatMembership._id,
    });

    await message.populate("sender", "name pic");
    await message.populate({
      path: "chat",
      populate: {
        path: "users",
        select: "name pic email",
      },
    });

    await Chat.findByIdAndUpdate(chatMembership._id, {
      latestMessage: message._id,
    });

    res.json(message);
  } catch (error: any) {
    res.status(400);
    throw new Error(error.message);
  }
};

// @route   GET /api/message/:chatId
// @desc    Fetch all messages for a specific chat (WITH PAGINATION)
export const allMessages = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  if (!req.user) {
    res.status(401).send({ message: "Not authorized" });
    return;
  }

  const { chatId } = req.params;

  if (!mongoose.isValidObjectId(chatId)) {
    res.status(400).send({ message: "Invalid chat ID" });
    return;
  }

  try {
    const chatMembership = await Chat.exists({
      _id: chatId,
      users: req.user._id,
    });

    if (!chatMembership) {
      res
        .status(403)
        .send({ message: "Not authorized to access this chat" });
      return;
    }

    // Grab page and limit from the query URL (e.g., ?page=1&limit=20)
    // Default to page 1 and 20 messages per page if not provided
    const validatedQuery = res.locals?.validatedQuery as
      | { page?: number; limit?: number }
      | undefined;
    const requestedPage =
      validatedQuery?.page ?? parseInt(req.query.page as string, 10);
    const requestedLimit =
      validatedQuery?.limit ?? parseInt(req.query.limit as string, 10);
    const page = Number.isSafeInteger(requestedPage)
      ? Math.max(1, requestedPage)
      : 1;
    const limit = Number.isSafeInteger(requestedLimit)
      ? Math.min(MAX_PAGE_SIZE, Math.max(1, requestedLimit))
      : 20;

    // Calculate how many messages to skip to get to the correct page
    const skip = (page - 1) * limit;

    const messages = await Message.find({ chat: chatMembership._id })
      .populate("sender", "name pic email")
      .populate("chat")
      .sort({ createdAt: -1 }) // Sort by newest first so we load the bottom of the chat
      .skip(skip)
      .limit(limit);

    // Get total count of messages for the frontend to know if there are more to load
    const totalMessages = await Message.countDocuments({
      chat: chatMembership._id,
    });

    res.json({
      messages,
      currentPage: page,
      totalPages: Math.ceil(totalMessages / limit),
      hasMore: page * limit < totalMessages,
    });
  } catch (error: any) {
    res.status(400);
    throw new Error(error.message);
  }
};
