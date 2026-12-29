// ============================================================================
// File: tests/conformance/ingest/evidencePointer.test.mjs
// Version: 1.0.0-ingest-explicit-evidence-pointer | 2026-12-28
// Purpose:
//   Regression coverage for the Ingest evidence pointer: it is the caller's
//   value or absent, and is never derived from material.path or
//   material.root_dir.
// Notes:
//   - Runs against built dist with Node's native test runner.
//   - Uses a local HTTP capture server; no shared client mocks or real HF calls.
//   - Synthetic inputs and EXPECTED values are shared with the Python SDK
//     (tests/conformance/ingest/test_evidence_pointer.py).
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { buildIngestReceiptV1 } from "../../../dist/ingest/receipt.js";
import {
  executeIngestLocalOnly,
  executeIngestLocalThenSubmit,
} from "../../../dist/ingest/remote.js";
import {
  verifyIngestArtifactBinding,
  verifyIngestBundle,
  verifyIngestReceipt,
} from "../../../dist/ingest/verifier.js";

const API_KEY = "test-api-key";
const DOMAIN = "hf:ingest|org:11111111-1111-4111-8111-111111111111";
const PROOF_DATE = "2026-12-28";
const POINTER = "vera://ingest-conformance/evidence-pointer";

const EXPLICIT_POINTERS = Object.freeze([
  POINTER,
  "file:///synthetic/evidence/root",
  "s3://synthetic-bucket/evidence.json",
  "urn:example:synthetic:evidence-pointer",
  "inline://synthetic",
]);

const ABSENT_POINTERS = Object.freeze([
  ["null", null],
  ["empty", ""],
  ["spaces", "   "],
  ["tab-newline", "\t\n"],
]);

const KINDS = Object.freeze(["file", "file_set"]);
const LOCAL_MODES = Object.freeze(["hash_only", "merkle_only"]);

const FILES = Object.freeze({
  "report.txt": "synthetic report\n",
  "sub/data.csv": "a,b\n1,2\n",
  "empty.bin": "",
});

// merkle_only values produced by the Python SDK for the same synthetic inputs.
const EXPECTED = Object.freeze({
  file: Object.freeze({
    fingerprint:
      "4068a63a2950df0b3be8831df97152e5774b3771c47c77d4a67db7e833e7c8c1ea8d451c0390c9b31736ff3560810b7e167aa9748a0d426f4944ca01621fe71a",
    bundle_digest:
      "7a51861794cada0326ce640f8b0017ba2ba3d18fd2e1a7b8c59af7669fc031a7b8d6c218715f7b944f7b2a40482661b3ac863e61510cfd9dd22e226fd242d1f8",
    merkle_root:
      "e1a9f32181bfb23249b9c087718994259f4ae2b0f8e77118ce07de4e6223380abe98b12825f68205841d3858f10ecf537402cf291115b9d8625f505a381dbdca",
    idempotency_key:
      "0556bce5d51efa627211f9ca96d3577d9654f70613c252d0188b324f7f8ed5f2a4053dc4487d847f851de5479cb56eb26bf5fe5b92fef08b09be1f40b0dc4bdc",
    receipt_id_explicit:
      "dd9f173dae2595fb3328692bcea3083fb8417f81a1f4208c4f123dd1aa4c1641c2db5b333af34f797194e249e411cda2ebbcff51b390931f6895c2e17da4d7d0",
    receipt_id_no_pointer:
      "e906a97b0d8fdd5dbd8b311917c1953ef91571ca4fcf101953767d0c536214a525717a0cb516358daf5c7ee066fea1baf6439ffa0d7b566489b00f9354ba8ac7",
  }),
  file_set: Object.freeze({
    fingerprint:
      "20908d94f9b743af5a70f331f03454a078040af2f4b933889a83c2a23538cc0697344e0dd8dcb798a188d79fce4697ef0d4e6e5121b1b2335fdcb79f115de9ff",
    bundle_digest:
      "fb797fcb79067eb491cb6003b7e11636be8b379bf036122bca1f960c513cf048a9ef4d9352095ac3483eff0217501f0b2fe730aa2fd98ff50e3706b23de76532",
    merkle_root:
      "d7e10b04528846791dfe34f29efc8a0233fe7d910ecaeca16c2d4b8ff7c4134eafa9ba6ca7bef2fe337b972f843657752ce1aea967c96513bcd9be52e24740ce",
    idempotency_key:
      "b8caa270b5465b5720904a75a3a732494f9771ede9f668e4eeb6557ca3672728984eb7def9fd2a59e350537275e5a1512d3c6d2504835bbdba56c7ec976136fc",
    receipt_id_explicit:
      "aea78f79d2822663f3719eba458b5192ef85552b94289245124b36cfbee0d6e4b0f7ef293397dc48fd99bc3517b0fcc9598ca56c6bd84e876ac34b6fb2becfd3",
    receipt_id_no_pointer:
      "6fb69cae68f522ca7e7f496618d7f773f4e5457d662878c78a0d51920e4e630925be8cb663520806f14bc58299199c3cf4cba67fc641999c4b0f9e45c92ae0d4",
  }),
});

