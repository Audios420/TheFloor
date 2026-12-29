// Tests for lib/quotes.ts. Run with: npm test (Node 22.6 or later; loads the TypeScript file directly).
import { test } from "node:test";
import assert from "node:assert/strict";
import { barEnd, live, parseAlpaca, parseYahoo, resetQuotes, sessionAt, shape } from "../lib/quotes.ts";

// December: New York is UTC-5, so 9:30 AM ET is 14:30Z and 4 PM ET is 21:00Z.
const iso = (s) => new Date(s).toISOString();
function bars(date, fromUtc, toUtc, stepMin, base = 100) {
  const out = [];
  for (let t = Date.parse(`${date}T${fromUtc}Z`), k = 0; t < Date.parse(`${date}T${toUtc}Z`); t += stepMin * 60e3, k++) {
    const c = base + k * 0.1;
    out.push({ d: new Date(t).toISOString(), open: c - 0.05, high: c + 0.2, low: c - 0.2, close: c, volume: 1000 + k });
  }
  return out;
}
const TUE = "2026-12-15", WED = "2026-12-16";
// Tuesday regular session, then Wednesday pre-market, regular session and after hours.
const twoDays = [...bars(TUE, "14:30:00", "21:00:00", 5, 90), ...bars(WED, "12:00:00", "14:30:00", 5, 99), ...bars(WED, "14:30:00", "21:00:00", 5, 100), ...bars(WED, "21:00:00", "22:00:00", 5, 110)];

test("sessions follow the New York clock, daylight saving included", () => {
  assert.equal(sessionAt("2026-12-16T15:00:00Z"), "regular"); // 10:00 AM EST
  assert.equal(sessionAt("2026-12-16T13:00:00Z"), "pre");
  assert.equal(sessionAt("2026-12-16T21:30:00Z"), "after");
  assert.equal(sessionAt("2026-12-17T02:00:00Z"), "closed");
  assert.equal(sessionAt("2026-12-19T16:00:00Z"), "closed"); // Saturday
  assert.equal(sessionAt("2026-07-15T13:45:00Z"), "regular"); // 9:45 AM EDT
  assert.equal(sessionAt("2026-07-15T14:30:00Z"), "regular");
  assert.equal(sessionAt("2026-07-15T20:30:00Z"), "after"); // 4:30 PM EDT
});

test("1D keeps the latest day's regular session, with the previous close and a later after-hours price", () => {
  const v = shape("LMT", "1D", "alpaca_sip", twoDays, new Date("2026-12-16T22:10:00Z"));
  assert.equal(v.bars.length, 78); // 6.5 hours of 5-minute candles
  assert.equal(v.bars[0].d, iso("2026-12-16T14:30:00Z"));
  assert.equal(v.bars.at(-1).d, iso("2026-12-16T20:55:00Z"));
  assert.equal(v.price, v.bars.at(-1).close);
  assert.equal(v.as_of, iso("2026-12-16T21:00:00Z")); // the last candle's end
  assert.equal(v.prev_close, twoDays.filter((b) => b.d < "2026-12-15T21:00").at(-1).close);
  assert.ok(v.ext_price > 110 && v.ext_as_of > v.as_of);
  assert.equal(v.ext_session, "after");
  assert.equal(v.session, "after");
  assert.equal(v.delay_min, 15);
  assert.equal(v.volume_note, null);
});

test("1W keeps up to five trading days and nothing outside regular hours", () => {
  const week = ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", TUE, WED].flatMap((d) => bars(d, "13:00:00", "22:00:00", 30));
  const v = shape("LMT", "1W", "yahoo", week, new Date("2026-12-17T15:00:00Z"));
  const days = new Set(v.bars.map((b) => b.d.slice(0, 10)));
  assert.deepEqual([...days], ["2026-12-10", "2026-12-11", "2026-12-14", TUE, WED]);
  assert.equal(v.bars.length, 5 * 13);
});

test("IEX prices drop volume and say why", () => {
  const v = shape("LMT", "1D", "alpaca_iex", twoDays, new Date("2026-12-16T22:10:00Z"));
  assert.ok(v.bars.every((b) => b.volume === null));
  assert.match(v.volume_note, /one exchange/);
  assert.equal(v.delay_min, 0);
});

test("a candle's end never runs past the 4 PM close", () => {
  assert.equal(barEnd("2026-12-16T20:45:00Z", 30), iso("2026-12-16T21:00:00Z"));
  assert.equal(barEnd("2026-12-16T15:00:00Z", 5), iso("2026-12-16T15:05:00Z"));
});

