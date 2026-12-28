// Tests for lib/v2/senateCsvCore.ts: the CSV reader and the quick check of an uploaded Senate trades file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { check, checkLine, parseCsv, reportId, usDate } from "../lib/v2/senateCsvCore.ts";

const HEAD = "filer_name,filing_date,transaction_date,ticker,asset_name,asset_type,transaction_type,amount_range,owner,source_url,source";
const A = "11111111-2222-4333-8444-555555555555";
const B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const url = (id, kind = "ptr") => `https://efdsearch.senate.gov/search/view/${kind}/${id}/`;

test("quotes, doubled quotes, commas and line breaks inside quotes, CRLF", () => {
  const rows = parseCsv('a,b,c\r\n"x, y","say ""hi""","line one\r\nline two"\r\n,,\r\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'say "hi"', "line one\r\nline two"], ["", "", ""]]);
  assert.deepEqual(parseCsv("\ufeffa,b\nc,d"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseCsv("a\n\n\nb\n"), [["a"], ["b"]]);
});

test("report links and dates", () => {
  assert.equal(reportId(url(A)), A);
  assert.equal(reportId(url(A.toUpperCase(), "paper")), A);
  assert.equal(reportId(`http://efdsearch.senate.gov/search/view/ptr/${A}/`), null);
  assert.equal(reportId(`https://efdsearch.senate.gov.evil.example/search/view/ptr/${A}/`), null);
  assert.equal(reportId(`https://efdsearch.senate.gov/search/view/annual/${A}/`), null);
  assert.equal(reportId("https://efdsearch.senate.gov/search/view/ptr/not-a-uuid/"), null);
  assert.equal(reportId("--"), null);
  assert.equal(usDate("12/22/2026"), "2026-12-22");
  assert.equal(usDate("2/9/2025"), "2025-02-09");
  assert.equal(usDate("02/30/2025"), null);
  assert.equal(usDate("2026-12-22"), null);
  assert.equal(usDate("13/01/2025"), null);
});

test("the check counts rows, reports, filers and what's new", () => {
  const text = [
    HEAD,
    `"Tuberville, Tommy",12/22/2026,12/01/2026,AAPL,"Apple Inc.
Common Stock",Stock,Purchase,"$1,001 - $15,000",Self,${url(A)},efd`,
    `"Tuberville, Tommy",12/22/2026,12/02/2026,--,"US Treasury Bill",Government Security,Sale (Full),"$15,001 - $50,000",Spouse,${url(A)},efd`,
    `Jane Senator,11/03/2026,10/30/2026,MSFT,Microsoft,Stock,Sale (Partial),"$1,001 - $15,000",Joint,${url(B, "paper")},efd`,
    `Jane Senator,11/03/2026,10/30/2026,MSFT,Microsoft,Stock,Purchase,"$1,001 - $15,000",Joint,https://example.com/ptr/${B}/,efd`,
    `Jane Senator,13/45/2026,10/30/2026,MSFT,Microsoft,Stock,Purchase,"$1,001 - $15,000",Joint,${url(B)},efd`,
    `Jane Senator,11/03/2026,10/30/2026,MSFT,Microsoft,Stock,Gift,"$1,001 - $15,000",Joint,${url(B)},efd`,
    "",
  ].join("\r\n");
  const c = check(text, new Set());
  assert.deepEqual(c, { rows: 6, readable: 3, unreadable: 3, reports: 2, new_reports: 2, new_trades: 3,
    newest_filing: "2026-12-22", filers: 2, missing_columns: [] });
  const known = check(text, new Set([B.toUpperCase()]));
  assert.equal(known.new_reports, 1);
  assert.equal(known.new_trades, 2);
  assert.equal(checkLine(known), "6 rows from 2 senators in 2 reports. Up to 2 trades are new; 1 report is already on file. Amended reports that repeat earlier trades add only what's new. 3 rows can't be read. Newest filing: Dec 22, 2026.");
  assert.match(checkLine(check(text, new Set([A, B]))), /Nothing new: all 2 reports are already on file/);
});

test("wrong or missing columns are listed and nothing else is counted", () => {
  const c = check(`filer_name,filing_date,ticker,asset_name,transaction_type,amount_range,owner,url\nX,12/22/2026,AAPL,A,Purchase,$1,Self,${url(A)}`, new Set());
  assert.deepEqual(c.missing_columns, ["transaction_date", "asset_type", "source_url", "source"]);
  assert.equal(c.rows, 0);
  assert.equal(c.readable, 0);
  assert.match(checkLine(c), /missing columns: transaction_date, asset_type, source_url, source/);
  // Header names are read without regard to case or spaces around them.
  assert.deepEqual(check(HEAD.toUpperCase().replace(/,/g, " , "), new Set()).missing_columns, []);
});

test("the example line reads as plain words", () => {
  assert.equal(checkLine({ rows: 2678, readable: 2675, unreadable: 3, reports: 277, new_reports: 270, new_trades: 2412, newest_filing: "2026-12-22", filers: 37, missing_columns: [] }),
    "2,678 rows from 37 senators in 277 reports. Up to 2,412 trades are new; 7 reports are already on file. Amended reports that repeat earlier trades add only what's new. 3 rows can't be read. Newest filing: Dec 22, 2026.");
});
