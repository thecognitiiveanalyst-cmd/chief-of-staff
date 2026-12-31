import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mergePreservingDumps } from "./scripts/cos-sync.mjs";
import { intuitRecurrence, findBestGcalSlot } from "./scripts/recurring-engine.mjs";

const root = process.cwd();
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const mig = fs.readFileSync(path.join(root, "supabase", "migrations", "20261230_cos_state.sql"), "utf8");

test("Craft HTML contains all 4 views (Inbox, Today's 3, Schedule & Recurring, 3 PM Batch), FABs, SW, and Zero-PHI/Privacy guards", () => {
  assert.match(html, /data-tab="inbox"/);
  assert.match(html, /data-tab="top3"/);
  assert.match(html, /data-tab="schedule"/);
  assert.match(html, /data-tab="batch"/);
  assert.match(html, /id="fabPlus"/);
  assert.match(html, /Zero veteran names or medical details/);
  assert.match(html, /navigator\.serviceWorker\.register\("sw\.js"\)/);
  assert.doesNotMatch(html, /service_role|sb_secret_/i, "Secret keys must never appear in client HTML");
  assert.doesNotMatch(html, /thisguy8187|0126DC|3525-0655|6477|L0067|\$868|\$1,526|ZKXRCJ/i, "Personal finance/account details must never be hardcoded in public HTML");
  assert.match(html, /isRecDoneToday/, "Recurring done-today check must guard empty doneDay/day");
  assert.doesNotMatch(html, /r\.doneDay\s*===\s*st\.day/, "Never compare raw empty doneDay === empty st.day");
});

test("Inline JavaScript in Craft index.html parses cleanly with zero syntax errors", () => {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, "Inline script block missing");
  new Function(m[1]);
});

test("Service worker caches core PWA assets and skips cross-origin Supabase calls", () => {
  assert.match(sw, /manifest\.webmanifest/);
  assert.match(sw, /url\.origin !== location\.origin/);
});

test("Supabase migration enforces owner-only RLS and revokes anon", () => {
  assert.match(mig, /enable row level security/i);
  assert.match(mig, /revoke all on table public\.cos_state from public, anon/i);
  assert.match(mig, /auth\.uid\(\) = user_id/i);
});

test("intuitRecurrence detects eBay & Facebook Marketplace buyer checks as Front-1 bounded recurring loops", () => {
  const r = intuitRecurrence("Check eBay and Facebook Marketplace for messages from potential buyers of things I'm selling");
  assert.equal(r.isRecurring, true);
  assert.equal(r.kind, "bounded");
  assert.equal(r.rank, "Front-1");
  assert.equal(r.durationMin, 10);
  assert.match(r.retireCondition, /sell/i);
});

test("findBestGcalSlot respects 2:30-5:30 PM window, 15-min buffers, and Friday 4:15-4:50 PM lock", () => {
  // Event from 2:30-3:00 PM (870..900) leaves 3:00-3:15 buffer blocked -> first clean slot is 3:15 PM (915)
  const slot1 = findBestGcalSlot([{ startMin: 870, endMin: 900, allDay: false, transparent: false }], { durationMin: 10, isFriday: false });
  assert.equal(slot1.found, true);
  assert.equal(slot1.startMin, 915);
  assert.equal(slot1.label, "3:15 PM–3:25 PM");

  // Friday lock: if 2:30-4:15 is busy, must skip 4:15-5:05 (4:50+15m buffer) and land at 5:15 PM (1035)
  const slot2 = findBestGcalSlot([{ startMin: 870, endMin: 975, allDay: false, transparent: false }], { durationMin: 10, isFriday: true });
  assert.equal(slot2.found, true);
  assert.ok(slot2.startMin >= 1020, "Must not overlap Friday 4:15-4:50 PM catch-up");
});

test("mergePreservingDumps never drops a new voice dump or recurring loop added on phone", () => {
  const remote = {
    ts: 100,
    dumps: [{ id: "d_phone", text: "eBay buyer message", tag: "auto", createdMs: 200, status: "new" }],
    recurring: [{ id: "r_phone", title: "eBay checks", status: "active" }]
  };
  const next = { ts: 150, day: "2026-12-31", dumps: [], recurring: [{ id: "r_esd", title: "Weekly ESD", status: "active" }] };
  const merged = mergePreservingDumps(remote, next);
  assert.equal(merged.dumps.length, 1);
  assert.equal(merged.recurring.length, 2);
});
