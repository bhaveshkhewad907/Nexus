"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/chat/Sidebar";
import ChatBox from "@/components/chat/ChatBox";

export interface User {
  _id: string;
  name: string;
  email: string;
  pic: string;
  token: string;
}

export interface ChatData {
  _id: string;
  chatName: string;
  isGroupChat: boolean;
  users: User[];
  latestMessage?: {
    _id?: string;
    content: string;
    sender: { _id?: string; name: string };
    createdAt?: string;
  };
}

export default function ChatPage() {
  const router = useRouter();

  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [selectedChat, setSelectedChat] = useState<ChatData | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      const userInfo = localStorage.getItem("userInfo");
      if (userInfo) {
        setUser(JSON.parse(userInfo));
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
