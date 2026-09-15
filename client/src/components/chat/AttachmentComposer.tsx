"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { FileText, ImageIcon, Loader2, Paperclip, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cancelUpload, completeUpload, createUploadIntent, fetchAttachment, sha256Base64, uploadToPresignedUrl } from "@/lib/api";
import { getErrorMessage } from "@/lib/errors";
import type { AttachmentData } from "@/types/chat";

const ACCEPTED = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 4;
type LocalUpload = { localId: string; file: File; attachment?: AttachmentData; progress: number; phase: "preparing" | "uploading" | "scanning" | "ready" | "error"; error?: string };

export default function AttachmentComposer({ chatId, resetSignal, onChange }: { chatId: string; resetSignal: number; onChange: (readyIds: string[], blocked: boolean) => void }) {
  const [items, setItems] = useState<LocalUpload[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { setItems([]); }, [chatId, resetSignal]);
  useEffect(() => { onChange(items.filter((item) => item.phase === "ready" && item.attachment).map((item) => item.attachment!._id), items.some((item) => item.phase !== "ready")); }, [items, onChange]);

  const run = async (localId: string, file: File): Promise<void> => {
    try {
      if (!ACCEPTED.includes(file.type) || file.size > MAX_FILE_BYTES || file.size === 0) {
        throw new Error("Choose a JPEG, PNG, WebP, or PDF up to 10 MB");
      }
      setItems((old) => old.map((item) => item.localId === localId ? { ...item, phase: "preparing", progress: 0, error: undefined } : item));
      const checksum = await sha256Base64(file);
      const intent = await createUploadIntent(chatId, file, crypto.randomUUID(), checksum);
      setItems((old) => old.map((item) => item.localId === localId ? { ...item, attachment: intent.attachment, phase: "uploading" } : item));
      await uploadToPresignedUrl(file, intent.upload, (progress) => setItems((old) => old.map((item) => item.localId === localId ? { ...item, progress } : item)));
      let attachment = await completeUpload(intent.attachment._id);
      setItems((old) => old.map((item) => item.localId === localId ? { ...item, attachment, phase: "scanning", progress: 100 } : item));
      const deadline = Date.now() + 120_000;
      while (["uploaded", "scanning"].includes(attachment.state) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        attachment = await fetchAttachment(attachment._id);
      }
      if (attachment.state !== "ready") throw new Error(attachment.state === "rejected" ? "File did not pass security scanning" : "File scanning did not complete");
      setItems((old) => old.map((item) => item.localId === localId ? { ...item, attachment, phase: "ready" } : item));
    } catch (error) {
      setItems((old) => old.map((item) => item.localId === localId ? { ...item, phase: "error", error: getErrorMessage(error, "Upload failed") } : item));
    }
  };

  const addFiles = (files: FileList | File[]): void => {
    const available = Math.max(0, MAX_FILES - items.length);
    for (const file of Array.from(files).slice(0, available)) {
      const localId = crypto.randomUUID();
      if (!ACCEPTED.includes(file.type) || file.size > MAX_FILE_BYTES || file.size === 0) {
        setItems((old) => [...old, { localId, file, progress: 0, phase: "error", error: "Choose a JPEG, PNG, WebP, or PDF up to 10 MB" }]);
      } else {
        setItems((old) => [...old, { localId, file, progress: 0, phase: "preparing" }]);
        void run(localId, file);
      }
    }
  };

  const remove = async (item: LocalUpload): Promise<void> => {
    setItems((old) => old.filter((candidate) => candidate.localId !== item.localId));
    if (item.attachment && !item.attachment.state.includes("cancelled")) await cancelUpload(item.attachment._id).catch(() => undefined);
  };

  return <div className="mx-auto mb-2 max-w-3xl">
    <input ref={input} className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => { if (event.target.files) addFiles(event.target.files); event.target.value = ""; }} />
    <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={items.length >= MAX_FILES} onClick={() => input.current?.click()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addFiles(event.dataTransfer.files); }} aria-label="Attach files" className="rounded-xl text-xs">
        <Paperclip aria-hidden className="h-4 w-4" /> Attach
      </Button>
      <span className="text-[10px] text-zinc-400">JPEG, PNG, WebP, or PDF · 10 MB max</span>
    </div>
    {items.length > 0 && <ul className="mt-2 grid gap-2 sm:grid-cols-2" aria-label="Selected attachments">
      {items.map((item) => <li key={item.localId} className="flex min-w-0 items-center gap-2 rounded-xl border border-zinc-200 bg-white/80 p-2 dark:border-[#2B3643] dark:bg-[#141A22]">
        <FilePreview file={item.file} />
        <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{item.file.name}</p><p className={`text-[10px] ${item.phase === "error" ? "text-red-600" : "text-zinc-500"}`} aria-live="polite">{item.phase === "uploading" ? `Uploading ${item.progress}%` : item.phase === "preparing" ? "Preparing securely…" : item.phase === "scanning" ? "Security scanning…" : item.phase === "ready" ? "Ready" : item.error}</p></div>
        {(item.phase === "preparing" || item.phase === "uploading" || item.phase === "scanning") && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {item.phase === "error" && <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={() => void run(item.localId, item.file)} aria-label={`Retry ${item.file.name}`}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={() => void remove(item)} aria-label={`Remove ${item.file.name}`}><X className="h-3.5 w-3.5" /></Button>
      </li>)}
    </ul>}
  </div>;
}

function FilePreview({ file }: { file: File }) {
  const [url] = useState(() => file.type.startsWith("image/") ? URL.createObjectURL(file) : "");
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);
  if (file.type === "application/pdf") return <FileText className="h-5 w-5 shrink-0" aria-hidden />;
  if (!url) return <ImageIcon className="h-5 w-5 shrink-0" aria-hidden />;
  return <Image unoptimized src={url} alt="" width={36} height={36} className="h-9 w-9 shrink-0 rounded-md object-cover" />;
}
