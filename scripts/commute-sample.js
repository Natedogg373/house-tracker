#!/usr/bin/env node
/**
 * Run one commute sample pass immediately (for testing).
 * Usage: npm run commute:sample
 *
 * Respects TOMTOM_API_KEY / GOOGLE_MAPS_API_KEY and COMMUTE_PROVIDER.
 * Uses --force to bypass the sample-now rate limit.
 */
require("dotenv").config();

const {
  openCommuteDb,
  getCommuteDbPath,
  sampleNow,
  providerStatus,
  listLocations,
  loadSettings,
} = require("../lib/commute");

async function main() {
  openCommuteDb();
  const status = providerStatus();
  console.log(`[commute:sample] DB ${getCommuteDbPath()}`);
  console.log(`[commute:sample] provider=${status.provider} configured=${status.configured}`);
  if (!status.configured) {
    console.error(`[commute:sample] ${status.message}`);
    process.exitCode = 1;
    return;
  }

  const settings = loadSettings();
  const locations = listLocations({ includeInactive: false });
  console.log(
    `[commute:sample] ${locations.length} active work location(s); timezone=${settings.timezone}`
  );

  const result = await sampleNow({ force: true });
  console.log("[commute:sample] result:", JSON.stringify(result, null, 2));
  if (!result.ok && result.reason === "api_key_missing") process.exitCode = 1;
}

main().catch((err) => {
  console.error("[commute:sample] failed:", err.message || err);
  process.exitCode = 1;
});
