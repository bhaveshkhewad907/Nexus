"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import {
  fetchMessages,
  MESSAGE_PAGE_SIZE,
  sendMessage,
} from "@/lib/api";
import type {
  AuthenticatedUser,
  ChatData,
  MessageData,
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
import {
  Send,
  Loader2,
  ArrowLeft,
  Sparkles,
  MessageCircle,
} from "lucide-react";

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL;
let socket: Socket | null = null;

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
  const [newMessage, setNewMessage] = useState("");
  const [socketConnected, setSocketConnected] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const floatingReactionsRef = useRef<FloatingReactionsHandle | null>(null);

  // --- 1. SOCKET SETUP & CONNECTION ---
  useEffect(() => {
    if (!SOCKET_URL) {
      console.error(
        "NEXT_PUBLIC_SOCKET_URL is not configured. Real-time messaging is disabled.",
      );
      return;
    }

    const activeSocket = io(SOCKET_URL, {
      auth: {
        token: user.token,
      },
    });
    socket = activeSocket;
    activeSocket.on("connected", () => setSocketConnected(true));
    activeSocket.on("disconnect", () => setSocketConnected(false));
    activeSocket.on("connect_error", (error) => {
      setSocketConnected(false);
      console.error("[Socket] Connection failed:", error.message);
    });

    return () => {
      activeSocket.disconnect();
      if (socket === activeSocket) socket = null;
    };
  }, [user]);

  // --- 2. JOIN CHAT ROOM ---
  useEffect(() => {
    if (!selectedChat || !socket) return;
    socket.emit("join chat", selectedChat._id);
    // Autofocus composer when a new chat is opened
    inputRef.current?.focus();
  }, [selectedChat]);

  // --- 3. LISTEN FOR INCOMING MESSAGES ---
  useEffect(() => {
    if (!socket) return;

    const activeSocket = socket;
    const handleMessageReceived = (newMessageReceived: {
      chat: { _id: string };
    }) => {
      queryClient.invalidateQueries({ queryKey: ["chats", user.token] });
      if (selectedChat && selectedChat._id === newMessageReceived.chat._id) {
        queryClient.invalidateQueries({
          queryKey: ["messages", selectedChat._id],
        });
      }
    };

    activeSocket.on("message received", handleMessageReceived);

    return () => {
      activeSocket.off("message received", handleMessageReceived);
    };
  }, [selectedChat, queryClient, user.token]);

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
        user.token,
        pageParam,
        MESSAGE_PAGE_SIZE,
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? lastPage.currentPage + 1 : undefined,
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
  const lastLoadedPage = data?.pages[data.pages.length - 1];

  // Grouped view of messages (hook must run every render — call before any early return)
  const grouped = useMemoGrouped(messages);

  // --- 5. SEND MESSAGE & BROADCAST TO SOCKET ---
  const sendMessageMutation = useMutation({
    mutationFn: ({
      content,
      chatId,
    }: {
      content: string;
      chatId: string;
    }) => sendMessage(content, chatId, user.token),
    onSuccess: (data, variables) => {
      if (selectedChat?._id === variables.chatId) {
        setNewMessage("");
      }
      socket?.emit("new message", data);
      queryClient.invalidateQueries({
        queryKey: ["messages", variables.chatId],
      });
      queryClient.invalidateQueries({ queryKey: ["chats", user.token] });
    },
  });

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newMessage.trim();
    if (!content || !selectedChat) return;
    sendMessageMutation.mutate({ content, chatId: selectedChat._id });
  };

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
    if (!selectedChat || !socketConnected || !socket) return;

    floatingReactionsRef.current?.trigger(emoji);
    socket.emit(
      "emoji_blast",
      { chatId: selectedChat._id, emoji },
      (result: { ok: boolean; error?: string }) => {
        if (!result.ok) {
          console.error(
            "[Socket] Emoji blast was rejected:",
            result.error ?? "Unknown error",
          );
        }
      },
    );
  };

  // ── Empty state ─────────────────────────────────
  if (!selectedChat) {
    return (
      <div className="relative hidden h-full flex-1 flex-col items-center justify-center overflow-hidden bg-zinc-50 md:flex dark:bg-[#0B0F14]">
        {/* Ambient teal blooms */}
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 left-1/4 h-96 w-96 rounded-full bg-[#2EE6D6]/10 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-24 right-1/4 h-80 w-80 rounded-full bg-[#0EA5A2]/10 blur-3xl"
        />

        <div className="relative z-10 flex max-w-sm flex-col items-center gap-6 px-6 text-center">
          <div className="relative">
            <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#2EE6D6] to-[#0EA5A2] shadow-2xl shadow-[#2EE6D6]/30 ring-1 ring-white/40 dark:ring-white/10">
              <MessageCircle
                className="h-9 w-9 text-[#062421]"
                strokeWidth={2.2}
              />
            </div>
            <span className="absolute -top-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-white text-[#2EE6D6] shadow-md ring-1 ring-[#2EE6D6]/30 dark:bg-[#141A22]">
              <Sparkles className="h-3 w-3" strokeWidth={2.5} />
            </span>
          </div>

          <div className="space-y-2">
            <h3 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-[#F7F9FC]">
              Your conversations, refined.
            </h3>
            <p className="text-sm leading-relaxed text-zinc-500 dark:text-[#AAB4C2]">
              Select a conversation from the sidebar to begin — or start a new
              one. Messages update in real time when connected.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {["Realtime", "Responsive", "Fast"].map((t) => (
              <span
                key={t}
                className="rounded-full border border-zinc-200/70 bg-white/60 px-3 py-1 text-[11px] font-medium text-zinc-600 backdrop-blur-md dark:border-[#2B3643]/60 dark:bg-[#141A22]/60 dark:text-[#AAB4C2]"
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

  return (
    <div className="relative flex h-full flex-1 flex-col bg-zinc-50 dark:bg-[#0B0F14]">
      {/* Ambient background bloom */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-0 right-1/3 h-72 w-72 rounded-full bg-[#2EE6D6]/5 blur-3xl"
      />

      {/* ── HEADER ─────────────────────────────────────── */}
      <header className="relative z-10 flex items-center gap-3 border-b border-zinc-200/70 bg-white/70 px-4 py-3 backdrop-blur-xl md:px-6 dark:border-[#2B3643]/60 dark:bg-[#0B0F14]/70">
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 shrink-0 rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 md:hidden dark:text-[#AAB4C2] dark:hover:bg-[#1D2632] dark:hover:text-[#F7F9FC]"
          onClick={() => setSelectedChat(null)}
          aria-label="Back to conversations"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>

        <div className="relative">
          <Avatar className="h-11 w-11 ring-2 ring-white shadow-sm dark:ring-[#141A22]">
            <ProfileAvatarImage name={chatName} pic={chatPartner?.pic} />
            <AvatarFallback className="bg-gradient-to-br from-[#2EE6D6]/30 to-[#0EA5A2]/30 text-sm font-semibold text-teal-900 dark:text-[#9BF9F0]">
              {chatName.charAt(0)}
            </AvatarFallback>
          </Avatar>
        </div>

        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="truncate text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-[#F7F9FC]">
            {chatName}
          </h2>
          <div className="mt-0.5">
            <p className="text-[11px] font-medium text-zinc-500 dark:text-[#AAB4C2]">
              {socketConnected
                ? "Realtime connected"
                : "Connecting to realtime…"}
            </p>
          </div>
        </div>
      </header>

      <FloatingReactions
        key={selectedChat._id}
        ref={floatingReactionsRef}
        socket={socket}
        chatId={selectedChat._id}
      />

      {/* ── MESSAGES ───────────────────────────────────── */}
      <div className="relative z-0 flex flex-1 flex-col-reverse overflow-y-auto px-4 py-6 md:px-8">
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
                    <span className="h-px flex-1 bg-gradient-to-r from-transparent to-zinc-200 dark:to-[#2B3643]/60" />
                    <span className="rounded-full border border-zinc-200/70 bg-white/70 px-3 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 backdrop-blur-md dark:border-[#2B3643]/60 dark:bg-[#141A22]/70 dark:text-[#AAB4C2]">
                      {item.label}
                    </span>
                    <span className="h-px flex-1 bg-gradient-to-l from-transparent to-zinc-200 dark:to-[#2B3643]/60" />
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
                        className={`relative px-3.5 py-2 text-sm leading-relaxed shadow-sm transition-transform duration-200 hover:-translate-y-[1px] ${
                          isMe
                            ? "bg-gradient-to-br from-[#2EE6D6] to-[#0EA5A2] text-[#052A28]"
                            : "border border-zinc-200/70 bg-white text-zinc-900 dark:border-[#2B3643]/60 dark:bg-[#141A22] dark:text-[#F7F9FC]"
                        } ${bubbleRadius(isMe, item.isFirstInGroup, item.isLastInGroup)}`}
                      >
                        <span className="whitespace-pre-wrap break-words">
                          {msg.content}
                        </span>

                        {showTail && (
                          <span
                            aria-hidden
                            className={`absolute bottom-0 h-3 w-3 ${
                              isMe
                                ? "-right-1 bg-[#0EA5A2]"
                                : "-left-1 border-b border-l border-zinc-200/70 bg-white dark:border-[#2B3643]/60 dark:bg-[#141A22]"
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
                        className={`mt-1 flex items-center gap-1 px-1 text-[10px] font-medium tabular-nums text-zinc-400 opacity-0 transition-opacity group-hover/msg:opacity-100 dark:text-[#667085] ${
                          isMe ? "flex-row-reverse" : ""
                        }`}
                      >
                        <span>{formatTime(msg.createdAt)}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Optimistic sending bubble */}
            {isSendingCurrentChat && (
              <div className="order-first mt-2 flex justify-end">
                <div className="flex max-w-[78%] items-center gap-2 rounded-2xl rounded-br-md bg-gradient-to-br from-[#2EE6D6]/70 to-[#0EA5A2]/70 px-3.5 py-2 text-sm text-[#052A28] shadow-sm">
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
                  {messages.length} messages loaded · page{" "}
                  {lastLoadedPage.currentPage} of {lastLoadedPage.totalPages}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── COMPOSER ───────────────────────────────────── */}
      <div className="relative z-10 border-t border-zinc-200/70 bg-white/70 px-4 py-3 backdrop-blur-xl md:px-6 md:py-4 dark:border-[#2B3643]/60 dark:bg-[#0B0F14]/70">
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

        <form
          onSubmit={handleSend}
          className="mx-auto flex max-w-3xl items-center gap-2"
        >
          <div className="relative flex flex-1 items-center rounded-2xl border border-zinc-200/80 bg-zinc-100/70 px-3 shadow-sm transition-all focus-within:border-[#2EE6D6]/60 focus-within:bg-white focus-within:shadow-md focus-within:shadow-[#2EE6D6]/10 focus-within:ring-2 focus-within:ring-[#2EE6D6]/20 dark:border-[#2B3643]/60 dark:bg-[#141A22] dark:focus-within:bg-[#1D2632]">
            <Input
              ref={inputRef}
              placeholder="Type a message…"
              value={newMessage}
              onChange={(e) => {
                setNewMessage(e.target.value);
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
              className="h-11 flex-1 border-0 bg-transparent px-1 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-none focus-visible:ring-0 dark:text-[#F7F9FC] dark:placeholder:text-[#667085]"
              disabled={isSendingCurrentChat}
            />
          </div>

          <Button
            type="submit"
            size="icon"
            className="h-11 w-11 shrink-0 rounded-2xl bg-gradient-to-br from-[#2EE6D6] to-[#0EA5A2] text-[#062421] shadow-lg shadow-[#2EE6D6]/25 transition-all hover:scale-[1.03] hover:shadow-[#2EE6D6]/40 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none disabled:hover:scale-100"
            disabled={isSendingCurrentChat || !newMessage.trim()}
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
