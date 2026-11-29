# Phase 2.9.2 — private NGO document storage

## Provider and fail-closed behavior

The backend uses the official AWS SDK for JavaScript v3 S3 client against the Cloudflare R2 S3 endpoint. It does not issue public object URLs or fall back to disk. The runtime adapter initializes only when `ORGANIZATION_DOCUMENT_STORAGE_PROVIDER=r2` and all required server environment variables validate. Keep these values in the process secret manager or deployment secret store; do not put them in frontend variables, source control, logs, or browser storage.

Required server configuration:

```text
ORGANIZATION_DOCUMENT_STORAGE_PROVIDER=r2
R2_ACCOUNT_ID=<Cloudflare account ID>
R2_ACCESS_KEY_ID=<bucket-scoped S3 access key ID>
R2_SECRET_ACCESS_KEY=<bucket-scoped S3 secret>
R2_BUCKET_NAME=<private bucket name>
R2_ENDPOINT=https://<Cloudflare account ID>.r2.cloudflarestorage.com
R2_REGION=auto
CLAMAV_HOST=<private reachable clamd hostname or IP>
CLAMAV_PORT=3310
CLAMAV_TIMEOUT_MS=10000
```

To provision: use an organization controlled Cloudflare account, enable R2, create a dedicated Standard bucket with public development disabled, then create an Object Read & Write token scoped to that bucket. Store the Access Key ID and secret once in the server secret store. Configure the account-specific endpoint and region `auto`. Verify bucket public access remains disabled and access logs/Cloudflare account monitoring are enabled where available. The token's secret is displayed only at creation. Cloudflare documents account endpoints, bucket scope and permissions in its [R2 S3 setup](https://developers.cloudflare.com/r2/get-started/s3/) and [R2 token documentation](https://developers.cloudflare.com/r2/api/tokens/).

Rotate credentials by creating a second bucket-scoped token, updating the application secret store, restarting/redeploying through the normal approved operational process, checking the storage health endpoint/readiness, and then revoking the old token. Never paste credentials into chat, logs, source files, or frontend build variables.

## Upload and document controls

Uploads are limited to 10 MiB and signature-detected PDF/JPEG/PNG/WEBP. The client filename is not accepted as an object key. Each key is a server-generated random UUID under `ngo-verification/`; R2 `If-None-Match: *` prevents overwriting. SHA-256 and size are persisted and compared again after retrieval. Objects stay private and are streamed through authenticated organization/admin routes. Only active organization OWNER/ADMIN context can upload or retrieve; cross-organization requests use the database document owner and return no document. Platform-admin document routes remain separately protected by the platform-admin middleware.

New uploads are quarantined, then marked clean only after ClamAV returns its documented successful `INSTREAM` result. Infected content is rejected; scanner timeout, bad response, or unavailability remains quarantined. Only clean documents may be seen by platform reviewers, reviewed, or used for application submission. Submission also checks R2 bucket health and requires a clean registration proof. Replacement creates a new version and object; prior versions remain in storage as `SUPERSEDED`. No automatic deletion is performed. Document event history is append-only through application endpoints and does not store bytes.

ClamAV is an independent private deployment dependency. The integration uses ClamD NUL-framed `INSTREAM` and `VERSION` commands. ClamAV's TCP protocol is not encrypted or authenticated; expose it only on loopback or a trusted private network. Run current signatures, monitor daemon availability and disk/signature health, and alert on quarantine backlog. Scanner failure never means clean.

## Upload limits, cost, monitoring and retention

The API limits upload request bodies to 10 MiB and to 20 uploads per source IP per 15-minute window. The R2 client uses two SDK attempts and a 15-second request timeout. Unique conditional puts make retries fail without replacing an earlier object. Operations should monitor application upload/scan outcomes and quarantine age, database document counts/bytes, R2 billing and bucket health; database byte totals cannot account for unreferenced provider objects. Alert before account budget limits and reconcile objects only through a separately reviewed retention process.

Cloudflare's current R2 pricing page lists a monthly Standard free allowance of 10 GB-month, 1 million Class A requests and 10 million Class B requests; egress is free. Standard overage is listed as $0.015/GB-month, $4.50/million Class A, and $0.36/million Class B. Infrequent Access has retrieval charges and is outside the free tier. Allowances are account-wide and may be shared with other buckets; actual charges depend on account usage and billing settings. Check the [current R2 pricing page](https://developers.cloudflare.com/r2/pricing/) before enabling uploads or choosing a storage class.

Verification documents are not automatically deleted. Define a records-retention schedule with legal/operations owners before adding deletion. Recovery should use provider versioning/backup features and periodic restore drills; this code does not claim backup or retention configuration is verified. `DeleteObject` exists only as an adapter operation and no user-facing deletion endpoint is provided.

## Optional real R2 smoke test

No live credentials or bucket are required for normal tests. When a dedicated private test bucket is provisioned, configure the R2 variables above for that test process and set `R2_INTEGRATION_TESTS=1`. The opt-in test refuses any bucket whose name does not begin `sevana-test-`, writes one random object under its test-only prefix, checks head/get/checksum, and deletes only that generated test key. Do not run it with a production or document bucket. No successful real-provider verification is claimed until the smoke test passes with the bucket's public-access settings independently checked.

## Current configuration status

The development environment inspected for Phase 2.9.2 had no R2 variables in `.env`, `.env.test`, or the process environment, and no running ClamAV daemon. No private upload or malware scan has been performed. Keep submission fail-closed until both R2 and ClamAV are configured and operational.
