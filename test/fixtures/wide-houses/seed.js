#!/usr/bin/env node
/**
 * Seeds a temporary houses directory with 24 realistic listings that stress
 * mobile layout (long addresses/statuses, photos, price history, schoolIds).
 */
const fs = require("fs");
const path = require("path");

const STREETS = [
  "Longmeadow",
  "Abronia",
  "Seagrove",
  "Chimney Hill",
  "Moss Farm",
  "Pleasant View",
  "Westover",
  "White Pine",
  "Clearhurst",
  "Glen Springs",
  "Fallbrook",
  "Galway",
  "Woodbridge",
  "Lemmonwood",
  "Flint Falls",
  "Church",
  "Moss Meadows",
  "Abrams",
  "Royal Lane Extension",
  "North Central Expressway Service",
  "East Northwest Highway",
  "Skillman Street Extension",
  "Walnut Hill Lane",
  "Lovers Lane Extension",
];

function slugify(address) {
  return String(address)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildHouse(index) {
  const number = [9101, 14007, 9223, 99, 11850, 7738, 8026, 8915, 9028, 9178][index % 10] + index * 3;
  const street = STREETS[index % STREETS.length];
  // Occasionally emit an extra-long address / URL to stress overflow-wrap.
  const longSuffix =
    index % 7 === 0
      ? " North Central Expressway Frontage Road Extension Suite 1200B"
      : "";
  const address = `${number} ${street} Dr${longSuffix}, Dallas, TX 752${String(30 + (index % 20)).padStart(2, "0")}`;
  const slug = slugify(`${number}-${street}-dr-dallas-tx`);
  const statuses = [
    "For sale (price cut 12/4/2026)",
    "Pending (since 11/18/2026)",
    "For sale",
    "Contingent — inspection period extended through 12/20/2026 with lender underwriting notes",
    "Sold (found 11/22/2026; price/date not shown; last listed $549,000; buyer financing fell through once)",
  ];
  const listPrice = 450000 + index * 17333;
  const weeks = [];
  for (let w = 0; w < 12; w++) {
    const d = new Date(Date.UTC(2026, 8, 1 + w * 7));
    weeks.push({
      week: d.toISOString().slice(0, 10),
      listPrice: listPrice - (11 - w) * 2500,
    });
  }
  const schoolIds =
    index % 3 === 0
      ? ["mock-elem", "mock-middle", "mock-high"]
      : index % 3 === 1
        ? ["mock-elem", "mock-high"]
        : ["mock-middle"];

  return {
    slug,
    address,
    zillowUrl: `https://www.zillow.com/homedetails/${encodeURIComponent(address).replace(/%20/g, "-")}/extremely-long-path-segment-for-overflow-testing-${index}/1_zpid/`,
    photoUrl: index % 4 === 0 ? "" : `/img/placeholder.svg`,
    status: statuses[index % statuses.length],
    listPrice,
    yearBuilt: 1965 + (index % 40),
    sqft: 1800 + index * 47,
    pricePerSqft: Math.round(listPrice / (1800 + index * 47)),
    beds: 3 + (index % 3),
    baths: 2 + (index % 3) * 0.5,
    lotAcres: Number((0.15 + (index % 5) * 0.05).toFixed(2)),
    garageSpaces: 1 + (index % 3),
    hoaMonthly: index % 2 ? 45 + index : 0,
    stories: 1 + (index % 2),
    hasPool: index % 5 === 0,
    propertyTaxAnnual: 8000 + index * 120,
    daysOnMarket: 10 + index,
    schoolIds,
    lastUpdated: "2026-12-07",
    priceHistory: weeks,
    coords: { lat: 32.85 + index * 0.01, lon: -96.75 - index * 0.008 },
  };
}

function seedWideHouses(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith(".json")) fs.unlinkSync(path.join(dir, file));
  }
  const houses = [];
  for (let i = 0; i < 24; i++) {
    const house = buildHouse(i);
    houses.push(house);
    const { slug, ...rest } = house;
    fs.writeFileSync(path.join(dir, `${slug}.json`), JSON.stringify(rest, null, 2));
  }
  return houses;
}

if (require.main === module) {
  const out = process.argv[2] || path.join(__dirname, "houses");
  const houses = seedWideHouses(out);
  console.log(`Seeded ${houses.length} houses into ${out}`);
}

module.exports = { seedWideHouses, buildHouse };