const requests = [];
let server;
let baseUrl;
let workDir;
let roots;

function config() {
  return {
    baseUrl,
    auth: {
      apiKey: API_KEY,
    },
  };
}

function identity(kind) {
  return {
    object_key: `conformance.evidence-pointer.${kind.replace("_", "-")}.v1`,
    object_kind: kind,
    program: "conformance",
    version_label: "v1",
  };
}

function materialAt(kind, root) {
  if (kind === "file_set") {
    return {
      kind: "file_set",
      root_dir: root,
      rules: { follow_symlinks: false },
    };
  }

  return {
    kind: "file",
    path: path.join(root, "report.txt"),
  };
}

// `pointer` is passed through only when the caller supplies the argument, so
// "omitted" and "null" stay distinct cases.
function localRequest(kind, root, mode, ...pointer) {
  return {
    mode,
    identity: identity(kind),
    material: materialAt(kind, root),
    ...(pointer.length > 0 ? { evidence_pointer: pointer[0] } : {}),
  };
}

function submitRequest(kind, root, ...pointer) {
  return {
    ...localRequest(kind, root, "register_and_anchor", ...pointer),
    domain: DOMAIN,
    proof_date: PROOF_DATE,
    hedera_network: "testnet",
    issue_certificate: false,
  };
}

const INLINE_MATERIALS = Object.freeze({
  text: Object.freeze({
    kind: "text",
    text: "synthetic text",
    media_type: "text/plain",
  }),
  json: Object.freeze({
    kind: "json",
    value: Object.freeze({ synthetic: true }),
  }),
});

function inlineSubmitRequest(kind, ...pointer) {
  return {
    mode: "register_and_anchor",
    identity: identity(kind),
    material: INLINE_MATERIALS[kind],
    ...(pointer.length > 0 ? { evidence_pointer: pointer[0] } : {}),
    domain: DOMAIN,
    proof_date: PROOF_DATE,
    hedera_network: "testnet",
    issue_certificate: false,
  };
}

async function runLocal(request) {
  const result = await executeIngestLocalOnly({ request });
  return result.local;
}

function serialized(value) {
  return JSON.stringify(value);
}

function assertNoLocalPath(value, label) {
  const text = serialized(value);

  assert.equal(text.includes("file:"), false, `${label}: file: present`);
  assert.equal(text.includes(workDir), false, `${label}: work dir present`);
  for (const root of roots) {
    assert.equal(text.includes(root), false, `${label}: root present`);
  }
  assert.equal(text.includes("root-one"), false, `${label}: root name present`);
  assert.equal(text.includes("root-two"), false, `${label}: root name present`);
}

function withoutPointerIdentity(receipt) {
  const { pointers: _pointers, receipt_id: _receiptId, ...rest } = receipt;
  return rest;
}

async function readBody(req) {
  const chunks = [];

  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

before(async () => {
  workDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), "vera-ingest-evidence-pointer-"),
  );
  roots = [
    path.join(workDir, "root-one"),
    path.join(workDir, "root-two", "extra", "level"),
  ];

  for (const root of roots) {
    for (const [rel, content] of Object.entries(FILES)) {
      const target = path.join(root, ...rel.split("/"));

      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, Buffer.from(content, "utf8"));
    }
  }

  server = http.createServer(async (req, res) => {
    try {
      const body = await readBody(req);

      requests.push({
        method: req.method,
        url: req.url,
        headers: {
          ...req.headers,
        },
        body,
      });

      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ok: true,
          result: {
            mode: "register_and_anchor",
            hedera_network: body.hedera_network,
            evidence: body.evidence,
            receipt: {
              receipt_id: "remote-receipt-id",
              hedera_network: body.hedera_network,
            },
            core: {},
          },
        }),
      );
    } catch (error) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ok: false,
          error: "TEST_SERVER_ERROR",
          message: String(error?.message ?? error),
        }),
      );
    }
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address === "object");

  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server?.listening) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }

  if (workDir) {
    await fs.promises.rm(workDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  requests.length = 0;
});

