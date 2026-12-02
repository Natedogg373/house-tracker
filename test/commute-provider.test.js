const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createProvider,
  providerName,
  isConfigured,
  missingKeyMessage,
  redactUrl,
} = require("../lib/commute-provider");

describe("commute provider", () => {
  it("selects provider from env and reports missing keys without leaking secrets", () => {
    assert.equal(providerName({ COMMUTE_PROVIDER: "google" }), "google");
    assert.equal(providerName({}), "tomtom");
    assert.equal(isConfigured({}), false);
    assert.match(missingKeyMessage({}), /TOMTOM_API_KEY/);
    assert.match(missingKeyMessage({ COMMUTE_PROVIDER: "google" }), /GOOGLE_MAPS_API_KEY/);
    assert.match(
      redactUrl("https://api.tomtom.com/routing/1/calculateRoute/1,2:3,4/json?key=super-secret"),
      /key=REDACTED/
    );
    assert.doesNotMatch(
      redactUrl("https://api.tomtom.com/?key=super-secret"),
      /super-secret/
    );
  });

  it("TomTom geocode + matrix use mocked fetch and never require a real key in assertions", async () => {
    const calls = [];
    const fetchFn = async (url, options = {}) => {
      calls.push({ url: String(url), method: options.method || "GET", body: options.body });
      const u = String(url);
      if (u.includes("/geocode/")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { results: [{ position: { lat: 32.9, lon: -96.7 } }] };
          },
          async text() {
            return "";
          },
        };
      }
      if (u.includes("/routing/matrix/2")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: [
                {
                  originIndex: 0,
                  destinationIndex: 0,
                  routeSummary: {
                    lengthInMeters: 12000,
                    travelTimeInSeconds: 900,
                    trafficDelayInSeconds: 120,
                  },
                },
              ],
            };
          },
          async text() {
            return "";
          },
        };
      }
      throw new Error(`unexpected url ${u}`);
    };

    const provider = createProvider({
      env: { TOMTOM_API_KEY: "test-key-not-logged", COMMUTE_PROVIDER: "tomtom" },
      fetchFn,
    });
    assert.equal(provider.isConfigured(), true);
    const geo = await provider.geocode("1 Main St, Dallas, TX");
    assert.deepEqual(geo, { lat: 32.9, lng: -96.7 });

    const routes = await provider.routeMatrix([
      {
        id: "a",
        origin: { lat: 32.9, lng: -96.7 },
        destination: { lat: 32.8, lng: -96.8 },
      },
    ]);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].durationSeconds, 900);
    assert.equal(routes[0].durationTypicalSeconds, 780);
    assert.equal(routes[0].distanceMeters, 12000);
    assert.equal(routes[0].provider, "tomtom");

    // Keys may appear in outbound request URLs; logging helpers must redact them.
    assert.ok(calls.some((call) => /key=test-key-not-logged/.test(call.url)));
    for (const call of calls) {
      assert.doesNotMatch(redactUrl(call.url), /test-key-not-logged/);
    }
  });

  it("Google matrix parses duration strings from mocked fetch", async () => {
    const fetchFn = async (url, options = {}) => {
      assert.match(String(url), /computeRouteMatrix/);
      assert.equal(options.headers["X-Goog-Api-Key"], "google-test-key");
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify([
            {
              originIndex: 0,
              destinationIndex: 0,
              duration: "720s",
              staticDuration: "600s",
              distanceMeters: 10000,
              condition: "ROUTE_EXISTS",
            },
          ]);
        },
        async json() {
          return [];
        },
      };
    };

    const provider = createProvider({
      env: { COMMUTE_PROVIDER: "google", GOOGLE_MAPS_API_KEY: "google-test-key" },
      fetchFn,
    });
    const routes = await provider.routeMatrix([
      {
        id: "b",
        origin: { lat: 1, lng: 2 },
        destination: { lat: 3, lng: 4 },
      },
    ]);
    assert.equal(routes[0].durationSeconds, 720);
    assert.equal(routes[0].durationTypicalSeconds, 600);
    assert.equal(routes[0].provider, "google");
  });
});
