import { Response } from "express";
import { AuthRequest } from "../middlewares/authMiddleware";
import { Chat } from "../models/chatModel";
import { User } from "../models/userModel";

// @route   POST /api/chat
// @desc    Access or create a 1-on-1 chat
export const accessChat = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  const { userId } = req.body;

  if (!userId) {
    res.status(400).json({ message: "UserId param not sent with request" });
    return;
  }

  let isChat = await Chat.find({
    isGroupChat: false,
    $and: [
      { users: { $elemMatch: { $eq: req.user?._id } } },
      { users: { $elemMatch: { $eq: userId } } },
    ],
  })
    .populate("users", "-password")
    .populate({
      path: "latestMessage",
      populate: {
        path: "sender",
        select: "name pic email",
      },
    });

  if (isChat.length > 0) {
    res.send(isChat[0]);
  } else {
    // 2. If it doesn't exist, create a new one
    var chatData = {
      chatName: "sender", // Name doesn't matter for 1-on-1
      isGroupChat: false,
      users: [req.user?._id, userId],
    };

    try {
      const createdChat = await Chat.create(chatData);
      const fullChat = await Chat.findOne({ _id: createdChat._id }).populate(
        "users",
        "-password",
      );
      res.status(200).json(fullChat);
    } catch (error: any) {
      res.status(400);
      throw new Error(error.message);
    }
  }
};

// @route   GET /api/chat
// @desc    Fetch all chats for the logged-in user
export const fetchChats = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    let results = await Chat.find({
      users: { $elemMatch: { $eq: req.user?._id } },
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
  if (!req.body.users || !req.body.name) {
    res.status(400).send({ message: "Please fill all the fields" });
    return;
  }

  // The frontend will send the users array as a JSON string
  var users = JSON.parse(req.body.users);

  if (users.length < 2) {
    res
      .status(400)
      .send({ message: "More than 2 users are required to form a group chat" });
    return;
  }

  if (!req.user) {
    res.status(401).send({ message: "Not authorized" });
    return;
  }
  // Add the currently logged-in user (the creator) to the group
  users.push(req.user._id);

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
