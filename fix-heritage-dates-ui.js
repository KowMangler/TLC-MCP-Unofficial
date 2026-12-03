// DATE CORRECTION via the REAL staff UI (Playwright), because raw process-advancement
// POSTs from the TLCClient session are silently refused (server validates invisible
// session context; verified 2026-12-03 by UI pilot succeeding where raw POST failed).
//
// Per boy: load /advancement/index?level=wt&user_id=<uid>&award_id=<heritage>&style=grid,
// set $('#lock-checked').val('0') (client unlock; mirrors staff unchecking the box),
// then for each target cell: click (OFF) -> set #date-specified -> click (ON).
// Only touches cells EARNED with epoch/blank dates in the 3 Year-1 Heritage steps:
//   Flag Etiquette and History -> 11/11/2025, Founding Fathers -> 11/18/2025,
//   Early America -> 12/02/2025.
// Logs every cell to out/date-fix-log-ui.jsonl and verifies from the DOM after each ON.
import { chromium } from 'playwright';
import { TLCClient } from './src/tlc-client.js';
import fs from 'fs';
const ALL = process.argv.includes('--all');
const STEP_DATES = {
  'Flag Etiquette and History': '11/11/2025',
  'Founding Fathers': '11/18/2025',
  'Early America': '12/02/2025',
};
// 1. Plan: which cells need dates (parse full fragment read-only via TLCClient).
const BADGE_LABEL = 'heritage branch';
const tlc = new TLCClient();
await tlc.start();
// Patrol group ids are per-troop: resolve this account's groups from the group
// options at the top of the trailmen select (before the boy optgroups).
let page = await tlc.fetchText('/advancement/index?level=wt&award_id=&style=grid');
{
  const gsel = (page.body.match(/<select[^>]*name="trailmen-select\[\]"[\s\S]*?<\/select>/) || [''])[0]
    .split('<optgroup')[0];
  const gids = [...gsel.matchAll(/<option value="([^"]*)"[^>]*>[^<]*\|/g)].map((m) => m[1]);
  if (gids.length) page = await tlc.fetchText(`/advancement/index?level=wt&user_id=${gids.join(',')}&award_id=&style=grid`);
}
// Heritage badge id likewise comes from the live badge-select, not a constant.
let BADGE = null;
for (const m of ((page.body.match(/<select[^>]*name="badge-select"[\s\S]*?<\/select>/) || [''])[0])
  .matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g))
  if (m[2].replace(/\|.*$/, '').trim().toLowerCase() === BADGE_LABEL) BADGE = m[1];
