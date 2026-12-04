# blockchain-iq-vercel-ai-sdk

Vercel AI SDK tools for the [Blockchain IQ](https://www.blockchainiq.co)
x402 crypto data API. Buy market data per call in USDC on Base — no
account, no API key — and turn it into a decision-ready digest an agent
can act on.

Built for the Blockchain IQ Happy Holidays Build Contest
([rules](https://www.blockchainiq.co/happy-holidays)): $100 USDC per
slot, three slots (Solana Agent Kit, Vercel AI SDK, Bankr skills).
Entries close 25 December 2026, 11:59 PM Central. This repository is the
**Vercel AI SDK** slot.

## What it does

Three tools, built with the `tool()` helper from the Vercel AI SDK
(`ai` v5):

| Tool | What it buys | Price |
| --- | --- | --- |
| `blockchain_iq_market_brief` | Crypto market brief: BTC, ETH, SOL and XRP prices with 24h/7d/30d moves, scheduled events in the next 48h, risk flags. No parameters. | **$0.01** |
| `blockchain_iq_event_risk` | Scheduled market-moving events for the next N days (default 7, up to 90): US data releases, FOMC/ECB/BoJ decisions, Treasury auctions, dated crypto/regulatory milestones, each with importance 1–3 and an official source. Optional `days` (1–90) and `minImportance` (1–3). | **$0.05** |
| `blockchain_iq_market_digest` | Both resources fused into a **decision-ready market digest**: market regime (risk-on / risk-off / mixed) from 24h breadth checked against the 7d trend, best/worst movers, whipsaw warnings for coins that moved ≥3% in 24h, high-importance events landing in the next 48h with the nearest one named, and a deterministic decision checklist (hold / size / proceed — each with its reason). | **$0.06** (two calls) |

Every tool returns the data JSON plus a human summary and the
settlement proof (transaction hash, payer, network) — the proof is what
a contest entry needs. The digest is the creative core: a raw brief
says what prices did and a raw calendar says what is scheduled; the
digest says what to *do* — hold new entries until after the next
high-importance release, size down into an event window, or proceed
because the window is clear — with every rule spelled out so the
agent's next step is auditable. The numbers are heuristics for triage,
not investment advice (the API's own disclaimer is carried through
into every digest).

## Install

```bash
git clone https://github.com/sadiomonro-boop/blockchain-iq-vercel-ai-sdk
cd blockchain-iq-vercel-ai-sdk
npm install
npm run build
```

Node 18+ required. Built and tested with `ai` **5.x**.

## Usage

The tools pay from their own wallet, so give them a dedicated wallet
holding a little USDC on Base — never a main wallet. The key comes
from the `AGENT_PRIVATE_KEY` environment variable (or the `privateKey`
option). It is read at runtime only and must never be committed.

```ts
import { generateText } from "ai";
import { createBlockchainIqTools } from "blockchain-iq-vercel-ai-sdk";

const tools = createBlockchainIqTools(); // reads AGENT_PRIVATE_KEY

const { text } = await generateText({
  model, // any AI SDK model
  tools: {
    marketDigest: tools.marketDigest,
    marketBrief: tools.marketBrief,
    eventRisk: tools.eventRisk,
  },
  prompt: "Is this a good week to add to a crypto position, and why?",
});
```

Or use a tool directly, without an agent:

```ts
import { createBlockchainIqTools } from "blockchain-iq-vercel-ai-sdk";

const tools = createBlockchainIqTools();
const raw = await tools.marketDigest.execute(
  { days: 7, minImportance: 1 },
  { toolCallId: "digest-1", messages: [] },
);
const result = JSON.parse(raw);
console.log(result.summary);
console.log(result.digest.checklist);
console.log(result.settlements); // transaction hashes for the contest entry
```

`createBlockchainIqTools({ privateKey })` passes the key explicitly;
`maxAmountPerPayment` (USD, default `0.05`) raises or lowers the
per-payment cap.

## How the paid call works

1. A tool GETs `https://www.blockchainiq.co/api/x402/v1/brief` (or
   `/event-risk?days=7&minImportance=1`) with no headers.
2. The API answers **HTTP 402** with a `PAYMENT-REQUIRED` header:
   base64 JSON naming the price ($0.01 / $0.05), the asset (USDC on
   Base, `eip155:8453`) and the address to pay.
3. The x402 client (`@x402/fetch` + `@x402/evm`) signs a USDC payment
   for that amount and retries with it. **Settlement is gasless for the
   payer** — the payer signs an authorization; the facilitator submits
   the transfer. The client's spend control refuses any single payment
   above **$0.05**, so a tool can only ever buy the $0.01 brief and the
   $0.05 event-risk call (a 404 or an error response is never charged
   by the API).
4. The API returns HTTP 200 with the data JSON plus a
   `PAYMENT-RESPONSE` header carrying the settlement proof (payer,
   network, transaction hash). Each tool returns the data plus that
   proof as a JSON string.

Free, no-payment endpoints for testing: the catalogue
(`GET /api/x402/v1`, lists every resource, price and response shape)
and the free sample (`GET /api/x402/v1/sample`, Bitcoin network
activity — a 503 means its figures are missing or more than 3 days
old).

## Demo (spends $0.06)

```bash
AGENT_PRIVATE_KEY=0x... npm run demo
```

Prints the digest summary plus both settlement proofs and Basescan
links. The wallet needs a little USDC on Base first.

Free demo (spends nothing, needs no key):

```bash
npm run demo:free
```

Fetches the catalogue and the free sample endpoint.

## Tests (spend nothing)

```bash
npm test
```

- `test/api-free.test.mjs` — live, free checks: catalogue lists the
  brief at $0.01 and event-risk at $0.05; the sample endpoint returns a
  valid sample or the documented stale-data 503; unpaid brief and
  event-risk calls return HTTP 402 with `PAYMENT-REQUIRED` headers
  naming the exact Base terms ($0.01 / $0.05, USDC on Base, the
  Blockchain IQ payee).
- `test/digest.test.mjs` — fully mocked: the pure digest rules (regime,
  breadth, movers, 48h event pressure, hold/size/proceed checklist),
  key validation, tool input schemas, brief/event-risk/digest parsing,
  settlement-proof extraction, and error paths (402, non-JSON, wrong
  shape, missing proof).

The paid path itself (402 → sign → retry → 200 + proof) is covered by
the demo, not by the tests — tests must never spend.

## Files

```
src/
  types.ts                   API response shapes + settlement proof
  client.ts                  x402 paid-fetch factory, proof parsing, error path
  digest.ts                  pure market-digest builder (the creative core)
  tools.ts                   the three tool() definitions + factory
  index.ts                   public exports
scripts/
  demo.mjs                   one paid digest call, prints summary + proofs
  demo-free.mjs              free catalogue + sample, no key needed
test/
  api-free.test.mjs          live free-endpoint checks (no spending)
  digest.test.mjs            mocked unit tests (no network)
```

## Data: Blockchain IQ x402 endpoints

Buy crypto market data per call with USDC on Base — no account, no API key. The [full catalogue](https://www.blockchainiq.co/api/x402/v1?partner=sadiocrypto) covers market briefs, event-risk calendars, stablecoin snapshots and research packs, from $0.01 per call. New: the BIQ Signed Oracle serves a signed cbBTC/WETH price for $0.03 per call, verifiable on-chain on Base, and its public keys and daily signed log are free. Setup for agents: [Blockchain IQ agents page](https://www.blockchainiq.co/agents).

Referral link: [Blockchain IQ pricing — 25% off Founder's Club](https://www.blockchainiq.co/pricing?ref=sadiocrypto)

## License

MIT. Market data is not investment advice (see the API's own
disclaimer in every response).
