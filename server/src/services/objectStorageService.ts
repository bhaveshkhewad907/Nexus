import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Readable } from "node:stream";
import { getEnvironment } from "../config/environment";

export interface StoredObjectMetadata {
  size: number;
  contentType?: string;
  checksumSha256?: string;
  metadata: Record<string, string>;
}

export interface ObjectStorageService {
  checkReady(): Promise<void>;
  createUploadUrl(input: { key: string; contentType: string; size: number; checksum: string; intentId: string }): Promise<{ url: string; headers: Record<string, string>; expiresAt: string }>;
  head(key: string): Promise<StoredObjectMetadata | null>;
  read(key: string): Promise<Readable>;
  createDownloadUrl(key: string, fileName: string, contentType: string): Promise<{ url: string; expiresAt: string }>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<Array<{ key: string; lastModified?: Date }>>;
}

const safeDispositionName = (name: string): string => name.replace(/["\\\r\n]/g, "_");

export const createS3ObjectStorage = (): ObjectStorageService => {
  const { media } = getEnvironment();
  if (!media.enabled || !media.endpoint || !media.bucket || !media.accessKeyId || !media.secretAccessKey) {
    throw new Error("Media storage is not safely configured");
  }
  const bucket = media.bucket;
  const client = new S3Client({
    endpoint: media.endpoint,
    region: media.region,
    forcePathStyle: media.forcePathStyle,
    credentials: { accessKeyId: media.accessKeyId, secretAccessKey: media.secretAccessKey },
  });
  return {
    async checkReady() { await client.send(new HeadBucketCommand({ Bucket: bucket })); },
    async createUploadUrl(input) {
      const expiresAt = new Date(Date.now() + media.uploadUrlTtlSeconds * 1_000).toISOString();
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: input.key,
        ContentType: input.contentType,
        ContentLength: input.size,
        ChecksumSHA256: input.checksum,
        Metadata: { intent: input.intentId },
      });
      return {
        url: await getSignedUrl(client, command, { expiresIn: media.uploadUrlTtlSeconds }),
        headers: {
          "Content-Type": input.contentType,
        },
        expiresAt,
      };
    },
    async head(key) {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key, ChecksumMode: "ENABLED" }));
        return {
          size: result.ContentLength ?? -1,
          contentType: result.ContentType,
          checksumSha256: result.ChecksumSHA256,
          metadata: result.Metadata ?? {},
        };
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404) return null;
        throw error;
      }
    },
    async read(key) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body || !("pipe" in result.Body)) throw new Error("Storage provider did not return a readable object body");
      return result.Body as Readable;
    },
    async createDownloadUrl(key, fileName, contentType) {
      const expiresAt = new Date(Date.now() + media.downloadUrlTtlSeconds * 1_000).toISOString();
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentType: contentType,
        ResponseContentDisposition: `inline; filename="${safeDispositionName(fileName)}"`,
      });
      return { url: await getSignedUrl(client, command, { expiresIn: media.downloadUrlTtlSeconds }), expiresAt };
    },
    async delete(key) { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); },
    async list(prefix) {
      const objects: Array<{ key: string; lastModified?: Date }> = [];
      let token: string | undefined;
      do {
        const result = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1_000, ContinuationToken: token }));
        objects.push(...(result.Contents ?? []).flatMap((entry) => entry.Key ? [{ key: entry.Key, lastModified: entry.LastModified }] : []));
        token = result.IsTruncated ? result.NextContinuationToken : undefined;
      } while (token);
      return objects;
    },
  };
};
