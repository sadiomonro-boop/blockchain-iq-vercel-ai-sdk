/**
 * Unit tests — fully mocked, no network, zero spending.
 *
 * Covers everything verifiable without paying: the pure digest rules
 * (regime, breadth, movers, event pressure, checklist), key validation,
 * tool input schemas, brief/event-risk/digest parsing, settlement-proof
 * extraction, and error paths — using an injected fetch implementation.
 * The real paid path (402 -> sign -> retry -> 200 + proof) is exercised
 * only by scripts/demo.mjs, run by hand with a funded wallet.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBlockchainIqTools,
  buildMarketDigest,
  formatDigestSummary,
  hoursUntilEvent,
  parseSettlementProof,
  resolvePrivateKey,
  EventRiskInputSchema,
  MarketDigestInputSchema,
  BRIEF_URL,
  EVENT_RISK_URL,
} from "../dist/index.js";

delete process.env.AGENT_PRIVATE_KEY;

// A dummy key for construction tests only. It controls no real funds and is
// never used to sign anything here (the mocked fetch never pays).
const DUMMY_KEY = `0x${"11".repeat(32)}`;
const NOW = new Date("2026-11-28T12:00:00.000Z");

function proofHeader(overrides = {}) {
  const proof = {
    success: true,
    payer: "0x1111111111111111111111111111111111111111",
    transaction: `0x${"ab".repeat(32)}`,
    network: "eip155:8453",
    amount: "10000",
    ...overrides,
  };
  return Buffer.from(JSON.stringify(proof)).toString("base64");
}

function coin(symbol, price, change24h, change7d, rank) {
  return {
    coinId: symbol,
    symbol,
    price,
    change24h,
    change7d,
    change30d: change7d * 2,
    marketCapRank: rank,
  };
}

function briefEnvelope(coins, flags = [], events = []) {
  return {
    source: "Blockchain IQ",
    disclaimer: "Market data and analysis, not investment advice.",
    terms: "https://www.blockchainiq.co/terms",
    flagCount: flags.length,
    eventCount: events.length,
    data: { asOf: "2026-11-28T12:00:00.000Z", coins, events, flags },
  };
}

function riskEvent(id, date, time, title, importance, category = "Macro") {
  return {
    id,
    date,
    time,
    category,
    region: "US",
    title,
    importance,
    firm: true,
    source: "FRED",
    sourceUrl: "https://fred.stlouisfed.org/releases/calendar",
  };
}

function eventRiskEnvelope(events, days = 7) {
  return {
    source: "Blockchain IQ",
    disclaimer: "Market data and analysis, not investment advice.",
    terms: "https://www.blockchainiq.co/terms",
    count: events.length,
    data: {
      from: "2026-11-28",
      days,
      events,
      highImportance: events.filter((e) => e.importance === 3).length,
    },
  };
}

function mockFetch(brief, risk) {
  return async (url) => {
    const body =
      String(url).startsWith(EVENT_RISK_URL) ? risk : brief;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "payment-response": proofHeader() },
    });
  };
}

const EXEC_OPTS = { toolCallId: "test-call", messages: [] };

// --- pure digest rules ---------------------------------------------------

test("risk-on regime when breadth is wide and 24h avg is up", () => {
  const coins = [
    coin("btc", 82000, 2.1, 5, 1),
    coin("eth", 2700, 1.8, 4, 2),
    coin("sol", 150, 2.5, 6, 3),
    coin("xrp", 1.0, 1.2, 3, 4),
  ];
  const d = buildMarketDigest(
    briefEnvelope(coins),
    eventRiskEnvelope([]),
    [{ resource: "brief", priceUsd: 0.01, settlement: { success: true, transaction: "0xabc", network: "eip155:8453" } }],
    NOW,
  );
  assert.equal(d.regime, "risk-on");
  assert.equal(d.breadth24h, 1);
  assert.equal(d.bestMover.symbol, "SOL");
  assert.equal(d.worstMover.symbol, "XRP");
  assert.ok(d.checklist.some((c) => c.action.startsWith("Window is clear")));
  assert.equal(d.totalCostUsd, 0.01);
});

test("risk-off regime when breadth is narrow and 24h avg is down", () => {
  const coins = [
    coin("btc", 82000, -2.1, -5, 1),
    coin("eth", 2700, -1.8, -4, 2),
    coin("sol", 150, -2.5, -6, 3),
    coin("xrp", 1.0, -1.2, -3, 4),
  ];
  const d = buildMarketDigest(briefEnvelope(coins), eventRiskEnvelope([]), [], NOW);
  assert.equal(d.regime, "risk-off");
  assert.ok(d.checklist.some((c) => c.action.startsWith("Favour defence")));
  assert.match(d.regimeNote, /7d trend/);
});

test("mixed regime when breadth is split", () => {
  const coins = [
    coin("btc", 82000, 2.0, 5, 1),
    coin("eth", 2700, 1.5, 4, 2),
    coin("sol", 150, -2.0, -6, 3),
    coin("xrp", 1.0, -1.5, -3, 4),
  ];
  const d = buildMarketDigest(briefEnvelope(coins), eventRiskEnvelope([]), [], NOW);
  assert.equal(d.regime, "mixed");
  assert.ok(d.checklist.some((c) => c.action.startsWith("No clear direction")));
});

test("volatile coins are flagged and produce a whipsaw warning", () => {
  const coins = [
    coin("btc", 82000, 0.5, 1, 1),
    coin("sol", 150, 5.4, 6, 3),
  ];
  const d = buildMarketDigest(briefEnvelope(coins), eventRiskEnvelope([]), [], NOW);
  assert.deepEqual(d.volatileSymbols, ["SOL"]);
  assert.ok(d.checklist.some((c) => c.action.includes("whipsaw in SOL")));
});

test("high event within 24h produces a hold item; within 48h a size item", () => {
  const coins = [coin("btc", 82000, 0.5, 1, 1)];
  const soon = riskEvent("e1", "2026-11-28", "08:30", "Consumer Price Index (CPI)", 3);
  const dSoon = buildMarketDigest(
    briefEnvelope(coins),
    eventRiskEnvelope([soon]),
    [],
    NOW,
  );
  assert.equal(dSoon.eventPressure.highWithin48h, 1);
  assert.equal(dSoon.eventPressure.nearestHigh.title, "Consumer Price Index (CPI)");
  assert.equal(dSoon.eventPressure.nearestHigh.hoursAway, 1.5);
  assert.ok(dSoon.checklist.some((c) => c.timing === "after-event" && c.action.startsWith("Hold new entries")));

  const later = riskEvent("e2", "2026-11-29", "08:30", "Producer Price Index (PPI)", 3);
  const dLater = buildMarketDigest(
    briefEnvelope(coins),
    eventRiskEnvelope([later]),
    [],
    NOW,
  );
  assert.equal(dLater.eventPressure.nearestHigh.hoursAway, 25.5);
  assert.ok(dLater.checklist.some((c) => c.timing === "before-event" && c.action.startsWith("Size any new entry")));
  assert.ok(!dLater.checklist.some((c) => c.timing === "after-event"));
});

test("events beyond 48h do not count as pressure; flags become watch items", () => {
  const coins = [coin("btc", 82000, 0.5, 1, 1)];
  const far = riskEvent("e3", "2026-12-05", "08:30", "FOMC decision", 3);
  const d = buildMarketDigest(
    briefEnvelope(coins, ["Funding rates elevated on majors"]),
    eventRiskEnvelope([far]),
    [],
    NOW,
  );
  assert.equal(d.eventPressure.highWithin48h, 0);
  assert.equal(d.eventPressure.nearestHigh, null);
  assert.ok(d.checklist.some((c) => c.timing === "watch" && c.action.includes("Funding rates")));
});

test("hoursUntilEvent handles null time and invalid dates", () => {
  assert.equal(hoursUntilEvent("2026-11-29", null, NOW), 17);
  assert.equal(hoursUntilEvent("2026-11-29", "08:30", NOW), 25.5);
  assert.equal(hoursUntilEvent("not-a-date", "08:30", NOW), null);
  assert.equal(hoursUntilEvent("2026-11-27", "08:30", NOW), -22.5);
});

test("formatDigestSummary renders regime, pressure and cost", () => {
  const coins = [coin("btc", 82000, 2.0, 5, 1)];
  const d = buildMarketDigest(
    briefEnvelope(coins),
    eventRiskEnvelope([]),
    [
      { resource: "brief", priceUsd: 0.01, settlement: { success: true, transaction: "0xabc", network: "eip155:8453" } },
      { resource: "event-risk", priceUsd: 0.05, settlement: { success: true, transaction: "0xdef", network: "eip155:8453" } },
    ],
    NOW,
  );
  const s = formatDigestSummary(d);
  assert.match(s, /regime risk-on/);
  assert.match(s, /no high-importance event in the next 48h/);
  assert.match(s, /Cost: \$0\.06/);
});

// --- key validation and schemas ------------------------------------------

test("missing key throws; malformed key throws; dummy key constructs", () => {
  assert.throws(() => resolvePrivateKey(), /No wallet/);
  assert.throws(() => resolvePrivateKey("not-a-key"), /0x-prefixed/);
  assert.throws(
    () => createBlockchainIqTools({}),
    /No wallet/,
  );
  assert.throws(
    () => createBlockchainIqTools({ privateKey: "0x1234" }),
    /0x-prefixed/,
  );
  const tools = createBlockchainIqTools({
    privateKey: DUMMY_KEY,
    fetchImpl: mockFetch(briefEnvelope([]), eventRiskEnvelope([])),
  });
  assert.match(tools.payer, /^0x[0-9a-fA-F]{40}$/);
});

test("input schemas default days/minImportance and reject out-of-range values", () => {
  assert.deepEqual(EventRiskInputSchema.parse({}), { days: 7, minImportance: 1 });
  assert.deepEqual(EventRiskInputSchema.parse({ days: 14 }), { days: 14, minImportance: 1 });
  assert.deepEqual(MarketDigestInputSchema.parse({ days: 30, minImportance: 3 }), { days: 30, minImportance: 3 });
  assert.throws(() => EventRiskInputSchema.parse({ days: 0 }));
  assert.throws(() => EventRiskInputSchema.parse({ days: 91 }));
  assert.throws(() => EventRiskInputSchema.parse({ minImportance: 0 }));
  assert.throws(() => EventRiskInputSchema.parse({ minImportance: 4 }));
});

// --- tool wiring with a mocked fetch --------------------------------------

test("marketBrief tool returns brief + settlement proof", async () => {
  const brief = briefEnvelope([coin("btc", 82000, 0.5, -4, 1)]);
  const tools = createBlockchainIqTools({
    privateKey: DUMMY_KEY,
    fetchImpl: mockFetch(brief, eventRiskEnvelope([])),
  });
  const result = JSON.parse(
    await tools.marketBrief.execute({}, EXEC_OPTS),
  );
  assert.equal(result.priceUsd, 0.01);
  assert.equal(result.brief.data.coins[0].symbol, "btc");
  assert.equal(result.settlement.transaction, `0x${"ab".repeat(32)}`);
  assert.equal(result.settlement.network, "eip155:8453");
  assert.match(result.summary, /BTC \$82000/);
});

test("eventRisk tool passes days/minImportance as query params", async () => {
  const risk = eventRiskEnvelope([
    riskEvent("e1", "2026-12-01", "08:30", "Jobs report", 2),
  ]);
  let calledUrl = "";
  const fetchImpl = async (url) => {
    calledUrl = String(url);
    return new Response(JSON.stringify(risk), {
      status: 200,
      headers: { "payment-response": proofHeader({ amount: "50000" }) },
    });
  };
  const tools = createBlockchainIqTools({ privateKey: DUMMY_KEY, fetchImpl });
  const result = JSON.parse(
    await tools.eventRisk.execute({ days: 14, minImportance: 2 }, EXEC_OPTS),
  );
  const url = new URL(calledUrl);
  assert.equal(url.searchParams.get("days"), "14");
  assert.equal(url.searchParams.get("minImportance"), "2");
  assert.equal(result.priceUsd, 0.05);
  assert.equal(result.settlement.amount, "50000");
  assert.match(result.summary, /Jobs report/);
});

test("marketDigest tool buys both resources and returns a $0.06 digest", async () => {
  const coins = [
    coin("btc", 82000, 2.1, 5, 1),
    coin("eth", 2700, 1.8, 4, 2),
    coin("sol", 150, 2.5, 6, 3),
    coin("xrp", 1.0, 1.2, 3, 4),
  ];
  const risk = eventRiskEnvelope([
    riskEvent("e1", "2026-12-01", "08:30", "Jobs report", 2),
  ]);
  const tools = createBlockchainIqTools({
    privateKey: DUMMY_KEY,
    fetchImpl: mockFetch(briefEnvelope(coins), risk),
  });
  const result = JSON.parse(
    await tools.marketDigest.execute({ days: 7, minImportance: 1 }, EXEC_OPTS),
  );
  assert.equal(result.priceUsd, 0.06);
  assert.equal(result.digest.totalCostUsd, 0.06);
  assert.equal(result.settlements.length, 2);
  assert.equal(result.digest.calls.length, 2);
  assert.ok(["risk-on", "risk-off", "mixed"].includes(result.digest.regime));
  assert.ok(Array.isArray(result.digest.checklist) && result.digest.checklist.length > 0);
  assert.match(result.summary, /Market digest/);
});

// --- settlement proof and error paths --------------------------------------

test("parseSettlementProof decodes a header, null when absent, throws when malformed", () => {
  const proof = parseSettlementProof(proofHeader());
  assert.equal(proof.transaction, `0x${"ab".repeat(32)}`);
  assert.equal(proof.success, true);
  assert.equal(parseSettlementProof(null), null);
  assert.throws(() => parseSettlementProof("!!!not-base64!!!"), /Could not decode/);
  const noTx = Buffer.from(JSON.stringify({ success: true })).toString("base64");
  assert.throws(() => parseSettlementProof(noTx), /no transaction hash/);
});

test("paid call failures throw with status and body (never silently)", async () => {
  const failFetch = async () => new Response('{"error":"Payment required"}', { status: 402 });
  const tools = createBlockchainIqTools({ privateKey: DUMMY_KEY, fetchImpl: failFetch });
  await assert.rejects(
    tools.marketBrief.execute({}, EXEC_OPTS),
    /HTTP 402/,
  );

  const badJsonFetch = async () =>
    new Response("not json", {
      status: 200,
      headers: { "payment-response": proofHeader() },
    });
  const tools2 = createBlockchainIqTools({ privateKey: DUMMY_KEY, fetchImpl: badJsonFetch });
  await assert.rejects(
    tools2.marketBrief.execute({}, EXEC_OPTS),
    /non-JSON/,
  );

  const noProofFetch = async () =>
    new Response(JSON.stringify(briefEnvelope([])), { status: 200 });
  const tools3 = createBlockchainIqTools({ privateKey: DUMMY_KEY, fetchImpl: noProofFetch });
  await assert.rejects(
    tools3.marketBrief.execute({}, EXEC_OPTS),
    /PAYMENT-RESPONSE/,
  );

  const wrongShapeFetch = async () =>
    new Response(JSON.stringify({ nope: true }), {
      status: 200,
      headers: { "payment-response": proofHeader() },
    });
  const tools4 = createBlockchainIqTools({ privateKey: DUMMY_KEY, fetchImpl: wrongShapeFetch });
  await assert.rejects(
    tools4.marketBrief.execute({}, EXEC_OPTS),
    /unexpected shape/,
  );
});
