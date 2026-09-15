"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Sidebar from "@/components/chat/Sidebar";
import ChatBox from "@/components/chat/ChatBox";
import { fetchChats, getCurrentUser, getNotificationNavigation, SESSION_EXPIRED_EVENT } from "@/lib/api";
import type { ChatData } from "@/types/chat";

export default function ChatPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [selectedChat, setSelectedChat] = useState<ChatData | null>(null);
  const { data: user, isLoading, isError } = useQuery({
    queryKey: ["session"],
    queryFn: getCurrentUser,
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    const endSession = () => {
      setSelectedChat(null);
      queryClient.clear();
      router.replace("/");
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, endSession);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, endSession);
  }, [queryClient, router]);

  useEffect(() => {
    if (isError) router.replace("/");
  }, [isError, router]);

  useEffect(() => {
    if (!user) return;
    const notificationId = new URLSearchParams(window.location.search).get("notificationId");
    if (!notificationId) return;
    void getNotificationNavigation(notificationId).then(async (chatId) => {
      const chats = queryClient.getQueryData<ChatData[]>(["chats"]) ?? await queryClient.fetchQuery<ChatData[]>({ queryKey: ["chats"], queryFn: fetchChats }) ?? [];
      const chat = chats.find((item) => item._id === chatId); if (chat) setSelectedChat(chat);
      window.history.replaceState({}, "", "/chat");
    }).catch(() => window.history.replaceState({}, "", "/chat"));
  }, [queryClient, user]);

  if (isLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <div role="status" className="flex flex-col items-center gap-3 text-sm text-muted-foreground">
          <span className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" aria-hidden />
          Restoring your session…
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-[100dvh] w-full overflow-hidden bg-background">
      <Sidebar user={user} selectedChat={selectedChat} setSelectedChat={setSelectedChat} />
      <ChatBox user={user} selectedChat={selectedChat} setSelectedChat={setSelectedChat} />
    </main>
  );
}
