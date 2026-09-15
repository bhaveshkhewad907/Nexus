import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";
import type {
  AuthenticatedUser,
  AuthResponse,
  ChatData,
  PaginatedMessages,
  SentMessageData,
  UserProfile,
  AttachmentData,
  NotificationPage,
  NotificationPreferences,
} from "@/types/chat";

const API_URL = process.env.NEXT_PUBLIC_API_URL;
export const MESSAGE_PAGE_SIZE = 20;
export const SESSION_EXPIRED_EVENT = "nexus:session-expired";

interface RetriableRequest extends InternalAxiosRequestConfig {
  _sessionRetry?: boolean;
}

let csrfToken: string | null = null;
let csrfPromise: Promise<string> | null = null;
let refreshPromise: Promise<AuthResponse> | null = null;

const assertApiUrl = (): string => {
  if (!API_URL) throw new Error("NEXT_PUBLIC_API_URL is not configured. Set it to the server API URL, including /api.");
  return API_URL;
};

const sessionClient = axios.create({ baseURL: API_URL, withCredentials: true });
export const API = axios.create({ baseURL: API_URL, withCredentials: true });

export const bootstrapCsrf = async (force = false): Promise<string> => {
  assertApiUrl();
  if (csrfToken && !force) return csrfToken;
  if (!csrfPromise) {
    csrfPromise = sessionClient.get<{ csrfToken: string }>("/user/csrf").then(({ data }) => {
      csrfToken = data.csrfToken;
      return data.csrfToken;
    }).finally(() => {
      csrfPromise = null;
    });
  }
  return csrfPromise;
};

const refreshSession = async (): Promise<AuthResponse> => {
  const proof = await bootstrapCsrf();
  const { data } = await sessionClient.post<AuthResponse>("/user/refresh", {}, {
    headers: { "X-CSRF-Token": proof },
  });
  csrfToken = data.csrfToken;
  return data;
};

const notifySessionExpired = (): void => {
  csrfToken = null;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
};

API.interceptors.request.use(async (config) => {
  assertApiUrl();
  const method = config.method?.toUpperCase() ?? "GET";
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    config.headers.set("X-CSRF-Token", await bootstrapCsrf());
  }
  return config;
});

API.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const request = error.config as RetriableRequest | undefined;
    const path = request?.url ?? "";
    const mayRefresh = error.response?.status === 401 && request && !request._sessionRetry &&
      !["/user/login", "/user/register", "/user/refresh", "/user/csrf"].some((route) => path.includes(route));
    if (!mayRefresh) return Promise.reject(error);

    request._sessionRetry = true;
    try {
      if (!refreshPromise) {
        refreshPromise = refreshSession().finally(() => {
          refreshPromise = null;
        });
      }
      await refreshPromise;
      request.headers.set("X-CSRF-Token", csrfToken ?? "");
      return API(request);
    } catch (refreshError) {
      notifySessionExpired();
      return Promise.reject(refreshError);
    }
  },
);

export interface RegisterData { name: string; email: string; password: string }
export interface LoginData { email: string; password: string }

const acceptAuthResponse = (data: AuthResponse): AuthenticatedUser => {
  csrfToken = data.csrfToken;
  return data.user;
};

export const registerUser = async (userData: RegisterData): Promise<AuthenticatedUser> => {
  const { data } = await API.post<AuthResponse>("/user/register", userData);
  return acceptAuthResponse(data);
};

export const loginUser = async (userData: LoginData): Promise<AuthenticatedUser> => {
  const { data } = await API.post<AuthResponse>("/user/login", userData);
  return acceptAuthResponse(data);
};

export const getCurrentUser = async (): Promise<AuthenticatedUser> => {
  await bootstrapCsrf();
  return (await API.get<{ user: AuthenticatedUser }>("/user/me")).data.user;
};

export const logoutUser = async (): Promise<void> => {
  const { data } = await API.post<{ ok: true; csrfToken: string }>("/user/logout", {});
  csrfToken = data.csrfToken;
};

export const fetchChats = async (): Promise<ChatData[]> => (await API.get("/chat")).data;
export const searchUsers = async (searchQuery: string): Promise<UserProfile[]> =>
  (await API.get("/user", { params: { search: searchQuery } })).data;
export const accessOrCreateChat = async (targetUserId: string): Promise<ChatData> =>
  (await API.post("/chat", { userId: targetUserId })).data;
export const createGroup = async (name: string, users: string[]): Promise<ChatData> =>
  (await API.post("/chat/group", { name, users })).data;
export const fetchGroupDetails = async (groupId: string): Promise<ChatData> =>
  (await API.get(`/chat/group/${groupId}`)).data;
