import { z } from "zod";
import {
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
    .min(1, "At least one other user is required")
    .max(
      499,
      "A group can contain at most 500 members",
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

export const groupIdParamsSchema = z.object({ groupId: mongoId }).strict();
export const groupMemberParamsSchema = z.object({ groupId: mongoId, userId: mongoId }).strict();
export const renameGroupBodySchema = z.object({
  name: z.string().trim().min(2, "Group name must be at least 2 characters").max(80, "Group name must be at most 80 characters"),
}).strict();
export const addGroupMembersBodySchema = z.object({ users: z.array(mongoId).min(1).max(500)
  .refine((users) => new Set(users.map((id) => id.toLowerCase())).size === users.length, "Group users must be unique") }).strict();
export const transferOwnershipBodySchema = z.object({ userId: mongoId }).strict();
export const changeGroupRoleBodySchema = z.object({ role: z.enum(["admin", "member"]) }).strict();
export const markChatReadBodySchema = z.object({ messageId: mongoId }).strict();

export const chatIdParamsSchema = z
  .object({
    chatId: mongoId,
  })
  .strict();

export const messagePaginationQuerySchema = z
  .object({
    cursor: z.string().trim().min(1).max(256).optional(),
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
      .max(
        MAX_MESSAGE_LENGTH,
        `Message content must be at most ${MAX_MESSAGE_LENGTH} characters`,
      )
      .default(""),
    chatId: mongoId,
    clientMessageId: z.string().uuid("clientMessageId must be a UUID"),
    attachments: z.array(mongoId).max(10).default([]),
  })
  .superRefine((value, context) => {
    if (!value.content && value.attachments.length === 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "A message or attachment is required" });
    }
    if (new Set(value.attachments.map((id) => id.toLowerCase())).size !== value.attachments.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["attachments"], message: "Attachments must be unique" });
    }
  })
  .strict();

export const ALLOWED_MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;

export const createUploadIntentBodySchema = z.object({
  chatId: mongoId,
  clientUploadId: z.string().uuid(),
  fileName: z.string().trim().min(1).max(180).refine((name) => !/[\u0000-\u001f\u007f/\\]/.test(name), "File name contains invalid characters"),
  contentType: z.enum(ALLOWED_MEDIA_TYPES),
  size: z.number().int().min(1).max(25 * 1024 * 1024),
  checksum: z.string().regex(/^[A-Za-z0-9+/]{43}=$/, "checksum must be a base64 SHA-256 digest"),
}).strict().superRefine((value, context) => {
  const extension = value.fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const validExtensions: Record<string, string[]> = { "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"], "application/pdf": ["pdf"] };
  if (!extension || !validExtensions[value.contentType].includes(extension)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["fileName"], message: "File extension does not match its allowed content type" });
  }
});

export const attachmentIdParamsSchema = z.object({ attachmentId: mongoId }).strict();

export const notificationPaginationQuerySchema = z.object({ cursor: z.string().trim().min(1).max(256).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
export const notificationIdParamsSchema = z.object({ notificationId: mongoId }).strict();
export const notificationPreferencesSchema = z.object({ pushEnabled: z.boolean().optional(), directMessages: z.boolean().optional(), groupMessages: z.boolean().optional() }).strict().refine((value)=>Object.keys(value).length>0,"At least one preference is required");
export const pushSubscriptionSchema = z.object({ endpoint: z.string().url().max(4096).refine((value)=>new URL(value).protocol==="https:","Push endpoint must use HTTPS"), expirationTime: z.number().int().positive().nullable().optional(), keys: z.object({ p256dh: z.string().min(20).max(256), auth: z.string().min(8).max(256) }).strict() }).strict();
export const pushUnsubscribeSchema = z.object({ endpoint: z.string().url().max(4096) }).strict();
