/* Number check for Financial_Planning_Tool.html. Run before every release:
     npm i playwright-core xlsx@0.18.5 chart.js@4.4.1   (any folder; set NODE_PATH to its node_modules)
     node scripts/plan_check.js [path to the html]
   It recalculates with its own code (not the tool's formulas) on a made-up client and exits 1 if any number is off. */
const fs = require('fs'), path = require('path'), { chromium } = require('playwright-core');
const NM = [...(process.env.NODE_PATH || '').split(':').filter(Boolean), ...module.paths];   /* where the npm copies are */
const html = path.resolve(process.argv[2] || path.join(__dirname, '..', 'Financial_Planning_Tool.html'));
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }), p = await b.newPage(), errs = [];
  p.on('pageerror', e => errs.push('page error: ' + e.message));
  await p.route('**/*', r => { const u = r.request().url(); if (u.startsWith('file:')) return r.continue(); const js = f => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(NM.map(d => path.join(d, f)).find(fs.existsSync)) });
    if (/xlsx/.test(u)) return js('xlsx/dist/xlsx.full.min.js'); if (/chart/i.test(u)) return js('chart.js/dist/chart.umd.js'); return r.abort(); });
  await p.goto('file://' + html); await p.waitForTimeout(500);
  const res = await p.evaluate(() => {
    const bad = [], near = (a, c, tol = 1) => Math.abs(a - c) <= tol; let checks = 0, fundRuns = 0; const ok = (t, m) => { checks++; if (!t) bad.push(m); };
    const FUND = 'School fees fund - Tara', yrs = ['2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'].map(x => x + ' Std - Tara');
    const load = o => { FP.st = Object.assign(FP.defaults(), { planMonth: '2026-12', feeFund: { Tara: { on: true, years: yrs } }, al: { ...Object.fromEntries(FP.SAMPLE.assets.map(x => [x.label, 'none'])), 'School debt': FUND }, nw: { 'School debt': { cls: 'Debt', use: 'Investable' } }, sipAvail: 400000 }, o.st || {});
      const B = FP.SAMPLE; FP.base = { ...B, goals: [...B.goals, ...yrs.map((n, i) => ({ row: 200 + i, grp: 'R', name: n, pri: 'High', amt: 250000, year: 2028 + i, note: '', type: 'education' })), { row: 300, grp: 'A', name: 'World tour', pri: 'Low', amt: 800000, year: 2044, note: '', type: 'general' }], assets: [...B.assets, { label: 'School debt', m: 427630, y: 0, note: '' }], ...(o.base || {}) }; FP.key = 'plan-check'; FP.render(); };
    /* own month-by-month run of a school fund; returns the lowest balance */
    const sim = (fees, ex, sip, up, stop, wait, inf, rd, re) => { const id = Math.pow(1 + rd, 1 / 12), ie = Math.pow(1 + re, 1 / 12), last = Math.max(...fees.map(f => f.n)); let c = ex, low = c;
      for (let t = 0; t < last; t++) { let soon = 0; for (const f of fees) if (f.n > t && f.n <= t + 24) soon += f.fv; const d = Math.min(c, soon); c = c >= 0 ? d * id + (c - d) * ie : c;
        if (t >= wait && t < stop) c += sip * Math.pow(1 + up, Math.trunc((t - wait) / 12)); for (const x of inf) if (x.m === t + 1) c += x.amt; for (const f of fees) if (f.n === t + 1) c -= f.fv; low = Math.min(low, c); } return low; };
    const cases = { base: {}, flat: { st: { sipMode: 'flat' } }, retireEarly: { base: { retireYear: 2033 } }, jobLoss: { st: { sipDelay: 12 } }, later: { st: { inflows: [{ id: 1, src: 'Bonus', amt: 700000, month: 1, year: 2031, to: FUND }] } }, sharedPool: { st: { al: {} } }, split: { st: { retSplit: { on: true } } }, fundOff: { st: { feeFund: {} } } };
    for (const [k, o] of Object.entries(cases)) { load(o); const S = FP.calc.sip(FP.d, FP.st), rd = FP.rate('rDebt'), re = FP.rate('rEquity'), up = S.step ? FP.rate('stepUp') : 0;
      S.goals.forEach(g => { const W = g.got + g.later + g.cont; ok(near(Math.max(g.needPV - W, 0), g.gap, 2), `${k} · ${g.name}: needed − allocated ≠ shortfall`); ok(g.funded <= 1.0001 && g.funded >= 0, `${k} · ${g.name}: funded % out of range`);
        if (!g.fund && !g.due) ok(near(g.needPV * Math.pow(1 + g.r, g.n / 12), g.needFV, 2), `${k} · ${g.name}: lumpsum needed does not grow to the future value`); });
      S.future.forEach(f => { if (f.fund) { fundRuns++; const F = f.feeIn, R = FP.feeRun(F.fees, F.S0, f.req, F.step, false, F);
          ok(sim(F.fees, F.S0, f.req, up, R.stop ?? 0, F.D, F.inf, rd, re) >= -1, `${k} · School Fund: a fee is not paid at the plan SIP`);
          ok(sim(F.fees, F.S0, f.reqRaw, up, F.K, F.D, F.inf, rd, re) >= -2, `${k} · School Fund: the SIP before rounding misses a fee`);
          if (f.reqRaw > 2000) ok(sim(F.fees, F.S0, f.reqRaw * .99, up, F.K, F.D, F.inf, rd, re) < 0, `${k} · School Fund: a smaller SIP would also work`);
          ok(R.stop <= F.K, `${k} · School Fund: SIP runs past retirement`); if (f.mix) ok(f.mix.Debt + f.mix.Equity === f.alloc, `${k} · School Fund: debt + equity ≠ SIP`);
        } else { const D = +FP.st.sipDelay || 0, i = Math.pow(1 + f.r, 1 / 12) - 1, n = f.n - D, K = Math.max(Math.min(f.k, f.n) - D, 1); let v = 0; for (let m = 0; m < n; m++) { if (m < K) v += f.reqRaw * Math.pow(1 + up, Math.floor(m / 12)); v *= 1 + i; } ok(near(v, f.gapFV, Math.max(2, f.gapFV * 1e-6)), `${k} · ${f.name}: SIP does not reach the goal`); } });
      const g = S.goals.find(x => x.fund); if (g) { ok(sim(g.fFees, g.fullPV, 0, 0, 0, 0, [], rd, re) >= -1, `${k} · School Fund: lumpsum needed does not pay every fee`); ok(sim(g.fFees, g.fullPV * .995, 0, 0, 0, 0, [], rd, re) < 0, `${k} · School Fund: lumpsum needed is too high`); }
      ok(near(S.goals.reduce((t, g) => t + g.src.reduce((a, [, v]) => a + v, 0), 0), S.goals.reduce((t, g) => t + g.gotRs, 0), 2), `${k}: allocated totals do not tally`);
      /* "Check a goal": the month-by-month worksheet has to agree with the tool for every goal, in the plan and in scenarios */
      const y = FP.d.retireYear || 2040; [null, { id: 'a', name: 'later', goals: { Retirement: { year: y + 3 } }, inflows: [{ src: 'x', amt: 1500000, month: 5, year: 2031, to: 'pool' }] }, { id: 'b', name: 'job', goals: {}, inflows: [], job: { who: 'Self', type: 'temp', months: 6, newPct: 80 } }, { id: 'c', name: 'perm', goals: {}, inflows: [], job: { who: 'Self', type: 'perm', cut: 10 } }, { id: 'd', name: 'less', goals: {}, inflows: [], avail: 60000 }]
        .forEach(sc => { if (sc?.job && FP.st.sipDelay) return; const L = FP.goalCheckList(FP.d, FP.st, sc); L.list.forEach(([g, o]) => ok(FP.goalCheckRun(g, L.S, o).match, `${k} · Check a goal (${sc?.name || 'plan'}): ${g.name} does not match`)); });
      const L0 = FP.goalCheckList(FP.d, FP.st); L0.list.forEach(([g, o]) => { FP.goalCheck(g, L0.S, o); const t = document.querySelector('#gchk').innerText; ok(/✓ Checked/.test(t) && !/NaN|undefined|Infinity/.test(t), `${k} · Check a goal: ${g.name} shows a wrong or broken worksheet`); }); document.querySelector('#gchk [data-cl]')?.click();
      const c = FP.cp.ctx ? FP.cp.ctx() : { d: FP.d, st: FP.st, date: '01/12/2026' }; ['route', 'action'].forEach(x => { const t = FP.cp.parts[x](c).map(y => y.html || y).join(''); ok(!/NaN|undefined|Infinity/.test(t), `${k} · client PDF (${x}) shows a broken number`); });
      const t = document.querySelector('#wrap')?.innerText || ''; ok(!/NaN|undefined|Infinity/.test(t), `${k}: a broken number on the screen`); }
    /* Lumpsum or SIP for a goal (st.lump): the limit is kept, no investment is used twice, the worksheet agrees, and the suggestion never weakens the goal */
    for (const o of [{ st: { al: {} } }, { st: { al: {}, sipAvail: 150000 }, noFund: true }]) { load(o); const st0 = FP.st, S0 = FP.calc.sip(FP.d, st0); S0.goals.filter(FP.canMix).forEach(g => { const A = FP.mixTry(FP.d, st0, g.name);
      for (const v of [0, Math.round(A.lump * .4), 'near', A.lump + 1e7]) { const t = FP.mixTry(FP.d, st0, g.name, v), cap = v === 'near' ? (g.fund ? FP.nearFees(g) : Infinity) : v; ok(t.lump <= cap + 1, `mix ${v} · ${g.name}: more lumpsum than chosen`);
        ok(near(t.S.goals.find(x => x.name === g.name).gap, Math.max(t.g.needPV - t.g.worth, 0), 2), `mix ${v} · ${g.name}: shortfall is wrong`); if (v === A.lump + 1e7) ok(t.S.goals.every((x, i) => near(x.funded, S0.goals[i].funded, 1e-6)), `mix · ${g.name}: a limit above the need changes the plan`);
        const s2 = { ...st0, lump: { [g.name]: v } }; FP.calc.alloc(FP.d, s2).assets.forEach(a => ok(a.used <= a.free + 1, `mix ${v} · ${g.name}: ${a.label} used more than once`)); FP.st = s2; const L = FP.goalCheckList(FP.d, s2); L.list.forEach(([z, q]) => { ok(FP.goalCheckRun(z, L.S, q).match, `mix ${v} on ${g.name} · Check a goal: ${z.name} does not match`);
          const f = z.fund && L.S.future.find(x => x.name === z.name); if (f) { const [a, b, c, e] = FP.goalTop(z, L.S, q); ok(near(a, b, Math.max(2, b * .001)), `mix ${v}: "To add now" in the worksheet differs from the plan`); ok(near(c, e, Math.max(3, e * .002)), `mix ${v}: smallest SIP in the worksheet differs from the plan`); } }); FP.st = st0; }
      const u = FP.mixSuggest(FP.d, st0, g.name); if (u) { ok(u.g.funded >= A.g.funded - .003 && u.S.goals.every(x => x.pri !== 'High' || x.funded >= S0.goals.find(y => y.name === x.name).funded - .003), `suggested mix · ${g.name}: weakens the goal or a high priority goal`); ok(u.lump < A.lump, `suggested mix · ${g.name}: not smaller than the automatic lumpsum`); } }); }
    /* every page of the client PDF builds, for different cash flows (SIPs above income, spending above income, no surplus typed in) and family set-ups */
    let drawn = 0; const PDF = { normal: {}, typed: { st: { sipAvail: 60000 } }, noGoalsSet: { st: { al: {}, feeFund: {} } }, split: { st: { retSplit: { on: true } } }, single: { base: { spouse: null } } };
    for (const big of [0, 1]) for (const full of [false, true]) for (const [k, o] of Object.entries(PDF)) { load({ ...o, st: { sipAvail: null, ...(o.st || {}) } });
      if (big) FP.base = { ...FP.base, outflows: FP.base.outflows.map(x => /^sip/i.test(Array.isArray(x) ? x[0] : x.label) ? (Array.isArray(x) ? [x[0], 900000] : { ...x, m: 900000, y: 10800000 }) : x) };
      FP.st.cf = { ...(FP.st.cf || {}), fullSip: full }; FP.render(); if (FP.calc.sip(FP.d, FP.st).cf.draw > .5) drawn++;
      const c = { d: FP.d, st: FP.st, date: '01/12/2026' }; for (const part in FP.cp.parts) { let t = ''; try { t = FP.cp.parts[part](c).map(y => y.html || y).join(''); } catch (e) { t = 'NaN ' + e.message; } ok(!/NaN|undefined|Infinity/.test(t), `client PDF (${k}${big ? ', SIPs above income' : ''}${full ? ', full SIPs' : ''}): ${part} could not be built: ${t.slice(0, 80)}`); } }
    /* "Policies to review" never says "All fine" when there is no life and no health cover, whatever other policies are listed */
    const H = FP.SAMPLE.health[0], T = FP.SAMPLE.life[0]; [[[], [], [], 0], [[], [{ ...H, cover: 0 }], [], 0], [[], [], [{ ...H, kind: 'General', type: 'Motor', cover: 500000 }], 0], [[{ ...T, sa: 0 }], [], [], 0], [[T], [H], [], 1]].forEach(([life, health, general, has], i) => { load({ base: { life, health, general, other: { ...FP.SAMPLE.other, lifeSelf: has ? 1e7 : 0, lifeSpouse: 0, medSelf: has ? 1e6 : 0, medSpouse: 0 } } });
      const t = FP.cp.parts.protect({ d: FP.d, st: FP.st, date: '01/12/2026' }).map(y => y.html || y).join(''); ok(/All fine/.test(t) === !!has, `policies card, case ${i + 1}: "All fine" shown wrongly`); });
    ok(drawn >= 4, 'the PDF was not tested with SIPs above income: check the sample client');
    ok(fundRuns >= 6, 'the School Fund SIP was not tested: check the sample client');
    return { checks, bad }; });
  await b.close(); const all = [...errs, ...res.bad];
  console.log(all.length ? `FAILED ${all.length} of ${res.checks}\n- ${all.join('\n- ')}` : `All ${res.checks} checks passed`); process.exit(all.length ? 1 : 0);
})();
