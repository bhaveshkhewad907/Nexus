import { z } from "zod";
import {
  MAX_GROUP_MEMBERS,
  MAX_MESSAGE_LENGTH,
  MAX_PAGE_SIZE,
  MAX_SEARCH_LENGTH,
} from "../config/limits";

const mongoId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Must be a valid MongoDB ObjectId");

const normalizedEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email must be at most 254 characters")
  .email("Must be a valid email address");

const strongPassword = z
  .string()
  .min(12, "Password must be at least 12 characters")
  .max(128, "Password must be at most 128 characters")
  .regex(/[a-z]/, "Password must contain a lowercase letter")
  .regex(/[A-Z]/, "Password must contain an uppercase letter")
  .regex(/[0-9]/, "Password must contain a number")
  .regex(
    /[^A-Za-z0-9\s]/,
    "Password must contain a special character",
  );

export const registerBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Name must be at least 2 characters")
      .max(80, "Name must be at most 80 characters"),
    email: normalizedEmail,
    password: strongPassword,
    pic: z
      .string()
      .trim()
      .max(2_048, "Picture URL must be at most 2048 characters")
      .url("Picture must be a valid URL")
      .optional(),
  })
  .strict();

export const loginBodySchema = z
  .object({
    email: normalizedEmail,
    password: z
      .string()
      .min(1, "Password is required")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict();

export const userSearchQuerySchema = z
  .object({
    search: z
      .string()
      .trim()
      .min(1, "Search cannot be empty")
      .max(
        MAX_SEARCH_LENGTH,
        `Search must be at most ${MAX_SEARCH_LENGTH} characters`,
      )
      .optional(),
  })
  .strict();

export const accessChatBodySchema = z
  .object({
    userId: mongoId,
  })
  .strict();

const groupUsers = z.preprocess(
  (value) => {
    if (typeof value !== "string") {
      return value;
    }

    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  },
  z
    .array(mongoId)
    .min(2, "At least two other users are required")
    .max(
      MAX_GROUP_MEMBERS - 1,
      `A group can contain at most ${MAX_GROUP_MEMBERS} members`,
    )
    .refine(
      (users) => new Set(users).size === users.length,
      "Group users must be unique",
    ),
);

export const createGroupChatBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Group name must be at least 2 characters")
      .max(80, "Group name must be at most 80 characters"),
    users: groupUsers,
  })
  .strict();

export const chatIdParamsSchema = z
  .object({
    chatId: mongoId,
  })
  .strict();

export const messagePaginationQuerySchema = z
  .object({
    page: z.coerce
      .number()
      .int("Page must be an integer")
      .min(1, "Page must be at least 1")
      .max(1_000_000, "Page is too large")
      .default(1),
    limit: z.coerce
      .number()
      .int("Limit must be an integer")
      .min(1, "Limit must be at least 1")
      .max(MAX_PAGE_SIZE, `Limit must be at most ${MAX_PAGE_SIZE}`)
      .default(20),
  })
  .strict();

export const createMessageBodySchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1, "Message content is required")
      .max(
        MAX_MESSAGE_LENGTH,
        `Message content must be at most ${MAX_MESSAGE_LENGTH} characters`,
      ),
    chatId: mongoId,
  })
  .strict();