describe("Ingest evidence pointer: local-only", () => {
  for (const kind of KINDS) {
    for (const mode of LOCAL_MODES) {
      test(`${kind} ${mode}: omitted pointer gives a directory-independent receipt with no pointers block`, async () => {
        const results = [];

        for (const root of roots) {
          const local = await runLocal(localRequest(kind, root, mode));

          assert.equal("pointers" in local.receipt, false);
          assertNoLocalPath(local.receipt, "receipt");
          assertNoLocalPath(local.evidence, "evidence");

          assert.deepEqual(
            local.receipt,
            buildIngestReceiptV1({
              mode,
              evidence: local.evidence,
              evidence_pointer: null,
              core: null,
            }),
          );

          results.push(local);
        }

        assert.deepEqual(results[0].receipt, results[1].receipt);
        assert.deepEqual(results[0].evidence, results[1].evidence);

        if (mode === "merkle_only") {
          const expected = EXPECTED[kind];

          assert.equal(
            results[0].receipt.receipt_id,
            expected.receipt_id_no_pointer,
          );
          assert.equal(results[0].evidence.fingerprint, expected.fingerprint);
          assert.equal(
            results[0].evidence.bundle_digest,
            expected.bundle_digest,
          );
          assert.equal(results[0].evidence.merkle_root, expected.merkle_root);
          assert.equal(
            results[0].evidence.idempotency_key,
            expected.idempotency_key,
          );
        }
      });

      test(`${kind} ${mode}: relative path with omitted pointer matches the absolute-path receipt`, async () => {
        const previous = process.cwd();

        try {
          for (const root of roots) {
            const absolute = await runLocal(localRequest(kind, root, mode));

            process.chdir(path.dirname(root));

            const relativeRoot = path.basename(root);
            const relative = await runLocal({
              mode,
              identity: identity(kind),
              material:
                kind === "file_set"
                  ? {
                      kind: "file_set",
                      root_dir: relativeRoot,
                      rules: { follow_symlinks: false },
                    }
                  : {
                      kind: "file",
                      path: path.join(relativeRoot, "report.txt"),
                    },
            });

            assert.equal("pointers" in relative.receipt, false);
            assertNoLocalPath(relative.receipt, "receipt");
            assertNoLocalPath(relative.evidence, "evidence");
            assert.deepEqual(relative.receipt, absolute.receipt);
            assert.deepEqual(relative.evidence, absolute.evidence);

            process.chdir(previous);
          }
        } finally {
          process.chdir(previous);
        }
      });
    }

    for (const [label, value] of ABSENT_POINTERS) {
      test(`${kind}: ${label} pointer is treated as absent`, async () => {
        for (const root of roots) {
          const omitted = await runLocal(
            localRequest(kind, root, "merkle_only"),
          );
          const blank = await runLocal(
            localRequest(kind, root, "merkle_only", value),
          );

          assert.equal("pointers" in blank.receipt, false);
          assert.deepEqual(blank.receipt, omitted.receipt);
          assert.equal(
            blank.receipt.receipt_id,
            EXPECTED[kind].receipt_id_no_pointer,
          );
        }
      });
    }

    for (const pointer of EXPLICIT_POINTERS) {
      test(`${kind}: explicit pointer ${pointer} is kept unchanged`, async () => {
        const results = [];

        for (const root of roots) {
          const omitted = await runLocal(
            localRequest(kind, root, "merkle_only"),
          );
          const explicit = await runLocal(
            localRequest(kind, root, "merkle_only", pointer),
          );

          assert.deepEqual(explicit.receipt.pointers, {
            evidence_pointer: pointer,
          });
          assert.deepEqual(explicit.evidence, omitted.evidence);
          assert.notEqual(
            explicit.receipt.receipt_id,
            omitted.receipt.receipt_id,
          );
          assert.deepEqual(
            withoutPointerIdentity(explicit.receipt),
            withoutPointerIdentity(omitted.receipt),
          );
          assert.equal(serialized(explicit).includes(workDir), false);

          results.push(explicit);
        }

        assert.deepEqual(results[0].receipt, results[1].receipt);

        if (pointer === POINTER) {
          const expected = EXPECTED[kind];

          assert.equal(
            results[0].receipt.receipt_id,
            expected.receipt_id_explicit,
          );
          assert.equal(results[0].evidence.fingerprint, expected.fingerprint);
          assert.equal(
            results[0].evidence.bundle_digest,
            expected.bundle_digest,
          );
          assert.equal(results[0].evidence.merkle_root, expected.merkle_root);
          assert.equal(
            results[0].evidence.idempotency_key,
            expected.idempotency_key,
          );
        }
      });
    }

    test(`${kind}: padded pointer is trimmed`, async () => {
      const [root] = roots;
      const padded = await runLocal(
        localRequest(kind, root, "merkle_only", `  ${POINTER}\t\n`),
      );
      const exact = await runLocal(
        localRequest(kind, root, "merkle_only", POINTER),
      );

      assert.deepEqual(padded.receipt.pointers, {
        evidence_pointer: POINTER,
      });
      assert.deepEqual(padded.receipt, exact.receipt);
    });

    for (const mode of LOCAL_MODES) {
      test(`${kind} ${mode}: former default file:// pointer passed explicitly reproduces the earlier receipt and verifies`, async () => {
        const receiptIds = [];

        for (const root of roots) {
          // The value v0.3.0 derived when no pointer was given.
          const formerDefault = pathToFileURL(
            kind === "file_set" ? root : path.join(root, "report.txt"),
          ).href;

          const local = await runLocal(
            localRequest(kind, root, mode, formerDefault),
          );

          assert.deepEqual(local.receipt.pointers, {
            evidence_pointer: formerDefault,
          });

          // v0.3.0 built its default-pointer receipt from exactly these inputs.
          assert.deepEqual(
            local.receipt,
            buildIngestReceiptV1({
              mode,
              evidence: local.evidence,
              domain: null,
              proof_date: null,
              evidence_pointer: formerDefault,
              metadata: null,
              core: null,
            }),
          );

          const receiptVerify = verifyIngestReceipt(local.receipt);
          assert.equal(receiptVerify.ok, true);
          assert.deepEqual(receiptVerify.mismatches, []);
          assert.equal(
            receiptVerify.computed.receipt_id,
            local.receipt.receipt_id,
          );

          const bundleVerify = verifyIngestBundle(local.evidence.bundle);
          assert.equal(bundleVerify.ok, true);
          assert.deepEqual(bundleVerify.mismatches, []);

          const bindingVerify = verifyIngestArtifactBinding({
            receipt: local.receipt,
            bundle: local.evidence.bundle,
          });
          assert.equal(bindingVerify.ok, true);
          assert.deepEqual(bindingVerify.mismatches, []);

          receiptIds.push(local.receipt.receipt_id);
        }

        // A per-directory pointer still gives a per-directory receipt identity.
        assert.notEqual(receiptIds[0], receiptIds[1]);
      });
    }
  }
});

