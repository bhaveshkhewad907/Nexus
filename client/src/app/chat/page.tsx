"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/chat/Sidebar";
import ChatBox from "@/components/chat/ChatBox";
import type { AuthenticatedUser, ChatData } from "@/types/chat";

export default function ChatPage() {
  const router = useRouter();

  const [user, setUser] = useState<
    AuthenticatedUser | null | undefined
  >(undefined);
  const [selectedChat, setSelectedChat] = useState<ChatData | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      const userInfo = localStorage.getItem("userInfo");
      if (userInfo) {
        setUser(JSON.parse(userInfo) as AuthenticatedUser);
      } else {
        setUser(null);
        router.push("/");
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [router]);

  if (user === undefined) return null;
  if (user === null) return null;

  return (
    <div className="flex h-screen w-full overflow-hidden bg-zinc-50 dark:bg-[#0B0F14]">
      <Sidebar
        user={user}
        selectedChat={selectedChat}
        setSelectedChat={setSelectedChat}
      />
      <ChatBox
        user={user}
        selectedChat={selectedChat}
        setSelectedChat={setSelectedChat}
      />
    </div>
  );
}
