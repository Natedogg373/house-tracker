#!/usr/bin/env node
/**
 * Local-only demo seeder for commute screenshots. Do not commit the resulting DB rows
 * as fixture data — this script is for ephemeral local runs.
 */
require("dotenv").config();

const path = require("path");
const {
  openCommuteDb,
  createLocation,
  insertSample,
  getCommuteDbPath,
} = require("../lib/commute");

async function main() {
  const dbPath =
    process.env.SURVEY_DB_PATH ||
    process.env.HOUSES_DB_PATH ||
    path.join(__dirname, "..", "data", "survey.db");
  openCommuteDb(dbPath);

  const office = await createLocation({
    id: "demo-office",
    label: "Demo office (Uptown)",
    address: "2001 Ross Ave, Dallas, TX 75201",
    lat: 32.7872,
    lng: -96.7987,
    active: true,
  });
  const clinic = await createLocation({
    id: "demo-clinic",
    label: "Demo clinic (Lake Highlands)",
    address: "9000 Skillman St, Dallas, TX 75243",
    lat: 32.8945,
    lng: -96.7168,
    active: true,
  });

  // Prefer sample houses when USE_SAMPLE_DATA is on; otherwise use known seed slugs.
  const houses = [
    { slug: "123-maple-demo-st-dallas-tx", address: "123 Maple Demo St, Dallas, TX" },
    { slug: "456-oak-sample-ave-richardson-tx", address: "456 Oak Sample Ave, Richardson, TX" },
    { slug: "789-cedar-placeholder-ln-plano-tx", address: "789 Cedar Placeholder Ln, Plano, TX" },
  ];

  const slotsMorning = ["06:30", "07:00", "07:30", "08:00", "08:30", "09:00", "09:30"];
  const slotsAfternoon = ["15:00", "15:30", "16:00", "16:30", "17:00", "17:30", "18:00"];
  const dates = ["2026-01-12", "2026-01-13", "2026-01-14", "2026-01-15", "2026-01-16"];

  function jitter(base, spread) {
    return Math.round(base + (Math.random() - 0.5) * spread);
  }

  let n = 0;
  for (const house of houses) {
    for (const loc of [office, clinic]) {
      const baseMorning = loc.id === office.id ? 22 * 60 : 14 * 60;
      const baseAfternoon = loc.id === office.id ? 28 * 60 : 16 * 60;
      for (const date of dates) {
        const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
        for (const slot of slotsMorning) {
          const hour = Number(slot.slice(0, 2));
          const bump = (hour - 6) * 45;
          insertSample({
            houseSlug: house.slug,
            houseAddress: house.address,
            locationId: loc.id,
            locationLabel: loc.label,
            locationAddress: loc.address,
            direction: "to_work",
            sampledAt: `${date}T${slot}:00.000Z`,
            localDate: date,
            slot,
            weekday,
            durationSeconds: jitter(baseMorning + bump, 180),
            durationTypicalSeconds: jitter(baseMorning + bump - 90, 60),
            distanceMeters: loc.id === office.id ? 18000 : 9000,
            provider: "demo",
          });
          n += 1;
        }
        for (const slot of slotsAfternoon) {
          const hour = Number(slot.slice(0, 2));
          const bump = (hour - 15) * 50;
          insertSample({
            houseSlug: house.slug,
            houseAddress: house.address,
            locationId: loc.id,
            locationLabel: loc.label,
            locationAddress: loc.address,
            direction: "to_home",
            sampledAt: `${date}T${slot}:00.000Z`,
            localDate: date,
            slot,
            weekday,
            durationSeconds: jitter(baseAfternoon + bump, 200),
            durationTypicalSeconds: jitter(baseAfternoon + bump - 100, 80),
            distanceMeters: loc.id === office.id ? 18000 : 9000,
            provider: "demo",
          });
          n += 1;
        }
      }
    }
  }

  console.log(`[seed-commute-demo] wrote ~${n} samples to ${getCommuteDbPath()} (local demo only)`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
