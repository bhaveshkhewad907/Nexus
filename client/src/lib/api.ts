import axios from "axios";
import type {
  AuthenticatedUser,
  ChatData,
  PaginatedMessages,
  SentMessageData,
  UserProfile,
} from "@/types/chat";

const API_URL = process.env.NEXT_PUBLIC_API_URL;
export const MESSAGE_PAGE_SIZE = 20;

export const API = axios.create({
  baseURL: API_URL,
});

API.interceptors.request.use((config) => {
  if (!API_URL) {
    throw new Error(
      "NEXT_PUBLIC_API_URL is not configured. Set it to the server API URL, including /api.",
    );
  }

  return config;
});

// 1. Define the exact shape of the data we expect
export interface RegisterData {
  name: string;
  email: string;
  password: string;
}

export interface LoginData {
  email: string;
  password: string;
}

// 2. Replace 'any' with our new strict types
export const registerUser = async (
  userData: RegisterData,
): Promise<AuthenticatedUser> => {
  const { data } = await API.post("/user/register", userData);
  return data;
};

export const loginUser = async (
  userData: LoginData,
): Promise<AuthenticatedUser> => {
  const { data } = await API.post("/user/login", userData);
  return data;
};

// Fetch all chats for a user
export const fetchChats = async (token: string): Promise<ChatData[]> => {
  const { data } = await API.get("/chat", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  return data;
};

// Search users by name or email
export const searchUsers = async (
  searchQuery: string,
  token: string,
): Promise<UserProfile[]> => {
  const { data } = await API.get("/user", {
    headers: { Authorization: `Bearer ${token}` },
    params: { search: searchQuery },
  });
  return data;
};

// Access or create a 1-on-1 chat room with a specific user
export const accessOrCreateChat = async (
  targetUserId: string,
  token: string,
): Promise<ChatData> => {
  const { data } = await API.post(
    "/chat",
    { userId: targetUserId },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return data;
};

// Fetch all messages for a specific chat
export const fetchMessages = async (
  chatId: string,
  token: string,
  page = 1,
  limit = MESSAGE_PAGE_SIZE,
): Promise<PaginatedMessages> => {
  const { data } = await API.get(`/message/${chatId}`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { page, limit },
  });
  return data;
};

// Send a new message
export const sendMessage = async (
  content: string,
  chatId: string,
  token: string,
): Promise<SentMessageData> => {
  const { data } = await API.post(
    "/message",
    { content, chatId },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return data;
};
