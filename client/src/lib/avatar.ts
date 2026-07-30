export function getDiceBearAvatarUrl(name: string): string {
  const seed = encodeURIComponent(name.trim() || "Nexus User");
  return `https://api.dicebear.com/7.x/initials/svg?seed=${seed}`;
}

export function getAvatarUrl(
  name: string,
  storedPicture?: string | null,
): string {
  const candidate = storedPicture?.trim();

  if (candidate) {
    try {
      const parsedUrl = new URL(candidate);
      const isHttpUrl =
        parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:";
      const hasNoEmbeddedCredentials =
        parsedUrl.username === "" && parsedUrl.password === "";

      if (isHttpUrl && hasNoEmbeddedCredentials) {
        return parsedUrl.toString();
      }
    } catch {
      // Fall through to the generated avatar.
    }
  }

  return getDiceBearAvatarUrl(name);
}
