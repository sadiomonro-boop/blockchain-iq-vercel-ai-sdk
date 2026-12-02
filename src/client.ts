/**
 * The x402 payment plumbing: turn a wallet private key into a fetch that
 * can settle Blockchain IQ's 402 challenges in USDC on Base.
 *
 * Flow (x402 v2, "exact" scheme, gasless for the payer):
 *   1. GET the resource with no payment -> HTTP 402 + PAYMENT-REQUIRED
 *      header naming price, asset (USDC on Base, eip155:8453) and payee.
 *   2. The x402 client signs a USDC authorization for exactly that amount
 *      and retries with it. The facilitator submits the transfer, so the
 *      payer needs no Base ETH for gas.
 *   3. HTTP 200 returns the data plus a PAYMENT-RESPONSE header carrying
 *      the settlement proof (payer, network, transaction hash).
 *
 * Safety: the client is built with `spendControls.maxAmountPerPayment`
 * ($0.05 by default), so no single payment above that cap can ever be
 * signed. A 404 or any other error response is never charged by the API.
 */

import { privateKeyToAccount } from "viem/accounts";
import {
  wrapFetchWithPayment,
  x402Client,
  decodePaymentResponseHeader,
} from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";

/** Price of one brief call, in USDC. */
export const BRIEF_PRICE_USD = 0.01;
/** Price of one event-risk call, in USDC. */
export const EVENT_RISK_PRICE_USD = 0.05;
/** Hard per-payment cap enforced by the x402 client, in USD. */
export const DEFAULT_MAX_AMOUNT_PER_PAYMENT_USD = 0.05;
/** USDC on Base — the asset named by the API's payment terms. */
export const USDC_ON_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** The payee named by the API's payment terms. */
export const BLOCKCHAIN_IQ_PAY_TO =
  "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";

/**
 * Blockchain IQ Listing Partner tag (issued 2 Dec 2026, verified
 * recognized: true). Sent as a header on every paid call so the call is
 * credited to the partner (10% of the gross price). It never changes the
 * price or the payment flow.
 */
export const PARTNER_TAG = "sadiocrypto";
export const PARTNER_HEADER = "x-biq-partner";

/**
 * Wrap a fetch so every request carries the partner tag. Merges with
 * whatever headers the caller (or the x402 client, e.g. the payment
 * header on the retry) already set — nothing is dropped.
 */
export function withPartnerTag(baseFetch: typeof fetch): typeof fetch {
  return ((...args: Parameters<typeof fetch>) => {
    const [input, init] = args;
    const headers = new Headers(
      input instanceof Request ? input.headers : init?.headers,
    );
    headers.set(PARTNER_HEADER, PARTNER_TAG);
    if (input instanceof Request) {
      return baseFetch(new Request(input, { headers }));
    }
    return baseFetch(input, { ...init, headers });
  }) as typeof fetch;
}

export const BRIEF_URL = "https://www.blockchainiq.co/api/x402/v1/brief";
export const EVENT_RISK_URL =
  "https://www.blockchainiq.co/api/x402/v1/event-risk";
export const CATALOGUE_URL = "https://www.blockchainiq.co/api/x402/v1";
export const SAMPLE_URL = "https://www.blockchainiq.co/api/x402/v1/sample";

export interface PaidFetchOptions {
  /** Hex private key (0x + 64 hex chars). Defaults to AGENT_PRIVATE_KEY. */
  privateKey?: string;
  /** Per-payment USD cap. Default $0.05 — covers both resources. */
  maxAmountPerPayment?: number;
  /**
   * Test seam: a fetch implementation to call instead of the real
   * x402-wrapped fetch. When set, no payment is attempted.
   */
  fetchImpl?: typeof fetch;
}

export interface PaidFetch {
  /** Fetch that settles 402 challenges automatically (or the test seam). */
  fetch: typeof fetch;
  /** Address that pays (USDC on Base). */
  payer: string;
}

const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

