"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import {
  fetchMessages,
  MESSAGE_PAGE_SIZE,
  sendMessage,
  getCurrentUser,
  markChatRead,
  SESSION_EXPIRED_EVENT,
  getAttachmentDownload,
} from "@/lib/api";
import type {
  AuthenticatedUser,
  ChatData,
  MessageData,
  ReadStateUpdate,
} from "@/types/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import AsyncError from "@/components/chat/AsyncError";
import FloatingReactions, {
  QUICK_EMOJI_BLASTS,
  type EmojiBlastEmoji,
  type FloatingReactionsHandle,
} from "@/components/chat/FloatingReactions";
import ProfileAvatarImage from "@/components/chat/ProfileAvatarImage";
import { GroupSettingsDialog } from "@/components/chat/GroupDialogs";
import AttachmentComposer from "@/components/chat/AttachmentComposer";
import {
  Send,
  Loader2,
  ArrowLeft,
  Sparkles,
  MessageCircle,
  FileText,
  ImageIcon,
} from "lucide-react";

declare global {
  interface Window {
    __nexusTestSocket?: Socket;
  }
}

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL;
const SOCKET_ACK_TIMEOUT_MS = 5_000;

type SocketAck =
  | { ok: true; requestId: string }
  | { ok: false; error: { code: string; message: string; requestId: string } };

/**
 * ChatBox — Premium redesign
 * ---------------------------------------------
 *  · Glass header with authenticated real-time connection status
 *  · Grouped messages, date dividers, timestamps, and live emoji blasts
 *  · Playful teal accent (#2EE6D6) on the current user's bubbles
 *  · Focused text composer with recoverable sending states
 *  · Beautiful empty state
 *  · 100% original functionality preserved (socket, queries, mutation)
 * ---------------------------------------------
 */
