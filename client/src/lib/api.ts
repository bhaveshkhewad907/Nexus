import axios from "axios";

// Create an Axios instance pointing to your backend
export const API = axios.create({
  baseURL: "http://localhost:5000/api",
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
export const registerUser = async (userData: RegisterData) => {
  const { data } = await API.post("/user/register", userData);
  return data;
};

export const loginUser = async (userData: LoginData) => {
  const { data } = await API.post("/user/login", userData);
  return data;
};

// Fetch all chats for a user
export const fetchChats = async (token: string) => {
  const { data } = await API.get("/chat", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  return data;
};

// Search users by name or email
export const searchUsers = async (searchQuery: string, token: string) => {
  const { data } = await API.get(`/user?search=${searchQuery}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return data;
};

// Access or create a 1-on-1 chat room with a specific user
export const accessOrCreateChat = async (
  targetUserId: string,
  token: string,
) => {
  const { data } = await API.post(
    "/chat",
    { userId: targetUserId },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return data;
};

// Fetch all messages for a specific chat
export const fetchMessages = async (chatId: string, token: string) => {
  const { data } = await API.get(`/message/${chatId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return data;
};

// Send a new message
export const sendMessage = async (
  content: string,
  chatId: string,
  token: string,
) => {
  const { data } = await API.post(
    "/message",
    { content, chatId },
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return data;
};