export const renameGroup = async (groupId: string, name: string): Promise<ChatData> =>
  (await API.patch(`/chat/group/${groupId}`, { name })).data;
export const addGroupMembers = async (groupId: string, users: string[]): Promise<ChatData> =>
  (await API.post(`/chat/group/${groupId}/members`, { users })).data;
export const removeGroupMember = async (groupId: string, userId: string): Promise<ChatData> =>
  (await API.delete(`/chat/group/${groupId}/members/${userId}`)).data;
export const leaveGroup = async (groupId: string): Promise<void> => { await API.post(`/chat/group/${groupId}/leave`); };
export const transferGroupOwnership = async (groupId: string, userId: string): Promise<ChatData> =>
  (await API.post(`/chat/group/${groupId}/ownership`, { userId })).data;
export const changeGroupRole = async (groupId: string, userId: string, role: "admin" | "member"): Promise<ChatData> =>
  (await API.patch(`/chat/group/${groupId}/members/${userId}/role`, { role })).data;
export const markChatRead = async (chatId: string, messageId: string): Promise<{ chatId: string; lastReadMessageId: string; unreadCount: number; advanced: boolean }> =>
  (await API.post(`/chat/${chatId}/read`, { messageId })).data;
export const fetchMessages = async (chatId: string, cursor?: string, limit = MESSAGE_PAGE_SIZE): Promise<PaginatedMessages> =>
  (await API.get(`/message/${chatId}`, { params: { cursor, limit } })).data;
export const sendMessage = async (content: string, chatId: string, clientMessageId: string, attachments: string[] = []): Promise<SentMessageData> =>
  (await API.post("/message", { content, chatId, clientMessageId, attachments })).data;

export interface UploadIntentResponse { attachment: AttachmentData; upload: { url: string; headers: Record<string, string>; expiresAt: string } }
export const sha256Base64 = async (file: File): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  let binary = ""; for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
};
export const createUploadIntent = async (chatId: string, file: File, clientUploadId: string, checksum: string): Promise<UploadIntentResponse> =>
  (await API.post("/media/intents", { chatId, clientUploadId, fileName: file.name, contentType: file.type, size: file.size, checksum })).data;
export const uploadToPresignedUrl = (file: File, upload: UploadIntentResponse["upload"], onProgress: (percent: number) => void): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest(); request.open("PUT", upload.url); request.withCredentials = false;
    Object.entries(upload.headers).forEach(([name, value]) => request.setRequestHeader(name, value));
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(event.loaded * 100 / event.total)); };
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error(`Upload failed (${request.status})`));
    request.onerror = () => reject(new Error("Upload connection failed")); request.send(file);
  });
export const completeUpload = async (attachmentId: string): Promise<AttachmentData> => (await API.post(`/media/${attachmentId}/complete`, {})).data.attachment;
export const fetchAttachment = async (attachmentId: string): Promise<AttachmentData> => (await API.get(`/media/${attachmentId}`)).data.attachment;
export const cancelUpload = async (attachmentId: string): Promise<void> => { await API.delete(`/media/${attachmentId}`); };
export const getAttachmentDownload = async (attachmentId: string): Promise<{ url: string; expiresAt: string }> => (await API.get(`/media/${attachmentId}/download`)).data;
export const fetchNotifications = async (cursor?:string):Promise<NotificationPage> => (await API.get("/notifications",{params:{cursor,limit:20}})).data;
export const fetchNotificationCount = async():Promise<number> => (await API.get<{count:number}>("/notifications/unread-count")).data.count;
export const markNotificationRead = async(id:string):Promise<void> => {await API.post(`/notifications/${id}/read`,{});};
export const markAllNotificationsRead = async():Promise<void> => {await API.post("/notifications/read-all",{});};
export const fetchNotificationPreferences = async():Promise<NotificationPreferences> => (await API.get("/notifications/preferences")).data;
export const updateNotificationPreferences = async(value:Partial<Pick<NotificationPreferences,"pushEnabled"|"directMessages"|"groupMessages">>):Promise<NotificationPreferences> => (await API.patch("/notifications/preferences",value)).data;
export const subscribePush = async(subscription:PushSubscriptionJSON):Promise<void> => {await API.post("/notifications/subscriptions",subscription);};
export const unsubscribePush = async(endpoint:string):Promise<void> => {await API.delete("/notifications/subscriptions",{data:{endpoint}});};
export const getNotificationNavigation = async(id:string):Promise<string> => (await API.get<{chatId:string}>(`/notifications/${id}/navigation`)).data.chatId;
