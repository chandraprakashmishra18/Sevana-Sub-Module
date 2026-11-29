const net = require("node:net");

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

function createClamAvScanner({ env = process.env, connect = net.createConnection } = {}) {
  const host = env.CLAMAV_HOST;
  const port = Number(env.CLAMAV_PORT || 3310);
  const timeoutMs = Number(env.CLAMAV_TIMEOUT_MS || 10000);
  const configured = Boolean(host && Number.isInteger(port) && port > 0 && port <= 65535 && Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 60000);

  function command(payload, { stream = false } = {}) {
    if (!configured) return Promise.reject(Object.assign(new Error("ClamAV is unavailable."), { code: "SCANNER_UNAVAILABLE" }));
    return new Promise((resolve, reject) => {
      const socket = connect({ host, port });
      const chunks = [];
      let settled = false;
      const finish = (error, response) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error) reject(error); else resolve(response);
      };
      socket.setTimeout(timeoutMs, () => finish(Object.assign(new Error("ClamAV timed out."), { code: "SCAN_TIMEOUT" })));
      socket.on("error", () => finish(Object.assign(new Error("ClamAV is unavailable."), { code: "SCANNER_UNAVAILABLE" })));
      socket.on("data", (chunk) => {
        chunks.push(chunk);
        const response = Buffer.concat(chunks).toString("utf8");
        if (response.includes("\0")) finish(null, response.replace(/\0+$/, ""));
        else if (response.includes("\n")) finish(null, response.trim());
      });
      socket.on("connect", () => {
        if (!stream) { socket.write(payload); return; }
        socket.write(Buffer.from("zINSTREAM\0"));
        for (let offset = 0; offset < payload.length; offset += 64 * 1024) {
          const piece = payload.subarray(offset, Math.min(offset + 64 * 1024, payload.length));
          const size = Buffer.alloc(4); size.writeUInt32BE(piece.length); socket.write(size); socket.write(piece);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }

  return {
    isConfigured: () => configured,
    async healthCheck() {
      try { return (await command(Buffer.from("zPING\0"))).trim() === "PONG"; } catch { return false; }
    },
    async scan(bytes) {
      if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_DOCUMENT_BYTES) return { status: "FAILED", failureCode: "INVALID_DOCUMENT" };
      if (!configured) return { status: "UNAVAILABLE", failureCode: "SCANNER_UNAVAILABLE", scannerName: "ClamAV" };
      try {
        let version = null;
        try { version = (await command(Buffer.from("zVERSION\0"))).trim().slice(0, 120) || null; } catch { /* scan can still succeed; record version unavailable */ }
        const result = (await command(bytes, { stream: true })).trim();
        if (/:\s+OK$/.test(result)) return { status: "CLEAN", scannerName: "ClamAV", scannerVersion: version };
        if (/:\s+.+ FOUND$/.test(result)) return { status: "INFECTED", scannerName: "ClamAV", scannerVersion: version, failureCode: "MALWARE_DETECTED" };
        return { status: "UNAVAILABLE", scannerName: "ClamAV", scannerVersion: version, failureCode: "INVALID_SCANNER_RESPONSE" };
      } catch (error) {
        return { status: "UNAVAILABLE", scannerName: "ClamAV", failureCode: error.code === "SCAN_TIMEOUT" ? "SCAN_TIMEOUT" : "SCANNER_UNAVAILABLE" };
      }
    },
  };
}

let scanner = createClamAvScanner({ env: process.env.NODE_ENV === "test" ? {} : process.env });
function configureOrganizationDocumentScanner(adapter) {
  if (!adapter || typeof adapter.scan !== "function") throw new TypeError("Document scanner must implement scan.");
  scanner = adapter;
}
function getOrganizationDocumentScanner() { return scanner; }
function getScannerStatus() { return { configured: typeof scanner.isConfigured === "function" ? scanner.isConfigured() : true, provider: "clamav" }; }

module.exports = { createClamAvScanner, configureOrganizationDocumentScanner, getOrganizationDocumentScanner, getScannerStatus };