describe("Ingest evidence pointer: invalid input", () => {
  const INVALID = Object.freeze([
    ["number", 12345, "evidence_pointer_invalid_string"],
    ["array", ["vera://x"], "evidence_pointer_invalid_string"],
    ["2049 characters", "x".repeat(2049), "evidence_pointer_too_long"],
  ]);

  for (const kind of KINDS) {
    for (const [label, value, message] of INVALID) {
      test(`${kind}: ${label} pointer is rejected locally and on submit`, async () => {
        const [root] = roots;

        await assert.rejects(
          executeIngestLocalOnly({
            request: localRequest(kind, root, "merkle_only", value),
          }),
          (error) => {
            assert.equal(error.message, message);
            assert.equal(error.code, "SCHEMA_INVALID");
            return true;
          },
        );

        await assert.rejects(
          executeIngestLocalThenSubmit(config(), {
            request: submitRequest(kind, root, value),
          }),
          (error) => {
            assert.equal(error.message, message);
            assert.equal(error.code, "SCHEMA_INVALID");
            return true;
          },
        );

        assert.equal(requests.length, 0);
      });
    }

    test(`${kind}: 2048 character pointer is accepted`, async () => {
      const [root] = roots;
      const pointer = "x".repeat(2048);
      const local = await runLocal(
        localRequest(kind, root, "merkle_only", pointer),
      );

      assert.deepEqual(local.receipt.pointers, {
        evidence_pointer: pointer,
      });
    });
  }
});

