const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const { S3Client, CreateBucketCommand } = require("@aws-sdk/client-s3");
const { createClient } = require("redis");
const { loadEnvironment } = require("../../src/config/environment");
const { createApp } = require("../../src/app");
const { createRedisRuntime } = require("../../src/services/redisService");
const { createS3ObjectStorage } = require("../../src/services/objectStorageService");
const { createClamAvScanner } = require("../../src/services/clamAvScannerService");
const { configureMediaRuntime, clearMediaRuntime } = require("../../src/services/mediaRuntimeService");
const { MediaWorker } = require("../../src/services/mediaWorkerService");
const { Attachment } = require("../../src/models/attachmentModel");

const enabled = process.env.TEST_MEDIA === "1";
let repl, redis, worker, app, storage, scanner;
const csrf = async (agent) => (await agent.get("/api/user/csrf")).body.csrfToken;
const register = async (agent, name, email) => {
  const proof = await csrf(agent);
  return agent.post("/api/user/register").set("X-CSRF-Token", proof).send({ name, email, password: "CorrectHorse1!" }).expect(201);
};
const checksum = (bytes) => crypto.createHash("sha256").update(bytes).digest("base64");
const waitForState = async (agent, id, expected) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const response = await agent.get(`/api/media/${id}`).expect(200);
    if (expected.includes(response.body.attachment.state)) return response.body.attachment;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Attachment ${id} did not reach ${expected.join("/")}`);
};
const uploadReady = async (agent, proof, chatId, fileName, contentType, bytes) => {
  const intent = await agent.post("/api/media/intents").set("X-CSRF-Token", proof).send({ chatId, clientUploadId: crypto.randomUUID(), fileName, contentType, size: bytes.length, checksum: checksum(bytes) }).expect(201);
  const upload = await fetch(intent.body.upload.url, { method: "PUT", headers: intent.body.upload.headers, body: bytes }); assert.equal(upload.ok, true, await upload.text());
  await agent.post(`/api/media/${intent.body.attachment._id}/complete`).set("X-CSRF-Token", proof).send({}).expect(200);
  return waitForState(agent, intent.body.attachment._id, ["ready"]);
};

before(async () => {
  if (!enabled) return;
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const endpoint = process.env.TEST_S3_ENDPOINT || "http://127.0.0.1:9000";
  const accessKeyId = process.env.TEST_S3_ACCESS_KEY_ID || "nexus-test";
  const secretAccessKey = process.env.TEST_S3_SECRET_ACCESS_KEY || "nexus-test-secret";
  loadEnvironment({ NODE_ENV: "test", PORT: "5001", MONGO_URI: repl.getUri("nexus_media"), REDIS_URL: process.env.TEST_REDIS_URL,
    JWT_SECRET: "phase-3a-test-secret-that-is-at-least-32-characters", CLIENT_URLS: "http://localhost:3000", MEDIA_ENABLED: "true",
    S3_ENDPOINT: endpoint, S3_BUCKET: "nexus-media-test", S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey,
    S3_FORCE_PATH_STYLE: "true", CLAMAV_HOST: process.env.TEST_CLAMAV_HOST || "127.0.0.1", MEDIA_SCAN_POLL_MS: "100",
    HTTP_GENERAL_RATE_LIMIT: "10000", HTTP_AUTH_RATE_LIMIT: "100" });
  await mongoose.connect(repl.getUri("nexus_media"));
  const disposableRedis = createClient({ url: process.env.TEST_REDIS_URL }); await disposableRedis.connect(); await disposableRedis.flushDb(); await disposableRedis.close();
  const s3 = new S3Client({ endpoint, region: "auto", forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } });
  await s3.send(new CreateBucketCommand({ Bucket: "nexus-media-test" })).catch((error) => { if (error.name !== "BucketAlreadyOwnedByYou") throw error; });
  redis = await createRedisRuntime(process.env.TEST_REDIS_URL, "media-integration");
  storage = createS3ObjectStorage(); scanner = createClamAvScanner();
  await scanner.checkReady(); configureMediaRuntime(storage, redis.mediaQueue);
  worker = new MediaWorker(redis.mediaQueue, storage, scanner); worker.start(); app = createApp(redis.limiter);
});

after(async () => {
  if (!enabled) return;
  worker?.stop(); clearMediaRuntime(); await redis?.close(); if (mongoose.connection.readyState) await mongoose.disconnect(); await repl?.stop();
});

test("real MinIO, Redis, and ClamAV lifecycle authorizes, scans, consumes, and downloads clean media", { skip: !enabled }, async () => {
  const alice = request.agent(app), bob = request.agent(app), outsider = request.agent(app);
  const aliceAuth = await register(alice, "Media Alice", "media-alice@example.com");
  const bobAuth = await register(bob, "Media Bob", "media-bob@example.com");
  await register(outsider, "Media Outsider", "media-outsider@example.com");
  const chat = await alice.post("/api/chat").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ userId: bobAuth.body.user._id }).expect(200);
  const bytes = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.from("nexus-clean-media")]);
  const intent = await alice.post("/api/media/intents").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientUploadId: crypto.randomUUID(), fileName: "proof.png", contentType: "image/png", size: bytes.length, checksum: checksum(bytes) }).expect(201);
  const uploaded = await fetch(intent.body.upload.url, { method: "PUT", headers: intent.body.upload.headers, body: bytes }); assert.equal(uploaded.ok, true, `${uploaded.status}; signed=${new URL(intent.body.upload.url).searchParams.get("X-Amz-SignedHeaders")}; sent=${Object.keys(intent.body.upload.headers).join(",")}: ${await uploaded.text()}`);
  await alice.post(`/api/media/${intent.body.attachment._id}/complete`).set("X-CSRF-Token", aliceAuth.body.csrfToken).send({}).expect(200);
  const ready = await waitForState(alice, intent.body.attachment._id, ["ready"]); assert.equal(ready.fileName, "proof.png");
  await outsider.get(`/api/media/${ready._id}/download`).expect(403);
  const message = await alice.post("/api/message").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientMessageId: crypto.randomUUID(), content: "", attachments: [ready._id] }).expect(201);
  assert.equal(message.body.attachments.length, 1); assert.equal(message.body.attachments[0].fileName, "proof.png"); assert.equal(message.body.attachments[0].storageKey, undefined);
  const download = await bob.get(`/api/media/${ready._id}/download`).expect(200);
  const downloaded = Buffer.from(await (await fetch(download.body.url)).arrayBuffer()); assert.deepEqual(downloaded, bytes);
});

test("real ClamAV rejects malware and it cannot be attached", { skip: !enabled }, async () => {
  const alice = request.agent(app), bob = request.agent(app);
  const aliceAuth = await register(alice, "Scan Alice", "scan-alice@example.com"); const bobAuth = await register(bob, "Scan Bob", "scan-bob@example.com");
  const chat = await alice.post("/api/chat").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ userId: bobAuth.body.user._id }).expect(200);
  const bytes = Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
  const intent = await alice.post("/api/media/intents").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientUploadId: crypto.randomUUID(), fileName: "unsafe.pdf", contentType: "application/pdf", size: bytes.length, checksum: checksum(bytes) }).expect(201);
  const upload = await fetch(intent.body.upload.url, { method: "PUT", headers: intent.body.upload.headers, body: bytes }); assert.equal(upload.ok, true, `${upload.status}: ${await upload.text()}`);
  await alice.post(`/api/media/${intent.body.attachment._id}/complete`).set("X-CSRF-Token", aliceAuth.body.csrfToken).send({}).expect(200);
  const rejected = await waitForState(alice, intent.body.attachment._id, ["rejected", "failed"]); assert.equal(rejected.state, "rejected");
  await alice.post("/api/message").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientMessageId: crypto.randomUUID(), content: "", attachments: [rejected._id] }).expect(409);
});

test("idempotency, cross-chat isolation, group revocation, validation, completion, and cleanup remain server-authoritative", { skip: !enabled }, async () => {
  const owner = request.agent(app), member = request.agent(app), outsider = request.agent(app), other = request.agent(app);
  const ownerAuth = await register(owner, "Policy Owner", "policy-owner@example.com");
  const memberAuth = await register(member, "Policy Member", "policy-member@example.com");
  const outsiderAuth = await register(outsider, "Policy Outsider", "policy-outsider@example.com");
  const otherAuth = await register(other, "Policy Other", "policy-other@example.com");
  const direct = await owner.post("/api/chat").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ userId: memberAuth.body.user._id }).expect(200);
  const otherChat = await owner.post("/api/chat").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ userId: otherAuth.body.user._id }).expect(200);
  const baseIntent = { chatId: direct.body._id, clientUploadId: crypto.randomUUID(), fileName: "idempotent.png", contentType: "image/png", size: 16, checksum: checksum(Buffer.alloc(16)) };
  await outsider.post("/api/media/intents").set("X-CSRF-Token", outsiderAuth.body.csrfToken).send(baseIntent).expect(403);
  await owner.post("/api/media/intents").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ ...baseIntent, fileName: "unsafe.svg", contentType: "image/svg+xml" }).expect(400);
  await owner.post("/api/media/intents").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ ...baseIntent, size: 11 * 1024 * 1024 }).expect(413);
  const first = await owner.post("/api/media/intents").set("X-CSRF-Token", ownerAuth.body.csrfToken).send(baseIntent).expect(201);
  const retry = await owner.post("/api/media/intents").set("X-CSRF-Token", ownerAuth.body.csrfToken).send(baseIntent).expect(200);
  assert.equal(retry.body.attachment._id, first.body.attachment._id);
  await owner.post(`/api/media/${first.body.attachment._id}/complete`).set("X-CSRF-Token", ownerAuth.body.csrfToken).send({}).expect(422);

  const clean = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.from("isolation")]);
  const isolated = await uploadReady(owner, ownerAuth.body.csrfToken, direct.body._id, "isolation.png", "image/png", clean);
  await owner.post(`/api/media/${isolated._id}/complete`).set("X-CSRF-Token", ownerAuth.body.csrfToken).send({}).expect(200);
  await owner.post("/api/message").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ chatId: otherChat.body._id, clientMessageId: crypto.randomUUID(), content: "", attachments: [isolated._id] }).expect(409);

  const group = await owner.post("/api/chat/group").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ name: "Media Policy Group", users: [memberAuth.body.user._id] }).expect(201);
  const groupAttachment = await uploadReady(owner, ownerAuth.body.csrfToken, group.body._id, "group.pdf", "application/pdf", Buffer.from("%PDF-1.4\nSafe group file\n%%EOF"));
  await owner.post("/api/message").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ chatId: group.body._id, clientMessageId: crypto.randomUUID(), content: "group file", attachments: [groupAttachment._id] }).expect(201);
  const signed = await member.get(`/api/media/${groupAttachment._id}/download`).expect(200); assert.equal(new URL(signed.body.url).searchParams.get("X-Amz-Expires"), "60");
  await owner.delete(`/api/chat/group/${group.body._id}/members/${memberAuth.body.user._id}`).set("X-CSRF-Token", ownerAuth.body.csrfToken).expect(200);
  await member.get(`/api/media/${groupAttachment._id}/download`).expect(403);

  const abandoned = await owner.post("/api/media/intents").set("X-CSRF-Token", ownerAuth.body.csrfToken).send({ ...baseIntent, clientUploadId: crypto.randomUUID(), fileName: "abandoned.png" }).expect(201);
  await Attachment.updateOne({ _id: abandoned.body.attachment._id }, { $set: { expiresAt: new Date(0) } });
  await worker.cleanup();
  const expired = await owner.get(`/api/media/${abandoned.body.attachment._id}`).expect(200); assert.equal(expired.body.attachment.state, "expired");
});

test("scanner outage retries and fails closed without making the object sendable", { skip: !enabled }, async () => {
  const alice = request.agent(app), bob = request.agent(app);
  const aliceAuth = await register(alice, "Outage Alice", "outage-alice@example.com"); const bobAuth = await register(bob, "Outage Bob", "outage-bob@example.com");
  const chat = await alice.post("/api/chat").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ userId: bobAuth.body.user._id }).expect(200);
  worker.stop(); await new Promise((resolve) => setTimeout(resolve, 250));
  const failing = new MediaWorker(redis.mediaQueue, storage, { checkReady: async () => undefined, inspect: async () => { throw new Error("SCANNER_OFFLINE"); } }); failing.start();
  try {
    const bytes = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.from("outage")]);
    const intent = await alice.post("/api/media/intents").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientUploadId: crypto.randomUUID(), fileName: "outage.png", contentType: "image/png", size: bytes.length, checksum: checksum(bytes) }).expect(201);
    assert.equal((await fetch(intent.body.upload.url, { method: "PUT", headers: intent.body.upload.headers, body: bytes })).ok, true);
    await alice.post(`/api/media/${intent.body.attachment._id}/complete`).set("X-CSRF-Token", aliceAuth.body.csrfToken).send({}).expect(200);
    const failed = await waitForState(alice, intent.body.attachment._id, ["failed"]); assert.equal(failed.state, "failed");
    await alice.post("/api/message").set("X-CSRF-Token", aliceAuth.body.csrfToken).send({ chatId: chat.body._id, clientMessageId: crypto.randomUUID(), content: "", attachments: [failed._id] }).expect(409);
  } finally { failing.stop(); worker = new MediaWorker(redis.mediaQueue, storage, scanner); worker.start(); }
});
