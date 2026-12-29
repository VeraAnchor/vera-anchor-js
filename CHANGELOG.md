# Changelog

All notable changes to `vera-anchor` will be documented here.

## [Unreleased]

### Breaking changes

- Ingest no longer derives a default `evidence_pointer` from `material.path`
  (`file`) or `material.root_dir` (`file_set`). The pointer is the caller's
  value or absent. The 0.3.0 entries about the default evidence pointer applied
  to Datasets only; Ingest kept the `file://<absolute path>` default until this
  change.
- `executeIngestLocalThenSubmit` without an `evidence_pointer` now throws
  `EVIDENCE_POINTER_REQUIRED` (`evidence_pointer_required_for_submit`) for
  `file` and `file_set` material before any request is sent, as it already did
  for `text` and `json`.
- `executeIngestLocalOnly` without an `evidence_pointer` returns a receipt with
  no `pointers` block for `file` and `file_set` material. Its `receipt_id`
  differs from the one 0.3.0 produced for the same files and no longer depends
  on the directory.

### Security

- An absolute local path no longer reaches an Ingest receipt or the
  `/v1/ingest/submit` request body unless the caller supplies it.

### Unchanged

- Explicit pointers, including `file://` values, are kept as given (trimmed).
  Passing the earlier `file://<absolute path>` value explicitly reproduces the
  0.3.0 receipt.
- Fingerprint, bundle digest, Merkle root and evidence idempotency key do not
  depend on the pointer and are unchanged. Receipts already issued keep
  verifying.
- Resubmitting evidence that was submitted before with a different pointer is
  not a duplicate of the earlier submission: the receipt differs. To repeat an
  earlier submission, pass the pointer used then.

### Added

- Ingest evidence-pointer regression coverage
  (`tests/conformance/ingest/evidencePointer.test.mjs`), sharing synthetic
  inputs and expected receipt identities with the Python SDK.

## [0.3.0] — 2026-12-17

### Breaking changes

- Dataset evidence parsing is stricter: non-canonical `path_rel` (including
  control characters and a drive prefix), unordered or duplicate leaves,
  string `follow_symlinks`/`redact_paths`, and numeric strings in `bytes`,
  `merkle.leaf_count`, `summary.file_count`, `summary.total_bytes` and receipt
  `evidence.file_count`/`total_bytes` are rejected. Requests keep accepting
  `"true"`/`"false"` and numeric strings, like the Hash Factory gateway.
- `postJson` (all remote calls) requires `https` unless the host is loopback or
  `allowInsecureHttp: true` is set, and times out after `timeoutMs` (default
  30000).
- Redirects are no longer followed; a `3xx` response throws
  `HfLocalClientError` with code `HF_REDIRECT_REJECTED`.
- The local-only receipt has no default evidence pointer (was
  `file://<root_dir>`), so its `receipt_id` differs when no pointer is given.
- The scanner skips forbidden, dangling and escaping symlinks with a reason
  instead of aborting, and fails on names with control characters or a drive
  prefix.
- `submitDatasetAnchorRemote` throws `EVIDENCE_MISMATCH` before sending
  evidence that does not verify locally.

### Security

- `verifyDatasetBundle` recomputes every `leaf_hash` from `path_rel`/`path_hash`,
  `bytes` and `sha3_512` and builds the Merkle root from the recomputed leaves
  (parity with the Hash Factory server verifier v1.1). Previously an altered
  `sha3_512` or `bytes` with a stale `leaf_hash` verified as ok.
- Dataset bundle parsing rejects `path_rel` values that are not already in
  `posix_rel_no_dotdot` form (`../x`, `a/../b`, `/abs`, `./x`, `a//b`, `a\b`,
  NUL, `.`).
- Dataset bundle parsing requires non-redacted `path_rel` values to be strictly
  ascending (UTF-16 code unit order), rejecting reordered or duplicated leaves.
- Dataset bundle parsing requires `bytes` to be a JSON number and requires the
  path variant to match `rules.redact_paths`.
- The Dataset scanner fails with `PATH_DUPLICATE` when two files normalise to
  the same `path_rel` (for example `a\b.txt` and `a/b.txt`).
- Paths with control characters (U+0000-U+001F, U+007F) or a drive prefix
  (`^[A-Za-z]:`) are rejected by the scanner (`PATH_INVALID`) and by bundle
  parsing.
- `follow_symlinks` and `redact_paths` in bundle and receipt rules must be JSON
  booleans (the string `"false"` is rejected).