/** Validate a private key string; throws a helpful error when it is unusable. */
export function resolvePrivateKey(privateKey?: string): string {
  const key = privateKey ?? process.env.AGENT_PRIVATE_KEY;
  if (!key) {
    throw new Error(
      "No wallet: set AGENT_PRIVATE_KEY (0x + 64 hex chars) or pass privateKey. " +
        "Use a dedicated wallet holding a little USDC on Base, never a main wallet.",
    );
  }
  if (!PRIVATE_KEY_RE.test(key)) {
    throw new Error(
      "AGENT_PRIVATE_KEY must be a 0x-prefixed 64-hex-character private key.",
    );
  }
  return key;
}

/**
 * Build the payment-capable fetch. Throws when no valid key is configured,
 * so a tool can never be constructed in a state where a paid call would
 * fail halfway through.
 */
export function createPaidFetch(options: PaidFetchOptions = {}): PaidFetch {
  const key = resolvePrivateKey(options.privateKey);
  const account = privateKeyToAccount(key as `0x${string}`);
  if (options.fetchImpl) {
    // Test seam: the injected fetch is used as-is, no payment is attempted.
    return { fetch: options.fetchImpl, payer: account.address };
  }
  const maxAmountPerPayment =
    options.maxAmountPerPayment ?? DEFAULT_MAX_AMOUNT_PER_PAYMENT_USD;
  const client = x402Client.fromConfig({
    schemes: [{ network: "eip155:*", client: new ExactEvmScheme(account) }],
    spendControls: { maxAmountPerPayment },
  });
  return { fetch: wrapFetchWithPayment(withPartnerTag(fetch), client), payer: account.address };
}

/**
 * Decode the PAYMENT-RESPONSE header of a settled x402 call into the
 * settlement proof. Returns null when the header is absent (no payment
 * happened); throws on a malformed header so a paid call never silently
 * loses its proof.
 */
export function parseSettlementProof(
  headerValue: string | null,
): import("./types.js").SettlementProof | null {
  if (!headerValue) return null;
  let decoded: unknown;
  try {
    decoded = decodePaymentResponseHeader(headerValue);
  } catch (err) {
    throw new Error(
      `Could not decode the PAYMENT-RESPONSE header: ${(err as Error).message}`,
    );
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    !("transaction" in decoded)
  ) {
    throw new Error(
      "PAYMENT-RESPONSE header decoded but has no transaction hash.",
    );
  }
  const d = decoded as Record<string, unknown>;
  return {
    success: d.success === true,
    payer: typeof d.payer === "string" ? d.payer : undefined,
    transaction: String(d.transaction),
    network: String(d.network ?? ""),
    amount: typeof d.amount === "string" ? d.amount : undefined,
  };
}

/**
 * Fetch a URL with the paid fetch and parse the JSON body, requiring the
 * settlement proof. Shared by every tool so a paid call has exactly one
 * error path: non-2xx, non-JSON, wrong shape, or missing proof all throw
 * with the first 500 characters of the body for diagnosis.
 */
export async function fetchPaidJson<T>(
  payFetch: typeof fetch,
  url: string,
  resourceName: string,
  shapeCheck: (parsed: unknown) => parsed is T,
): Promise<{ data: T; settlement: import("./types.js").SettlementProof }> {
  const res = await payFetch(url);
  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(
      `Blockchain IQ ${resourceName} call failed with HTTP ${res.status}: ${bodyText.slice(0, 500)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    throw new Error(
      `Blockchain IQ ${resourceName} call returned non-JSON: ${bodyText.slice(0, 500)}`,
    );
  }
  if (!shapeCheck(parsed)) {
    throw new Error(
      `Blockchain IQ ${resourceName} response has an unexpected shape: ${bodyText.slice(0, 500)}`,
    );
  }
  const settlement = parseSettlementProof(res.headers.get("payment-response"));
  if (!settlement) {
    throw new Error(
      "Paid call succeeded but the response has no PAYMENT-RESPONSE header — " +
        "the settlement proof (transaction hash) is missing.",
    );
  }
  return { data: parsed, settlement };
}
