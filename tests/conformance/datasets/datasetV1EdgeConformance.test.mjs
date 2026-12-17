// ============================================================================
// File: tests/conformance/datasets/datasetV1EdgeConformance.test.mjs
// Version: 1.0.0-dataset-v1-edge-conformance | 2026-12-16
// Purpose:
//   Shared dataset v1 edge-case vectors. The vector file is byte-identical
//   in vera-anchor-js, vera-anchor-py, vera-anchor-verifier and
//   vera-anchor-verifier-py; the pinned SHA-256 keeps the copies in step.
// Notes:
//   - Runs against the built SDK distribution using Node's native test runner.
//   - "sources" vectors are verifier-only and are skipped here.
// ============================================================================

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { verifyDatasetBundle, verifyDatasetReceipt } from "../../../dist/datasets/verifier.js";
import { executeAnchor } from "../../../dist/datasets/workflow.js";
import {
  parseAnchorExecuteRequestV1,
  parseAnchorSubmitRequestV1,
} from "../../../dist/datasets/validators.js";

const VECTOR_SHA256 = "df3986b1636bd363746bd019c37296324885a25537c4021d51e6cfb06169de08";
const raw = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "v1", "dataset-v1-edge-vectors.json"),
  "utf8",
);
const vectors = JSON.parse(raw);

function verdict(fn) {
  try {
    return fn().ok ? "accept" : "reject";
  } catch {
    return "reject";
  }
}

async function materialize(files) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "va-edge-"));
  for (const file of files) {
    const target = path.join(root, ...file.name.split("/"));
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, Buffer.from(file.content_base64, "base64"));
  }
  return root;
}

describe("Dataset v1 edge-case vectors", () => {
  test("vector file is the shared copy", () => {
    const digest = crypto.createHash("sha256").update(raw.replace(/\r\n?/g, "\n"), "utf8").digest("hex");
    assert.equal(digest, VECTOR_SHA256);
    assert.equal(vectors.vector_schema, "vera.dataset.edge-conformance.v1");
  });

  for (const v of vectors.cases) {
    if (v.kind === "sources") continue;

    test(`${v.case_id} (${v.topic}): ${v.expect}`, async () => {
      switch (v.kind) {
        case "bundle":
          assert.equal(verdict(() => verifyDatasetBundle(v.bundle)), v.expect);
          return;
        case "receipt":
          assert.equal(verdict(() => verifyDatasetReceipt(v.receipt)), v.expect);
          return;
        case "execute_request":
        case "submit_request": {
          const parse = v.kind === "execute_request" ? parseAnchorExecuteRequestV1 : parseAnchorSubmitRequestV1;
          if (v.expect === "reject") {
            assert.throws(() => parse(v.body));
            return;
          }
          const parsed = parse(v.body);
          if ("dataset_visibility" in v.expected) {
            assert.equal(parsed.dataset_visibility ?? null, v.expected.dataset_visibility);
          }
          return;
        }
        case "scan":
        case "execute": {
          const root = await materialize(v.input.files);
          try {
            const run = () => executeAnchor({ mode: "hash_only", identity: v.input.identity, root_dir: root });
            if (v.expect === "reject") {
              await assert.rejects(run, (err) => !v.error_code || err?.code === v.error_code);
              return;
            }
            const r = await run();
            assert.deepEqual(
              {
                dataset_key: r.dataset_key,
                dataset_fingerprint: r.dataset_fingerprint,
                bundle_digest: r.bundle_digest,
                merkle_root: r.merkle_root,
                idempotency_key: r.idempotency_key,
                path_order: r.bundle.files.map((f) => f.path_rel),
              },
              v.expected,
            );
          } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
          }
          return;
        }
        default:
          assert.fail(`unknown vector kind ${v.kind}`);
      }
    });
  }
});