- `submitDatasetAnchorRemote` verifies the evidence locally and throws
  `EVIDENCE_MISMATCH` without sending anything if it does not verify.
- `postJson` requires an `https` base URL except for loopback hosts and applies
  a request timeout (`HfLocalClientConfig.timeoutMs`, default 30000;
  `HF_REQUEST_TIMEOUT` on expiry).
- `postJson` never follows redirects (`redirect: "error"`); any `3xx` response
  becomes `HF_REDIRECT_REJECTED`, so the API key reaches only the configured
  host.
- Evidence counts (`merkle.leaf_count`, `summary.file_count`,
  `summary.total_bytes`, receipt `evidence.file_count`/`total_bytes`) must be
  JSON integers, like `bytes`.
- The local-only receipt no longer embeds `file://<root_dir>` as its evidence
  pointer; the pointer is the caller's value or omitted.

### Changed

- `path_rel` in bundles is read exactly as given (no trim), so bundles for file
  names with leading or trailing spaces verify.
- The scanner checks for a symlink before resolving it: forbidden, dangling or
  escaping links are skipped with a reason (`symlink_forbidden`,
  `symlink_target_unresolvable`, `symlink_escapes_root`) instead of aborting.
- Leaf `bytes` is the number of bytes actually hashed, not the size seen at
  scan time.
- `package.json` gains `repository`, `homepage` and `bugs` (needed for npm
  provenance).

### Added

- `HfLocalClientConfig.allowInsecureHttp` (default `false`) permits plain
  `http` to any host.
- Optional `dataset_visibility` (`private`, `org`, `public`) on Dataset execute
  and submit requests and on `executeDatasetAnchorLocalThenSubmit`; allowed
  only with `register_and_anchor`. Matches the Hash Factory gateway.
- Shared edge-case conformance vectors
  (`tests/conformance/datasets/v1/dataset-v1-edge-vectors.json`), byte-identical
  across the JS and Python SDKs and verifiers.

### Fixed

- Package name is `vera-anchor` (was `vera-anchor-js` in this repository).
- `.gitignore` no longer ignores `*.json`; conformance vectors and
  `package-lock.json` are tracked, and `npm test` runs from a clean checkout.

## [0.2.0] — 2026-09-15

### Added

- Hedera network support for Dataset `register_and_anchor` planning,
  submission, receipts, and verification workflows.
- Hedera network support for Ingest `register_and_anchor` planning,
  submission, receipts, and verification workflows.
- Explicit `testnet` and `mainnet` ledger targeting for network-bound
  Dataset and Ingest operations.
- Dataset v1 golden-vector conformance tests covering deterministic evidence,
  hash-only receipts, network-bound plans, network-bound receipts, and receipt
  tamper detection.
- Ingest v1 golden-vector conformance tests covering JSON, text, file, and
  file-set evidence, deterministic receipts, artifact binding, and
  network-bound plan and receipt behavior.
- Cross-platform conformance-vector distribution integrity checks with
  LF/CRLF-stable SHA-256 manifests.
- Ingest path-normalization parity coverage for portable relative paths and
  fail-closed rejection of absolute paths, parent escapes, drive paths,
  control characters, and other unsafe path forms.
- Ingest remote network-boundary regression coverage exercising the real HTTP
  transport path and network propagation across plan, execute, submit, and
  verify operations.

### Changed

- Dataset and Ingest content evidence remains network-independent: canonical
  content retains the same hashes, Merkle roots, bundle digests, fingerprints,
  and evidence idempotency keys regardless of the eventual Hedera network.
- Explicit ledger plans and final remote receipts are now network-bound so
  otherwise identical testnet and mainnet operations have distinct operation
  identities.
- Local-only and local pre-submit receipts remain independent of Hedera
  network selection.
- Dataset and Ingest example scripts now validate requested Hedera network
  identity across planning, submission, returned receipts, and applicable
  Core response fields.
- Verification flows now support validating network-bound receipts without
  incorporating Hedera network identity into the underlying content evidence.

## [0.1.0] — 2026-04-06

### Added
- Initial public release
- Local-only dataset evidence generation (`example_dataset_local_only`)
- Local-then-submit dataset flow (`example_dataset_local_submit`)
- Remote dataset verification (`example_dataset_verify`)
- Local-only ingest evidence generation (`example_ingest_local_only`)
- Local-then-submit ingest flow (`example_ingest_local_submit`)
- Remote ingest verification (`example_ingest_verify`)
- Example scripts for all six flows