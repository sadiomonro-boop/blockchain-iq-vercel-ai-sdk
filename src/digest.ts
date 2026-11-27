/**
 * The creative core of this integration: turn the two paid Blockchain IQ
 * resources into a decision-ready market digest.
 *
 * A raw brief tells an agent what prices did; a raw calendar tells it what
 * is scheduled. Neither tells it what to *do*. `buildMarketDigest` fuses
 * both into one structured answer an agent can act on without a second
 * reasoning pass:
 *
 * - market regime (risk-on / risk-off / mixed) from 24h breadth plus a
 *   7-day trend check, so a one-day spike cannot masquerade as a trend;
 * - movers and whipsaw warnings (|24h move| >= 3%);
 * - event pressure: the high-importance events landing inside the next
 *   48 hours, with the nearest one named, so the agent knows *when* the
 *   next volatility window opens;
 * - a deterministic decision checklist — hold / size / proceed rules
 *   derived from the regime and the event clock, each with its reason
 *   spelled out, so the agent's next step is auditable.
 *
 * This module is pure: no network, no wallet, no dates taken from the
 * environment. Every rule is unit-tested with fixtures. The numbers are
 * heuristics for triage, not investment advice — the API's own disclaimer
 * is carried through into every digest.
 */

import type {
  BriefEnvelope,
  EventRiskEnvelope,
  EventRiskEvent,
  DigestCall,
} from "./types.js";

export type MarketRegime = "risk-on" | "risk-off" | "mixed";

export interface DigestMover {
  symbol: string;
  price: number;
  change24h: number;
  change7d: number;
}

export interface DigestEventPressure {
  /** High-importance (importance 3) events inside the next 48 hours. */
  highWithin48h: number;
  /** All events (any importance) inside the next 48 hours. */
  totalWithin48h: number;
  nearestHigh: { title: string; when: string; hoursAway: number } | null;
  byCategory: Record<string, number>;
}

export interface DigestChecklistItem {
  /** When the action applies: now, before the next event, after it, or watch. */
  timing: "now" | "before-event" | "after-event" | "watch";
  action: string;
  reason: string;
}

export interface MarketDigest {
  asOf: string;
  regime: MarketRegime;
  regimeNote: string;
  breadth24h: number;
  avgChange24h: number;
  avgChange7d: number;
  bestMover: DigestMover | null;
  worstMover: DigestMover | null;
  volatileSymbols: string[];
  eventPressure: DigestEventPressure;
  checklist: DigestChecklistItem[];
  riskFlags: string[];
  calls: DigestCall[];
  totalCostUsd: number;
  disclaimer: string;
}

/** A coin counts as volatile (whipsaw risk) at this |24h move|. */
export const VOLATILE_MOVE_PCT = 3;
/** The event window the digest reasons about, in hours. */
export const EVENT_WINDOW_HOURS = 48;
/** December is EST (UTC-5); event times are US Eastern. */
const EASTERN_TO_UTC_HOURS = 5;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Hours from `now` until an event dated `date` (YYYY-MM-DD) at `time`
 * (HH:MM Eastern, or null). Returns null when the date cannot be parsed.
 * Times are converted from US Eastern (EST in December) to UTC.
 */
export function hoursUntilEvent(
  date: string,
  time: string | null,
  now: Date,
): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  let hh = 0;
  let mm = 0;
  if (time) {
    const t = /^(\d{1,2}):(\d{2})/.exec(time.trim());
    if (!t) return null;
    hh = Number(t[1]);
    mm = Number(t[2]);
  }
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), hh, mm) +
    EASTERN_TO_UTC_HOURS * 3_600_000;
  return (utc - now.getTime()) / 3_600_000;
}

function eventWhenLabel(e: { date: string; time: string | null }): string {
  return e.time ? `${e.date} ${e.time} ET` : `${e.date} (ET)`;
}

/**
 * Build the digest from a brief and an event-risk calendar. `now` defaults
 * to the current time and is injectable so tests can freeze the clock.
 */
