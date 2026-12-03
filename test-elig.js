// Drive the MCP server over stdio: call tlc_advancement_report, verify legend + eligibility.
import { spawn } from 'child_process';

const p = spawn('node', ['src/index.js'], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
p.stdout.on('data', (d) => (buf += d));
p.stdin.on('error', () => {});
const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
await wait(500);
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tlc_advancement_report', arguments: { badge: 'Heritage Branch' } } });

const t0 = Date.now();
while (Date.now() - t0 < 300000) {
  await wait(3000);
  const hit = buf.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((m) => m && m.id === 3);
  if (hit) {
    if (hit.result?.isError) { console.log('TOOL ERROR:', hit.result.content?.[0]?.text); break; }
    const r = JSON.parse(hit.result.content[0].text);
    console.log('legend_found:', r.award_requirements?.legend_found);
    console.log('parsed:', JSON.stringify(r.award_requirements?.parsed_from_legend));
    console.log('rules:', r.award_requirements?.staff_promotion_rules?.length);
    const el = r.eligibility || [];
    console.log('boys:', el.length);
    const stat = {};
    for (const e of el) { stat[e.branch_pin.status] = (stat[e.branch_pin.status] || 0) + 1; }
    console.log('branch_pin statuses:', JSON.stringify(stat));
    const stat2 = {};
    for (const e of el) { stat2[e.sylvan_star.status] = (stat2[e.sylvan_star.status] || 0) + 1; }
    console.log('sylvan_star statuses:', JSON.stringify(stat2));
    // cross-check against known ground truth: 13 boys meet 2/1/1 (my python calc), all pin-earned
    const meets = el.filter((e) => e.branch_pin.status === 'meets_requirements' || e.branch_pin.earned);
    console.log('earned-or-meets boys:', meets.length);
    for (const e of el.filter((x) => x.branch_pin.earned).slice(0, 3))
      console.log(' sample:', e.boy, JSON.stringify(e.counts), e.branch_pin.earned_on, '|', e.sylvan_star.pin_previous_year_prerequisite);
    for (const e of el.filter((x) => x.branch_pin.status === 'one_fha_could_cover').slice(0, 3))
      console.log(' fha-close:', e.boy, JSON.stringify(e.counts), JSON.stringify(e.branch_pin.lacking));
    break;
  }
}
p.kill();
process.exit(0);