test("parsers skip candles with missing numbers", () => {
  const y = parseYahoo({ chart: { result: [{ timestamp: [1765895400, 1765895700], indicators: { quote: [{ open: [1, null], high: [2, 2], low: [0.5, 1], close: [1.5, 1.5], volume: [10, 20] }] } }] } });
  assert.equal(y.length, 1);
  assert.deepEqual(y[0], { d: iso(1765895400 * 1000), open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
  const a = parseAlpaca({ bars: { LMT: [{ t: "2026-12-16T14:30:00Z", o: 1, h: 2, l: 0.5, c: 1.5, v: 7 }, { t: "2026-12-16T14:35:00Z", o: null, h: 2, l: 1, c: 1, v: 1 }] } }, "LMT");
  assert.equal(a.length, 1);
  assert.equal(parseAlpaca({}, "LMT").length, 0);
});

// ---- live(): source order, fallbacks, cache, and keys never leaving the server -----------------------------------

const SECRET = "test-secret-do-not-show";
const env = { ALPACA_KEY_ID: "test-id", ALPACA_SECRET_KEY: SECRET };
const toAlpaca = (b) => ({ bars: { LMT: b.map((x) => ({ t: x.d, o: x.open, h: x.high, l: x.low, c: x.close, v: x.volume })) } });
const toYahoo = (b) => ({ chart: { result: [{ timestamp: b.map((x) => Date.parse(x.d) / 1000), indicators: { quote: [{ open: b.map((x) => x.open), high: b.map((x) => x.high), low: b.map((x) => x.low), close: b.map((x) => x.close), volume: b.map((x) => x.volume) }] } }] } });
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(answers) {
  const calls = [];
  const f = async (url, init) => {
    const u = new URL(String(url));
    const kind = u.hostname.includes("alpaca") ? u.searchParams.get("feed") : "yahoo";
    calls.push({ kind, u, headers: init?.headers || {} });
    const a = answers[kind];
    if (!a) throw new Error("network down");
    return a(u);
  };
  return { f, calls };
}
async function quietly(fn) {
  const warn = console.warn, lines = [];
  console.warn = (...x) => lines.push(x.join(" "));
  try { return { v: await fn(), lines }; } finally { console.warn = warn; }
}
const atClose = new Date("2026-12-16T22:10:00Z");

test("the free full-market feed is asked for data at least 15 minutes old, with the keys in headers only", async () => {
  resetQuotes();
  const { f, calls } = fakeFetch({ sip: () => json(200, toAlpaca(twoDays)) });
  const v = await live("LMT", "1D", true, { now: atClose, fetch: f, env });
  assert.equal(v.source, "alpaca_sip");
  assert.equal(calls.length, 1);
  const end = Date.parse(calls[0].u.searchParams.get("end"));
  assert.ok(atClose.getTime() - end >= 15 * 60e3);
  assert.equal(calls[0].u.searchParams.get("timeframe"), "5Min");
  assert.ok(!calls[0].u.href.includes(SECRET));
  assert.equal(calls[0].headers["APCA-API-SECRET-KEY"], SECRET);
  assert.ok(!JSON.stringify(v).includes(SECRET));
});

test("an account refused the full-market feed uses IEX, and later views skip the refused call", async () => {
  resetQuotes();
  const iexBars = [...bars(TUE, "14:30:00", "21:00:00", 5), ...bars(WED, "14:30:00", "16:00:00", 5)];
  const { f, calls } = fakeFetch({ sip: () => json(403, { message: "subscription does not permit querying recent SIP data" }), iex: () => json(200, toAlpaca(iexBars)) });
  const now = new Date("2026-12-16T16:02:00Z"); // 11:02 AM, market open
  const v = await live("LMT", "1D", true, { now, fetch: f, env });
  assert.equal(v.source, "alpaca_iex");
  assert.equal(calls.filter((c) => c.kind === "iex")[0].u.searchParams.get("end"), null); // IEX is live
  await live("LMT", "1W", true, { now, fetch: f, env });
  assert.deepEqual(calls.map((c) => c.kind), ["sip", "iex", "iex"]);
});

test("stale IEX trades during market hours fall back to Yahoo", async () => {
  resetQuotes();
  const old = [...bars(TUE, "14:30:00", "21:00:00", 5), ...bars(WED, "14:30:00", "14:40:00", 5)];
  const { f } = fakeFetch({ sip: () => json(403, {}), iex: () => json(200, toAlpaca(old)), yahoo: () => json(200, toYahoo(twoDays.filter((b) => b.d < "2026-12-16T16:05")) ) });
  const v = await live("LMT", "1D", true, { now: new Date("2026-12-16T16:10:00Z"), fetch: f, env });
  assert.equal(v.source, "yahoo");
});

test("Yahoo is used when Alpaca isn't set up, isn't allowed for this user, or fails, and failures don't log the keys", async () => {
  for (const [useAlpaca, e, answers] of [
    [true, {}, {}],
    [false, env, {}],
    [true, env, { sip: () => json(500, {}) }],
    [true, env, {}], // network error
  ]) {
    resetQuotes();
    const { f, calls } = fakeFetch({ ...answers, yahoo: () => json(200, toYahoo(twoDays)) });
    const { v, lines } = await quietly(() => live("LMT", "1D", useAlpaca, { now: atClose, fetch: f, env: e }));
    assert.equal(v.source, "yahoo");
    if (!useAlpaca || !e.ALPACA_KEY_ID) assert.ok(calls.every((c) => c.kind === "yahoo"));
    assert.ok(lines.every((l) => !l.includes(SECRET)));
  }
});

test("answers are cached briefly, and nothing at all comes back as null", async () => {
  resetQuotes();
  const { f, calls } = fakeFetch({ yahoo: () => json(200, toYahoo(twoDays)) });
  await live("LMT", "1D", false, { now: atClose, fetch: f });
  await live("LMT", "1D", false, { now: new Date(atClose.getTime() + 60e3), fetch: f });
  assert.equal(calls.length, 1); // market closed: cached for 15 minutes
  resetQuotes();
  const none = fakeFetch({});
  const { v } = await quietly(() => live("LMT", "1D", false, { now: atClose, fetch: none.f }));
  assert.equal(v, null);
});

test("a stray weekend print is not shown as an after-hours price", () => {
  const sat = bars("2026-12-19", "15:00:00", "15:10:00", 5, 120); // Saturday
  const v = shape("LMT", "1D", "yahoo", [...twoDays.filter((b) => b.d < "2026-12-16T21:00"), ...sat], new Date("2026-12-19T16:00:00Z"));
  assert.equal(v.ext_price, null);
  assert.equal(v.session, "closed");
});

const isDay = (d) => (b) => b.d.startsWith(d);
test("just after the open the full-market feed only has yesterday, so live IEX trades are used", async () => {
  resetQuotes();
  const { f, calls } = fakeFetch({ sip: () => json(200, toAlpaca(twoDays.filter(isDay(TUE)))), iex: () => json(200, toAlpaca([...twoDays.filter(isDay(TUE)), ...bars(WED, "14:30:00", "14:40:00", 5, 200)])) });
  const now = new Date("2026-12-16T14:38:00Z"); // 9:38 AM
  const v = await live("LMT", "1D", true, { now, fetch: f, env });
  assert.equal(v.source, "alpaca_iex");
  assert.equal(v.as_of, now.toISOString()); // the 9:35 candle is still being built: never "as of" the future
  assert.deepEqual(calls.map((c) => c.kind), ["sip", "iex"]);
});

test("a stock nobody has traded today keeps the newest price any source has", async () => {
  resetQuotes();
  const tue = toAlpaca(twoDays.filter(isDay(TUE)));
  const { f } = fakeFetch({ sip: () => json(200, tue), iex: () => json(200, tue) });
  const { v } = await quietly(() => live("LMT", "1D", true, { now: new Date("2026-12-16T16:00:00Z"), fetch: f, env }));
  assert.equal(v.source, "alpaca_sip");
  assert.equal(v.as_of, "2026-12-15T21:00:00.000Z");
});

test("an answer from before the open isn't reused once the market opens", async () => {
  resetQuotes();
  const { f, calls } = fakeFetch({ yahoo: () => json(200, toYahoo(twoDays.filter((b) => b.d < "2026-12-16T14:30"))) });
  assert.equal((await live("LMT", "1D", false, { now: new Date("2026-12-16T14:29:00Z"), fetch: f })).session, "pre");
  assert.equal((await live("LMT", "1D", false, { now: new Date("2026-12-16T14:31:00Z"), fetch: f })).session, "regular");
  assert.equal(calls.length, 2);
});

test("several views of one stock at once ask the source once", async () => {
  resetQuotes();
  const { f, calls } = fakeFetch({ yahoo: () => json(200, toYahoo(twoDays)) });
  await Promise.all([1, 2, 3].map(() => live("LMT", "1D", false, { now: atClose, fetch: f })));
  assert.equal(calls.length, 1);
});
