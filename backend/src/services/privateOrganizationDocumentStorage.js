const crypto = require("node:crypto");

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const ACCEPTED_SIGNATURES = [
  { mime: "application/pdf", matches: (b) => b.length >= 5 && b.subarray(0, 5).toString("ascii") === "%PDF-" },
  { mime: "image/png", matches: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { mime: "image/jpeg", matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/webp", matches: (b) => b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP" },
];

// No public URL, local disk, or alternate-provider fallback exists.
let storageAdapter = null;
let configurationState = { configured: false, provider: null, reason: "not_configured" };

function configurePrivateOrganizationDocumentStorage(adapter) {
  if (!adapter || !["put", "get", "head", "delete", "healthCheck"].every((key) => typeof adapter[key] === "function")) {
    throw new TypeError("Private document storage adapter must implement put, get, head, delete and healthCheck.");
  }
  storageAdapter = adapter;
  configurationState = { configured: true, provider: "injected" };
}
function clearPrivateOrganizationDocumentStorageForTests() {
  storageAdapter = null;
  configurationState = { configured: false, provider: null, reason: "not_configured" };
}
function getPrivateOrganizationDocumentStorage() { return storageAdapter; }
function getStorageConfigurationStatus() { return { ...configurationState }; }
function detectDocumentMime(buffer) { return Buffer.isBuffer(buffer) ? ACCEPTED_SIGNATURES.find((entry) => entry.matches(buffer))?.mime || null : null; }
function inspectDocument(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { error: "Document is empty or invalid." };
  if (buffer.length > MAX_DOCUMENT_BYTES) return { error: "Document exceeds the 10 MiB limit." };
  const mimeType = detectDocumentMime(buffer);
  if (!mimeType) return { error: "Only PDF, JPEG, PNG and WEBP documents are supported." };
  return { mimeType, byteSize: buffer.length, sha256: crypto.createHash("sha256").update(buffer).digest("hex"), storageKey: `ngo-verification/${crypto.randomUUID()}` };
}

function unsafeOriginalFilename(value) {
  if (value == null || String(value).trim() === "") return null;
  let name = String(value).trim();
  try { if (/%[0-9a-fA-F]{2}/.test(name)) name = decodeURIComponent(name); }
  catch { return "The supplied filename is not accepted."; }
  if (name.length > 180 || /[\0\r\n\\/]/.test(name) || name.includes("..") || name.startsWith(".") || !/^[\w .()+\-]{1,180}$/.test(name)) {
    return "The supplied filename is not accepted.";
  }
  return null;
}

function rejectUnsafeUploadFilename({ originalFilename, contentDisposition } = {}) {
  const header = String(contentDisposition || "");
  const match = header.match(/filename\*=(?:UTF-8''|utf-8'')([^;]+)|filename="([^"]*)"|filename=([^;]+)/i);
  const fromDisposition = match ? (match[1] || match[2] || match[3] || "").trim() : "";
  return unsafeOriginalFilename(originalFilename) || unsafeOriginalFilename(fromDisposition);
}

function validateR2Configuration(env = process.env) {
  const keys = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_ENDPOINT"];
  const missing = keys.filter((key) => !String(env[key] || "").trim());
  if (env.ORGANIZATION_DOCUMENT_STORAGE_PROVIDER !== "r2") missing.push("ORGANIZATION_DOCUMENT_STORAGE_PROVIDER=r2");
  if (missing.length) throw Object.assign(new Error("R2 private document storage is not configured."), { code: "R2_CONFIGURATION_MISSING", missing });
  if (env.R2_REGION && env.R2_REGION !== "auto") throw Object.assign(new Error("R2_REGION must be auto."), { code: "R2_CONFIGURATION_INVALID" });
  if (!/^[a-z0-9-]{3,63}$/.test(env.R2_BUCKET_NAME)) throw Object.assign(new Error("Invalid R2 bucket name."), { code: "R2_CONFIGURATION_INVALID" });
  let endpoint;
  try { endpoint = new URL(env.R2_ENDPOINT); } catch { throw Object.assign(new Error("Invalid R2 endpoint."), { code: "R2_CONFIGURATION_INVALID" }); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.port || endpoint.search || endpoint.hash || !["", "/"].includes(endpoint.pathname) || endpoint.hostname !== `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`) {
    throw Object.assign(new Error("R2 endpoint must be the account-specific HTTPS S3 endpoint."), { code: "R2_CONFIGURATION_INVALID" });
  }
  return { accountId: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET_NAME, endpoint: endpoint.origin, region: "auto" };
}

function classifyStorageEnvironment(env = process.env) {
  const provider = String(env.ORGANIZATION_DOCUMENT_STORAGE_PROVIDER || "").trim();
  if (!provider) return { configured: false, provider: null, reason: "not_configured", activate: false };
  if (provider !== "r2") return { configured: false, provider, reason: "unsupported_provider", activate: false };
  if (env.NODE_ENV === "test" && env.R2_INTEGRATION_TESTS !== "1") {
    return { configured: false, provider: "r2", reason: "test_mode_requires_explicit_opt_in", activate: false };
  }
  try {
    validateR2Configuration(env);
    return { configured: true, provider: "r2", reason: null, activate: true };
  } catch (error) {
    return { configured: false, provider: "r2", reason: error.code || "configuration_invalid", activate: false };
  }
}

