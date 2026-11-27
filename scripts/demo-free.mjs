#!/usr/bin/env node
/**
 * Free demo — spends nothing, needs no wallet and no key.
 *
 *   npm run demo:free
 *
 * Fetches the free catalogue (every resource, price and response shape)
 * and the free sample endpoint (Bitcoin network activity). The sample
 * returns a documented 503 when its figures are more than 3 days old;
 * that is an expected outcome, not a failure.
 */
import { CATALOGUE_URL, SAMPLE_URL } from "../dist/index.js";

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Keep the raw text for the failure message.
  }
  return { res, text, json };
}

const catalogue = await get(CATALOGUE_URL);
console.log(`Catalogue: HTTP ${catalogue.res.status}`);
if (catalogue.json?.data) {
  for (const d of catalogue.json.data) {
    console.log(`- ${d.id}: ${d.price} — ${d.path}`);
  }
} else {
  console.log(catalogue.text.slice(0, 500));
}

const sample = await get(SAMPLE_URL);
console.log(`\nSample: HTTP ${sample.res.status}`);
if (sample.res.status === 200) {
  console.log(JSON.stringify(sample.json, null, 2).slice(0, 2000));
} else {
  console.log(sample.text.slice(0, 500));
}
console.log("\nFree demo done — $0 spent, no wallet needed.");
