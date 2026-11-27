/**
 * Vercel AI SDK tools for the Blockchain IQ x402 crypto data API.
 *
 * Three tools, all paid in USDC on Base (eip155:8453) through x402 v2,
 * settled gaslessly for the payer. No account, no API key — the only
 * credential is a wallet holding a little USDC on Base, passed via the
 * AGENT_PRIVATE_KEY environment variable (or the `privateKey` option).
 * Every tool refuses any single payment above $0.05 (spendControls).
 *
 * | Tool | What it buys | Price |
 * | --- | --- | --- |
 * | `blockchain_iq_market_brief` | Crypto market brief: BTC, ETH, SOL, XRP prices with 24h/7d/30d moves, events in the next 48h, risk flags. | $0.01 |
 * | `blockchain_iq_event_risk` | Scheduled market-moving events for the next N days (default 7, up to 90), importance 1–3, with official sources. | $0.05 |
 * | `blockchain_iq_market_digest` | Both resources fused into a decision-ready digest: regime, breadth, movers, 48h event pressure, and a decision checklist. | $0.06 (two calls) |
 *
 * Use with any AI SDK agent, e.g. `generateText({ model, tools })` —
 * the tools are plain `tool()` definitions from the `ai` package.
 */

import { tool, type Tool } from "ai";
import { z } from "zod";
import {
  BRIEF_PRICE_USD,
  BRIEF_URL,
  EVENT_RISK_PRICE_USD,
  EVENT_RISK_URL,
  createPaidFetch,
  fetchPaidJson,
  type PaidFetchOptions,
} from "./client.js";
import { buildMarketDigest, formatDigestSummary } from "./digest.js";
import type { MarketDigest } from "./digest.js";
import type {
  BriefEnvelope,
  DigestCall,
  EventRiskEnvelope,
  SettlementProof,
} from "./types.js";

export type BlockchainIqToolsOptions = PaidFetchOptions;

export const MarketBriefInputSchema = z.object({}).strict();

export const EventRiskInputSchema = z
  .object({
    /** Window length in days (1–90). Defaults to 7. */
    days: z.number().int().min(1).max(90).default(7),
    /** Lowest importance to include (1–3). Defaults to 1. */
    minImportance: z.number().int().min(1).max(3).default(1),
  })
  .strict();

export const MarketDigestInputSchema = z
  .object({
    /** Event window in days for the event-risk leg (1–90). Defaults to 7. */
    days: z.number().int().min(1).max(90).default(7),
    /** Lowest importance to include in the event-risk leg (1–3). Defaults to 1. */
    minImportance: z.number().int().min(1).max(3).default(1),
  })
  .strict();

export interface MarketBriefResult {
  summary: string;
  brief: BriefEnvelope;
  settlement: SettlementProof;
  priceUsd: number;
}

export interface EventRiskResult {
  summary: string;
  eventRisk: EventRiskEnvelope;
  settlement: SettlementProof;
  priceUsd: number;
}

export interface MarketDigestResult {
  summary: string;
  digest: MarketDigest;
  brief: BriefEnvelope;
  eventRisk: EventRiskEnvelope;
  settlements: SettlementProof[];
  priceUsd: number;
}

function isBriefEnvelope(parsed: unknown): parsed is BriefEnvelope {
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    "data" in parsed &&
    typeof (parsed as { data: unknown }).data === "object" &&
    (parsed as { data: { coins?: unknown } }).data !== null &&
    Array.isArray(
      (parsed as { data: { coins?: unknown } }).data.coins,
    )
  );
}

function isEventRiskEnvelope(parsed: unknown): parsed is EventRiskEnvelope {
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    "data" in parsed &&
    typeof (parsed as { data: unknown }).data === "object" &&
    (parsed as { data: { events?: unknown } }).data !== null &&
    Array.isArray(
      (parsed as { data: { events?: unknown } }).data.events,
    )
  );
}

/** One-line-per-coin human summary of a brief, for the calling agent. */
export function formatBriefSummary(brief: BriefEnvelope): string {
  const { data } = brief;
  const lines: string[] = [
    `Market brief as of ${data.asOf} (source: ${brief.source}).`,
  ];
  for (const c of data.coins) {
    const sign = (n: number) => (n >= 0 ? "+" : "");
    lines.push(
      `${c.symbol.toUpperCase()} $${c.price} (${sign(c.change24h)}${c.change24h}% 24h, ` +
        `${sign(c.change7d)}${c.change7d}% 7d, ${sign(c.change30d)}${c.change30d}% 30d, rank #${c.marketCapRank})`,
    );
  }
  if (data.events.length > 0) {
    lines.push(`Upcoming events (${data.events.length}):`);
    for (const e of data.events) {
      lines.push(`- ${e.date} ${e.time} — ${e.title} [${e.category}, importance ${e.importance}]`);
    }
  }
  if (data.flags.length > 0) {
    lines.push(`Risk flags (${data.flags.length}):`);
    for (const f of data.flags) lines.push(`- ${f}`);
  }
  return lines.join("\n");
}

/** Human summary of an event-risk calendar, for the calling agent. */
export function formatEventRiskSummary(eventRisk: EventRiskEnvelope): string {
  const { data } = eventRisk;
  const lines: string[] = [
    `Event risk from ${data.from} over ${data.days} day(s): ${data.events.length} scheduled event(s), ` +
      `${data.highImportance} high-importance (source: ${eventRisk.source}).`,
  ];
  for (const e of data.events) {
    const when = e.time ? `${e.date} ${e.time}` : e.date;
    lines.push(
      `- ${when} — ${e.title} [${e.category}, ${e.region}, importance ${e.importance}]`,
    );
  }
  return lines.join("\n");
}

