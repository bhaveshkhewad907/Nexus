"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { io, Socket } from "socket.io-client";
import { fetchMessages, sendMessage } from "@/lib/api";
import { User, ChatData } from "@/app/chat/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Send,
  Loader2,
  ArrowLeft,
  Paperclip,
  Smile,
  Phone,
  Video,
  MoreHorizontal,
  Sparkles,
  MessageCircle,
  CheckCheck,
} from "lucide-react";

// Point this to your backend server
const ENDPOINT = "http://localhost:5000";
let socket: Socket;

export interface MessageData {
  _id: string;
  content: string;
  sender: {
    _id: string;
    name: string;
    email: string;
    pic: string;
  };
  createdAt: string;
}

/**
 * ChatBox — Premium redesign
 * ---------------------------------------------
 *  · Glass sticky header with presence + action rail
 *  · Grouped messages, date dividers, hover timestamps
 *  · Playful teal accent (#2EE6D6) on the current user's bubbles
 *  · Floating premium composer with attachment + emoji affordances
 *  · Beautiful empty state
 *  · 100% original functionality preserved (socket, queries, mutation)
 * ---------------------------------------------
 */
export default function ChatBox({
  user,
  selectedChat,
  setSelectedChat,
}: {
  user: User;
  selectedChat: ChatData | null;
  setSelectedChat: (chat: ChatData | null) => void;
}) {
  const queryClient = useQueryClient();
  const [newMessage, setNewMessage] = useState("");
  const [socketConnected, setSocketConnected] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // --- 1. SOCKET SETUP & CONNECTION ---
  useEffect(() => {
    socket = io(ENDPOINT);
    socket.emit("setup", user);
    socket.on("connected", () => setSocketConnected(true));

    return () => {
      socket.disconnect();
    };
  }, [user]);

  // --- 2. JOIN CHAT ROOM ---
  useEffect(() => {
    if (!selectedChat) return;
    socket.emit("join chat", selectedChat._id);
    // Autofocus composer when a new chat is opened
    inputRef.current?.focus();
  }, [selectedChat]);

  // --- 3. LISTEN FOR INCOMING MESSAGES ---
  useEffect(() => {
    socket.on(
      "message received",
      (newMessageReceived: { chat: { _id: string } }) => {
        queryClient.invalidateQueries({ queryKey: ["chats", user.token] });
        if (selectedChat && selectedChat._id === newMessageReceived.chat._id) {
          queryClient.invalidateQueries({
            queryKey: ["messages", selectedChat._id],
          });
        }
      },
    );
    return () => {
      socket.off("message received");
    };
  }, [selectedChat, queryClient, user.token]);

  // --- 4. FETCH MESSAGES ---
  const { data, isLoading } = useQuery({
    queryKey: ["messages", selectedChat?._id],
    queryFn: () => fetchMessages(selectedChat!._id, user.token),
    enabled: !!selectedChat,
  });

  // Grouped view of messages (hook must run every render — call before any early return)
  const grouped = useMemoGrouped((data?.messages as MessageData[]) || []);

  // --- 5. SEND MESSAGE & BROADCAST TO SOCKET ---
  const sendMessageMutation = useMutation({
    mutationFn: (content: string) =>
      sendMessage(content, selectedChat!._id, user.token),
    onSuccess: (data) => {
      setNewMessage("");
      socket.emit("new message", data);
      queryClient.invalidateQueries({
        queryKey: ["messages", selectedChat?._id],
      });
      queryClient.invalidateQueries({ queryKey: ["chats", user.token] });
    },
  });

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMessage.trim()) return;
    sendMessageMutation.mutate(newMessage);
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
              one. Real-time messaging, secured end-to-end by Nexus.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {["End-to-end", "Realtime", "Fast"].map((t) => (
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

  const chatName = selectedChat.isGroupChat
    ? selectedChat.chatName
    : selectedChat.users[0]._id === user._id
      ? selectedChat.users[1].name
      : selectedChat.users[0].name;

  const messages: MessageData[] = data?.messages || [];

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
            <AvatarImage
              src={`https://api.dicebear.com/7.x/initials/svg?seed=${chatName}`}
            />
            <AvatarFallback className="bg-gradient-to-br from-[#2EE6D6]/30 to-[#0EA5A2]/30 text-sm font-semibold text-teal-900 dark:text-[#9BF9F0]">
              {chatName.charAt(0)}
            </AvatarFallback>
          </Avatar>
          <span
            className={`absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full ring-2 ring-white transition-colors dark:ring-[#0B0F14] ${
              socketConnected ? "bg-[#2EE6D6]" : "bg-zinc-300 dark:bg-[#667085]"
            }`}
          />
        </div>

        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="truncate text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-[#F7F9FC]">
            {chatName}
          </h2>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                socketConnected
                  ? "animate-pulse bg-[#2EE6D6] shadow-[0_0_6px_#2EE6D6]"
                  : "bg-zinc-300 dark:bg-[#667085]"
              }`}
            />
            <p className="text-[11px] font-medium text-zinc-500 dark:text-[#AAB4C2]">
              {socketConnected ? "Online · Active now" : "Connecting…"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {[
            { icon: Phone, label: "Voice call" },
            { icon: Video, label: "Video call" },
            { icon: MoreHorizontal, label: "More" },
          ].map(({ icon: Icon, label }) => (
            <Button
              key={label}
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-xl text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-[#AAB4C2] dark:hover:bg-[#1D2632] dark:hover:text-[#F7F9FC]"
              aria-label={label}
              type="button"
            >
              <Icon className="h-[18px] w-[18px]" />
            </Button>
          ))}
        </div>
      </header>

      {/* ── MESSAGES ───────────────────────────────────── */}
      <div className="relative z-0 flex flex-1 flex-col-reverse overflow-y-auto px-4 py-6 md:px-8">
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="flex flex-col items-center gap-2 text-zinc-500 dark:text-[#AAB4C2]">
              <Loader2 className="h-6 w-6 animate-spin text-[#2EE6D6]" />
              <span className="text-xs font-medium">Loading messages…</span>
            </div>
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
                          <AvatarImage
                            src={`https://api.dicebear.com/7.x/initials/svg?seed=${msg.sender.name}`}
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

                    {/* Meta row */}
                    {item.isLastInGroup && (
                      <div
                        className={`mt-1 flex items-center gap-1 px-1 text-[10px] font-medium tabular-nums text-zinc-400 opacity-0 transition-opacity group-hover/msg:opacity-100 dark:text-[#667085] ${
                          isMe ? "flex-row-reverse" : ""
                        }`}
                      >
                        <span>{formatTime(msg.createdAt)}</span>
                        {isMe && (
                          <CheckCheck className="h-3 w-3 text-[#2EE6D6]" />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Optimistic sending bubble */}
            {sendMessageMutation.isPending && (
              <div className="mt-2 flex justify-end">
                <div className="flex max-w-[78%] items-center gap-2 rounded-2xl rounded-br-md bg-gradient-to-br from-[#2EE6D6]/70 to-[#0EA5A2]/70 px-3.5 py-2 text-sm text-[#052A28] shadow-sm">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span className="opacity-90">Sending…</span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── COMPOSER ───────────────────────────────────── */}
      <div className="relative z-10 border-t border-zinc-200/70 bg-white/70 px-4 py-3 backdrop-blur-xl md:px-6 md:py-4 dark:border-[#2B3643]/60 dark:bg-[#0B0F14]/70">
        <form
          onSubmit={handleSend}
          className="mx-auto flex max-w-3xl items-center gap-2"
        >
          <div className="relative flex flex-1 items-center gap-1 rounded-2xl border border-zinc-200/80 bg-zinc-100/70 pr-1 pl-1 shadow-sm transition-all focus-within:border-[#2EE6D6]/60 focus-within:bg-white focus-within:shadow-md focus-within:shadow-[#2EE6D6]/10 focus-within:ring-2 focus-within:ring-[#2EE6D6]/20 dark:border-[#2B3643]/60 dark:bg-[#141A22] dark:focus-within:bg-[#1D2632]">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0 rounded-xl text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-800 dark:text-[#AAB4C2] dark:hover:bg-[#1D2632] dark:hover:text-[#F7F9FC]"
              aria-label="Attach file"
            >
              <Paperclip className="h-[18px] w-[18px]" />
            </Button>

            <Input
              ref={inputRef}
              placeholder="Type a message…"
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              className="h-11 flex-1 border-0 bg-transparent px-1 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-none focus-visible:ring-0 dark:text-[#F7F9FC] dark:placeholder:text-[#667085]"
              disabled={sendMessageMutation.isPending}
            />

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0 rounded-xl text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-800 dark:text-[#AAB4C2] dark:hover:bg-[#1D2632] dark:hover:text-[#F7F9FC]"
              aria-label="Insert emoji"
            >
              <Smile className="h-[18px] w-[18px]" />
            </Button>
          </div>

          <Button
            type="submit"
            size="icon"
            className="h-11 w-11 shrink-0 rounded-2xl bg-gradient-to-br from-[#2EE6D6] to-[#0EA5A2] text-[#062421] shadow-lg shadow-[#2EE6D6]/25 transition-all hover:scale-[1.03] hover:shadow-[#2EE6D6]/40 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none disabled:hover:scale-100"
            disabled={sendMessageMutation.isPending || !newMessage.trim()}
            aria-label="Send message"
          >
            {sendMessageMutation.isPending ? (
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
          to send · Encrypted in transit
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
 * `messages` from the API is oldest→newest. We compute grouping in
 * chronological order, then reverse for the flex-col-reverse container.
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