export function buildMarketDigest(
  brief: BriefEnvelope,
  eventRisk: EventRiskEnvelope,
  calls: DigestCall[],
  now: Date = new Date(),
): MarketDigest {
  const coins = brief.data.coins ?? [];
  const up24h = coins.filter((c) => c.change24h > 0).length;
  const breadth24h = coins.length > 0 ? up24h / coins.length : 0;
  const avg = (xs: number[]) =>
    xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  const avgChange24h = round1(avg(coins.map((c) => c.change24h)));
  const avgChange7d = round1(avg(coins.map((c) => c.change7d)));

  let regime: MarketRegime;
  if (avgChange24h >= 1 && breadth24h >= 0.75) regime = "risk-on";
  else if (avgChange24h <= -1 && breadth24h <= 0.25) regime = "risk-off";
  else regime = "mixed";
  const trendAgrees =
    (regime === "risk-on" && avgChange7d > 0) ||
    (regime === "risk-off" && avgChange7d < 0) ||
    regime === "mixed";
  const regimeNote =
    regime === "mixed"
      ? "No clear direction: the 24h move is narrow or split across coins."
      : trendAgrees
        ? `The 7d trend (${avgChange7d >= 0 ? "+" : ""}${avgChange7d}% avg) agrees with the 24h move.`
        : `Caution: the 7d trend (${avgChange7d >= 0 ? "+" : ""}${avgChange7d}% avg) disagrees with the 24h move — today may be a bounce, not a turn.`;

  const sorted = [...coins].sort((a, b) => b.change24h - a.change24h);
  const toMover = (c: (typeof coins)[number]): DigestMover => ({
    symbol: c.symbol.toUpperCase(),
    price: c.price,
    change24h: c.change24h,
    change7d: c.change7d,
  });
  const bestMover = sorted.length > 0 ? toMover(sorted[0]) : null;
  const worstMover =
    sorted.length > 0 ? toMover(sorted[sorted.length - 1]) : null;
  const volatileSymbols = coins
    .filter((c) => Math.abs(c.change24h) >= VOLATILE_MOVE_PCT)
    .map((c) => c.symbol.toUpperCase());

  // --- event pressure: what lands inside the next 48 hours -------------
  const timed: { event: EventRiskEvent; hoursAway: number }[] = [];
  for (const e of eventRisk.data.events ?? []) {
    const h = hoursUntilEvent(e.date, e.time, now);
    if (h !== null && h >= 0 && h <= EVENT_WINDOW_HOURS) {
      timed.push({ event: e, hoursAway: h });
    }
  }
  const high = timed.filter(({ event }) => event.importance === 3);
  high.sort((a, b) => a.hoursAway - b.hoursAway);
  const byCategory: Record<string, number> = {};
  for (const { event } of timed) {
    byCategory[event.category] = (byCategory[event.category] ?? 0) + 1;
  }
  const nearestHigh =
    high.length > 0
      ? {
          title: high[0].event.title,
          when: eventWhenLabel(high[0].event),
          hoursAway: round1(high[0].hoursAway),
        }
      : null;
  const eventPressure: DigestEventPressure = {
    highWithin48h: high.length,
    totalWithin48h: timed.length,
    nearestHigh,
    byCategory,
  };

  // --- decision checklist: deterministic rules, reasons spelled out ---
  const checklist: DigestChecklistItem[] = [];
  if (nearestHigh && nearestHigh.hoursAway <= 24) {
    checklist.push({
      timing: "after-event",
      action: `Hold new entries until after ${nearestHigh.title} (${nearestHigh.when}).`,
      reason: `A high-importance event lands in ~${nearestHigh.hoursAway}h; entries opened now can be whipsawed by the release.`,
    });
  } else if (nearestHigh) {
    checklist.push({
      timing: "before-event",
      action: `Size any new entry for the ${nearestHigh.title} window (${nearestHigh.when}).`,
      reason: `A high-importance event lands in ~${nearestHigh.hoursAway}h — inside 48h but not imminent, so reduced size, not a full hold.`,
    });
  }
  if (regime === "risk-off") {
    checklist.push({
      timing: "now",
      action: "Favour defence: smaller size, no fresh leverage, keep dry powder.",
      reason: `Risk-off regime — ${coins.length - up24h}/${coins.length} coins down 24h, avg ${avgChange24h}%.`,
    });
  } else if (regime === "risk-on" && !nearestHigh) {
    checklist.push({
      timing: "now",
      action: "Window is clear: planned entries can proceed at normal size.",
      reason: "Risk-on regime with no high-importance event inside the next 48h.",
    });
  } else if (regime === "mixed") {
    checklist.push({
      timing: "now",
      action: "No clear direction: wait for the 7d trend or the next high event to confirm before adding size.",
      reason: `Breadth is split (${up24h}/${coins.length} coins up 24h, avg ${avgChange24h}%).`,
    });
  }
  if (volatileSymbols.length > 0) {
    checklist.push({
      timing: "now",
      action: `Expect whipsaw in ${volatileSymbols.join(", ")}: use limit orders, avoid market orders.`,
      reason: `These coins moved >= ${VOLATILE_MOVE_PCT}% in 24h.`,
    });
  }
  for (const flag of brief.data.flags ?? []) {
    checklist.push({ timing: "watch", action: `Watch: ${flag}`, reason: "Risk flag from the market brief." });
  }
  if (checklist.length === 0) {
    checklist.push({
      timing: "now",
      action: "No action signalled: market is quiet and no event is imminent.",
      reason: "Regime is mixed, no volatile coins, no flags, no high event within 48h.",
    });
  }

  return {
    asOf: brief.data.asOf,
    regime,
    regimeNote,
    breadth24h: Math.round(breadth24h * 100) / 100,
    avgChange24h,
    avgChange7d,
    bestMover,
    worstMover,
    volatileSymbols,
    eventPressure,
    checklist,
    riskFlags: [...(brief.data.flags ?? [])],
    calls,
    totalCostUsd: Math.round(
      calls.reduce((sum, c) => sum + c.priceUsd, 0) * 100,
    ) / 100,
    disclaimer: brief.disclaimer,
  };
}

