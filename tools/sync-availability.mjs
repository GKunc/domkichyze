#!/usr/bin/env node
// Pobiera kalendarze iCal domków (Booking.com) i zapisuje zajęte noce do JSON-a,
// który czyta kalendarz dostępności na stronie głównej (src/js/availability.js).
// Przeglądarka nie może pobrać iCal z Booking bezpośrednio (CORS), więc robi to CI
// przy każdym wdrożeniu i co kilka godzin (schedule w .github/workflows/pages.yml).
// Usage: node tools/sync-availability.mjs [out=src/data/availability.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ROOT } from './lib.mjs';

const out = resolve(process.argv[2] || join(ROOT, 'src/data/availability.json'));
const { houses } = JSON.parse(readFileSync(join(ROOT, 'tools/availability/sources.json'), 'utf8'));
const DAYS_AHEAD = 400;

async function load(src) {
  if (!/^https?:\/\//.test(src)) return readFileSync(join(ROOT, src), 'utf8');
  const res = await fetch(src, { headers: { 'User-Agent': 'availability-sync' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${src.replace(/\?.*/, '?…')} -> HTTP ${res.status}`);
  return res.text();
}

const iso = (d) => d.toISOString().slice(0, 10);
const toIso = (v) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`; // 20261205 or 20261205T140000Z -> 2026-12-05

/** Booked ranges [start, end) as ISO dates; end = check-out day, which is free for arrival. */
export function parseIcal(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/); // unfold continuation lines
  const ranges = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = {};
    else if (line === 'END:VEVENT') {
      if (ev?.start) ranges.push([ev.start, ev.end || nextDay(ev.start)]);
      ev = null;
    } else if (ev) {
      const m = line.match(/^(DTSTART|DTEND)[^:]*:(\d{8})/);
      if (m) ev[m[1] === 'DTSTART' ? 'start' : 'end'] = toIso(m[2]);
    }
  }
  return ranges;
}
function nextDay(d) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return iso(x); }

/** Sort, drop past/far-future, merge overlapping or touching ranges. */
function tidy(ranges, from, to) {
  const merged = [];
  for (const [s, e] of ranges.filter(([s, e]) => e > from && s < to && e > s).sort((a, b) => a[0].localeCompare(b[0]))) {
    const last = merged.at(-1);
    if (last && s <= last[1]) { if (e > last[1]) last[1] = e; } else merged.push([s, e]);
  }
  return merged;
}

const today = new Date();
const from = iso(today);
const to = iso(new Date(today.getTime() + DAYS_AHEAD * 864e5));
const result = { updated: today.toISOString(), houses: [] };
let failed = 0;
for (const h of houses) {
  try {
    const booked = tidy(parseIcal(await load(h.ical)), from, to);
    result.houses.push({ name: h.name, booked });
    console.log(`${h.name}: ${booked.length} zajętych okresów`);
  } catch (e) {
    failed++;
    console.error(`${h.name}: nie udało się pobrać kalendarza (${e.message})`);
  }
}
// Bez kompletu kalendarzy lepiej nie pokazywać nic niż błędnie „wolne” terminy.
if (failed) { console.error('Kalendarz dostępności nie został zaktualizowany.'); process.exit(1); }

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result) + '\n');
console.log(`Zapisano ${out}`);
