#!/usr/bin/env node
/**
 * Demo: one paid Blockchain IQ market digest ($0.06 USDC on Base).
 *
 *   AGENT_PRIVATE_KEY=0x... npm run demo
 *
 * The wallet must hold a little USDC on Base. Settlement is gasless for the
 * payer. Each payment is capped at $0.05 by the x402 client, so this demo
 * can never spend more than $0.01 (brief) + $0.05 (event-risk) = $0.06.
 *
 * Prints the digest summary plus both settlement proofs and Basescan links
 * — the proofs are what a contest entry needs.
 */
import { createBlockchainIqTools } from "../dist/index.js";

const key = process.env.AGENT_PRIVATE_KEY;
if (!key) {
  console.error(
    "Missing AGENT_PRIVATE_KEY.\n" +
      "Usage: AGENT_PRIVATE_KEY=0x... npm run demo\n" +
      "Use a dedicated wallet holding a little USDC on Base, never a main wallet.",
  );
  process.exit(1);
}

const tools = createBlockchainIqTools();
console.log(`Payer: ${tools.payer}`);
console.log("Calling blockchain_iq_market_digest ($0.06 USDC on Base)...\n");

const raw = await tools.marketDigest.execute(
  { days: 7, minImportance: 1 },
  { toolCallId: "demo-market-digest", messages: [] },
);
const result = JSON.parse(raw);

console.log(result.summary);
console.log("\n--- Settlement proofs ---");
for (const s of result.settlements) {
  console.log(`success:     ${s.success}`);
  console.log(`transaction: ${s.transaction}`);
  console.log(`payer:       ${s.payer ?? "(not reported)"}`);
  console.log(`network:     ${s.network}`);
  if (s.amount !== undefined) {
    console.log(`amount:      ${s.amount} (atomic USDC, 6 decimals)`);
  }
  console.log(`Explorer: https://basescan.org/tx/${s.transaction}\n`);
}
console.log(`Total price: $${result.priceUsd.toFixed(2)} USDC`);
