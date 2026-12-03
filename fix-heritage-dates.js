// ⚠️ SUPERSEDED 2026-12-03: raw POSTs from TLCClient sessions are silently REFUSED
// by process-advancement (server validates PHP-session state the raw client can't
// reproduce; see README). The working fixers are fix-heritage-dates-ui.js (plan +
// double-click via real UI) and fix-heritage-dates-on.js (idempotent ON-only retry).
// Kept for its request-shape documentation and grid() parser only — DO NOT --all.
// DATE CORRECTION: rewrite epoch (12/31/1969) earned_on dates on 46 Heritage Year-1
// cells with their true scheduled dates from the 2025-2027 workbook:
//   Flag Etiquette and History -> 11/11/2025   (17 cells)
//   Founding Fathers           -> 11/18/2025   (15 cells)
//   Early America              -> 12/02/2025   (14 cells)
// Mechanism (decoded from advancement_grid_renderer.min.js + probe):
//   process-advancement is the cell click handler; per POST it TOGGLES completed and,
//   when toggling ON, stores dateSpecified (format mm/dd/yyyy). We toggle OFF (date
//   cleared) then ON with the true date. Only cells currently EARNED with epoch/null
//   dates are touched — never unearned cells, never other steps.
// Modes: node fix-heritage-dates.js                              -> PILOT: one cell only, verify diff
//        node fix-heritage-dates.js --all                        -> apply all remaining cells
//        node fix-heritage-dates.js --cell <id> <mm/dd/yyyy>     -> force-ON one cell (recovery)
import { TLCClient } from './src/tlc-client.js';
import fs from 'fs';

const BADGE = 'acvhb63my62f';
const GROUPS = { l3c59dc048e8: 'Foxes', ib6d767d2f8e: 'Hawks', k37693cfc748: 'ML' };
const STEP_DATES = {
  'Flag Etiquette and History': '11/11/2025',
  'Founding Fathers': '11/18/2025',
  'Early America': '12/02/2025',
};
const ALL = process.argv.includes('--all');
const CELL_MODE = process.argv.includes('--cell');
// Tracked-event context the staff page currently posts with every cell click
// (dropdown "Track event attendance"; track_attendance=0 means NO attendance side effect).
// NOTE: this event is user/profile setting — RE-CHECK before each run against the
// dropdown value on the live page.
const EVENT_ID = 'evsxifjoddhp';

const tlc = new TLCClient();
await tlc.start();
const page = await tlc.fetchText('/advancement/index?level=wt&user_id=l3c59dc048e8,ib6d767d2f8e,k37693cfc748&award_id=&style=grid');
const meta = (page.body.match(/name="csrf-token" content="([^"]+)"/) || [])[1];
if (!meta) { console.log('NO CSRF', page.status); process.exit(1); }
const H = { 'X-CSRF-Token': meta, 'X-Requested-With': 'XMLHttpRequest' };
const tsel = page.body.match(/<select[^>]*name="trailmen-select\[\]"[\s\S]*?<\/select>/)[0];
const kids = [...tsel.matchAll(/<option value="(u[^"]*)"/g)].map((m) => m[1]);
// boy name map (optgroup label -> name) for logging
const names = {};
for (const g of tsel.matchAll(/<optgroup label="[^"]*"[\s\S]*?(?=<optgroup|<\/select>)/g))
  for (const k of g[0].matchAll(/<option value="(u[^"]*)"[^>]*>([^<]*)/g)) names[k[1]] = k[2];
console.log('boys:', kids.length);

const fragBody = (locked = '1') => TLCClient.formBody({
  _csrf: meta, level: 'wt', style: 'grid', trailmen: kids, badges: BADGE,
  trackLevel: '', lockedChecked: locked, event_id: '', track_attendance: '0',
});
async function grid() {
  // NOTE: lockedChecked here SETS the PHP session's lock state. Reads while we are
  // correcting must use '0' or every read re-locks and process-advancement silently
  // refuses (echoes completed:0 without touching the cell).
  const f = await tlc.postRaw('/advancement/badge-tracker-view', fragBody('0'), H);
  const tb = f.body.match(/<tbody id="table_items">([\s\S]*?)<\/tbody>/);
  if (!tb) throw new Error('fragment missing tbody: ' + f.status);
  const steps = {}; let section = '';
  for (const tr of tb[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...tr[1].matchAll(/id="([a-z0-9]+_u[a-z0-9]+_[a-z0-9]+)"([^>]*)>([\s\S]*?)<\/td>/g)];
    const label = ((tr[1].match(/<th[^>]*>([\s\S]*?)<\/th>/) || [])[1] || '')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\u00a0|\s+/g, ' ').trim();
    if (!cells.length) { if (label) section = label; continue; }
    const name = (((tr[1].match(/<td[^>]*>([\s\S]*?)<\/td>/) || [])[1] || '')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\u00a0|\s+/g, ' ').trim());
    steps[name] = cells.map((m) => ({
      id: m[1],
      done: /data-value="1"/.test(m[2]) || /fa-check\b/.test(m[3]),
      on: ((m[3].match(/class="completed_on_date"[^>]*>([^<]*)/) || [])[1] || '').trim(),
    }));
  }
  return steps;
}

const pre = await grid();
fs.writeFileSync('out/preadjust-grid-state.json', JSON.stringify(pre, null, 1));

