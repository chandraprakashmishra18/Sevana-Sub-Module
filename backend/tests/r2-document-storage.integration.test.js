// Opt-in smoke test for a dedicated, empty private R2 test bucket. It never
// touches PostgreSQL and deletes only the unique object it creates.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const { createR2PrivateOrganizationDocumentStorage } = require("../src/services/privateOrganizationDocumentStorage");

const enabled = process.env.R2_INTEGRATION_TESTS === "1";
test("real private R2 upload, metadata, authorized-backend bytes and generated-key cleanup", { skip: !enabled }, async () => {
  assert.match(process.env.R2_BUCKET_NAME || "", /^sevana-test-[a-z0-9-]{3,50}$/, "R2 integration requires a dedicated sevana-test-* bucket");
  const adapter = createR2PrivateOrganizationDocumentStorage();
  const bytes = Buffer.from(`%PDF-1.7 Sevana isolated storage test ${crypto.randomUUID()}`);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const key = `ngo-verification/${crypto.randomUUID()}`;
  try {
    await adapter.put(key, bytes, { contentType: "application/pdf", sha256 });
    const metadata = await adapter.head(key);
    assert.equal(metadata.contentLength, bytes.length);
    assert.equal(metadata.sha256, sha256);
    assert.deepEqual(await adapter.get(key), bytes);
  } finally {
    await adapter.delete(key).catch(() => {});
  }
});
