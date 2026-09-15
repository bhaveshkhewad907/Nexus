export interface UserProfile {
  _id: string;
  name: string;
  email: string;
  pic: string;
}

export type AuthenticatedUser = UserProfile;

export interface AuthResponse {
  user: AuthenticatedUser;
  csrfToken: string;
}

export interface ChatData {
  _id: string;
  chatName: string;
  isGroupChat: boolean;
  users: UserProfile[];
  memberships?: GroupMembership[];
  unreadCount?: number;
  receipt?: { seen?: boolean; aggregateReadCount?: number };
  latestMessage?: {
    _id?: string;
    content: string;
    sender: { _id?: string; name: string };
    createdAt?: string;
  };
}

export interface ReadStateUpdate {
  chatId: string;
  messageId: string;
  readerId?: string;
  aggregateReadCount?: number;
}

export type GroupRole = "owner" | "admin" | "member";
export interface GroupMembership {
  user: UserProfile;
  role: GroupRole;
  joinedAt: string;
}

export interface MessageData {
  _id: string;
  content: string;
  sender: UserProfile;
  createdAt: string;
  attachments?: AttachmentData[];
}

export type AttachmentState = "initiated" | "uploaded" | "scanning" | "ready" | "rejected" | "expired" | "failed" | "cancelled";
export interface AttachmentData {
  _id: string;
  fileName: string;
  contentType: string;
  size: number;
  state: AttachmentState;
}

export interface SentMessageData extends MessageData {
  chat: {
    _id: string;
    users?: UserProfile[];
  };
}

export interface PaginatedMessages {
  messages: MessageData[];
  hasMore: boolean;
  nextCursor: string | null;
}

export type NotificationKind = "direct_message"|"group_message"|"group_created"|"members_added"|"member_removed"|"member_left"|"ownership_transferred"|"role_changed"|"renamed";
export interface NotificationData { _id:string; type:NotificationKind; actor?:Pick<UserProfile,"_id"|"name"|"pic">; chat:{_id:string;chatName:string;isGroupChat:boolean}; readAt?:string; createdAt:string }
export interface NotificationPage { notifications:NotificationData[];hasMore:boolean;nextCursor:string|null }
export interface NotificationPreferences { pushEnabled:boolean;directMessages:boolean;groupMessages:boolean;pushSupported:boolean;vapidPublicKey:string|null }