/** One human-readable rendering of a digest, for the calling agent. */
export function formatDigestSummary(digest: MarketDigest): string {
  const lines: string[] = [
    `Market digest as of ${digest.asOf}: regime ${digest.regime} — ${digest.regimeNote}`,
    `Breadth: ${Math.round(digest.breadth24h * 100)}% of coins up 24h (avg ${digest.avgChange24h >= 0 ? "+" : ""}${digest.avgChange24h}% 24h, ${digest.avgChange7d >= 0 ? "+" : ""}${digest.avgChange7d}% 7d).`,
  ];
  if (digest.bestMover && digest.worstMover) {
    lines.push(
      `Best: ${digest.bestMover.symbol} ${digest.bestMover.change24h >= 0 ? "+" : ""}${digest.bestMover.change24h}% 24h; ` +
        `worst: ${digest.worstMover.symbol} ${digest.worstMover.change24h >= 0 ? "+" : ""}${digest.worstMover.change24h}% 24h.`,
    );
  }
  const p = digest.eventPressure;
  lines.push(
    p.nearestHigh
      ? `Event pressure: ${p.highWithin48h} high-importance event(s) in the next 48h; nearest is ${p.nearestHigh.title} in ~${p.nearestHigh.hoursAway}h (${p.nearestHigh.when}).`
      : `Event pressure: no high-importance event in the next 48h (${p.totalWithin48h} event(s) total).`,
  );
  lines.push("Decision checklist:");
  for (const item of digest.checklist) {
    lines.push(`- [${item.timing}] ${item.action} (${item.reason})`);
  }
  lines.push(
    `Cost: $${digest.totalCostUsd.toFixed(2)} for ${digest.calls.length} paid call(s) (${digest.calls.map((c) => `${c.resource} $${c.priceUsd.toFixed(2)}`).join(", ")}).`,
  );
  return lines.join("\n");
}
