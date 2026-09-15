export type DependencyStatus = "connected" | "unavailable" | "disabled";

let redisStatus: DependencyStatus = "disabled";
let mediaStorageStatus: DependencyStatus = "disabled";
let mediaScannerStatus: DependencyStatus = "disabled";
let notificationWorkerStatus: DependencyStatus = "disabled";

export const setRedisDependencyStatus = (status: DependencyStatus): void => {
  redisStatus = status;
};

export const getRedisDependencyStatus = (): DependencyStatus => redisStatus;

export const setMediaStorageDependencyStatus = (status: DependencyStatus): void => { mediaStorageStatus = status; };
export const getMediaStorageDependencyStatus = (): DependencyStatus => mediaStorageStatus;
export const setMediaScannerDependencyStatus = (status: DependencyStatus): void => { mediaScannerStatus = status; };
export const getMediaScannerDependencyStatus = (): DependencyStatus => mediaScannerStatus;
export const setNotificationWorkerDependencyStatus = (status: DependencyStatus): void => { notificationWorkerStatus = status; };
export const getNotificationWorkerDependencyStatus = (): DependencyStatus => notificationWorkerStatus;
