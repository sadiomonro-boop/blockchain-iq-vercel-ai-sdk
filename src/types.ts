/**
 * Shared shapes for the Blockchain IQ x402 API responses.
 *
 * The API returns an envelope (`source`, `disclaimer`, `terms`, plus a
 * `data` object) for each paid resource. These types describe the two
 * resources this package buys: the market brief and the event-risk
 * calendar. They are written from the public catalogue
 * (GET https://www.blockchainiq.co/api/x402/v1) and the responses it
 * documents — not copied from any other integration.
 */

export interface BriefCoin {
  coinId: string;
  symbol: string;
  price: number;
  change24h: number;
  change7d: number;
  change30d: number;
  marketCapRank: number;
}

export interface BriefEvent {
  date: string;
  time: string;
  title: string;
  category: string;
  importance: number;
}

export interface BriefData {
  asOf: string;
  coins: BriefCoin[];
  events: BriefEvent[];
  flags: string[];
}

export interface BriefEnvelope {
  source: string;
  disclaimer: string;
  terms: string;
  flagCount: number;
  eventCount: number;
  data: BriefData;
}

export interface EventRiskEvent {
  id: string;
  date: string;
  /** US Eastern HH:MM, or null when the release time is not fixed. */
  time: string | null;
  category: string;
  region: string;
  title: string;
  /** 1 (low) to 3 (high). */
  importance: number;
  firm: boolean;
  source: string;
  sourceUrl: string;
}

export interface EventRiskData {
  from: string;
  days: number;
  events: EventRiskEvent[];
  highImportance: number;
}

export interface EventRiskEnvelope {
  source: string;
  disclaimer: string;
  terms: string;
  count: number;
  data: EventRiskData;
}

/** Settlement proof carried by the PAYMENT-RESPONSE header of a paid call. */
export interface SettlementProof {
  success: boolean;
  payer?: string;
  /** Base transaction hash — the evidence a contest entry needs. */
  transaction: string;
  network: string;
  /** Amount settled, in atomic USDC units (6 decimals), when reported. */
  amount?: string;
}

/** One paid resource inside a digest: what was bought and what it cost. */
export interface DigestCall {
  resource: "brief" | "event-risk";
  priceUsd: number;
  settlement: SettlementProof;
}
