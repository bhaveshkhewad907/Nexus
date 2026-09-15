import type { MediaQueue } from "./mediaQueueService";
import type { ObjectStorageService } from "./objectStorageService";

let storage: ObjectStorageService | null = null;
let queue: MediaQueue | null = null;

export const configureMediaRuntime = (configuredStorage: ObjectStorageService, configuredQueue: MediaQueue): void => {
  storage = configuredStorage;
  queue = configuredQueue;
};

export const getMediaRuntime = (): { storage: ObjectStorageService; queue: MediaQueue } => {
  if (!storage || !queue) throw new Error("Media runtime is unavailable");
  return { storage, queue };
};

export const clearMediaRuntime = (): void => { storage = null; queue = null; };

