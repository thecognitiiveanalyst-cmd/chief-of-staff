#!/usr/bin/env node
// Local Chief of Staff sync CLI — reads credentials ONLY from ~/.anchorpoint/cos.env (never committed).
// Also pulls live Google Calendar (gcalendar CLI) + Baseline state (pb_state) read-only.
// Usage:
//   node scripts/cos-sync.mjs pull            -> pulls cos_state + live GCal + Baseline into vault outputs/chief-of-staff/inbox-sync.json
//   node scripts/cos-sync.mjs push <file.json> -> merges any new remote dumps/recurring checks and pushes updated state to Supabase
//   node scripts/cos-sync.mjs status          -> prints compact counts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pullLiveGcal, intuitRecurrence, findBestGcalSlot } from "./recurring-engine.mjs";

const ENV_PATH = path.join(os.homedir(), ".anchorpoint", "cos.env");
const OUT_PATH = path.join(os.homedir(), "personal-os", "second-brain", "outputs", "chief-of-staff", "inbox-sync.json");

export function loadEnv(file = ENV_PATH) {
  if (!fs.existsSync(file)) throw new Error("Missing " + file);
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

export function mergePreservingDumps(remote, nextState) {
  const out = structuredClone(nextState);
  out.ts = Date.now();
  const byId = new Map();
  for (const d of (remote?.dumps || [])) if (d?.id) byId.set(d.id, d);
  for (const d of (nextState?.dumps || [])) if (d?.id) byId.set(d.id, d);
  out.dumps = Array.from(byId.values()).sort((a, b) => (b.createdMs || 0) - (a.createdMs || 0));

  const recById = new Map();
  for (const r of (remote?.recurring || [])) if (r?.id) recById.set(r.id, r);
  for (const r of (nextState?.recurring || [])) if (r?.id) recById.set(r.id, r);
  out.recurring = Array.from(recById.values());
  return out;
}

function sbHeaders(srKey) {
  const h = { apikey: srKey, "Content-Type": "application/json" };
  if (srKey.startsWith("eyJ")) h.Authorization = "Bearer " + srKey;
  return h;
}

async function fetchRow(env, table) {
  const url = `${env.SUPABASE_URL}/rest/v1/${table}?user_id=eq.${encodeURIComponent(env.COS_USER_ID)}&select=data,updated_at`;
  const r = await fetch(url, { headers: sbHeaders(env.SUPABASE_SERVICE_ROLE_KEY) });
  if (!r.ok) throw new Error(`${table} GET failed: HTTP ${r.status}`);
  const rows = await r.json();
  return rows[0] || null;
}

async function upsertCos(env, data) {
  const url = `${env.SUPABASE_URL}/rest/v1/cos_state?on_conflict=user_id`;
  const r = await fetch(url, {
    method: "POST",
    headers: { ...sbHeaders(env.SUPABASE_SERVICE_ROLE_KEY), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: env.COS_USER_ID, data, updated_at: new Date().toISOString() })
  });
  if (!r.ok) throw new Error(`cos_state upsert failed: HTTP ${r.status} ${await r.text()}`);
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || !["pull", "push", "status"].includes(cmd)) {
    console.log("Usage: node scripts/cos-sync.mjs <pull|push file.json|status>");
    process.exit(1);
  }
  const env = loadEnv();
  if (!env.COS_USER_ID) throw new Error("COS_USER_ID missing in " + ENV_PATH);

  const cosRow = await fetchRow(env, "cos_state");
  if (cmd === "pull" || cmd === "status") {
    const gcal = pullLiveGcal(7);
    if (gcal && gcal.error) console.error("Warning: pullLiveGcal failed:", gcal.error);
    const gcalEvents = Array.isArray(gcal) ? gcal : [];
    const newDumpsWithHints = (cosRow?.data?.dumps || [])
      .filter((d) => d.status === "new")
      .map((d) => ({ ...d, intuition: intuitRecurrence(d.text) }));

    const payload = {
      syncedAt: new Date().toISOString(),
      cos: cosRow?.data || null,
      newDumpsAnalyzed: newDumpsWithHints,
      gcalCount: gcalEvents.length,
      gcalEvents
    };
    if (cmd === "pull") {
      fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
      fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), "utf8");
      console.log("Wrote", OUT_PATH);
    }
    const c = payload.cos || {};
    const newDumps = (c.dumps || []).filter((x) => x.status === "new").length;
    const openTop3 = (c.top3 || []).filter((x) => x.status !== "done").length;
    const openBatch = (c.batch3pm?.needsYou || []).filter((x) => x.status !== "done").length;
    const activeRec = (c.recurring || []).filter((x) => x.status !== "retired").length;
    console.log(`Status | day=${c.day || "none"} | newDumps=${newDumps} | openTop3=${openTop3} | openBatch=${openBatch} | activeRecurring=${activeRec} | gcal7d=${gcalEvents.length}`);
    return;
  }

  if (cmd === "push") {
    if (!arg || !fs.existsSync(arg)) throw new Error("JSON file required for push");
    const nextState = JSON.parse(fs.readFileSync(arg, "utf8"));
    // Refresh live GCal snapshot automatically on push unless explicitly pre-filled
    const gcal = pullLiveGcal(7);
    if (gcal && gcal.error) console.error("Warning: pullLiveGcal failed:", gcal.error);
    if (Array.isArray(gcal) && gcal.length) {
      nextState.gcal = gcal;
      nextState.gcalSyncedAt = new Date().toISOString();
      // Compute recommended conflict-free slot for each active recurring task on target day (reserving each slot so loops never collide)
      const targetDay = nextState.day || gcal[0]?.day;
      const dayEvs = gcal.filter((e) => e.day === targetDay).map((e) => ({ ...e }));
      const isFri = targetDay ? new Date(targetDay + "T12:00:00-08:00").getDay() === 5 : false;
      for (const rec of (nextState.recurring || [])) {
        if (rec.status !== "retired" && !rec.lockedSlot) {
          const best = findBestGcalSlot(dayEvs, { durationMin: rec.durationMin || 10, isFriday: isFri, prefer3pm: true });
          rec.suggestedSlotToday = best.label;
          if (best.found) {
            dayEvs.push({ startMin: best.startMin, endMin: best.endMin, allDay: false, transparent: false });
          }
        }
      }
    }
    const merged = mergePreservingDumps(cosRow?.data, nextState);
    await upsertCos(env, merged);
    console.log(`Pushed cos_state | day=${merged.day} | top3=${(merged.top3 || []).length} | batch=${(merged.batch3pm?.needsYou || []).length} | recurring=${(merged.recurring || []).length} | gcal=${(merged.gcal || []).length}`);
  }
}

if (import.meta.url === "file:///" + process.argv[1].replace(/\\/g, "/")) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