async function buyBrief(payFetch: typeof fetch): Promise<MarketBriefResult> {
  const { data: brief, settlement } = await fetchPaidJson(
    payFetch,
    BRIEF_URL,
    "brief",
    isBriefEnvelope,
  );
  return {
    summary: formatBriefSummary(brief),
    brief,
    settlement,
    priceUsd: BRIEF_PRICE_USD,
  };
}

async function buyEventRisk(
  payFetch: typeof fetch,
  days: number,
  minImportance: number,
): Promise<EventRiskResult> {
  const url = new URL(EVENT_RISK_URL);
  url.searchParams.set("days", String(days));
  url.searchParams.set("minImportance", String(minImportance));
  const { data: eventRisk, settlement } = await fetchPaidJson(
    payFetch,
    url.toString(),
    "event-risk",
    isEventRiskEnvelope,
  );
  return {
    summary: formatEventRiskSummary(eventRisk),
    eventRisk,
    settlement,
    priceUsd: EVENT_RISK_PRICE_USD,
  };
}

export interface BlockchainIqTools {
  /** Address that pays for the calls (USDC on Base). */
  payer: string;
  marketBrief: Tool<z.infer<typeof MarketBriefInputSchema>, string>;
  eventRisk: Tool<z.infer<typeof EventRiskInputSchema>, string>;
  marketDigest: Tool<z.infer<typeof MarketDigestInputSchema>, string>;
}

/**
 * Build the three tools. The private key comes from `privateKey` or, by
 * default, the AGENT_PRIVATE_KEY environment variable. Never hardcode a key.
 *
 * Pass the returned tools to `generateText` / `streamText`, e.g.:
 *
 * ```ts
 * import { generateText } from "ai";
 * import { createBlockchainIqTools } from "blockchain-iq-vercel-ai-sdk";
 *
 * const tools = createBlockchainIqTools();
 * const { text } = await generateText({
 *   model,
 *   tools: { marketDigest: tools.marketDigest },
 *   prompt: "Is this a good week to add to a crypto position?",
 * });
 * ```
 */
export function createBlockchainIqTools(
  options: BlockchainIqToolsOptions = {},
): BlockchainIqTools {
  const { fetch: payFetch, payer } = createPaidFetch(options);

  const marketBrief = tool({
    description:
      "Fetch the Blockchain IQ crypto market brief: BTC, ETH, SOL and XRP prices " +
      "with 24h/7d/30d moves, scheduled macro and crypto events in the next 48 hours, " +
      "and short risk flags. One call costs $0.01 in USDC on Base, paid via x402 " +
      "(gasless settlement for the payer). No input parameters. Returns the brief " +
      "JSON plus the settlement proof (transaction hash, payer, network).",
    inputSchema: MarketBriefInputSchema,
    execute: async () => JSON.stringify(await buyBrief(payFetch), null, 2),
  });

  const eventRisk = tool({
    description:
      "Fetch the Blockchain IQ event-risk calendar: scheduled market-moving events " +
      "for the next N days (default 7, up to 90) — US data releases with release " +
      "times, FOMC/ECB/BoJ decisions, Treasury auctions and dated crypto and " +
      "regulatory milestones, each with importance 1–3 and an official source. " +
      "One call costs $0.05 in USDC on Base, paid via x402 (gasless settlement " +
      "for the payer). Optional inputs: days (1–90, default 7) and minImportance " +
      "(1–3, default 1). Returns the calendar JSON plus the settlement proof " +
      "(transaction hash, payer, network).",
    inputSchema: EventRiskInputSchema,
    execute: async ({ days, minImportance }) =>
      JSON.stringify(await buyEventRisk(payFetch, days, minImportance), null, 2),
  });

  const marketDigest = tool({
    description:
      "Buy the Blockchain IQ market brief ($0.01) and event-risk calendar ($0.05) " +
      "and fuse them into a decision-ready market digest: market regime (risk-on / " +
      "risk-off / mixed) from 24h breadth checked against the 7d trend, best/worst " +
      "movers, whipsaw warnings, high-importance events landing in the next 48 hours, " +
      "and a deterministic decision checklist (hold / size / proceed, each with its " +
      "reason). Total cost $0.06 in USDC on Base, paid via x402 (gasless settlement " +
      "for the payer, each payment capped at $0.05). Optional inputs: days (1–90, " +
      "default 7) and minImportance (1–3, default 1) for the event-risk leg. Returns " +
      "the digest JSON plus both settlement proofs (transaction hashes, payer, network).",
    inputSchema: MarketDigestInputSchema,
    execute: async ({ days, minImportance }) => {
      const briefResult = await buyBrief(payFetch);
      const riskResult = await buyEventRisk(payFetch, days, minImportance);
      const calls: DigestCall[] = [
        { resource: "brief", priceUsd: BRIEF_PRICE_USD, settlement: briefResult.settlement },
        { resource: "event-risk", priceUsd: EVENT_RISK_PRICE_USD, settlement: riskResult.settlement },
      ];
      const digest = buildMarketDigest(
        briefResult.brief,
        riskResult.eventRisk,
        calls,
      );
      const result: MarketDigestResult = {
        summary: formatDigestSummary(digest),
        digest,
        brief: briefResult.brief,
        eventRisk: riskResult.eventRisk,
        settlements: [briefResult.settlement, riskResult.settlement],
        priceUsd: digest.totalCostUsd,
      };
      return JSON.stringify(result, null, 2);
    },
  });

  return { payer, marketBrief, eventRisk, marketDigest };
}