export default function ChatBox({
  user,
  selectedChat,
  setSelectedChat,
}: {
  user: AuthenticatedUser;
  selectedChat: ChatData | null;
  setSelectedChat: (chat: ChatData | null) => void;
}) {
  const queryClient = useQueryClient();
  const { data: onlineUserIds = [] } = useQuery<string[]>({ queryKey: ["presence"], queryFn: async () => [], initialData: [], enabled: false });
  const [newMessage, setNewMessage] = useState("");
  const [readyAttachmentIds, setReadyAttachmentIds] = useState<string[]>([]);
  const [attachmentsBlocked, setAttachmentsBlocked] = useState(false);
  const [attachmentResetSignal, setAttachmentResetSignal] = useState(0);
  const [downloadError, setDownloadError] = useState("");
  const handleAttachmentChange = useCallback((ids: string[], blocked: boolean) => { setReadyAttachmentIds(ids); setAttachmentsBlocked(blocked); }, []);
  const openAttachment = async (attachmentId: string): Promise<void> => {
    setDownloadError("");
    try { const { url } = await getAttachmentDownload(attachmentId); window.open(url, "_blank", "noopener,noreferrer"); }
    catch { setDownloadError("The attachment could not be opened. Check your connection and try again."); }
  };
  const [socketConnected, setSocketConnected] = useState(false);
  const [activeSocket, setActiveSocket] = useState<Socket | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const floatingReactionsRef = useRef<FloatingReactionsHandle | null>(null);
  const [typingUserIds, setTypingUserIds] = useState<string[]>([]);
  const typingExpiryTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingStartAt = useRef(0);
  const typingChatId = useRef<string | null>(null);
  const lastMarkedRead = useRef("");
  const composerValueRef = useRef("");
  const selectedChatRef = useRef<ChatData | null>(null);

  useEffect(() => {
    composerValueRef.current = newMessage;
  }, [newMessage]);

  useEffect(() => {
    selectedChatRef.current = selectedChat;
  }, [selectedChat]);

  // --- 1. SOCKET SETUP & CONNECTION ---
  useEffect(() => {
    if (!SOCKET_URL) {
      console.error(
        "NEXT_PUBLIC_SOCKET_URL is not configured. Real-time messaging is disabled.",
      );
      return;
    }

    const activeSocket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ["websocket"],
    });
    activeSocket.on("presence:snapshot", ({ onlineUserIds }: { onlineUserIds: string[] }) => queryClient.setQueryData(["presence"], onlineUserIds));
    activeSocket.on("presence:update", ({ userId, online }: { userId: string; online: boolean }) => queryClient.setQueryData<string[]>(["presence"], (old = []) => online ? [...new Set([...old, userId])] : old.filter((id) => id !== userId)));
    activeSocket.on("notification:new", () => { void queryClient.invalidateQueries({ queryKey: ["notifications"] }); });
    if (process.env.NODE_ENV === "development") {
      window.__nexusTestSocket = activeSocket;
    }
    activeSocket.on("connected", () => {
      setActiveSocket(activeSocket);
      setSocketConnected(true);
      if (composerValueRef.current.trim() && selectedChatRef.current) {
        activeSocket.emit("typing:start", selectedChatRef.current._id);
        typingChatId.current = selectedChatRef.current._id;
        lastTypingStartAt.current = Date.now();
      }
    });
    activeSocket.on("disconnect", () => {
      setSocketConnected(false);
      setActiveSocket(null);
      queryClient.setQueryData(["presence"], []);
    });
    activeSocket.on("connect_error", async (error) => {
      setSocketConnected(false);
      if (error.message === "SESSION_REQUIRED" || error.message === "SESSION_INVALID") {
        try {
          await getCurrentUser();
          activeSocket.connect();
        } catch {
          window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
        }
      }
    });

    return () => {
      activeSocket.disconnect();
      if (window.__nexusTestSocket === activeSocket) {
        delete window.__nexusTestSocket;
      }
    };
  }, [queryClient, user]);

  // --- 2. JOIN CHAT ROOM ---
  useEffect(() => {
    if (!selectedChat || !activeSocket || !socketConnected) return;
    activeSocket.timeout(SOCKET_ACK_TIMEOUT_MS).emit(
      "join chat",
      selectedChat._id,
      (timeoutError: Error | null, result?: SocketAck) => {
        if (timeoutError || !result?.ok) {
          console.error("[Socket] Chat room join failed");
        }
      },
    );
    activeSocket.emit("presence:refresh");
    // Autofocus composer when a new chat is opened
    inputRef.current?.focus();
    return () => {
      activeSocket.timeout(SOCKET_ACK_TIMEOUT_MS).emit("leave chat", selectedChat._id, () => undefined);
    };
  }, [activeSocket, selectedChat, socketConnected]);

  // --- 3. LISTEN FOR INCOMING MESSAGES ---
  useEffect(() => {
    if (!activeSocket) return;

    const handleMessageReceived = (newMessageReceived: {
      chatId: string;
    }) => {
      queryClient.invalidateQueries({ queryKey: ["chats"] });
      if (selectedChat && selectedChat._id === newMessageReceived.chatId) {
        queryClient.invalidateQueries({
          queryKey: ["messages", selectedChat._id],
        });
      }
    };

    activeSocket.on("message received", handleMessageReceived);

    return () => {
      activeSocket.off("message received", handleMessageReceived);
    };
  }, [activeSocket, selectedChat, queryClient]);

  useEffect(() => {
    if (!activeSocket) return;
    const changed = ({ chat }: { chat: ChatData }) => {
      activeSocket.emit("presence:refresh");
      queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => [chat, ...old.filter((item) => item._id !== chat._id)]);
      queryClient.setQueryData(["group", chat._id], chat);
      if (selectedChat?._id === chat._id) {
        setTypingUserIds((old) => old.filter((id) => chat.users.some((member) => member._id === id)));
        setSelectedChat(chat);
      }
    };
    const removed = async ({ chatId }: { chatId: string }) => {
      await queryClient.cancelQueries({ queryKey: ["chats"] });
      queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => old.filter((item) => item._id !== chatId));
      queryClient.removeQueries({ queryKey: ["group", chatId] });
      queryClient.removeQueries({ queryKey: ["messages", chatId] });
      if (selectedChat?._id === chatId) setSelectedChat(null);
      setTypingUserIds([]);
    };
    activeSocket.on("group changed", changed); activeSocket.on("group removed", removed);
    return () => { activeSocket.off("group changed", changed); activeSocket.off("group removed", removed); };
  }, [activeSocket, queryClient, selectedChat, setSelectedChat]);

  useEffect(() => {
    if (!activeSocket) return;
    const typing = ({ chatId, userId, typing, expiresAt }: { chatId: string; userId: string; typing: boolean; expiresAt: number | null }) => {
      if (chatId !== selectedChat?._id || userId === user._id) return;
      const prior = typingExpiryTimers.current.get(userId); if (prior) clearTimeout(prior);
      setTypingUserIds((old) => typing ? [...new Set([...old, userId])] : old.filter((id) => id !== userId));
      if (typing && expiresAt) {
        const timer = setTimeout(() => setTypingUserIds((old) => old.filter((id) => id !== userId)), Math.max(0, expiresAt - Date.now()) + 250);
        typingExpiryTimers.current.set(userId, timer);
      } else typingExpiryTimers.current.delete(userId);
    };
    const read = (update: ReadStateUpdate) => {
      queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => old.map((chat) => {
        if (chat._id !== update.chatId || chat.latestMessage?.sender?._id !== user._id) return chat;
        return { ...chat, receipt: update.aggregateReadCount === undefined ? { seen: true } : { aggregateReadCount: update.aggregateReadCount } };
      }));
      if (selectedChat?._id === update.chatId && selectedChat.latestMessage?.sender?._id === user._id) {
        setSelectedChat({ ...selectedChat, receipt: update.aggregateReadCount === undefined ? { seen: true } : { aggregateReadCount: update.aggregateReadCount } });
      }
    };
    activeSocket.on("typing:update", typing); activeSocket.on("read-state:update", read);
    return () => { activeSocket.off("typing:update", typing); activeSocket.off("read-state:update", read); };
  }, [activeSocket, queryClient, selectedChat, setSelectedChat, user._id]);

  // --- 4. FETCH MESSAGES ---
  const {
    data,
    error: messagesError,
    fetchNextPage,
    hasNextPage,
    isError: isMessagesError,
    isFetchNextPageError,
    isFetching,
    isFetchingNextPage,
    isLoading,
    refetch: refetchMessages,
  } = useInfiniteQuery({
    queryKey: ["messages", selectedChat?._id],
    queryFn: ({ pageParam }) =>
      fetchMessages(
        selectedChat!._id,
        pageParam,
        MESSAGE_PAGE_SIZE,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    enabled: !!selectedChat,
  });

  const messages = useMemo(() => {
    const uniqueMessages = new Map<string, MessageData>();

    for (const page of data?.pages ?? []) {
      for (const message of page.messages) {
        uniqueMessages.set(message._id, message);
      }
    }

    return Array.from(uniqueMessages.values());
  }, [data]);
  const newestMessage = useMemo(() => [...messages].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0], [messages]);
  const lastLoadedPage = data?.pages[data.pages.length - 1];

  // Grouped view of messages (hook must run every render — call before any early return)
  const grouped = useMemoGrouped(messages);

  useEffect(() => {
    const newest = data?.pages[0]?.messages[0];
    if (!selectedChat || !newest || typeof document === "undefined") return;
    const markVisible = () => {
      if (document.visibilityState !== "visible") return;
      const key = `${selectedChat._id}:${newest._id}`; if (lastMarkedRead.current === key) return;
      lastMarkedRead.current = key;
      void markChatRead(selectedChat._id, newest._id).then(() => {
        queryClient.setQueryData<ChatData[]>(["chats"], (old = []) => old.map((chat) => chat._id === selectedChat._id ? { ...chat, unreadCount: 0 } : chat));
      }).catch(() => { lastMarkedRead.current = ""; });
    };
    markVisible(); document.addEventListener("visibilitychange", markVisible); window.addEventListener("focus", markVisible);
    return () => { document.removeEventListener("visibilitychange", markVisible); window.removeEventListener("focus", markVisible); };
  }, [data, queryClient, selectedChat]);

  // --- 5. SEND MESSAGE & BROADCAST TO SOCKET ---
  const sendMessageMutation = useMutation({
    mutationFn: ({
      content,
      chatId,
      clientMessageId,
      attachments,
    }: {
      content: string;
      chatId: string;
      clientMessageId: string;
      attachments: string[];
    }) => sendMessage(content, chatId, clientMessageId, attachments),
    onSuccess: (data, variables) => {
      const latestMessage = {
        _id: data._id,
        content: data.content,
        sender: { _id: data.sender._id, name: data.sender.name },
        createdAt: data.createdAt,
      };
      if (selectedChat?._id === variables.chatId) {
        setNewMessage("");
        setAttachmentResetSignal((value) => value + 1);
        setSelectedChat({
          ...selectedChat,
          latestMessage,
          receipt: selectedChat.isGroupChat
            ? { aggregateReadCount: 0 }
            : { seen: false },
        });
      }
      queryClient.setQueryData<ChatData[]>(["chats"], (old = []) =>
        old.map((chat) =>
          chat._id === variables.chatId
            ? {
                ...chat,
                latestMessage,
                receipt: chat.isGroupChat
                  ? { aggregateReadCount: 0 }
                  : { seen: false },
              }
            : chat,
        ),
      );
      activeSocket?.timeout(SOCKET_ACK_TIMEOUT_MS).emit(
        "new message",
        { messageId: data._id, chatId: data.chat._id },
        (timeoutError: Error | null, result?: SocketAck) => {
          if (timeoutError || !result?.ok) console.error("[Socket] Message notification was not acknowledged");
        },
      );
      queryClient.invalidateQueries({
        queryKey: ["messages", variables.chatId],
      });
      queryClient.invalidateQueries({ queryKey: ["chats"] });
    },
  });

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newMessage.trim();
    if ((!content && readyAttachmentIds.length === 0) || !selectedChat || attachmentsBlocked) return;
    if (activeSocket && typingChatId.current) activeSocket.emit("typing:stop", typingChatId.current);
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingChatId.current = null;
    sendMessageMutation.mutate({
      content,
      chatId: selectedChat._id,
      clientMessageId: crypto.randomUUID(),
      attachments: readyAttachmentIds,
    });
  };

  const handleComposerChange = (value: string) => {
    setNewMessage(value);
    if (!activeSocket || !socketConnected || !selectedChat) return;
    if (!value.trim()) {
      if (typingChatId.current) activeSocket.emit("typing:stop", typingChatId.current);
      typingChatId.current = null; if (typingStopTimer.current) clearTimeout(typingStopTimer.current); return;
    }
    if (Date.now() - lastTypingStartAt.current > 3_000 || typingChatId.current !== selectedChat._id) {
      activeSocket.emit("typing:start", selectedChat._id); lastTypingStartAt.current = Date.now(); typingChatId.current = selectedChat._id;
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(() => { activeSocket.emit("typing:stop", selectedChat._id); typingChatId.current = null; }, 1_500);
  };

  useEffect(() => {
    const timers = typingExpiryTimers.current;
    const resetTimer = setTimeout(() => setTypingUserIds([]), 0);
    return () => {
      clearTimeout(resetTimer);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
      if (activeSocket && typingChatId.current) activeSocket.emit("typing:stop", typingChatId.current);
      typingChatId.current = null;
    };
  }, [activeSocket, selectedChat?._id]);

  const retrySend = () => {
    const failedMessage = sendMessageMutation.variables;
    if (failedMessage) {
      sendMessageMutation.mutate(failedMessage);
    }
  };

  const isSendingCurrentChat =
    sendMessageMutation.isPending &&
    sendMessageMutation.variables?.chatId === selectedChat?._id;
  const hasSendErrorForCurrentChat =
    sendMessageMutation.isError &&
    sendMessageMutation.variables?.chatId === selectedChat?._id;

  const handleEmojiBlast = (emoji: EmojiBlastEmoji) => {
    if (!selectedChat || !socketConnected || !activeSocket) return;

    floatingReactionsRef.current?.trigger(emoji);
    activeSocket.timeout(SOCKET_ACK_TIMEOUT_MS).emit(
      "emoji_blast",
      { chatId: selectedChat._id, emoji },
      (timeoutError: Error | null, result?: SocketAck) => {
        if (timeoutError || !result?.ok) {
          console.error("[Socket] Emoji blast was not acknowledged");
        }
      },
    );
  };

  // ── Empty state ─────────────────────────────────
  if (!selectedChat) {
    return (
      <div className="relative hidden h-full flex-1 flex-col items-center justify-center overflow-hidden bg-background md:flex">
        <div className="relative z-10 flex max-w-sm flex-col items-center gap-6 px-6 text-center">
          <div className="relative">
            <div className="flex h-20 w-20 items-center justify-center rounded-3xl border bg-card text-primary shadow-sm">
              <MessageCircle
                className="h-9 w-9"
                strokeWidth={2.2}
              />
            </div>
            <span className="absolute -top-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground ring-4 ring-background">
              <Sparkles className="h-3 w-3" strokeWidth={2.5} />
            </span>
          </div>

          <div className="space-y-2">
            <h3 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-[#F7F9FC]">
              Choose a conversation
            </h3>
            <p className="text-sm leading-relaxed text-zinc-500 dark:text-[#AAB4C2]">
              Pick up where you left off or start a new chat. Your conversation
              will update here in real time.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {["Realtime", "Responsive", "Fast"].map((t) => (
              <span
                key={t}
                className="rounded-full border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground"
              >
                {t}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const chatPartner = selectedChat.isGroupChat
    ? undefined
    : selectedChat.users.find((chatUser) => chatUser._id !== user._id);
  const chatName = selectedChat.isGroupChat
    ? selectedChat.chatName
    : (chatPartner?.name ?? "Unknown chat");
  const typingNames = typingUserIds.map((id) => selectedChat.users.find((participant) => participant._id === id)?.name).filter(Boolean) as string[];
  const typingText = typingNames.length === 0 ? "" : typingNames.length === 1 ? `${typingNames[0]} is typing…` : typingNames.length === 2 ? `${typingNames[0]} and ${typingNames[1]} are typing…` : `${typingNames[0]} and ${typingNames.length - 1} others are typing…`;

  return (
    <div className="relative flex h-full flex-1 flex-col bg-background">

      {/* ── HEADER ─────────────────────────────────────── */}
      <header className="relative z-10 flex min-h-18 items-center gap-3 border-b bg-card/95 px-3 py-3 backdrop-blur md:px-6">
        <Button
          variant="ghost"
          size="icon"
          className="h-11 w-11 shrink-0 rounded-xl text-muted-foreground hover:bg-accent md:hidden"
          onClick={() => setSelectedChat(null)}
          aria-label="Back to conversations"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>

        <div className="relative">
          <Avatar className="h-11 w-11 ring-2 ring-white shadow-sm dark:ring-[#141A22]">
            <ProfileAvatarImage name={chatName} pic={chatPartner?.pic} />
            <AvatarFallback className="bg-accent text-sm font-semibold text-accent-foreground">
              {chatName.charAt(0)}
            </AvatarFallback>
          </Avatar>
        </div>

        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="truncate text-base font-semibold tracking-tight">
            {chatName}
          </h2>
          <div className="mt-0.5">
            <p className="text-xs text-muted-foreground">
              {socketConnected && chatPartner && onlineUserIds.includes(chatPartner._id)
                ? "Online"
                : socketConnected
                ? "Realtime connected"
                : "Connecting to realtime…"}
            </p>
          </div>
        </div>
        {selectedChat.isGroupChat && <GroupSettingsDialog chat={selectedChat} user={user} onChanged={setSelectedChat} onLeft={() => setSelectedChat(null)} />}
      </header>

      <FloatingReactions
        key={selectedChat._id}
        ref={floatingReactionsRef}
        socket={activeSocket}
        chatId={selectedChat._id}
      />

      {/* ── MESSAGES ───────────────────────────────────── */}
      <div className="relative z-0 flex flex-1 flex-col-reverse overflow-y-auto px-3 py-5 sm:px-5 md:px-8">
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="flex flex-col items-center gap-2 text-zinc-500 dark:text-[#AAB4C2]">
              <Loader2 className="h-6 w-6 animate-spin text-[#2EE6D6]" />
              <span className="text-xs font-medium">Loading messages…</span>
            </div>
          </div>
        ) : isMessagesError && messages.length === 0 ? (
          <div className="mx-auto flex w-full max-w-md flex-1 items-center">
            <AsyncError
              title="Messages could not be loaded"
              error={messagesError}
              fallbackMessage="Check your connection and try loading this conversation again."
              onRetry={() => void refetchMessages()}
              isRetrying={isFetching}
            />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#2EE6D6]/20 to-[#0EA5A2]/10 ring-1 ring-[#2EE6D6]/20">
              <Sparkles className="h-6 w-6 text-[#2EE6D6]" />
            </div>
            <p className="text-sm font-semibold text-zinc-800 dark:text-[#F7F9FC]">
              Say hi to {chatName.split(" ")[0]}
            </p>
            <p className="max-w-xs text-xs text-zinc-500 dark:text-[#AAB4C2]">
              This is the start of your conversation. Send a message to break
              the ice.
            </p>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col-reverse gap-1">
            {grouped.map((item, idx) => {
              if (item.kind === "divider") {
                return (
                  <div
                    key={`d-${idx}`}
                    className="my-4 flex items-center gap-3"
                  >
                    <span className="h-px flex-1 bg-border" />
                    <span className="rounded-full bg-muted px-3 py-1 text-[11px] font-semibold text-muted-foreground">
                      {item.label}
                    </span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                );
              }

              const msg = item.msg;
              const isMe = msg.sender._id === user._id;
              const showAvatar = item.isLastInGroup && !isMe;
              const showTail = item.isLastInGroup;
              const showName =
                item.isFirstInGroup && !isMe && selectedChat.isGroupChat;

              return (
                <div
                  key={msg._id}
                  className={`group/msg flex items-end gap-2 ${
                    isMe ? "justify-end" : "justify-start"
                  } ${item.isFirstInGroup ? "mt-2" : "mt-0.5"}`}
                >
                  {/* Left avatar column (only for other person's last-in-group) */}
                  {!isMe && (
                    <div className="w-8 shrink-0">
                      {showAvatar ? (
                        <Avatar className="h-8 w-8">
                          <ProfileAvatarImage
                            name={msg.sender.name}
                            pic={msg.sender.pic}
                          />
                          <AvatarFallback className="bg-gradient-to-br from-zinc-200 to-zinc-300 text-[10px] font-semibold text-zinc-700 dark:from-[#1D2632] dark:to-[#141A22] dark:text-[#9BF9F0]">
                            {msg.sender.name.charAt(0)}
                          </AvatarFallback>
                        </Avatar>
                      ) : null}
                    </div>
                  )}

                  <div
                    className={`flex max-w-[78%] flex-col ${
                      isMe ? "items-end" : "items-start"
                    }`}
                  >
                    {showName && (
                      <span className="mb-0.5 pl-1 text-[11px] font-semibold text-zinc-500 dark:text-[#AAB4C2]">
                        {msg.sender.name}
                      </span>
                    )}

                    <div className="group/reaction relative">
                      <div
                        className={`relative px-3.5 py-2.5 text-sm leading-relaxed shadow-sm ${
                          isMe
                            ? "bg-primary text-primary-foreground"
                            : "border bg-card text-card-foreground"
                        } ${bubbleRadius(isMe, item.isFirstInGroup, item.isLastInGroup)}`}
                      >
                        <span className="whitespace-pre-wrap break-words">
                          {msg.content}
                        </span>
                        {(msg.attachments?.length ?? 0) > 0 && <div className={`mt-2 grid gap-1 ${msg.content ? "border-t border-current/15 pt-2" : ""}`}>
                          {msg.attachments!.map((attachment) => <button key={attachment._id} type="button" onClick={() => void openAttachment(attachment._id)} className="flex max-w-xs items-center gap-2 rounded-lg bg-black/5 px-2 py-1.5 text-left text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-white/10" aria-label={`Open attachment ${attachment.fileName}`}>
                            {attachment.contentType === "application/pdf" ? <FileText className="h-4 w-4 shrink-0" aria-hidden /> : <ImageIcon className="h-4 w-4 shrink-0" aria-hidden />}
                            <span className="truncate">{attachment.fileName}</span><span className="shrink-0 opacity-60">{Math.ceil(attachment.size / 1024)} KB</span>
                          </button>)}
                        </div>}

                        {showTail && (
                          <span
                            aria-hidden
                            className={`absolute bottom-0 h-3 w-3 ${
                              isMe
                                ? "-right-1 bg-primary"
                                : "-left-1 border-b border-l bg-card"
                            }`}
                            style={{
                              clipPath: isMe
                                ? "polygon(0 0, 100% 100%, 0 100%)"
                                : "polygon(100% 0, 100% 100%, 0 100%)",
                            }}
                          />
                        )}
                      </div>

                      <div
                        className={`absolute -top-3 z-20 flex items-center gap-0.5 rounded-full border border-zinc-200/80 bg-white/95 p-0.5 opacity-70 shadow-md backdrop-blur-md transition-all dark:border-[#2B3643] dark:bg-[#141A22]/95 sm:pointer-events-none sm:translate-y-1 sm:opacity-0 sm:group-focus-within/reaction:pointer-events-auto sm:group-focus-within/reaction:translate-y-0 sm:group-focus-within/reaction:opacity-100 sm:group-hover/reaction:pointer-events-auto sm:group-hover/reaction:translate-y-0 sm:group-hover/reaction:opacity-100 ${
                          isMe
                            ? "right-2"
                            : "left-2"
                        }`}
                      >
                        {QUICK_EMOJI_BLASTS.map(({ emoji, label }) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => handleEmojiBlast(emoji)}
                            disabled={!socketConnected}
                            aria-label={`Send ${label} emoji blast`}
                            title={
                              socketConnected
                                ? `Send ${label} blast`
                                : "Realtime connection required"
                            }
                            className="flex h-6 w-6 items-center justify-center rounded-full text-sm transition-transform hover:scale-125 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#0EA5A2] disabled:cursor-not-allowed disabled:grayscale dark:hover:bg-[#1D2632]"
                          >
                            <span aria-hidden>{emoji}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Meta row */}
                    {item.isLastInGroup && (
                      <div
                        className={`mt-1 flex items-center gap-1 px-1 text-[11px] font-medium tabular-nums text-muted-foreground ${
                          isMe ? "flex-row-reverse" : ""
                        }`}
                      >
                        <span>{formatTime(msg.createdAt)}</span>
                        {isMe && msg._id === newestMessage?._id && selectedChat.receipt?.seen && <span aria-live="polite">Seen</span>}
                        {isMe && msg._id === newestMessage?._id && selectedChat.isGroupChat && (selectedChat.receipt?.aggregateReadCount ?? 0) > 0 && <span aria-live="polite">Read by {selectedChat.receipt!.aggregateReadCount}</span>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Optimistic sending bubble */}
            {isSendingCurrentChat && (
              <div className="order-first mt-2 flex justify-end">
                <div className="flex max-w-[78%] items-center gap-2 rounded-2xl rounded-br-md bg-primary/70 px-3.5 py-2.5 text-sm text-primary-foreground shadow-sm">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span className="opacity-90">Sending…</span>
                </div>
              </div>
            )}

            <div className="mb-5 flex flex-col items-center gap-2">
              {isFetchNextPageError ? (
                <div className="w-full max-w-md">
                  <AsyncError
                    title="Older messages could not be loaded"
                    error={messagesError}
                    fallbackMessage="Your loaded messages are safe. Try requesting the older page again."
                    onRetry={() => void fetchNextPage()}
                    isRetrying={isFetchingNextPage}
                    compact
                  />
                </div>
              ) : hasNextPage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void fetchNextPage()}
                  disabled={isFetchingNextPage}
                  aria-label="Load older messages"
                  className="rounded-full border-zinc-200 bg-white/80 text-xs text-zinc-700 shadow-sm hover:border-[#2EE6D6]/60 hover:bg-[#2EE6D6]/10 dark:border-[#2B3643] dark:bg-[#141A22]/80 dark:text-[#AAB4C2] dark:hover:border-[#2EE6D6]/50 dark:hover:bg-[#2EE6D6]/10"
                >
                  {isFetchingNextPage && (
                    <Loader2
                      aria-hidden
                      className="h-3.5 w-3.5 animate-spin"
                    />
                  )}
                  {isFetchingNextPage
                    ? "Loading older messages..."
                    : "Load older messages"}
                </Button>
              ) : (
                <p className="text-[11px] font-medium text-zinc-400 dark:text-[#667085]">
                  Beginning of conversation
                </p>
              )}

              {lastLoadedPage && (
                <p
                  aria-live="polite"
                  className="text-[10px] text-zinc-400 dark:text-[#667085]"
                >
                  {messages.length} messages loaded
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── COMPOSER ───────────────────────────────────── */}
      <div className="relative z-10 border-t bg-card/95 px-3 py-3 backdrop-blur sm:px-4 md:px-6 md:py-4">
        <p aria-live="polite" className="mx-auto mb-1 h-4 max-w-3xl text-xs font-medium text-primary">{typingText}</p>
        {downloadError && <p role="alert" className="mx-auto mb-2 max-w-3xl text-xs text-red-600">{downloadError}</p>}
        {hasSendErrorForCurrentChat && (
          <div id="send-message-error" className="mx-auto mb-3 max-w-3xl">
            <AsyncError
              title="Message was not sent"
              error={sendMessageMutation.error}
              fallbackMessage="Your message is still in the composer. Retry when you are ready."
              onRetry={retrySend}
              isRetrying={isSendingCurrentChat}
              compact
            />
          </div>
        )}

        <AttachmentComposer chatId={selectedChat._id} resetSignal={attachmentResetSignal} onChange={handleAttachmentChange} />

        <form
          onSubmit={handleSend}
          className="mx-auto flex max-w-3xl items-center gap-2"
        >
          <div className="relative flex flex-1 items-center rounded-2xl border bg-background px-3 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
            <Input
              ref={inputRef}
              placeholder="Type a message…"
              value={newMessage}
              onChange={(e) => {
                handleComposerChange(e.target.value);
                if (hasSendErrorForCurrentChat) {
                  sendMessageMutation.reset();
                }
              }}
              maxLength={4_000}
              aria-invalid={hasSendErrorForCurrentChat}
              aria-describedby={
                hasSendErrorForCurrentChat
                  ? "send-message-error"
                  : undefined
              }
              className="h-12 flex-1 border-0 bg-transparent px-1 text-sm shadow-none focus-visible:ring-0"
              disabled={isSendingCurrentChat}
            />
          </div>

          <Button
            type="submit"
            size="icon"
            className="h-12 w-12 shrink-0 rounded-2xl bg-primary text-primary-foreground shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
            disabled={isSendingCurrentChat || attachmentsBlocked || (!newMessage.trim() && readyAttachmentIds.length === 0)}
            aria-label="Send message"
          >
            {isSendingCurrentChat ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Send className="h-[18px] w-[18px]" strokeWidth={2.5} />
            )}
          </Button>
        </form>
        <p className="mx-auto mt-2 max-w-3xl px-1 text-[10px] font-medium tracking-wide text-zinc-400 dark:text-[#667085]">
          Press{" "}
          <kbd className="rounded border border-zinc-200 bg-white px-1 py-[1px] font-mono text-[10px] dark:border-[#2B3643] dark:bg-[#141A22]">
            Enter
          </kbd>{" "}
          to send
        </p>
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*                    HELPERS (UI-only)                           */
/* ────────────────────────────────────────────────────────────── */

type GroupItem =
  | { kind: "divider"; label: string }
  | {
      kind: "msg";
      msg: MessageData;
      isFirstInGroup: boolean;
      isLastInGroup: boolean;
    };

/**
 * The chat area uses `flex-col-reverse`, so newest messages appear at the
 * bottom while the underlying array is iterated top-to-bottom in JSX.
 *
 * API pages arrive newest-first, with page 1 containing the newest window.
 * We flatten all loaded pages, sort chronologically, then reverse for the
 * flex-col-reverse container.
 */
function useMemoGrouped(messages: MessageData[]): GroupItem[] {
  return useMemo(() => {
    if (!messages?.length) return [];

    const chrono = [...messages].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    const chronoItems: GroupItem[] = [];
    let lastDateKey = "";

    for (let i = 0; i < chrono.length; i++) {
      const msg = chrono[i];
      const dateKey = new Date(msg.createdAt).toDateString();

      if (dateKey !== lastDateKey) {
        chronoItems.push({
          kind: "divider",
          label: formatDateLabel(msg.createdAt),
        });
        lastDateKey = dateKey;
      }

      const prev = chrono[i - 1];
      const next = chrono[i + 1];
      const sameAsPrev =
        prev &&
        prev.sender._id === msg.sender._id &&
        new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime() <
          5 * 60_000 &&
        new Date(prev.createdAt).toDateString() === dateKey;
      const sameAsNext =
        next &&
        next.sender._id === msg.sender._id &&
        new Date(next.createdAt).getTime() - new Date(msg.createdAt).getTime() <
          5 * 60_000 &&
        new Date(next.createdAt).toDateString() === dateKey;

      chronoItems.push({
        kind: "msg",
        msg,
        isFirstInGroup: !sameAsPrev,
        isLastInGroup: !sameAsNext,
      });
    }

    return chronoItems.reverse();
  }, [messages]);
}

function bubbleRadius(
  isMe: boolean,
  isFirst: boolean,
  isLast: boolean,
): string {
  const base = "rounded-2xl";
  if (isMe) {
    if (isFirst && isLast) return `${base} rounded-br-md`;
    if (isFirst) return `${base} rounded-br-md`;
    if (isLast) return `${base} rounded-tr-md rounded-br-md`;
    return `${base} rounded-tr-md rounded-br-md`;
  }
  if (isFirst && isLast) return `${base} rounded-bl-md`;
  if (isFirst) return `${base} rounded-bl-md`;
  if (isLast) return `${base} rounded-tl-md rounded-bl-md`;
  return `${base} rounded-tl-md rounded-bl-md`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatDateLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfDay = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}
