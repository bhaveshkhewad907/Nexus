import { Request, Response } from "express";
import { User } from "../models/userModel";
import { generateToken } from "../config/generateToken";
import bcrypt from "bcryptjs";
import { AuthRequest } from "../middlewares/authMiddleware";
import { MAX_SEARCH_LENGTH } from "../config/limits";

// @route   POST /api/user/register
export const registerUser = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { name, email, password, pic } = req.body;

    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof email !== "string" ||
      !email.trim() ||
      typeof password !== "string" ||
      !password
    ) {
      res.status(400).json({ message: "Please enter all required fields" });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const userExists = await User.findOne({ email: normalizedEmail });

    if (userExists) {
      res.status(400).json({ message: "User already exists" });
      return;
    }

    // Hash the password BEFORE saving it to the database
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const user = await User.create({
      name,
      email: normalizedEmail,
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

    if (typeof email !== "string" || typeof password !== "string") {
      res.status(400).json({ message: "Invalid login request" });
      return;
    }

    // We must explicitly select the password here because we set it to 'select: false' in the model
    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail }).select(
      "+password",
    );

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
    const validatedQuery = res.locals?.validatedQuery as
      | { search?: string }
      | undefined;
    const rawSearch = validatedQuery?.search ?? req.query.search;
    const search =
      typeof rawSearch === "string"
        ? rawSearch.trim().slice(0, MAX_SEARCH_LENGTH)
        : undefined;
    const escapedSearch = search?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const keyword = escapedSearch
      ? {
          $or: [
            { name: { $regex: escapedSearch, $options: "i" } },
            { email: { $regex: escapedSearch, $options: "i" } },
          ],
        }
      : {};

    // Find matching users but strictly exclude the currently authenticated user
    const users = await User.find(keyword)
      .find({ _id: { $ne: req.user?._id } })
      .select("-password")
      .limit(25); // Bound discovery responses and never return password hashes.

    res.status(200).json(users);
  } catch (error: any) {
    res
      .status(500)
      .json({ message: "Server error searching users", error: error.message });
  }
};
