# Phase 2.9 NGO onboarding and operational readiness

## Database changes

Migration `20261205120000_ngo_onboarding_readiness` is additive. It adds the onboarding lifecycle and document review enums, legal/operational profile fields, immutable verification history, document metadata, and an optional organization scope on in-app notifications. Existing `Organization.verificationStatus` values are backfilled into `onboardingStatus`; no user or personal records are copied or removed.

The migration has not been applied as part of this change. PostgreSQL at `127.0.0.1:5432` was not responding during verification. Apply it only through Prisma migration deployment after independently confirming `backend/.env.test` resolves to `sevana_isolated_test` and that its live `current_database()`, server address and port match the isolated target. Never point deployment at `sevana_community`.

## Onboarding and review

Organization owners and admins can edit a draft, view the status/history, check readiness, upload a registration proof/supporting file, and submit. The server accepts only explicit PDF, JPEG, PNG and WEBP signatures up to 10 MiB; it ignores filenames and browser MIME claims, assigns opaque UUID keys, and stores metadata only in PostgreSQL. `storageKey` is never returned by API responses.

The lifecycle is enforced as follows:

* `NOT_SUBMITTED` -> `DRAFT` on profile/document activity.
* `DRAFT` or `ACTION_REQUIRED` -> `SUBMITTED` by the organization.
* `SUBMITTED` -> `UNDER_REVIEW` or `ACTION_REQUIRED` by a platform administrator.
* `UNDER_REVIEW` -> `ACTION_REQUIRED`, `APPROVED` or `REJECTED` by a platform administrator.
* `APPROVED` -> `SUSPENDED` by a platform administrator.

Decision requests require a reason, use live database platform roles, prevent an administrator who is a member of the organization from reviewing that organization, and write a verification event, admin audit row and scoped in-app notification in one transaction. The old verification URL is a compatibility alias into the same transition handler.

## Private storage configuration blocker

The backend contains a private storage adapter interface and has no local/public filesystem fallback. `configurePrivateOrganizationDocumentStorage(adapter)` must be called by trusted deployment startup code with an encrypted, non-public provider implementing `put(key, bytes, metadata)` and `get(key)` (and preferably `delete(key)` for failed metadata writes). No such adapter/configuration is currently present. Therefore document uploads, document viewing and application submission return `503 PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE` without storing bytes or metadata. No production document handling can be claimed complete until a private provider is configured and verified.

Compatible implementations include a private Amazon S3 bucket, Google Cloud Storage bucket, or Azure Blob private container. The repository currently has no corresponding SDK dependency or provider configuration. Deployment requirements are server-side credentials or managed identity, account/project and region, bucket/container, an opaque key prefix, and an optional customer-managed encryption key reference. Enforce block-public-access / public-access-prevention / disabled anonymous blob access, least-privilege identity scoped to the storage resource, TLS and encryption at rest, access logging, retention/recovery policy, and malware scanning before documents can be reviewed. Keep credentials out of frontend configuration and never return provider URLs. Provider security controls are documented by [AWS S3 Block Public Access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html), [Google uniform bucket-level access](https://docs.cloud.google.com/storage/docs/uniform-bucket-level-access) and [public access prevention](https://docs.cloud.google.com/storage/docs/public-access-prevention), and [Microsoft secure Blob Storage](https://learn.microsoft.com/en-us/azure/storage/blobs/secure-blobs).

## Readiness and payments

Readiness lists unmet profile, Sevana verification, owner/admin, accepted registration document, private storage, campaign, external provider, and payment activation requirements individually. External provider readiness remains pending because sandbox certification is incomplete; payment activation is explicitly disabled. Sevana approval does not activate payment collection, refunds, transfers or settlements.

## Verification

`organization-onboarding-postgres.integration.test.js` performs real HTTP and database assertions only after checking `.env.test`, live database name/address/port, distinct database OID versus `sevana_community`, and migration history. It intentionally fails closed if any check fails. Its synthetic fixtures remain in the isolated database for repeatable auditability.
