import { createHash } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { getEnvironment } from "../config/environment";

export type AllowedMediaType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
export const ALLOWED_MEDIA_TYPES = new Set<AllowedMediaType>(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export interface ScanResult {
  clean: boolean;
  infected: boolean;
  detectedContentType?: AllowedMediaType;
  checksumHex: string;
  size: number;
}

export interface MalwareScanner {
  checkReady(): Promise<void>;
  inspect(stream: Readable, maxBytes: number): Promise<ScanResult>;
}

const detectType = (header: Buffer): AllowedMediaType | undefined => {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return "image/jpeg";
  if (header.length >= 8 && header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (header.length >= 12 && header.subarray(0, 4).toString("ascii") === "RIFF" && header.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (header.length >= 5 && header.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  return undefined;
};

const write = async (socket: Socket, chunk: Buffer): Promise<void> => {
  if (!socket.write(chunk)) await once(socket, "drain");
};

export const createClamAvScanner = (): MalwareScanner => {
  const { media } = getEnvironment();
  if (!media.enabled || !media.clamavHost) throw new Error("ClamAV is not safely configured");

  const connect = async (): Promise<Socket> => {
    const socket = createConnection({ host: media.clamavHost, port: media.clamavPort });
    socket.setTimeout(media.clamavTimeoutMs, () => socket.destroy(new Error("ClamAV request timed out")));
    await once(socket, "connect");
    return socket;
  };

  return {
    async checkReady() {
      const socket = await connect();
      try {
        const response = new Promise<string>((resolve, reject) => {
          const chunks: Buffer[] = [];
          socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          socket.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          socket.once("error", reject);
        });
        await write(socket, Buffer.from("zPING\0"));
        socket.end();
        if (!(await response).includes("PONG")) throw new Error("ClamAV readiness response was invalid");
      } finally { socket.destroy(); }
    },
    async inspect(stream, maxBytes) {
      const socket = await connect();
      const response = new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        socket.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        socket.once("error", reject);
      });
      const hash = createHash("sha256");
      let size = 0;
      let header = Buffer.alloc(0);
      let activePdfContent = false;
      let inspectionTail = "";
      try {
        await write(socket, Buffer.from("zINSTREAM\0"));
        for await (const rawChunk of stream) {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
          size += chunk.length;
          if (size > maxBytes) throw new Error("MEDIA_FILE_TOO_LARGE");
          hash.update(chunk);
          if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)]);
          const inspection = inspectionTail + chunk.toString("latin1");
          activePdfContent ||= /\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|AA|RichMedia|XFA)\b/i.test(inspection);
          inspectionTail = inspection.slice(-64);
          const length = Buffer.allocUnsafe(4); length.writeUInt32BE(chunk.length);
          await write(socket, length); await write(socket, chunk);
        }
        await write(socket, Buffer.alloc(4));
        socket.end();
        const verdict = await response;
        const infected = verdict.includes("FOUND");
        if (!infected && !verdict.includes("OK")) throw new Error("ClamAV returned an indeterminate verdict");
        const detected = detectType(header);
        return { clean: !infected, infected, detectedContentType: detected === "application/pdf" && activePdfContent ? undefined : detected, checksumHex: hash.digest("hex"), size };
      } catch (error) {
        stream.destroy(); socket.destroy(); throw error;
      } finally { socket.destroy(); }
    },
  };
};