async function post(id, dateSpecified, uid) {
  // Working request shape (verified by UI pilot 2026-12-03): must carry the session's
  // tracked event_id and clickedClass=advance-icon; trailmen_id = the single boy.
  // Without event_id the server silently refuses (completed:0, no state change).
  const r = await tlc.postRaw('/advancement/process-advancement', TLCClient.formBody({
    _csrf: meta, id, badge_id: BADGE, trailmen_id: [uid], event_id: EVENT_ID, track_attendance: '0',
    selectedLevel: 'wt', trackLevel: '', dateSpecified, commentSpecified: '', clickedClass: 'advance-icon',
  }), H);
  try { return JSON.parse(r.body); } catch { return { raw: r.body.slice(0, 200), status: r.status }; }
}

// Recovery mode: cell was left OFF by an aborted pass (or never set) — just toggle ON
// with its true date. Server treats completed as 0/1 (numeric), truthiness checked.
if (CELL_MODE) {
  const id = process.argv[process.argv.indexOf('--cell') + 1];
  const date = process.argv[process.argv.indexOf('--cell') + 2];
  if (!id || !/^\d{2}\/\d{2}\/\d{4}$/.test(date || '')) { console.log('usage: --cell <id> mm/dd/yyyy'); process.exit(1); }
  let cur = null;
  for (const cells of Object.values(pre)) for (const c of cells) if (c.id === id) cur = c;
  if (!cur) { console.log('cell not in grid'); process.exit(1); }
  console.log('current:', JSON.stringify(cur));
  const uid0 = id.split('_')[1];
  await setSession(uid0);
  if (cur.done) { const off = await post(id, '', uid0); if (off.completed) { console.log('FAIL off', JSON.stringify(off)); process.exit(2); } }
  const on = await post(id, date, uid0);
  console.log('ON resp:', 'completed:', on.completed, 'earned_on:', on.earned_on);
  const postG = await grid();
  let found = null;
  for (const cells of Object.values(postG)) for (const c of cells) if (c.id === id) found = c;
  console.log('verify:', JSON.stringify(found));
  fs.writeFileSync('out/postadjust-grid-state.json', JSON.stringify(postG, null, 1));
  await tlc.postRaw('/advancement/badge-tracker-view', fragBody('1'), H); // restore session lock
  await tlc.stop().catch(() => {});
  process.exit(found?.done && found.on && !found.on.includes('69') ? 0 : 2);
}

// Build work list: earned cells with epoch/blank dates in the 3 target steps.
const todo = [];
for (const [step, date] of Object.entries(STEP_DATES)) {
  for (const c of (pre[step] || [])) {
    if (c.done && (!c.on || c.on.includes('69'))) todo.push({ step, date, id: c.id, was: c.on });
    else if (c.done) console.log('SKIP (already real date):', step, c.id, c.on);
  }
}
console.log('cells to correct:', todo.length, JSON.stringify(
  Object.fromEntries(Object.entries(STEP_DATES).map(([s]) => [s, todo.filter((t) => t.step === s).length]))));

const targets = ALL ? todo : todo.slice(0, 1);
targets.sort((a, b) => {
  const ua = a.id.split('_')[1], ub = b.id.split('_')[1];
  return ua < ub ? -1 : ua > ub ? 1 : 0;
});
// process-advancement validates against the PHP session's TRACKED trailmen set
// (set by the last badge-tracker-view POST). With groups/all-48 in session, writes
// are silently refused (completed:0, no change). Re-track one boy before his cells.
let lastUid = null;
async function setSession(uid) {
  if (uid === lastUid) return;
  await tlc.postRaw('/advancement/badge-tracker-view', TLCClient.formBody({
    _csrf: meta, level: 'wt', style: 'grid', trailmen: [uid], badges: BADGE,
    trackLevel: '', lockedChecked: '0', event_id: '', track_attendance: '0',
  }), H);
  lastUid = uid;
}
const log = fs.createWriteStream('out/date-fix-log.jsonl');
function parseState(steps) { // id -> {done,on} across all steps
  const m = {}; for (const cells of Object.values(steps)) for (const c of cells) m[c.id] = c;
  return m;
}

for (const t of targets) {
  const uid = t.id.split('_')[1];
  await setSession(uid);
  const step = await post(t.id, '', uid);                   // OFF (clears); server echoes completed:0
  if (step.completed) { console.log('FAIL off', t.id, JSON.stringify(step)); break; }
  const on = await post(t.id, t.date, uid);                  // ON with true date (echoes completed:1)
  log.write(JSON.stringify({ t, off: step, on }) + '\n');
  console.log(' fixed', (names[uid] || uid).padEnd(22), t.step.padEnd(28), '->', t.date,
    '| resp earned_on:', on.earned_on, '| completed:', on.completed);
  if (!on.completed) { console.log(' FAIL on, stopping. Full-grid diff follows.'); break; }
}
log.end();

// VERIFY: fresh full grid vs pre — only targeted cells may have changed.
const post2 = await grid();
const A = parseState(pre), B = parseState(post2);
let unexpected = 0;
const changed = [];
for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) {
  const a = A[id] || {}, b = B[id] || {};
  if (a.done !== b.done || a.on !== b.on) {
    const targeted = targets.some((t) => t.id === id);
    if (!targeted) { unexpected++; console.log(' UNEXPECTED CHANGE', id, JSON.stringify(a), '->', JSON.stringify(b)); }
    else changed.push(`${id} ${a.done}@${a.on} -> ${b.done}@${b.on}`);
  }
}
console.log(`verify: targeted changed=${changed.length}/${targets.length} unexpected=${unexpected}`);
for (const c of changed.slice(0, 5)) console.log('  ', c);
fs.writeFileSync('out/postadjust-grid-state.json', JSON.stringify(post2, null, 1));
await tlc.postRaw('/advancement/badge-tracker-view', fragBody('1'), H); // restore session lock
await tlc.stop().catch(() => {});
process.exit(unexpected || changed.length !== targets.length ? 2 : 0);
