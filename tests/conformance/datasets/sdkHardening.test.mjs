// ============================================================================
// File: tests/conformance/datasets/sdkHardening.test.mjs
// Purpose:
//   Regression tests for client and local-evidence hardening.
// Notes:
//   - Runs against the built SDK distribution with Node's native test runner.
//   - fetch is stubbed per test; no network is used.
//   - Mirrored in vera-anchor-py tests/conformance/datasets/test_sdk_hardening.py.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, test } from "node:test";

import { DEFAULT_REQUEST_TIMEOUT_MS, HfLocalClientError, postJson } from "../../../dist/client.js";
import { hashFiles } from "../../../dist/datasets/fileHash.js";
import { executeDatasetAnchorLocalOnly, submitDatasetAnchorRemote } from "../../../dist/datasets/remote.js";
import { scanDataset } from "../../../dist/datasets/scan.js";
import { executeAnchor } from "../../../dist/datasets/workflow.js";

const IDENTITY = { dataset_key: "conformance.client.v1", program: "conformance" };
const AUTH = { apiKey: "test-api-key" };
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function withTempDir(fn) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "va-low-"));
  try {
    return await fn(root);
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
}

function stubFetch(responseBody = { ok: true }) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(responseBody), { status: 200 });
  };
  return calls;
}

async function localEvidence(root) {
  await fs.promises.writeFile(path.join(root, "a.txt"), "hello\n");
  return executeAnchor({ mode: "hash_only", identity: IDENTITY, root_dir: root });
}

describe("submit verifies evidence before sending", () => {
  test("tampered evidence is rejected and no request is sent", async () => {
    await withTempDir(async (root) => {
      const evidence = await localEvidence(root);
      const tampered = structuredClone(evidence);
      tampered.bundle.files[0].sha3_512 = "0".repeat(128);
      const calls = stubFetch();
      await assert.rejects(
        submitDatasetAnchorRemote({ baseUrl: "http://127.0.0.1:1", auth: AUTH }, {
          mode: "register_and_anchor",
          identity: IDENTITY,
          evidence: tampered,
          evidence_pointer: "inline://low",
        }),
        (err) => err?.code === "EVIDENCE_MISMATCH",
      );
      assert.equal(calls.length, 0);
    });
  });

  test("valid evidence is sent", async () => {
    await withTempDir(async (root) => {
      const evidence = await localEvidence(root);
      const calls = stubFetch({ ok: true, dataset_key: IDENTITY.dataset_key });
      await submitDatasetAnchorRemote({ baseUrl: "http://127.0.0.1:1", auth: AUTH }, {
        mode: "register_and_anchor",
        identity: IDENTITY,
        evidence,
        evidence_pointer: "inline://low",
      });
      assert.equal(calls.length, 1);
    });
  });
});

describe("https required except loopback; default timeout", () => {
  for (const baseUrl of ["http://example.com", "http://10.0.0.1:8090", "http://127.example.com"]) {
    test(`rejects ${baseUrl}`, async () => {
      const calls = stubFetch();
      await assert.rejects(postJson({ baseUrl, auth: AUTH }, "/x", {}), /normalizeBaseUrl_insecure_base_url/);
      assert.equal(calls.length, 0);
    });
  }

  for (const baseUrl of ["https://example.com", "http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090"]) {
    test(`accepts ${baseUrl}`, async () => {
      const calls = stubFetch();
      await postJson({ baseUrl, auth: AUTH }, "/x", {});
      assert.equal(calls.length, 1);
      assert.ok(calls[0].init.signal instanceof AbortSignal);
    });
  }

  test("timeoutMs defaults to 30000", async () => {
    assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 30000);
    const seen = [];
    const realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      seen.push(ms);
      return realTimeout.call(AbortSignal, ms);
    };
    try {
      stubFetch();
      await postJson({ baseUrl: "http://127.0.0.1:1", auth: AUTH }, "/x", {});
    } finally {
      AbortSignal.timeout = realTimeout;
    }
    assert.deepEqual(seen, [30000]);
  });

  test("invalid timeoutMs rejects", async () => {
    stubFetch();
    for (const timeoutMs of [0, -1, 1.5, "100"]) {
      await assert.rejects(postJson({ baseUrl: "http://127.0.0.1:1", auth: AUTH, timeoutMs }, "/x", {}), /postJson_invalid_timeout_ms/);
    }
  });

  test("a request that never answers times out with HF_REQUEST_TIMEOUT", async () => {
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    await assert.rejects(
      postJson({ baseUrl: "http://127.0.0.1:1", auth: AUTH, timeoutMs: 50 }, "/x", {}),
      (err) => err instanceof HfLocalClientError && err.code === "HF_REQUEST_TIMEOUT" && err.statusCode === 504,
    );
  });
});