function bodyToBuffer(body) {
  if (Buffer.isBuffer(body)) return Promise.resolve(body);
  if (body && typeof body.transformToByteArray === "function") return body.transformToByteArray().then((bytes) => Buffer.from(bytes));
  if (!body || typeof body[Symbol.asyncIterator] !== "function") return Promise.reject(new Error("R2 returned an invalid object body."));
  return (async () => { const chunks = []; for await (const chunk of body) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks); })();
}

function createR2PrivateOrganizationDocumentStorage({ env = process.env, client, timeoutMs = 15000 } = {}) {
  const config = validateR2Configuration(env);
  let S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, HeadBucketCommand;
  try {
    ({ S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, HeadBucketCommand } = require("@aws-sdk/client-s3"));
  } catch (error) { throw Object.assign(new Error("Install @aws-sdk/client-s3 to enable R2 storage."), { code: "R2_SDK_MISSING", cause: error }); }
  const s3 = client || new S3Client({
    endpoint: config.endpoint, region: config.region, forcePathStyle: true, maxAttempts: 2,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
  const send = (command) => s3.send(command, { abortSignal: AbortSignal.timeout(timeoutMs) });
  return {
    provider: "r2",
    async put(key, bytes, { contentType, sha256 } = {}) {
      if (!/^ngo-verification\/[0-9a-f-]{36}$/.test(key) || !Buffer.isBuffer(bytes) || !contentType || !sha256) throw new Error("Invalid private document upload request.");
      if (crypto.createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("Document checksum mismatch before upload.");
      try {
        const result = await send(new PutObjectCommand({
          Bucket: config.bucket, Key: key, Body: bytes, ContentLength: bytes.length, ContentType: contentType,
          IfNoneMatch: "*", Metadata: { sha256, documentkey: key },
        }));
        return { etag: result.ETag || null, versionId: result.VersionId || null, sha256, byteSize: bytes.length };
      } catch (error) {
        // SDK/network retries can lose the first response after R2 stored the object.
        // Accept that retry only if the unique generated key already contains these exact bytes.
        if (error?.name !== "PreconditionFailed" && error?.$metadata?.httpStatusCode !== 412) throw error;
        const existing = await this.head(key);
        if (existing.sha256 !== sha256 || existing.contentLength !== bytes.length || existing.contentType !== contentType) throw error;
        return { etag: existing.etag, versionId: existing.versionId, sha256, byteSize: bytes.length, alreadyStored: true };
      }
    },
    async head(key) {
      const result = await send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
      return { contentLength: result.ContentLength, contentType: result.ContentType, sha256: result.Metadata?.sha256 || null, etag: result.ETag || null, versionId: result.VersionId || null };
    },
    async get(key) {
      const result = await send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
      const bytes = await bodyToBuffer(result.Body);
      const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
      if (result.Metadata?.sha256 !== sha256 || (Number.isFinite(result.ContentLength) && result.ContentLength !== bytes.length)) throw new Error("Stored document integrity check failed.");
      return bytes;
    },
    async delete(key, options = {}) {
      if (!/^ngo-verification\/[0-9a-f-]{36}$/.test(key)) throw new Error("Invalid private document key.");
      const rollback = options.purpose === "uncommitted-upload-rollback";
      const retained = options.retentionAuthorized === true && options.purpose === "authorized-retention";
      if (!rollback && !retained) throw Object.assign(new Error("Document deletion requires an authorized retention decision."), { code: "RETENTION_AUTHORIZATION_REQUIRED" });
      await send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      return true;
    },
    async healthCheck() {
      try { await send(new HeadBucketCommand({ Bucket: config.bucket })); return { available: true, provider: "r2" }; }
      catch { return { available: false, provider: "r2", reason: "bucket_unavailable" }; }
    },
  };
}

try {
  const decision = classifyStorageEnvironment(process.env);
  configurationState = { configured: decision.configured, provider: decision.provider, ...(decision.reason ? { reason: decision.reason } : {}) };
  if (decision.activate) storageAdapter = createR2PrivateOrganizationDocumentStorage();
} catch (error) {
  configurationState = { configured: false, provider: "r2", reason: error.code || "configuration_invalid" };
}

module.exports = {
  MAX_DOCUMENT_BYTES, configurePrivateOrganizationDocumentStorage, clearPrivateOrganizationDocumentStorageForTests,
  getPrivateOrganizationDocumentStorage, getStorageConfigurationStatus, detectDocumentMime, inspectDocument,
  rejectUnsafeUploadFilename, validateR2Configuration, classifyStorageEnvironment, createR2PrivateOrganizationDocumentStorage,
};
