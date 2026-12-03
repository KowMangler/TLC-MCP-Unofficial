// Phase 2: re-ON the 40 cells left toggled-off (out/date-fix-targets.json), plus
// idempotent repair of any still-epoch cell among the 46 Year-1 Heritage targets.
// UI-driven (only proven write path). Unlocks #lock-checked immediately before EVERY
// click (value re-syncs after page activity; that silently gated ON clicks in pass 1),
// and waits for the real process-advancement response instead of blind sleeps.
import { chromium } from 'playwright';
import fs from 'fs';
const targets = JSON.parse(fs.readFileSync('out/date-fix-targets.json', 'utf8'));
const byUid = {};
for (const [id, t] of Object.entries(targets)) (byUid[id.split('_')[1]] = byUid[id.split('_')[1]] || []).push({ id, ...t });
let BADGE = null; // resolved from the live badge-select below (per-catalog ids, portable)
const log = fs.createWriteStream('out/date-fix-log-ui2.jsonl');
console.log('boys:', Object.keys(byUid).length, 'cells:', Object.keys(targets).length);

const b = await chromium.launch({ headless: true });
const ctx = await b.newContext({ storageState: 'state/tlc-session.json' });
const pg = await ctx.newPage();
let ok = 0, bad = 0;
const state = (id) => pg.evaluate((id) => {
  const el = document.getElementById(id);
  if (!el) return { missing: true };
  return { v: el.getAttribute('data-value'), d: (el.querySelector('.completed_on_date') || {}).textContent || '' };
}, id);

// Resolve Heritage Branch badge id from the live page before any per-boy nav.
{
  const firstUid = Object.keys(byUid)[0];
  await pg.goto(`https://www.traillifeconnect.com/advancement/index?level=wt&user_id=${firstUid}&award_id=&style=grid`,
    { waitUntil: 'networkidle', timeout: 180000 }).catch(() => {});
  BADGE = await pg.evaluate(() => {
    for (const o of document.querySelectorAll('select[name="badge-select"] option'))
      if ((o.textContent || '').replace(/\|.*$/, '').trim().toLowerCase() === 'heritage branch') return o.value;
    return null;
  });
  if (!BADGE) throw new Error('Heritage Branch badge not found in badge-select');
  console.log('badge id:', BADGE);
}

for (const [uid, cells] of Object.entries(byUid)) {
  await pg.goto(`https://www.traillifeconnect.com/advancement/index?level=wt&user_id=${uid}&award_id=${BADGE}&style=grid`,
    { waitUntil: 'networkidle', timeout: 180000 }).catch(() => {});
  await pg.waitForTimeout(6000);
  for (const cell of cells) {
    const rec = { ...cell };
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        let s = await state(cell.id);
        if (s.v === '1' && s.d.includes(cell.date)) { rec.ok = true; break; }
        if (s.v === '1') { // still earned with epoch date -> clear first (unlock+set date+click;
          // pilot-verified: OFF click must carry the SAME dateSpecified as ON, else the
          // server records the OFF with the tracking date and refuses the later ON)
          await pg.evaluate((d) => { jQuery('#lock-checked').val('0'); jQuery('#date-specified').val(d); jQuery('#date-specified').trigger('change'); }, cell.date);
          const pr = pg.waitForResponse((r) => r.url().includes('process-advancement'), { timeout: 20000 });
          await pg.locator('[id="' + cell.id + '"]').click({ force: true });
          const j = await pr.catch(() => null);
          rec.off = j ? (await j.json().catch(() => ({}))).completed : 'no-response';
          await pg.waitForTimeout(1500);
          continue; // re-evaluate
        }
        // cell is 0: single ON click with the true date
        await pg.evaluate((d) => { jQuery('#lock-checked').val('0'); jQuery('#date-specified').val(d); jQuery('#date-specified').trigger('change'); }, cell.date);
        const pr = pg.waitForResponse((r) => r.url().includes('process-advancement'), { timeout: 20000 });
        await pg.locator('[id="' + cell.id + '"]').click({ force: true });
        const j = await pr.catch(() => null);
        const body = j ? await j.json().catch(() => null) : null;
        rec.attempt = attempt; rec.resp = body ? { completed: body.completed, earned_on: body.earned_on } : 'no-response';
        await pg.waitForTimeout(1500);
      }
      const fin = await state(cell.id);
      rec.final = fin;
      if (fin.v === '1' && fin.d.includes(cell.date)) { ok++; console.log(' ON', cell.boy.padEnd(22), cell.step.padEnd(28), cell.date); }
      else { bad++; console.log(' BAD', cell.boy.padEnd(22), cell.step.padEnd(28), JSON.stringify(rec)); }
    } catch (e) { rec.err = String(e).slice(0, 150); bad++; console.log(' ERR', cell.boy, cell.step, rec.err); }
    log.write(JSON.stringify(rec) + '\n');
  }
}
log.end();
console.log('done ok=', ok, 'bad=', bad);
await b.close();
process.exit(bad ? 2 : 0);
