"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Socket } from "socket.io-client";

export const SUPPORTED_EMOJI_BLASTS = [
  "❤️",
  "🔥",
  "😂",
  "👍",
  "🎉",
] as const;

export const QUICK_EMOJI_BLASTS = [
  { emoji: "❤️", label: "heart" },
  { emoji: "🔥", label: "fire" },
] as const;

export type EmojiBlastEmoji = (typeof SUPPORTED_EMOJI_BLASTS)[number];

export interface EmojiBlastEvent {
  chatId: string;
  emoji: EmojiBlastEmoji;
  senderId: string;
}

export interface FloatingReactionsHandle {
  trigger: (emoji: EmojiBlastEmoji) => void;
}

interface FloatingReaction {
  id: string;
  emoji: EmojiBlastEmoji;
  leftPercent: number;
  driftPixels: number;
  rotationDegrees: number;
  sizePixels: number;
  durationMs: number;
}

const REACTION_LIFETIME_BUFFER_MS = 150;
const MAX_ACTIVE_REACTIONS = 20;
const supportedEmojiSet = new Set<string>(SUPPORTED_EMOJI_BLASTS);

const isEmojiBlastEvent = (
  value: unknown,
  activeChatId: string,
): value is EmojiBlastEvent => {
  if (!value || typeof value !== "object") return false;

  const payload = value as Partial<EmojiBlastEvent>;
  return (
    payload.chatId === activeChatId &&
    typeof payload.emoji === "string" &&
    supportedEmojiSet.has(payload.emoji) &&
    typeof payload.senderId === "string"
  );
};

const FloatingReactions = forwardRef<
  FloatingReactionsHandle,
  {
    socket: Socket | null;
    chatId: string;
  }
>(({ socket, chatId }, ref) => {
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const reactionSequence = useRef(0);
  const removalTimers = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );

  const trigger = useCallback((emoji: EmojiBlastEmoji) => {
    if (!supportedEmojiSet.has(emoji)) return;

    reactionSequence.current += 1;
    const reaction: FloatingReaction = {
      id: `${Date.now()}-${reactionSequence.current}`,
      emoji,
      leftPercent: 24 + Math.random() * 52,
      driftPixels: -52 + Math.random() * 104,
      rotationDegrees: -16 + Math.random() * 32,
      sizePixels: 32 + Math.round(Math.random() * 12),
      durationMs: 2_200 + Math.round(Math.random() * 600),
    };

    const oldestReactionId =
      removalTimers.current.size >= MAX_ACTIVE_REACTIONS
        ? removalTimers.current.keys().next().value
        : undefined;

    if (typeof oldestReactionId === "string") {
      const oldestTimer = removalTimers.current.get(oldestReactionId);
      if (oldestTimer) clearTimeout(oldestTimer);
      removalTimers.current.delete(oldestReactionId);
    }

    setReactions((current) => [
      ...current.filter(({ id }) => id !== oldestReactionId),
      reaction,
    ]);

    const timer = setTimeout(() => {
      removalTimers.current.delete(reaction.id);
      setReactions((current) =>
        current.filter(({ id }) => id !== reaction.id),
      );
    }, reaction.durationMs + REACTION_LIFETIME_BUFFER_MS);

    removalTimers.current.set(reaction.id, timer);
  }, []);

  useImperativeHandle(ref, () => ({ trigger }), [trigger]);

  useEffect(() => {
    if (!socket) return;

    const handleEmojiBlast = (payload: unknown) => {
      if (isEmojiBlastEvent(payload, chatId)) {
        trigger(payload.emoji);
      }
    };

    socket.on("emoji_blast", handleEmojiBlast);
    return () => {
      socket.off("emoji_blast", handleEmojiBlast);
    };
  }, [chatId, socket, trigger]);

  useEffect(
    () => () => {
      for (const timer of removalTimers.current.values()) {
        clearTimeout(timer);
      }
      removalTimers.current.clear();
    },
    [],
  );

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-20 z-30 h-72 overflow-hidden"
    >
      {reactions.map((reaction) => {
        const style = {
          left: `${reaction.leftPercent}%`,
          fontSize: `${reaction.sizePixels}px`,
          animationDuration: `${reaction.durationMs}ms`,
          "--emoji-drift": `${reaction.driftPixels}px`,
          "--emoji-rotation": `${reaction.rotationDegrees}deg`,
        } as CSSProperties;

        return (
          <span
            key={reaction.id}
            className="animate-emoji-blast absolute bottom-0 select-none drop-shadow-lg"
            style={style}
          >
            {reaction.emoji}
          </span>
        );
      })}
    </div>
  );
});

FloatingReactions.displayName = "FloatingReactions";

export default FloatingReactions;
