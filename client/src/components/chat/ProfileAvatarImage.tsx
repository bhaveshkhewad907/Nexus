"use client";

import { AvatarImage } from "@/components/ui/avatar";
import { getAvatarUrl, getDiceBearAvatarUrl } from "@/lib/avatar";

export default function ProfileAvatarImage({
  name,
  pic,
}: {
  name: string;
  pic?: string | null;
}) {
  const fallbackUrl = getDiceBearAvatarUrl(name);

  return (
    <AvatarImage
      src={getAvatarUrl(name, pic)}
      alt={`${name} avatar`}
      referrerPolicy="no-referrer"
      onError={(event) => {
        if (event.currentTarget.dataset.fallbackApplied === "true") {
          return;
        }

        event.currentTarget.dataset.fallbackApplied = "true";
        event.currentTarget.src = fallbackUrl;
      }}
    />
  );
}
