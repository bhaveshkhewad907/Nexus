import { Request, Response } from "express";
import { User } from "../models/userModel";
import { generateToken } from "../config/generateToken";
import bcrypt from "bcryptjs";
import { AuthRequest } from "../middlewares/authMiddleware";

// @route   POST /api/user/register
export const registerUser = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { name, email, password, pic } = req.body;

    if (!name || !email || !password) {
      res.status(400).json({ message: "Please enter all required fields" });
      return;
    }

    const userExists = await User.findOne({ email });

    if (userExists) {
      res.status(400).json({ message: "User already exists" });
      return;
    }

    // Hash the password BEFORE saving it to the database
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const user = await User.create({
      name,
      email,
      password: hashedPassword,
      pic,
    });

    if (user) {
      res.status(201).json({
        _id: user._id,
        name: user.name,
        email: user.email,
        pic: user.pic,
        token: generateToken(user._id.toString()),
      });
    } else {
      res.status(400).json({ message: "Failed to create user" });
    }
  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
};

// @route   POST /api/user/login
export const authUser = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;

    // We must explicitly select the password here because we set it to 'select: false' in the model
    const user = await User.findOne({ email }).select("+password");

    if (user && (await bcrypt.compare(password, user.password as string))) {
      res.json({
        _id: user._id,
        name: user.name,
        email: user.email,
        pic: user.pic,
        token: generateToken(user._id.toString()),
      });
    } else {
      res.status(401).json({ message: "Invalid email or password" });
    }
  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
};

export const allUsers = async (
  req: AuthRequest,
  res: Response,
): Promise<void> => {
  try {
    const keyword = req.query.search
      ? {
          $or: [
            { name: { $regex: req.query.search as string, $options: "i" } },
            { email: { $regex: req.query.search as string, $options: "i" } },
          ],
        }
      : {};

    // Find matching users but strictly exclude the currently authenticated user
    const users = await User.find(keyword)
      .find({ _id: { $ne: req.user?._id } })
      .select("-password"); // Extra safety layer: never return passwords here

    res.status(200).json(users);
  } catch (error: any) {
    res
      .status(500)
      .json({ message: "Server error searching users", error: error.message });
  }
};
