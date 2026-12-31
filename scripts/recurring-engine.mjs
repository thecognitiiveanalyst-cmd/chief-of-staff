// Recurring Task Intuition & Compass-Weighted GCal Placement Engine
// Pure logic (testable offline) + live gcalendar readonly pull helper.

import { execFileSync } from "node:child_process";

const COMPASS_RULES = [
  { rank: "Front-1", re: /\b(rent|flex|gesa|esd|unemployment|worksource|seap|ebay|facebook marketplace|fb marketplace|offerup|buyer|buyers|selling|resale|reselling|case #?\d+|stripe|invoice|refund|pse|electric|hipaa|phi|overdraft|due today|due tomorrow|deadline)\b/i, reason: "Near-term cash, deadline, or daily leak (Compass #1: money & Anchorpoint)" },
  { rank: "Front-2", re: /\b(casey|parker|family|date|social|ymca|basketball|lift|workout|baseline|neck|sleep|health|writing|essay)\b/i, reason: "Compass #2–3 active pillar or protected weekly commitment" },
  { rank: "Front-3", re: /\b(build|app|script|automation|skill|dashboard|design|refactor|upgrade|experiment)\b/i, reason: "Compass-aligned build with no 24-hour cliff" },
  { rank: "Upkeep", re: /\b(mail|laundry|groceries|safeway|costco|clean|errand|oil change|dentist|cancel|subscription)\b/i, reason: "Life upkeep chore" }
];

const RECURRING_HINTS = [
  {
    re: /\b(ebay|facebook marketplace|fb marketplace|offerup|poshmark|vinted|buyer messages?|selling .* online|resale messages?)\b/i,
    kind: "bounded",
    cadence: "Daily (3:00 PM Batch + optional 5:30 PM glance)",
    rrule: "FREQ=DAILY",
    durationMin: 10,
    slotType: "Quick-fix",
    retireCondition: "Until all active listings sell",
    preferredWindow: "15:00-15:10",
    whySlot: "Bundles into your 3:00 PM Admin Batch (10m Quick-fix) so buyer messages never interrupt your sacred 7:45–11:00 AM Anchorpoint Client Block."
  },
  {
    re: /\b(weekly claim|esd|upwork|job search)\b/i,
    kind: "standing",
    cadence: "Weekly (Sun claim · Thu/Fri check)",
    rrule: "FREQ=WEEKLY;BYDAY=SU",
    durationMin: 15,
    slotType: "Quick-fix",
    retireCondition: "Until SEAP approved or off UI",
    preferredWindow: "15:00-15:15",
    whySlot: "Protects $821/wk WA UI income without touching weekday morning revenue hours."
  },
  {
    re: /\b(every day|daily|each day|for the last \d+ days|every morning|every evening|ongoing|recurring|keep checking|check daily)\b/i,
    kind: "bounded",
    cadence: "Daily (10m in 3:00 PM Batch)",
    rrule: "FREQ=DAILY",
    durationMin: 10,
    slotType: "Quick-fix",
    retireCondition: "Tap Retire when this loop ends",
    preferredWindow: "15:00-15:10",
    whySlot: "Placed in your 2:30–5:30 PM personal booking window inside the 3:00 PM batch to avoid extra context switches."
  },
  {
    re: /\b(every week|weekly|every (mon|tue|wed|thu|fri|sat|sun))\b/i,
    kind: "standing",
    cadence: "Weekly",
    rrule: "FREQ=WEEKLY",
    durationMin: 30,
    slotType: "Deep",
    retireCondition: "Standing weekly rhythm",
    preferredWindow: "14:30-15:00",
    whySlot: "Placed in your 2:30–5:30 PM personal deep-work window with 15-minute buffers."
  }
];

export function scoreCompassRank(text) {
  const s = String(text || "");
  for (const r of COMPASS_RULES) {
    if (r.re.test(s)) return { rank: r.rank, reason: r.reason };
  }
  return { rank: "Upkeep", reason: "General one-off triage" };
}

export function intuitRecurrence(text) {
  const s = String(text || "");
  const compass = scoreCompassRank(s);
  for (const h of RECURRING_HINTS) {
    if (h.re.test(s)) {
      return {
        isRecurring: true,
        kind: h.kind,
        cadence: h.cadence,
        rrule: h.rrule,
        durationMin: h.durationMin,
        slotType: h.slotType,
        retireCondition: h.retireCondition,
        preferredWindow: h.preferredWindow,
        whySlot: h.whySlot,
        rank: compass.rank,
        compassReason: compass.reason
      };
    }
  }
  return {
    isRecurring: false,
    kind: "one-off",
    cadence: "One-off",
    durationMin: 15,
    slotType: "Quick-fix",
    rank: compass.rank,
    compassReason: compass.reason
  };
}

// Given a day's existing GCal events (with startMin/endMin in local PT minutes from midnight),
// find the best conflict-free slot inside Carson's 2:30 PM - 5:30 PM (870..1050) window
// respecting 15-min buffers, sacred 7:45-11:00 AM Client Block, and Friday 4:15-4:50 PM safety-net lock.
export function findBestGcalSlot(dayEvents, { durationMin = 10, isFriday = false, prefer3pm = true } = {}) {
  const WIN_START = 14 * 60 + 30; // 2:30 PM = 870
  const WIN_END = 17 * 60 + 30;   // 5:30 PM = 1050
  const BUFFER = 15;

  const busy = (dayEvents || [])
    .filter((e) => !e.allDay && !e.transparent && typeof e.startMin === "number" && typeof e.endMin === "number")
    .map((e) => ({ start: e.startMin - BUFFER, end: e.endMin + BUFFER }));

  if (isFriday) {
    busy.push({ start: 16 * 60 + 15, end: 16 * 60 + 50 + BUFFER }); // Friday catch-up protected
  }

  const fits = (st) => {
    const en = st + durationMin;
    if (st < WIN_START || en > WIN_END) return false;
    return !busy.some((b) => st < b.end && en > b.start);
  };

  const candidates = [];
  if (prefer3pm) candidates.push(15 * 60); // 3:00 PM first!
  for (let m = WIN_START; m <= WIN_END - durationMin; m += 15) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  const fmtMin = (m) => {
    const h24 = Math.floor(m / 60), mm = m % 60;
    const ap = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${String(mm).padStart(2, "0")} ${ap}`;
  };

  for (const st of candidates) {
    if (fits(st)) {
      return { found: true, startMin: st, endMin: st + durationMin, label: `${fmtMin(st)}–${fmtMin(st + durationMin)}` };
    }
  }
  return { found: false, startMin: null, endMin: null, label: "Window full — bundle inside 3:00 PM Admin Batch or slide to next day" };
}

export function pullLiveGcal(days = 7) {
  const now = new Date();
  // Start of today Pacific (UTC-8 in winter, covers today + next `days` days)
  const startIso = new Date(now.getTime() - 8 * 3600e3).toISOString().slice(0, 10) + "T00:00:00-08:00";
  const endDate = new Date(now.getTime() + days * 86400e3 - 8 * 3600e3).toISOString().slice(0, 10) + "T23:59:59-08:00";
  try {
    const isWin = process.platform === "win32";
    const bin = isWin ? (process.env.ComSpec || "cmd.exe") : "gcalendar";
    const args = isWin
      ? ["/d", "/c", "gcalendar.cmd", "readonly", "events", "--start", startIso, "--end", endDate, "--max", "60", "--json"]
      : ["readonly", "events", "--start", startIso, "--end", endDate, "--max", "60", "--json"];
    const raw = execFileSync(bin, args, { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] });
    const events = JSON.parse(raw);
    return events.map((ev) => {
      const s = ev.start?.dateTime || ev.start?.date || "";
      const e = ev.end?.dateTime || ev.end?.date || "";
      const allDay = !ev.start?.dateTime;
      const parseMin = (iso) => {
        const m = iso.match(/T(\d{2}):(\d{2})/);
        return m ? (+m[1]) * 60 + (+m[2]) : null;
      };
      const fmt12 = (iso) => {
        const m = iso.match(/T(\d{2}):(\d{2})/);
        if (!m) return "All day";
        const h = +m[1], mm = m[2];
        const ap = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 === 0 ? 12 : h % 12;
        return `${h12}:${mm} ${ap}`;
      };
      const desc = String(ev.description || "");
      const rankM = desc.match(/Rank:\s*(Front-1|Front-2|Front-3|Upkeep|Someday)/i);
      return {
        id: ev.id,
        day: s.slice(0, 10),
        startLabel: fmt12(s),
        endLabel: allDay ? "" : fmt12(e),
        startMin: parseMin(s),
        endMin: parseMin(e),
        allDay,
        transparent: ev.transparency === "transparent",
        isTask: desc.includes("[task]"),
        rank: rankM ? rankM[1] : null,
        summary: ev.summary || "(Untitled)"
      };
    });
  } catch (err) {
    return { error: err.message };
  }
}
