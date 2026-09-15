"use client";

import { useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchChats, searchUsers, accessOrCreateChat, logoutUser } from "@/lib/api";
import type {
  AuthenticatedUser,
  ChatData,
  UserProfile,
} from "@/types/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import AsyncError from "@/components/chat/AsyncError";
import ProfileAvatarImage from "@/components/chat/ProfileAvatarImage";
import { NewGroupDialog } from "@/components/chat/GroupDialogs";
import NotificationCenter from "@/components/chat/NotificationCenter";
import { useAppTheme } from "@/providers/AppThemeProvider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Plus,
  Search,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  Sun,
  Moon,
  LogOut,
} from "lucide-react";
/**
 * Sidebar — Premium redesign
 * ---------------------------------------------
 *  Palette (dark):
 *    bg #0B0F14 · surface #141A22 · elevated #1D2632
 *    primary #2EE6D6 · hover #6EF5E6 · glow #9BF9F0
 *    text #F7F9FC · secondary #AAB4C2 · muted #667085
 *    border #2B3643
 *
 *  Light theme uses complementary neutrals + same teal accent.
 *  Functionality is 100% preserved. All new state is UI-only.
 * ---------------------------------------------
 */
export default function Sidebar({
  user,
  selectedChat,
  setSelectedChat,
}: {
  user: AuthenticatedUser;
  selectedChat: ChatData | null;
  setSelectedChat: (chat: ChatData) => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();

  const { resolvedTheme, setTheme } = useAppTheme();

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [filter, setFilter] = useState(""); // sidebar-local filter (UI only)
  const { data: onlineUserIds = [] } = useQuery<string[]>({
    queryKey: ["presence"], queryFn: async () => [], initialData: [], enabled: false,
  });

  const {
    data: chats,
    error: chatsError,
    isError: isChatsError,
    isFetching: isFetchingChats,
    isLoading,
    refetch: refetchChats,
  } = useQuery({
    queryKey: ["chats"],
    queryFn: fetchChats,
  });

  const searchMutation = useMutation({
    mutationFn: (query: string) => searchUsers(query),
    onSuccess: (data) => setSearchResults(data),
  });

  const createChatMutation = useMutation({
    mutationFn: (targetUserId: string) => accessOrCreateChat(targetUserId),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["chats"] });
      setSelectedChat(data);
      setIsDialogOpen(false);
      setSearch("");
      setSearchResults([]);
    },
  });

  const logoutMutation = useMutation({
    mutationFn: logoutUser,
    onSuccess: () => {
      queryClient.clear();
      router.replace("/");
    },
  });

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const query = search.trim();
    if (!query) return;
    searchMutation.mutate(query);
  };

  const retrySearch = () => {
    const query = searchMutation.variables?.trim() || search.trim();
    if (query) {
      searchMutation.mutate(query);
    }
  };

  const retryCreateChat = () => {
    if (createChatMutation.variables) {
      createChatMutation.mutate(createChatMutation.variables);
    }
  };

  const getChatName = (
    loggedUser: AuthenticatedUser,
    chatUsers: UserProfile[],
  ) => {
    if (!chatUsers || chatUsers.length < 2) return "Unknown Chat";
    return chatUsers[0]._id === loggedUser._id
      ? chatUsers[1].name
      : chatUsers[0].name;
  };

  const filteredChats = useMemo(() => {
    if (!chats) return [];
    if (!filter.trim()) return chats;
    const q = filter.toLowerCase();
    return chats.filter((c) => {
      const name = c.isGroupChat ? c.chatName : getChatName(user, c.users);
      return name?.toLowerCase().includes(q);
    });
  }, [chats, filter, user]);

  return (
    <aside
      className={`${
        selectedChat ? "hidden md:flex" : "flex"
    } relative h-full w-full flex-col border-r bg-sidebar md:w-[340px] lg:w-[380px]`}
    >
      {/* ── HEADER ─────────────────────────────────────── */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-5 pt-5 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <MessageSquareText className="h-5 w-5" strokeWidth={2.2} />
          </div>
          <div className="leading-tight">
            <h2 className="text-base font-semibold tracking-tight">
              Nexus
            </h2>
            <p className="text-xs text-muted-foreground">
              {chats?.length ?? 0} conversations
            </p>
          </div>
        </div>

        <div className="flex items-center">
          <NotificationCenter onOpenChat={(chatId) => {
            const chat = queryClient.getQueryData<ChatData[]>(["chats"])?.find((item) => item._id === chatId);
            if (chat) setSelectedChat(chat);
            else void refetchChats().then(({ data }) => { const refreshed = data?.find((item) => item._id === chatId); if (refreshed) setSelectedChat(refreshed); });
          }} />
          <Button
            variant="ghost"
            size="icon"
            onClick={() =>
              setTheme(resolvedTheme === "dark" ? "light" : "dark")
            }
            className="h-11 w-11 rounded-xl text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            aria-label="Toggle theme"
          >
            {resolvedTheme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>

      {/* ── SEARCH + NEW ───────────────────────────────── */}
      <div className="relative z-10 flex items-center gap-2 px-5 pb-3">
        <div className="group relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within:text-primary" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search conversations"
            className="h-11 rounded-xl bg-background pl-9 text-sm shadow-none"
          />
        </div>

        <NewGroupDialog onCreated={setSelectedChat} />
        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <DialogTrigger asChild>
            <Button
              size="icon"
              className="h-11 w-11 shrink-0 rounded-xl bg-primary text-primary-foreground"
              aria-label="New conversation"
            >
              <Plus className="h-5 w-5" strokeWidth={2.5} />
            </Button>
          </DialogTrigger>

          <DialogContent className="sm:max-w-md dark:border-[#2B3643] dark:bg-[#141A22]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 dark:text-[#F7F9FC]">
                <MessageSquarePlus className="h-5 w-5 text-[#2EE6D6]" />
                Start a new chat
              </DialogTitle>
              <DialogDescription className="dark:text-[#AAB4C2]">
                Find someone by their name or email address.
              </DialogDescription>
            </DialogHeader>

            <form
              onSubmit={handleSearch}
              className="flex items-center space-x-2 pt-1"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-[#667085]" />
                <Input
                  placeholder="Search name or email…"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    if (searchMutation.isError) {
                      searchMutation.reset();
                    }
                  }}
                  aria-invalid={searchMutation.isError}
                  aria-describedby={
                    searchMutation.isError ? "user-search-error" : undefined
                  }
                  className="h-10 rounded-xl pl-9 dark:border-[#2B3643] dark:bg-[#1D2632] dark:text-[#F7F9FC] dark:placeholder:text-[#667085]"
                />
              </div>
              <Button
                type="submit"
                size="icon"
                disabled={searchMutation.isPending}
                aria-label="Search users"
                className="h-10 w-10 rounded-xl bg-gradient-to-br from-[#2EE6D6] to-[#0EA5A2] text-[#062421] hover:from-[#6EF5E6] hover:to-[#2EE6D6]"
              >
                {searchMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" strokeWidth={2.5} />
                )}
              </Button>
            </form>

            {searchMutation.isError && (
              <div id="user-search-error">
                <AsyncError
                  title="User search failed"
                  error={searchMutation.error}
                  fallbackMessage="Check your connection and retry the search."
                  onRetry={retrySearch}
                  isRetrying={searchMutation.isPending}
                  compact
                />
              </div>
            )}

            {createChatMutation.isError && (
              <AsyncError
                title="Conversation could not be opened"
                error={createChatMutation.error}
                fallbackMessage="The user was found, but the conversation could not be created."
                onRetry={retryCreateChat}
                isRetrying={createChatMutation.isPending}
                compact
              />
            )}

            <ScrollArea className="h-[320px] w-full rounded-xl border p-2 dark:border-[#2B3643]">
              {searchMutation.isPending && (
                <div className="flex flex-col items-center justify-center gap-2 py-10 text-sm text-zinc-500 dark:text-[#AAB4C2]">
                  <Loader2 className="h-5 w-5 animate-spin text-[#2EE6D6]" />
                  Searching users…
                </div>
              )}
              {!searchMutation.isPending &&
                !searchMutation.isError &&
                searchResults.length === 0 && (
                <div className="flex flex-col items-center justify-center gap-1 py-10 text-center text-xs text-zinc-500 dark:text-[#667085]">
                  <Search className="mb-1 h-5 w-5 opacity-40" />
                  Type a name or email and press search
                </div>
                )}
              <div className="space-y-1">
                {searchResults.map((searchUser) => (
                  <button
                    key={searchUser._id}
                    type="button"
                    onClick={() => createChatMutation.mutate(searchUser._id)}
                    disabled={createChatMutation.isPending}
                    aria-label={`Start a conversation with ${searchUser.name}`}
                    className="group flex w-full cursor-pointer items-center gap-3 rounded-xl p-2.5 text-left transition-all hover:bg-zinc-100 dark:hover:bg-[#1D2632]"
                  >
                    <Avatar className="h-10 w-10 ring-2 ring-transparent transition-all group-hover:ring-[#2EE6D6]/30">
                      <ProfileAvatarImage
                        name={searchUser.name}
                        pic={searchUser.pic}
                      />
                      <AvatarFallback className="bg-gradient-to-br from-[#2EE6D6]/30 to-[#0EA5A2]/30 text-xs font-semibold text-teal-900 dark:text-[#9BF9F0]">
                        {searchUser.name.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex flex-col overflow-hidden">
                      <span className="truncate text-sm font-semibold text-zinc-900 dark:text-[#F7F9FC]">
                        {searchUser.name}
                      </span>
                      <span className="truncate text-xs text-zinc-500 dark:text-[#AAB4C2]">
                        {searchUser.email}
                      </span>
                    </div>
                    <div className="ml-auto text-[10px] font-medium uppercase tracking-wider text-[#2EE6D6] opacity-0 transition-opacity group-hover:opacity-100">
                      Start ↵
                    </div>
                  </button>
                ))}
              </div>
            </ScrollArea>
          </DialogContent>
        </Dialog>
      </div>

      {/* Section label */}
      <div className="relative z-10 flex items-center justify-between px-5 pt-1 pb-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400 dark:text-[#667085]">
          Recent
        </span>
        <span className="text-[10px] font-medium text-zinc-400 dark:text-[#667085]">
          {filteredChats.length}
        </span>
      </div>

      {/* ── CONVERSATION LIST ─────────────────────────── */}
      <ScrollArea className="relative z-10 flex-1 px-2 pb-4">
        {isChatsError && (
          <div className="px-3 pt-2">
            <AsyncError
              title="Conversations could not be loaded"
              error={chatsError}
              fallbackMessage="Check your connection and retry loading your conversations."
              onRetry={() => void refetchChats()}
              isRetrying={isFetchingChats}
              compact
            />
          </div>
        )}

        {isLoading && (
          <div className="space-y-2 px-3 pt-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="flex items-center gap-3 rounded-xl p-3"
                style={{ opacity: 1 - i * 0.15 }}
              >
                <div className="h-10 w-10 animate-pulse rounded-full bg-zinc-200 dark:bg-[#1D2632]" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-1/2 animate-pulse rounded bg-zinc-200 dark:bg-[#1D2632]" />
                  <div className="h-2.5 w-3/4 animate-pulse rounded bg-zinc-100 dark:bg-[#141A22]" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!isLoading && !isChatsError && filteredChats.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 px-6 pt-14 text-center">
            <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#2EE6D6]/15 to-[#0EA5A2]/10 ring-1 ring-[#2EE6D6]/20">
              <MessageSquarePlus className="h-6 w-6 text-[#2EE6D6]" />
            </div>
            <div>
              <p className="text-sm font-semibold text-zinc-800 dark:text-[#F7F9FC]">
                No conversations yet
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-[#AAB4C2]">
                Tap the <span className="font-medium text-[#2EE6D6]">+</span>{" "}
                button to start your first chat.
              </p>
            </div>
          </div>
        )}

        <div className="space-y-1">
          {filteredChats.map((chat: ChatData) => {
            const displayUser = chat.isGroupChat
              ? undefined
              : chat.users.find((chatUser) => chatUser._id !== user._id);
            const displayName = chat.isGroupChat
              ? chat.chatName
              : getChatName(user, chat.users);
            const isSelected = selectedChat?._id === chat._id;
            const latest = chat.latestMessage;
            const isSelf = latest?.sender?._id === user._id;

            return (
              <button
                key={chat._id}
                type="button"
                onClick={() => setSelectedChat(chat)}
                className={`group relative flex min-h-16 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                  isSelected
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "hover:bg-muted"
                }`}
              >
                {/* Left accent bar for active state */}
                <span
                  className={`absolute top-3 bottom-3 left-0 w-[3px] rounded-full bg-primary transition-opacity ${
                    isSelected ? "opacity-100" : "opacity-0"
                  }`}
                />

                <div className="relative shrink-0">
                  <Avatar className="h-11 w-11 ring-2 ring-transparent transition-all group-hover:ring-[#2EE6D6]/25">
                    <ProfileAvatarImage
                      name={displayName}
                      pic={displayUser?.pic}
                    />
                    <AvatarFallback className="bg-gradient-to-br from-[#2EE6D6]/25 to-[#0EA5A2]/25 text-sm font-semibold text-teal-900 dark:text-[#9BF9F0]">
                      {displayName?.charAt(0)}
                    </AvatarFallback>
                  </Avatar>
                  {displayUser && onlineUserIds.includes(displayUser._id) && <span className="absolute right-0 bottom-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500 dark:border-[#0B0F14]" aria-label={`${displayUser.name} is online`} />}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className={`truncate text-sm font-semibold tracking-tight ${
                        isSelected
                          ? "text-zinc-900 dark:text-[#F7F9FC]"
                          : "text-zinc-800 dark:text-[#F7F9FC]"
                      }`}
                    >
                      {displayName}
                    </span>
                    {latest && (
                      <span className="shrink-0 text-[10px] font-medium tabular-nums text-zinc-400 dark:text-[#667085]">
                        {formatShortTime(latest.createdAt)}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    {latest ? (
                      <>
                        {isSelf && (
                          <span className="text-[11px] font-medium text-[#2EE6D6]">
                            You:
                          </span>
                        )}
                        <span className="truncate text-xs text-zinc-500 dark:text-[#AAB4C2]">
                          {latest.content}
                        </span>
                      </>
                    ) : (
                      <span className="text-xs italic text-zinc-400 dark:text-[#667085]">
                        No messages yet
                      </span>
                    )}
                  </div>
                </div>
                {(chat.unreadCount ?? 0) > 0 && <span aria-label={`${chat.unreadCount} unread messages`} className="min-w-5 rounded-full bg-[#0EA5A2] px-1.5 py-0.5 text-center text-[10px] font-bold text-white">{chat.unreadCount! > 99 ? "99+" : chat.unreadCount}</span>}
              </button>
            );
          })}
        </div>
      </ScrollArea>

      {/* ── FOOTER (current user) ─────────────────────── */}
      <div className="relative z-10 mx-3 mb-3 flex items-center gap-3 rounded-2xl border bg-card p-3">
        <div>
          <Avatar className="h-10 w-10 ring-1 ring-border">
            <ProfileAvatarImage name={user.name} pic={user.pic} />
            <AvatarFallback className="bg-gradient-to-br from-[#2EE6D6]/40 to-[#0EA5A2]/40 text-xs font-semibold text-teal-900 dark:text-[#9BF9F0]">
              {user.name?.charAt(0)}
            </AvatarFallback>
          </Avatar>
        </div>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-[#F7F9FC]">
            {user.name}
          </p>
          <p className="truncate text-[11px] text-zinc-500 dark:text-[#AAB4C2]">
            {user.email}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => logoutMutation.mutate()}
          disabled={logoutMutation.isPending}
          aria-label="Log out"
          title="Log out"
          className="h-11 w-11 shrink-0 rounded-xl text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-300"
        >
          {logoutMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
        </Button>
      </div>
    </aside>
  );
}

/** Formats an ISO date to a compact display like "12:04" or "Mon". */
function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (diffDays < 7) {
    return d.toLocaleDateString([], { weekday: "short" });
  }
  return d.toLocaleDateString([], { day: "2-digit", month: "short" });
}