describe("Ingest evidence pointer: submit", () => {
  const MISSING = Object.freeze([["omitted"], ...ABSENT_POINTERS]);

  function assertPointerRequired(error) {
    assert.equal(error.message, "evidence_pointer_required_for_submit");
    assert.equal(error.code, "EVIDENCE_POINTER_REQUIRED");
    return true;
  }

  for (const [label, ...value] of MISSING) {
    for (const kind of KINDS) {
      test(`${kind}: ${label} pointer fails with EVIDENCE_POINTER_REQUIRED and sends nothing`, async () => {
        for (const root of roots) {
          await assert.rejects(
            executeIngestLocalThenSubmit(config(), {
              request: submitRequest(kind, root, ...value),
            }),
            assertPointerRequired,
          );
        }

        assert.equal(requests.length, 0);
      });
    }

    for (const kind of ["text", "json"]) {
      test(`${kind}: ${label} pointer fails with EVIDENCE_POINTER_REQUIRED and sends nothing`, async () => {
        await assert.rejects(
          executeIngestLocalThenSubmit(config(), {
            request: inlineSubmitRequest(kind, ...value),
          }),
          assertPointerRequired,
        );

        assert.equal(requests.length, 0);
      });
    }
  }

  for (const kind of KINDS) {
    for (const pointer of EXPLICIT_POINTERS) {
      test(`${kind}: explicit pointer ${pointer} is the only pointer sent`, async () => {
        const captured = [];

        for (const root of roots) {
          requests.length = 0;

          const result = await executeIngestLocalThenSubmit(config(), {
            request: submitRequest(kind, root, pointer),
          });

          assert.equal(requests.length, 1);

          const [submitReq] = requests;

          assert.equal(submitReq.method, "POST");
          assert.equal(submitReq.url, "/v1/ingest/submit");
          assert.equal(submitReq.body.evidence_pointer, pointer);
          assert.deepEqual(submitReq.body.evidence, result.local.evidence);
          assert.deepEqual(result.local.receipt.pointers, {
            evidence_pointer: pointer,
          });

          assert.equal(
            submitReq.headers["idempotency-key"],
            result.local.evidence.idempotency_key,
          );
          assert.equal(
            submitReq.headers["idempotency-key"],
            EXPECTED[kind].idempotency_key,
          );
          assert.equal(
            result.local.evidence.fingerprint,
            EXPECTED[kind].fingerprint,
          );
          assert.equal(
            result.local.evidence.bundle_digest,
            EXPECTED[kind].bundle_digest,
          );
          assert.equal(
            result.local.evidence.merkle_root,
            EXPECTED[kind].merkle_root,
          );

          const outbound = serialized({
            url: submitReq.url,
            body: submitReq.body,
          });

          assert.equal(outbound.includes(workDir), false);
          assert.equal(outbound.includes("root-one"), false);
          assert.equal(outbound.includes("root-two"), false);
          if (!pointer.startsWith("file:")) {
            assert.equal(outbound.includes("file:"), false);
          }

          captured.push({
            url: submitReq.url,
            body: submitReq.body,
            idempotencyKey: submitReq.headers["idempotency-key"],
            receipt: result.local.receipt,
          });
        }

        assert.deepEqual(captured[0], captured[1]);
      });
    }

    test(`${kind}: wrong mode is reported before the pointer check`, async () => {
      const [root] = roots;

      await assert.rejects(
        executeIngestLocalThenSubmit(config(), {
          request: {
            ...localRequest(kind, root, "merkle_only"),
            domain: DOMAIN,
            proof_date: PROOF_DATE,
          },
        }),
        (error) => {
          assert.equal(error.code, "INVALID_MODE");
          return true;
        },
      );

      assert.equal(requests.length, 0);
    });

    test(`${kind}: missing domain is reported before the pointer check`, async () => {
      const [root] = roots;

      await assert.rejects(
        executeIngestLocalThenSubmit(config(), {
          request: {
            ...localRequest(kind, root, "register_and_anchor"),
            proof_date: PROOF_DATE,
          },
        }),
        (error) => {
          assert.equal(error.message, "domain_required");
          assert.equal(error.code, "SCHEMA_INVALID");
          return true;
        },
      );

      assert.equal(requests.length, 0);
    });
  }
});
