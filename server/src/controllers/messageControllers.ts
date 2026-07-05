import { Response } from "express";
import { AuthRequest } from "../middlewares/authMiddleware";
import { Message } from "../models/messageModel";
import { Chat } from "../models/chatModel";
import { User } from "../models/userModel";

// @route   POST /api/message
// @desc    Send a new message
export const sendMessage = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  const { content, chatId } = req.body;

  if (!content || !chatId) {
    res.status(400).send({ message: "Invalid data passed into request" });
    return;
  }

  if (!req.user) {
    res.status(401).send({ message: "Not authorized" });
    return;
  }

  var newMessage = {
    sender: req.user._id,
    content: content,
    chat: chatId,
  };

  try {
    // 1. Create the message
    const message = await Message.create(newMessage);

    // 2. Populate the sender and chat details (Notice we are NOT doing `message = ...` anymore)
    await message.populate("sender", "name pic");
    await message.populate({
      path: "chat",
      populate: {
        path: "users",
        select: "name pic email",
      },
    });

    // 3. Update the Chat document to set this new message as the "latestMessage"
    await Chat.findByIdAndUpdate(chatId, { latestMessage: message._id });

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
  try {
    // Grab page and limit from the query URL (e.g., ?page=1&limit=20)
    // Default to page 1 and 20 messages per page if not provided
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;

    // Calculate how many messages to skip to get to the correct page
    const skip = (page - 1) * limit;

    const messages = await Message.find({ chat: req.params.chatId })
      .populate("sender", "name pic email")
      .populate("chat")
      .sort({ createdAt: -1 }) // Sort by newest first so we load the bottom of the chat
      .skip(skip)
      .limit(limit);

    // Get total count of messages for the frontend to know if there are more to load
    const totalMessages = await Message.countDocuments({
      chat: req.params.chatId,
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
