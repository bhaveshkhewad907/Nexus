export interface UserProfile {
  _id: string;
  name: string;
  email: string;
  pic: string;
}

export interface AuthenticatedUser extends UserProfile {
  token: string;
}

export interface ChatData {
  _id: string;
  chatName: string;
  isGroupChat: boolean;
  users: UserProfile[];
  latestMessage?: {
    _id?: string;
    content: string;
    sender: { _id?: string; name: string };
    createdAt?: string;
  };
}

export interface MessageData {
  _id: string;
  content: string;
  sender: UserProfile;
  createdAt: string;
}

export interface SentMessageData extends MessageData {
  chat: {
    _id: string;
    users?: UserProfile[];
  };
}

export interface PaginatedMessages {
  messages: MessageData[];
  currentPage: number;
  totalPages: number;
  hasMore: boolean;
}