if (!BADGE) throw new Error('Heritage Branch badge not found in badge-select');
const meta = (page.body.match(/name="csrf-token" content="([^"]+)"/) || [])[1];
const H = { 'X-CSRF-Token': meta, 'X-Requested-With': 'XMLHttpRequest' };
const tsel = page.body.match(/<select[^>]*name="trailmen-select\[\]"[\s\S]*?<\/select>/)[0];
const kids = [...tsel.matchAll(/<option value="(u[^"]*)"/g)].map((m) => m[1]);
const frag = await tlc.postRaw('/advancement/badge-tracker-view', TLCClient.formBody({
  _csrf: meta, level: 'wt', style: 'grid', trailmen: kids, badges: BADGE,
  trackLevel: '', lockedChecked: '1', event_id: '', track_attendance: '0',
}), H);
const tb = frag.body.match(/<tbody id="table_items">([\s\S]*?)<\/tbody>/);
const plan = {}; // uid -> [{id, step, date}]
const names = {};
for (const g of tsel.matchAll(/<optgroup label="[^"]*"[\s\S]*?(?=<optgroup|<\/select>)/g))
  for (const k of g[0].matchAll(/<option value="(u[^"]*)"[^>]*>([^<]*)/g)) names[k[1]] = k[2];
for (const tr of tb[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
  const label = (((tr[1].match(/<td[^>]*>([\s\S]*?)<\/td>/) || [])[1] || '')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
  const date = STEP_DATES[label];
  if (!date) continue;
  for (const m of tr[1].matchAll(/id="([a-z0-9]+_(u[a-z0-9]+)_[a-z0-9]+)"([^>]*)>([\s\S]*?)<\/td>/g)) {
    const done = /data-value="1"/.test(m[3]) || /fa-check\b/.test(m[4]);
    const on = ((m[4].match(/class="completed_on_date"[^>]*>([^<]*)/) || [])[1] || '').trim();
    if (done && (!on || on.includes('69'))) (plan[m[2]] = plan[m[2]] || []).push({ id: m[1], step: label, date });
    else if (done) { (plan._skip = plan._skip || []).push(label + ' ' + m[1] + ' ' + on); }
  }
}
await tlc.stop().catch(() => {});
const uids = Object.keys(plan).filter((u) => u !== '_skip');
const todo = uids.reduce((n, u) => n + plan[u].length, 0);
console.log('boys:', uids.length, 'cells:', todo, '| already-dated skips:', (plan._skip || []).length);
if (!ALL) { const only = uids[0]; for (const u of Object.keys(plan)) if (u !== only && u !== '_skip') delete plan[u]; 
  console.log('PILOT mode — only', names[only]); }

// 2. Execute via UI.
const b = await chromium.launch({ headless: true });
const ctx = await b.newContext({ storageState: 'state/tlc-session.json' });
const pg = await ctx.newPage();
if (!process.env.QUIET) {
  pg.on('response', async (r) => {
    if (r.url().includes('process-advancement')) {
      try { const j = JSON.parse(await r.text());
        console.log('   PA:', r.request().method(), 'body:', decodeURIComponent(r.request().postData()||'').replace(/_csrf=[^&]*&?/,''), '-> completed:', j.completed, 'earned_on:', j.earned_on, 'msg:', j.message||j.error||''); }
      catch (e) { console.log('   PA(nonjson):', (await r.text().catch(()=>'')).slice(0,120)); }
    }
  });
}
const log = fs.createWriteStream('out/date-fix-log-ui.jsonl');
let ok = 0, bad = 0;
for (const uid of Object.keys(plan)) {
  if (uid === '_skip') continue;
  await pg.goto(`https://www.traillifeconnect.com/advancement/index?level=wt&user_id=${uid}&award_id=${BADGE}&style=grid`,
    { waitUntil: 'networkidle', timeout: 180000 }).catch((e) => console.log('goto fail', e.message));
  await pg.waitForTimeout(8000);
  await pg.evaluate(() => jQuery('#lock-checked').val('0')); // staff-equivalent unlock
  for (const cell of plan[uid]) {
    let rec = { boy: names[uid] || uid, ...cell };
    try {
      const val = () => pg.evaluate((id) => {
        const el = document.getElementById(id);
        if (!el) return { missing: true };
        return { v: el.getAttribute('data-value'),
          d: (el.querySelector('.completed_on_date') || {}).textContent || '',
          locked: el.getAttribute('data-locked') };
      }, cell.id);
      let s0 = await val();
      if (s0.missing) { rec.err = 'cell missing'; bad++; log.write(JSON.stringify(rec) + '\n'); continue; }
      if (s0.v === '1') {
        await pg.locator('[id="' + cell.id + '"]').click({ force: true });
        await pg.waitForTimeout(4000);
        s0 = await val();
        if (s0.v !== '0') { rec.err = 'OFF did not clear: ' + JSON.stringify(s0); bad++; log.write(JSON.stringify(rec) + '\n'); continue; }
      }
      await pg.evaluate((d) => { jQuery('#date-specified').val(d); jQuery('#date-specified').trigger('change'); }, cell.date);
      await pg.locator('[id="' + cell.id + '"]').click({ force: true });
      await pg.waitForTimeout(4000);
      const s1 = await val();
      rec.after = s1;
      if (s1.v === '1' && (s1.d || '').trim().replace(/\//g, '/').slice(0, 10) && (s1.d || '').includes(cell.date)) { ok++; console.log(' FIXED', (names[uid] || uid).padEnd(22), cell.step.padEnd(28), '->', cell.date); }
      else { bad++; console.log(' FAIL ', (names[uid] || uid).padEnd(22), cell.step.padEnd(28), JSON.stringify(s1)); }
    } catch (e) { rec.err = String(e).slice(0, 120); bad++; console.log(' ERR', rec.boy, cell.step, rec.err); }
    log.write(JSON.stringify(rec) + '\n');
  }
}
log.end();
console.log('done ok=', ok, 'bad=', bad);
await b.close();
process.exit(bad ? 2 : 0);
