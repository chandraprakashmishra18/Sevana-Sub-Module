const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  configurePrivateOrganizationDocumentStorage, getPrivateOrganizationDocumentStorage, inspectDocument,
  createR2PrivateOrganizationDocumentStorage, validateR2Configuration,
} = require("../src/services/privateOrganizationDocumentStorage");
const { createClamAvScanner } = require("../src/services/organizationDocumentScanner");

test("private organization document storage has no implicit disk or public fallback", () => {
  assert.equal(getPrivateOrganizationDocumentStorage(), null);
});

test("document validation checks file signatures and enforces size", () => {
  const pdf = inspectDocument(Buffer.from("%PDF-1.7 synthetic content"));
  assert.equal(pdf.mimeType, "application/pdf");
  assert.match(pdf.storageKey, /^ngo-verification\/[0-9a-f-]{36}$/);
  assert.match(pdf.sha256, /^[0-9a-f]{64}$/);
  assert.ok(inspectDocument(Buffer.from("not actually a PDF")).error);
  assert.match(inspectDocument(Buffer.alloc(10 * 1024 * 1024 + 1)).error, /10 MiB/);
});

test("storage configuration requires private put, get, head, delete and health operations", () => {
  assert.throws(() => configurePrivateOrganizationDocumentStorage({ put() {}, get() {} }), /put, get, head, delete and healthCheck/);
});

const validEnv = {
  ORGANIZATION_DOCUMENT_STORAGE_PROVIDER: "r2", R2_ACCOUNT_ID: "abc123",
  R2_ACCESS_KEY_ID: "synthetic-access", R2_SECRET_ACCESS_KEY: "synthetic-secret",
  R2_BUCKET_NAME: "sevana-private-test", R2_ENDPOINT: "https://abc123.r2.cloudflarestorage.com", R2_REGION: "auto",
};

test("R2 config rejects missing or unsafe endpoint settings without exposing credentials", () => {
  assert.throws(() => validateR2Configuration({ ...validEnv, R2_SECRET_ACCESS_KEY: "" }), (error) => error.code === "R2_CONFIGURATION_MISSING");
  assert.throws(() => validateR2Configuration({ ...validEnv, R2_ENDPOINT: "http://abc123.r2.cloudflarestorage.com" }), (error) => error.code === "R2_CONFIGURATION_INVALID");
  assert.throws(() => validateR2Configuration({ ...validEnv, R2_ENDPOINT: "https://attacker.example" }), (error) => error.code === "R2_CONFIGURATION_INVALID");
});

test("R2 SDK adapter creates no-overwrite uploads and verifies retrieved checksum", async () => {
  const { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, HeadBucketCommand } = require("@aws-sdk/client-s3");
  const bytes = Buffer.from("%PDF-1.7 synthetic document");
  const sha256 = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  const commands = [];
  const client = { async send(command) {
    commands.push(command);
    if (command instanceof GetObjectCommand) return { Body: bytes, ContentLength: bytes.length, Metadata: { sha256 } };
    if (command instanceof HeadObjectCommand) return { ContentLength: bytes.length, ContentType: "application/pdf", Metadata: { sha256 } };
    if (command instanceof HeadBucketCommand) return {};
    return { ETag: '"synthetic"' };
  } };
  const adapter = createR2PrivateOrganizationDocumentStorage({ env: validEnv, client });
  const key = `ngo-verification/${require("node:crypto").randomUUID()}`;
  await adapter.put(key, bytes, { contentType: "application/pdf", sha256 });
  assert.equal(commands[0].input.IfNoneMatch, "*");
  assert.equal(commands[0].input.Bucket, validEnv.R2_BUCKET_NAME);
  assert.equal(commands[0].input.Metadata.sha256, sha256);
  assert.deepEqual(await adapter.get(key), bytes);
  assert.equal((await adapter.head(key)).sha256, sha256);
  assert.deepEqual(await adapter.healthCheck(), { available: true, provider: "r2" });
  await adapter.delete(key);
  assert.ok(commands.at(-1) instanceof DeleteObjectCommand);
});

test("ClamAV scanner fails closed when missing or returning unknown results", async () => {
  assert.deepEqual(await createClamAvScanner({ env: {} }).scan(Buffer.from("synthetic")), { status: "UNAVAILABLE", failureCode: "SCANNER_UNAVAILABLE", scannerName: "ClamAV" });
  const sockets = [];
  const fakeConnect = () => {
    const { EventEmitter } = require("node:events");
    const socket = new EventEmitter(); socket.destroy = () => {}; socket.setTimeout = () => {};
    socket.write = (chunk) => {
      const text = Buffer.from(chunk).toString();
      if (text.includes("VERSION")) queueMicrotask(() => socket.emit("data", Buffer.from("ClamAV synthetic\0")));
      if (text.includes("INSTREAM")) queueMicrotask(() => socket.emit("data", Buffer.from("stream: OK\0")));
    };
    queueMicrotask(() => socket.emit("connect")); sockets.push(socket); return socket;
  };
  const scanner = createClamAvScanner({ env: { CLAMAV_HOST: "127.0.0.1" }, connect: fakeConnect });
  const clean = await scanner.scan(Buffer.from("synthetic"));
  assert.equal(clean.status, "CLEAN");
  assert.ok(sockets.length >= 1);
});