describe("local receipt carries no local path by default", () => {
  test("no evidence_pointer given: receipt has no pointers and no root_dir", async () => {
    await withTempDir(async (root) => {
      await fs.promises.writeFile(path.join(root, "a.txt"), "hello\n");
      const out = await executeDatasetAnchorLocalOnly({ identity: IDENTITY, root_dir: root });
      assert.equal(out.local.receipt.pointers, undefined);
      assert.ok(!JSON.stringify(out.local.receipt).includes(root));
    });
  });

  test("caller evidence_pointer is kept", async () => {
    await withTempDir(async (root) => {
      await fs.promises.writeFile(path.join(root, "a.txt"), "hello\n");
      const out = await executeDatasetAnchorLocalOnly({ identity: IDENTITY, root_dir: root, evidence_pointer: "s3://bucket/x" });
      assert.equal(out.local.receipt.pointers.evidence_pointer, "s3://bucket/x");
    });
  });
});

describe("symlinks are checked before realpath and skipped with a reason", () => {
  async function fixture(fn) {
    await withTempDir(async (outer) => {
      const root = path.join(outer, "root");
      await fs.promises.mkdir(root);
      await fs.promises.writeFile(path.join(root, "a.txt"), "hello\n");
      await fs.promises.writeFile(path.join(outer, "secret.txt"), "outside\n");
      await fs.promises.symlink(path.join(outer, "missing.txt"), path.join(root, "dangling.txt"));
      await fs.promises.symlink(path.join(outer, "secret.txt"), path.join(root, "escape.txt"));
      await fn(root);
    });
  }

  for (const follow of [false, true]) {
    test(`follow_symlinks=${follow}: scan completes, links skipped`, async () => {
      await fixture(async (root) => {
        const skips = {};
        const files = await scanDataset(root, { follow_symlinks: follow }, (p) => {
          if (p.event === "skip") skips[p.rel] = p.reason;
        });
        assert.deepEqual(files.map((f) => f.path_rel), ["a.txt"]);
        if (follow) {
          assert.deepEqual(skips, { "dangling.txt": "symlink_target_unresolvable", "escape.txt": "symlink_escapes_root" });
        } else {
          assert.deepEqual(skips, { "dangling.txt": "symlink_forbidden", "escape.txt": "symlink_forbidden" });
        }
      });
    });
  }
});

describe("leaf records the hashed byte count", () => {
  test("stale scanned size is replaced by bytes actually hashed", async () => {
    await withTempDir(async (root) => {
      const abs = path.join(root, "a.txt");
      await fs.promises.writeFile(abs, "hello\n");
      const [leaf] = await hashFiles([{ path_rel: "a.txt", abs_path: abs, bytes: 999 }]);
      assert.equal(leaf.bytes, 6);
    });
  });
});

describe("allowInsecureHttp opt-in", () => {
  test("allowInsecureHttp: true permits http to any host", async () => {
    const calls = stubFetch();
    await postJson({ baseUrl: "http://example.com", auth: AUTH, allowInsecureHttp: true }, "/x", {});
    assert.equal(calls.length, 1);
  });

  test("allowInsecureHttp: false keeps the https-unless-loopback rule", async () => {
    stubFetch();
    await assert.rejects(
      postJson({ baseUrl: "http://example.com", auth: AUTH, allowInsecureHttp: false }, "/x", {}),
      /normalizeBaseUrl_insecure_base_url/,
    );
  });

  test("allowInsecureHttp must be a boolean", async () => {
    const calls = stubFetch();
    await assert.rejects(
      postJson({ baseUrl: "http://example.com", auth: AUTH, allowInsecureHttp: "true" }, "/x", {}),
      /postJson_invalid_allow_insecure_http/,
    );
    assert.equal(calls.length, 0);
  });
});

describe("Redirects are not followed", () => {
  test("a 302 becomes HF_REDIRECT_REJECTED and the target is never requested", async () => {
    const hits = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url);
      if (req.url === "/x") {
        res.writeHead(302, { location: "/elsewhere" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address();
      await assert.rejects(
        postJson({ baseUrl: `http://127.0.0.1:${port}`, auth: AUTH }, "/x", {}),
        (err) => err instanceof HfLocalClientError && err.code === "HF_REDIRECT_REJECTED" && err.statusCode === 502,
      );
      assert.deepEqual(hits, ["/x"]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  for (const status of [300, 301, 304, 307, 308]) {
    test(`a ${status} status returned by fetch becomes HF_REDIRECT_REJECTED`, async () => {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return new Response(null, { status, headers: { location: "/elsewhere" } });
      };
      await assert.rejects(
        postJson({ baseUrl: "http://127.0.0.1:1", auth: AUTH }, "/x", {}),
        (err) => err instanceof HfLocalClientError && err.code === "HF_REDIRECT_REJECTED" && err.statusCode === 502,
      );
      assert.equal(calls.length, 1);
    });
  }

  test("fetch is called with redirect: error", async () => {
    const calls = stubFetch();
    await postJson({ baseUrl: "http://127.0.0.1:1", auth: AUTH }, "/x", {});
    assert.equal(calls[0].init.redirect, "error");
  });
});
