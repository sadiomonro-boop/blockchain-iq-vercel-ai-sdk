/**
 * Live API tests — all free, zero spending.
 *
 * - The catalogue and the free /sample endpoint cost nothing.
 * - The unpaid calls to /brief and /event-risk are expected to FAIL with
 *   HTTP 402: that is the proof the payment flow is reached. No payment is
 *   ever attempted here.
 *
 * NOTE (observed 2026-11-14): the /sample endpoint can return 503
 * "Sample temporarily unavailable" because its Bitcoin figures are more
 * than 3 days old. The catalogue documents that exact 503 as the
 * stale-data case, so the test accepts either a valid sample or that
 * documented error.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CATALOGUE_URL,
  SAMPLE_URL,
  BRIEF_URL,
  EVENT_RISK_URL,
} from "../dist/index.js";

const FETCH_TIMEOUT_MS = 20_000;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Keep the raw text for the failure message.
  }
  return { res, text, json };
}

test("catalogue is free and lists brief at $0.01 and event-risk at $0.05", async () => {
  const { res, json } = await getJson(CATALOGUE_URL);
  assert.equal(res.status, 200, `catalogue status ${res.status}`);
  assert.equal(json?.source, "Blockchain IQ");
  assert.equal(json?.x402Version, 2);
  assert.equal(json?.network, "eip155:8453");
  assert.ok(Array.isArray(json?.data), "catalogue has a data array");
  const brief = json.data.find((d) => d.id === "brief");
  assert.ok(brief, "catalogue lists the brief resource");
  assert.equal(brief.price, "$0.01");
  assert.equal(brief.path, "/api/x402/v1/brief");
  const risk = json.data.find((d) => d.id === "event-risk");
  assert.ok(risk, "catalogue lists the event-risk resource");
  assert.equal(risk.price, "$0.05");
  assert.equal(risk.path, "/api/x402/v1/event-risk");
  const sample = json.data.find((d) => d.id === "sample");
  assert.ok(sample, "catalogue lists the sample resource");
  assert.equal(sample.price, "free");
});

test("free sample endpoint returns a valid sample or the documented stale-data 503", async () => {
  const { res, json } = await getJson(SAMPLE_URL);
  if (res.status === 200) {
    assert.equal(json?.data?.chain, "btc");
    for (const metric of ["transactions", "activeAddresses", "fees"]) {
      const m = json.data[metric];
      assert.ok(m && typeof m.value === "number", `sample has ${metric}.value`);
      assert.equal(typeof m.unit, "string", `sample has ${metric}.unit`);
      assert.equal(typeof m.basis, "string", `sample has ${metric}.basis`);
    }
    return;
  }
  // Documented stale-data case: figures missing or more than 3 days old.
  assert.equal(res.status, 503, `sample status ${res.status}`);
  assert.match(String(json?.error ?? ""), /temporarily unavailable/i);
});

test("unpaid brief call returns HTTP 402 with a PAYMENT-REQUIRED header", async () => {
  const res = await fetch(BRIEF_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const text = await res.text();
  assert.equal(res.status, 402, `brief status ${res.status}`);
  const header = res.headers.get("payment-required");
  assert.ok(header, "brief 402 carries a PAYMENT-REQUIRED header");
  const payload = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  assert.equal(payload.x402Version, 2);
  assert.ok(Array.isArray(payload.accepts) && payload.accepts.length > 0);
  const base = payload.accepts.find((a) => a.network === "eip155:8453");
  assert.ok(base, "payment terms include Base (eip155:8453)");
  assert.equal(base.scheme, "exact");
  assert.equal(base.amount, "10000", "brief costs 10000 atomic USDC ($0.01)");
  assert.equal(
    base.asset.toLowerCase(),
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "USDC on Base (case-insensitive: EIP-55 checksum casing varies)",
  );
  assert.equal(
    base.payTo.toLowerCase(),
    "0x617da9383fba67e86137bc4924b8b7e400fb7c9e",
    "payee (case-insensitive: EIP-55 checksum casing varies)",
  );
  const body = JSON.parse(text);
  assert.equal(body.price, "$0.01");
  assert.match(String(body.error ?? ""), /Payment required/i);
});

test("unpaid event-risk call returns HTTP 402 with Base terms of $0.05", async () => {
  const { res, text } = await getJson(
    `${EVENT_RISK_URL}?days=7&minImportance=2`,
  );
  assert.equal(res.status, 402, `event-risk status ${res.status}`);
  const header = res.headers.get("payment-required");
  assert.ok(header, "event-risk 402 carries a PAYMENT-REQUIRED header");
  const payload = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  const base = payload.accepts.find((a) => a.network === "eip155:8453");
  assert.ok(base, "payment terms include Base (eip155:8453)");
  assert.equal(base.amount, "50000", "event-risk costs 50000 atomic USDC ($0.05)");
  assert.equal(
    base.payTo.toLowerCase(),
    "0x617da9383fba67e86137bc4924b8b7e400fb7c9e",
    "payee (case-insensitive: EIP-55 checksum casing varies)",
  );
  const body = JSON.parse(text);
  assert.equal(body.price, "$0.05");
  assert.match(String(body.error ?? ""), /Payment required/i);
});
