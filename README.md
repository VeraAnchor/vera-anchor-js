# vera-anchor

Send someone a dataset, and let them check on their own machine that the files they received match the release you announced.

`vera-anchor` is the JavaScript SDK that builds the evidence for that check: a `bundle.json` that lists every file with its hash, and one digest that identifies the release. It runs locally, with no account. If you also want a public record, it can submit the evidence to [Hash Factory](https://hf.veraanchor.com) for registration and anchoring on Hedera. Part of the [Vera Anchor](https://veraanchor.com) ecosystem.

- **Create evidence:** [Quickstart](#quickstart-no-api-key-needed)
- **Send it to someone:** [Hand the result to someone else](#hand-the-result-to-someone-else)
- **Check files you received:** use [`@veraanchor/verifier`](https://www.npmjs.com/package/@veraanchor/verifier) for JavaScript or [`vera-anchor-verifier`](https://pypi.org/project/vera-anchor-verifier/) for Python
- **See both sides, start to finish:** [worked example, in Python](https://veraanchor.com/guides/dataset-handoff)

> **License:** Source-available under MIT with Commons Clause. See https://github.com/VeraAnchor/vera-anchor-js/blob/main/LICENSE.

## Installation

```bash
npm install vera-anchor
```

Requires Node.js with ESM support.

## Quickstart (no API key needed)

Generate a local evidence package for any directory — no account and no network required. Save this as `quickstart.mjs` and run `node quickstart.mjs`:

```js
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { executeDatasetAnchorLocalOnly } from "vera-anchor";

const root = await mkdtemp(join(tmpdir(), "vera-anchor-"));
await writeFile(join(root, "hello.txt"), "hello world");
await writeFile(join(root, "data.json"), '{"x": 1}');

const result = await executeDatasetAnchorLocalOnly({
  identity: {
    dataset_key: "my-org.demo.quickstart",
    program: "demo",
    version_label: "v1",
  },
  root_dir: root,
});

// Save the bundle outside the dataset directory so it does not become part of it.
const { bundle, bundle_digest } = result.local.evidence;
await writeFile("bundle.json", JSON.stringify(bundle, null, 2) + "\n");

console.log("bundle_digest:", bundle_digest);
```

This writes `bundle.json` to the current directory and prints the digest that identifies this release.

## Hand the result to someone else

1. **Send the files and `bundle.json` together.** Any file transfer works.
2. **Send the reference separately:** the dataset key, the `bundle_digest` and the list of files, through a channel the recipient already trusts. Anyone who can replace the files can also replace a digest that sits next to them.
3. **The recipient checks the delivery** on their own machine with the MIT-licensed verifier, [`@veraanchor/verifier`](https://www.npmjs.com/package/@veraanchor/verifier) (Node.js) or [`vera-anchor-verifier`](https://pypi.org/project/vera-anchor-verifier/) (Python 3.12+). They need neither this package nor an account.

[Hand someone a dataset they can check without you](https://veraanchor.com/guides/dataset-handoff) shows both sides with commands and expected output, including a changed file, a wrong release and an extra file. **That example uses the Python packages on both sides.** From JavaScript, use the quickstart above for the sender's part.

Before you send a bundle, read what is in it: file names, sizes and hashes, but not file contents. Regular files in the directory are included unless your rules exclude them, even hidden ones.

What a recipient can conclude:

- **Integrity:** the files they check match the bundle.
- **Expected release:** the bundle is the one you announced, but only if they compare it with the digest you sent separately.
- **Not covered by default:** whether the folder contains extra files. The verifier reads only the files the recipient lists; the worked example adds a folder check.
- **Not established:** that the data is true, who created or owns it, or when it existed. Local evidence carries no independent time.

## What it does

`vera-anchor` builds deterministic evidence packages on your machine composed of SHA3-512 hashes, Merkle proofs, bundle manifests, fingerprints, and receipts. It then optionally submits that evidence to Hash Factory for registration, HCS anchoring, publication, and certificate issuance.

Two operating modes:

- **Local only** — build evidence, inspect it, keep raw files private. No Hash Factory or Hedera network calls.
- **Local then submit** — build evidence locally, then submit the derived evidence package to Hash Factory.

Submitting sends the derived evidence, not your files: file names, sizes and hashes, plus the metadata and evidence pointer you provide. Planning an ingest anchor is different: `planIngestRemote` sends the request you pass it, including local paths and any inline `text` or `json` material.

## Dataset flow

For directory-backed datasets.

Dataset content identity is network-independent. The same canonical dataset produces the same bundle digest, dataset fingerprint, Merkle root, and evidence idempotency key regardless of whether it is later registered on Hedera testnet or mainnet.

For `register_and_anchor` operations, `hedera_network` identifies the target ledger and becomes part of the network-bound plan and receipt identity. For new integrations, explicitly provide either `"testnet"` or `"mainnet"` when submitting a dataset.

### Local only

Local-only dataset evidence is not bound to a Hedera network.

```js
import { executeDatasetAnchorLocalOnly } from "vera-anchor";

const result = await executeDatasetAnchorLocalOnly({
  identity: {
    dataset_key: "<org_id>.<program>.<name>",
    program: "my_program",
    version_label: "v1",
  },
  root_dir: "/path/to/dataset",
  evidence_pointer: "file:///path/to/dataset",
});

console.log(result.local.receipt);
console.log(result.local.evidence);
```

`evidence_pointer` is optional here and required when you submit. It is stored in the receipt and is part of `receipt_id`, so pass only a value you are willing to share; a `file://` URI of a local path discloses that path.

A local-only receipt does not contain `hedera_network`.

### Plan a dataset anchor

You can inspect the deterministic network-bound plan before submitting evidence:

```js
import { planDatasetAnchorRemote } from "vera-anchor";

const plan = await planDatasetAnchorRemote(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    mode: "register_and_anchor",
    identity: {
      dataset_key: "<org_id>.<program>.<name>",
      program: "my_program",
      version_label: "v1",
    },
    hedera_network: "testnet",
    issue_certificate: false,
  }
);

console.log(plan.hedera_network);
console.log(plan.plan_id);
console.log(plan.steps);
```

For an explicitly network-bound plan, testnet and mainnet produce distinct plan identities while leaving the underlying dataset content identity unchanged.

### Local then submit to Hash Factory

```js
import { executeDatasetAnchorLocalThenSubmit } from "vera-anchor";

const result = await executeDatasetAnchorLocalThenSubmit(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    identity: {
      dataset_key: "<org_id>.<program>.<name>",
      program: "my_program",
      version_label: "v1",
    },
    hedera_network: "testnet",
    root_dir: "/path/to/dataset",
    evidence_pointer: "file:///path/to/dataset",
    display_name: "My Dataset",
    publish_visibility: "unlisted",
    set_active: true,
    issue_certificate: false, // optional; omit to use server default behavior
  }
);

console.log(result.local.receipt);
console.log(result.remote.receipt);
console.log(result.remote.hedera_network);
```

Use `hedera_network: "mainnet"` only when you intend the registration and anchor operation to target Hedera mainnet.

The local evidence remains network-independent. The remote plan, registration, publication, and receipt are bound to the selected Hedera network.

### Verify

```js
import { verifyDatasetAnchorRemote } from "vera-anchor";

const result = await verifyDatasetAnchorRemote(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    receipt,  // from a previous run
    bundle,   // from a previous run
    root_dir: "/path/to/dataset", // optional local consistency check
  }
);

console.log(result.receipt_verify?.ok);
console.log(result.bundle_verify?.ok);
console.log(result.local_verify?.ok);
```

Network-bound receipts carry their Hedera network identity inside the receipt. The network does not need to be supplied separately when verifying an existing receipt.

## Client configuration

`HfLocalClientConfig` fields that control how requests are sent:

- `baseUrl` must use `https`. Plain `http` is accepted only for a loopback host (`localhost`, `::1`, `127.0.0.0/8`), for local development. Any other `http` URL throws `Error("normalizeBaseUrl_insecure_base_url")`, because the API key would be sent in clear text.
- `allowInsecureHttp` (default `false`) permits plain `http` to any host. Set it only on a network you trust, for example a private test cluster. It must be a boolean; any other value throws `Error("postJson_invalid_allow_insecure_http")`.
- `timeoutMs` (default `30000`) limits each request. On expiry the call throws `HfLocalClientError` with code `HF_REQUEST_TIMEOUT`.
- Redirects are never followed. A `3xx` response throws `HfLocalClientError` with code `HF_REDIRECT_REJECTED`; point `baseUrl` at the final address instead.

```js
const config = {
  baseUrl: "http://hf.internal.test:8090",
  auth: { apiKey: process.env.HF_API_KEY },
  allowInsecureHttp: true,
  timeoutMs: 10_000,
};
```

## Dataset network identity

Vera Anchor intentionally separates dataset content identity from ledger operation identity.

Network-independent dataset evidence includes:

- file hashes
- Merkle root
- bundle manifest
- bundle digest
- dataset fingerprint
- evidence idempotency key

Network-bound operation evidence includes:

- explicit anchor plan
- Hedera network
- registration and publication
- network-bound receipt

This allows the same dataset content to retain the same deterministic fingerprint across testnet and mainnet while still producing unambiguous records of where each anchor operation occurred.

## Ingest flow

For generic evidence objects — `file_set`, `file`, `text`, or `json`.

Ingest content identity is network-independent. The same canonical material produces the same item hashes, canonical leaf hashes, Merkle root, bundle digest, fingerprint, and evidence idempotency key regardless of whether it is later anchored on Hedera testnet or mainnet.

For `register_and_anchor` operations, `hedera_network` identifies the target ledger and becomes part of the explicit network-bound plan and final receipt identity. For new integrations, explicitly provide either `"testnet"` or `"mainnet"` when planning or submitting an ingest anchor.

For submit flows, use an org-scoped ingest domain:

```text
hf:ingest|org:<org_uuid>
```

`evidence_pointer` is always the caller's value, for every material kind (`file_set`, `file`, `text`, `json`). The SDK never derives one from `material.path` or `material.root_dir`. Local-only runs may omit it: the receipt then has no `pointers` block and its `receipt_id` does not depend on the directory the files were read from. `executeIngestLocalThenSubmit` requires it and throws `EVIDENCE_POINTER_REQUIRED` before any request is sent when it is missing or blank. Any non-empty string of at most 2048 characters is accepted (`s3://...`, `urn:...`, `file://...`). The pointer is written into the receipt, is part of `receipt_id`, and is sent to Hash Factory on submit, so choose a value you are willing to disclose; an absolute `file://` path reveals local directory names.

### Local only

```js
import { ingest } from "vera-anchor";

const result = await ingest.executeIngestLocalOnly({
  request: {
    mode: "merkle_only",
    identity: {
      object_key: "my_object",
      object_kind: "file_set",
      program: "my_program",
      version_label: "v1",
    },
    material: {
      kind: "file_set",
      root_dir: "/path/to/input",
      rules: { follow_symlinks: false },
    },
    evidence_pointer: "file:///path/to/input",
  },
});
```

Local-only ingest evidence and the local receipt are not bound to a Hedera network.

### Plan an ingest anchor

You can inspect the explicit network-bound plan before submitting evidence:

```js
import { ingest } from "vera-anchor";

const plan = await ingest.planIngestRemote(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    mode: "register_and_anchor",
    identity: {
      object_key: "my_object",
      object_kind: "file_set",
      program: "my_program",
      version_label: "v1",
    },
    material: {
      kind: "file_set",
      root_dir: "/path/to/input",
      rules: { follow_symlinks: false },
    },
    domain: "hf:ingest|org:<org_uuid>",
    proof_date: "2026-09-09",
    hedera_network: "testnet",
    issue_certificate: false,
  }
);

console.log(plan.hedera_network);
console.log(plan.plan_id);
console.log(plan.steps);
```

Explicit testnet and mainnet plans have distinct network-bound plan identities while leaving the underlying Ingest content evidence unchanged.

### Local then submit

```js
import { ingest } from "vera-anchor";

const result = await ingest.executeIngestLocalThenSubmit(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    request: {
      mode: "register_and_anchor",
      identity: {
        object_key: "my_object",
        object_kind: "file_set",
        program: "my_program",
        version_label: "v1",
      },
      material: {
        kind: "file_set",
        root_dir: "/path/to/input",
        rules: { follow_symlinks: false },
      },
      evidence_pointer: "file:///path/to/input",
      domain: "hf:ingest|org:<org_uuid>",
      proof_date: "2026-03-23",
      hedera_network: "testnet",
      issue_certificate: false, // optional; omit to use server default behavior
    },
  }
);
```

The local evidence and local pre-submit receipt remain network-independent. The remote result and final receipt are bound to the selected Hedera network.

### Verify

```js
import { ingest } from "vera-anchor";

const result = await ingest.verifyIngestRemote(
  {
    baseUrl: "https://hfapi.veraanchor.com",
    auth: { apiKey: process.env.HF_API_KEY },
  },
  {
    receipt, // from a previous anchored run
    bundle,  // from a previous run
    root_dir: "/path/to/input", // optional local file_set consistency check
  },
  {
    hederaNetwork: "testnet",
  }
);

console.log(result.receipt_verify?.ok);
console.log(result.bundle_verify?.ok);
console.log(result.artifact_binding?.ok);
console.log(result.network_binding?.ok);
console.log(result.local_verify?.ok);
```

The third argument is optional. When `hederaNetwork` is supplied, the SDK sends it as the HF verification network selector. HF then verifies that the network-bound receipt agrees with that requested network. The selector does not become part of the bundle or content evidence.

## Ingest network identity

Vera Anchor intentionally separates Ingest content evidence from ledger operation identity.

Network-independent Ingest evidence includes:

- item content hashes
- canonical ingest leaf hashes
- Merkle root
- bundle manifest and bundle digest
- fingerprint
- evidence idempotency key
- local receipt

Network-bound operation evidence includes:

- explicit `register_and_anchor` plan
- Hedera network
- anchor and publication records
- final network-bound receipt

This lets identical canonical content retain the same deterministic evidence across testnet and mainnet while producing unambiguous records of where each ledger operation occurred.

## Example scripts

Runnable example scripts are in the [GitHub repository](https://github.com/VeraAnchor/vera-anchor-js/tree/main/scripts). They are not part of the installed package, so run them from a checkout after `npm ci` and `npm run build`:

| Script | Description |
|---|---|
| `scripts/example-dataset-local-only.mjs` | Local-only dataset evidence generation |
| `scripts/example-dataset-local-submit.mjs` | Local build + network-bound submit to Hash Factory |
| `scripts/example-dataset-verify.mjs` | Verify a dataset receipt and bundle |
| `scripts/example-ingest-local-only.mjs` | Local-only, network-independent ingest evidence generation |
| `scripts/example-ingest-local-submit.mjs` | Local evidence + explicit network-bound plan and submit to Hash Factory |
| `scripts/example-ingest-verify.mjs` | Verify receipt, bundle, artifact binding, network binding, and optional local material |

Run a dataset submit example:

```bash
HF_API_KEY=your_key \
HF_BASE_URL=https://hfapi.veraanchor.com \
TEST_HEDERA_NETWORK=testnet \
TEST_ROOT_DIR=/path/to/dataset \
TEST_DATASET_KEY=<org_id>.<program>.<name> \
TEST_EVIDENCE_POINTER=s3://your-bucket/path \
TEST_ISSUE_CERTIFICATE=false \
node scripts/example-dataset-local-submit.mjs
```

`TEST_HEDERA_NETWORK` must be either `testnet` or `mainnet`.

The dataset submit example checks that:

- the anchor plan identifies the requested Hedera network;
- local and remote dataset fingerprints match;
- local and remote bundle digests match;
- local and remote Merkle roots match;
- the remote response and receipt identify the requested network;
- returned Core dataset and version identities agree with the requested network;
- the local hash-only receipt remains network-independent.

Run a dataset verify example:

```bash
HF_API_KEY=your_key \
HF_BASE_URL=https://hfapi.veraanchor.com \
TEST_RECEIPT_PATH=./vera_anchor_dataset_receipts/latest/remote-receipt.json \
TEST_BUNDLE_PATH=./vera_anchor_dataset_receipts/latest/remote-bundle.json \
TEST_EXPECTED_HEDERA_NETWORK=testnet \
node scripts/example-dataset-verify.mjs
```

`TEST_EXPECTED_HEDERA_NETWORK` is optional. When supplied, the example checks the receipt's network before performing remote verification.

Run a local-only dataset example:

```bash
TEST_ROOT_DIR=/path/to/dataset \
TEST_DATASET_KEY=<org_id>.<program>.<name> \
TEST_EVIDENCE_POINTER=file:///path/to/dataset \
node scripts/example-dataset-local-only.mjs
```

`TEST_HEDERA_NETWORK` may optionally be supplied to the local-only example as a future submit target, but it is not incorporated into local evidence or the local hash-only receipt.

Run an ingest submit example:

```bash
HF_API_KEY=your_key \
HF_BASE_URL=https://hfapi.veraanchor.com \
TEST_OBJECT_KIND=file_set \
TEST_OBJECT_KEY=my_object \
TEST_PROGRAM=my_program \
TEST_VERSION_LABEL=v1 \
TEST_ROOT_DIR=/path/to/input \
TEST_DOMAIN='hf:ingest|org:<org_uuid>' \
TEST_HEDERA_NETWORK=testnet \
TEST_EVIDENCE_POINTER=file:///path/to/input \
TEST_ISSUE_CERTIFICATE=false \
node scripts/example-ingest-local-submit.mjs
```

`TEST_HEDERA_NETWORK` is required by the ingest submit example and must be either `testnet` or `mainnet`. Use `mainnet` only when you intend the example to create a mainnet ledger operation.

The ingest submit example checks that:

- the explicit plan identifies the requested Hedera network;
- local and remote fingerprints match;
- local and remote bundle digests match;
- local and remote Merkle roots match;
- the remote result and final receipt identify the requested network;
- any returned Core network claims agree with the requested network;
- the local pre-submit receipt remains network-independent.

The submit example writes both per-run artifacts and a `latest` directory:

```text
remote-plan.json
local-receipt.json
local-evidence.json
remote-receipt.json
remote-bundle.json
remote-payload.json
run-meta.json
```

Run an ingest verify example:

```bash
HF_API_KEY=your_key \
HF_BASE_URL=https://hfapi.veraanchor.com \
TEST_RECEIPT_PATH=./vera_anchor_ingest_receipts/latest/remote-receipt.json \
TEST_BUNDLE_PATH=./vera_anchor_ingest_receipts/latest/remote-bundle.json \
TEST_EXPECTED_HEDERA_NETWORK=testnet \
node scripts/example-ingest-verify.mjs
```

`TEST_EXPECTED_HEDERA_NETWORK` is optional. When supplied, `TEST_RECEIPT_PATH` is required and the SDK forwards the expected network to HF verification. The example requires the returned `network_binding` result to confirm that the receipt and requested network match.

For local-only Ingest generation, `TEST_HEDERA_NETWORK` may optionally be supplied as a future submit target. It is shown in the script output but is deliberately not passed into local evidence generation or incorporated into the local receipt.

## Hash Factory

[hf.veraanchor.com](https://hf.veraanchor.com) — live deployment.

The Vera Anchor Hash Factory is the web interface where users onboard, manage evidence packages, register and anchor datasets, view HCS anchors, and receive supported HTS certificate NFTs on Hedera.

## License

Source-available under the MIT License with Commons Clause. Commercial resale of the software itself is restricted. Full license text:

https://github.com/VeraAnchor/vera-anchor-js/blob/main/LICENSE