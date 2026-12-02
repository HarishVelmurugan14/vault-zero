// VaultZero — Insights → Allocation: your asset-allocation bands (the December cold-state review).
// Every holding at today's value against ALLOC_BANDS (js/data.js), with your own rule for each
// row and the four caps — the caps also at the last December snapshot. Maths in js/fund-engine.js
// (computeAllocation); roles of bank accounts / debt funds / land come from Manage (ROLES).

// ── Constants & state ─────────────────────────────────────────────────────────

const ALLOC_STATUS = {
  below: 'Below Min', within: 'Within band', above: 'Above Max', sell: 'Beyond the sell line', none: 'No value',
};
let _allocReq = 0;   // the latest drawAllocation() call wins


// ── Data: Insights entries → holdings at today's values ───────────────────────

// Every holding of the selected account (hidden items left out) with today's value: market
// holdings at their price (cost when unpriced), EPF and bank at their balance, US cash per account.
function buildAllocHoldings(rawData) {
  const today = localYMD(new Date());
  const out = buildPositionInputs(rawData, undefined, cat => [1, 2, 3, 4, 5, 8, 9].includes(Number(cat)))
    .map(p => ({ p, r: computePositionPnL(p, today) })).filter(x => x.r.open)
    .map(({ p, r }) => {
      const table = p.key.split('|')[0], id = p.key.slice(table.length + 1);
      return { key: p.key, table, cat: p.cat, sub: p.sub, name: p.name, value: r.value, role: ROLES.get(table, id),
               earmarked: ROLES.earmarked(table, id), metal: p.metal };
    });
  (rawData || []).forEach(entry => {
    const { stream } = entry;
    if (HIDDEN.isCat(entry.catId)) return;
    if (stream.staticBalance) {                                         // EPF, bank
      entry.assets.filter(a => ACCOUNTS.matches(a.account_id) && !HIDDEN.isAsset(stream.assetTable, a.id) && !HIDDEN.isSub(a.subcategory_id))
        .forEach(a => {
          const b = staticBalanceOf(stream, a, entry.allTxns || entry.txns, entry.allTxns);
          out.push({ key: stream.assetTable + '|' + a.id, table: stream.assetTable, cat: entry.catId, sub: Number(a.subcategory_id) || 0,
                     name: String(a[stream.assetNameCol] || a.id), value: b.value, role: ROLES.get(stream.assetTable, a.id),
                     earmarked: ROLES.earmarked(stream.assetTable, a.id), metal: '' });
        });
    }
    if (stream.usEquity) {                                              // uninvested USD (staging)
      const mine = x => ACCOUNTS.matches(x.account_id);
      const assets = entry.assets.filter(mine), ids = new Set(assets.map(a => String(a.id)));
      const usd = usEquityCashUsd(entry.txns.filter(t => ids.has(String(t[stream.assetIdCol]))),
        _usAux.wires.filter(mine), _usAux.repats.filter(mine), _usAux.income.filter(mine));
      const inr = usd * usEquityLiveRate(entry.assets, _usAux.wires, stream);
      if (Math.abs(inr) > 0.5) out.push({ key: 'us_cash|' + ACCOUNTS.current, table: 'us_cash', cat: 3, sub: 0, name: 'Uninvested USD', value: inr, role: '', metal: '' });
    }
  });
  return out;
}

// ₹ of the latest US wire on or before `iso` (the one-wire-cycle staging exemption).
function allocLastWire(iso) {
  const wires = (_usAux.wires || []).filter(w => ACCOUNTS.matches(w.account_id) && localYMD(w.wire_date) && localYMD(w.wire_date) <= iso)
    .sort((a, b) => (localYMD(a.wire_date) < localYMD(b.wire_date) ? 1 : -1));
  return wires.length ? parseFloat(wires[0].inr_debited || 0) || 0 : 0;
}

// The latest December snapshot before this month → { month, d, holdings } | null. Bank balances
// are not in snapshots (the caps don't use them).
function allocReviewHoldings(snap) {
  const thisMonth = localYMD(new Date()).slice(0, 7);
  const months = (snap && snap.months) || [];
  let mi = -1;
  months.forEach((m, i) => {
    if (Number(m.d.slice(5, 7)) === ALLOC_BANDS.reviewMonth && m.d.slice(0, 7) < thisMonth) mi = i;
  });
  if (mi < 0) return null;
  const holdings = snap.rows.filter(r => r[0] === mi).map(r => {
    const a = snap.assets[r[1]] || {};
    return { key: a.t + '|' + a.id, table: a.t, cat: Number(r[5]), sub: Number(r[6]) || 0, name: a.n || '', value: Number(r[3]) || 0,
             role: ROLES.get(a.t, a.id), earmarked: ROLES.earmarked(a.t, a.id), metal: /silver/i.test(a.n || '') ? 'silver' : 'gold' };
  });
  return { month: months[mi].d.slice(0, 7), d: months[mi].d, holdings };
}


// ── Helpers ───────────────────────────────────────────────────────────────────

function allocPct(x) {
  return x === null || x === undefined ? '—' : x.toFixed(1) + '%';
}

// What your rule says for a row in the investable layer, or its sub-split.
function allocRule(row) {
  if (row.key === 'crypto' && row.pct > ALLOC_BANDS.crypto.trimAbove) return `Above ${ALLOC_BANDS.crypto.trimAbove}% — your rule: trim to ${ALLOC_BANDS.crypto.trimTo} now`;
  if (row.key === 'opportunity' && row.status === 'below') return 'Below Min — expected right after a Mainline tranche';
  if (row.status === 'below' || row.status === 'above') return `${ALLOC_STATUS[row.status]} — your rule: fix with new money first`;
  if (row.status === 'sell') return `Beyond the sell line (${row.sell}%) — your rule allows selling`;
  return ALLOC_STATUS[row.status];
}

function allocTone(status) {
  if (status === 'sell') return 'negative';
  if (status === 'below' || status === 'above') return 'alloc-warn';
  return '';
}

// A band bar: the min–max band shaded, opt and the sell line marked, today's % as a dot.
function buildAllocBar(row) {
  if (row.pct === null) return '';
  const top = Math.max(row.sell, row.pct, row.max) * 1.15 || 1;
  const x = v => Math.max(0, Math.min(100, v / top * 100)).toFixed(2) + '%';
  const min = row.min === null || row.min === undefined ? 0 : row.min;
  return `<div class="alloc-bar" aria-hidden="true">
      <span class="alloc-band" style="left:${x(min)};width:calc(${x(row.max)} - ${x(min)})"></span>
      <span class="alloc-opt" style="left:${x(row.opt)}"></span>
      <span class="alloc-sell" style="left:${x(row.sell)}"></span>
      <span class="alloc-now ${allocTone(row.status)}" style="left:${x(row.pct)}"></span>
    </div>`;
}

function buildAllocRow(row, rule, sub = false) {
  const minText = row.key === 'safety' ? `${fmtRupees(ALLOC_BANDS.safetyFloor)} floor` : (row.min === null ? '—' : row.min);
  return `<tr class="${sub ? 'alloc-sub' : ''}">
      <td>${sub ? '↳ ' : ''}${snapEsc(row.label)}</td>
      <td class="num">${fmtRupees(row.value)}</td>
      <td class="num ${allocTone(row.status)}"><b>${allocPct(row.pct)}</b></td>
      <td class="alloc-bar-cell">${buildAllocBar(row)}</td>
      <td class="num alloc-band-text">${minText} · ${row.opt} · ${row.max}</td>
      <td class="${allocTone(row.status)}">${snapEsc(rule)}</td>
    </tr>`;
}

function buildAllocTable(rows) {
  return `<div class="report-table-wrap"><table class="report-table attr-table alloc-table">
    <thead><tr><th>Category</th><th class="num">Today ₹</th><th class="num">Today</th><th>Band</th><th class="num">Min · Opt · Max</th><th>Status</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}


// ── DOM builders ──────────────────────────────────────────────────────────────

function buildAllocNetworth(a) {
  const B = ALLOC_BANDS;
  const rows = a.networth.map(r => {
    let rule = `${ALLOC_STATUS[r.status]} — glide path, no trades`;
    if (r.key === 'realestate') rule += '; new money into real estate stays 0%';
    if (r.key === 'safety') {
      const em = a.totals.emergency;
      rule = em < a.floor ? `Emergency part ${fmtRupees(em)} is below the ${fmtRupees(a.floor)} floor`
        : `Emergency part ${fmtRupees(em)} is above the ${fmtRupees(a.floor)} floor; whole safety net ${ALLOC_STATUS[allocStatus(r.pct, r)].toLowerCase()}`;
      rule += ' — glide path, no trades';
    }
    return buildAllocRow(r, rule);
  });
  const ear = a.earmarked.length
    ? `Earmarked goals, left out (₹ only): ${a.earmarked.map(e => `${snapEsc(attrShort(e.name, 30))} ${fmtRupees(e.value)}`).join(', ')}.` : 'No holding is marked as an earmarked goal.';
  return fsCard(`Net worth layer · ${fmtRupees(a.totals.networth)}`, `
    ${buildAllocTable(rows)}
    <div class="fs-foot">Net worth = real estate + EPF + safety net + investable, at today's values. Safety net = bank balances and
      debt & hybrid funds that are not earmarked, US staging or the opportunity fund; the ₹ floor checks only its emergency part. ${ear}
      A self-occupied home is outside the table. Safety-net floor = the higher of ${fmtRupees(B.safetyFloor)} and 6 months of essential
      expenses${B.monthlyEssentials ? ` (${fmtRupees(B.monthlyEssentials)} a month)` : ' (not set yet)'}.</div>`, '', 'alloc_networth');
}

function buildAllocInvestable(a) {
  const rows = [];
  a.investable.forEach(r => {
    rows.push(buildAllocRow(r, allocRule(r)));
    if (r.key === 'indian') a.cap.forEach(c => rows.push(buildAllocRow(c, allocRule(c), true)));
    if (r.key === 'metals') a.metal.forEach(m => rows.push(buildAllocRow(m, allocRule(m), true)));
  });
  const notes = [`Large / Mid / Small are % of domestic Indian equity (${fmtRupees(a.totals.domestic)}), rescaled: each fund split by its
    factsheet mix${FUND_CAP_MIX.length ? ` (as of ${monthLabel(FUND_CAP_MIX.map(m => m.asOf).sort()[0])})` : ''}; foreign shares
    (${fmtRupees(a.totals.foreign)}) count as international and cash as neither.`];
  if (a.elss.value > 0) notes.push(`Legacy ELSS left out of the split (run-off): ${fmtRupees(a.elss.value)}.`);
  if (a.unsplit.length) notes.push(`No cap mix on record, not split: ${a.unsplit.map(n => attrShort(n, 30)).join(', ')}.`);
  notes.push(`US equity includes ${fmtRupees(a.totals.usCash)} of staging (uninvested USD and funds marked US staging on Manage). Gold / silver are % of metals.`);
  return fsCard(`Investable layer · ${fmtRupees(a.totals.investable)}`, `
    ${buildAllocTable(rows)}
    <div class="fs-foot">${snapEsc(notes.join(' '))}</div>`, '', 'alloc_investable');
}

function buildAllocCaps(a, review) {
  const prev = review ? new Map(review.a.caps.map(c => [c.key, c])) : new Map();
  const body = a.caps.map(c => {
    const was = prev.get(c.key);
    let status;
    if (c.milestone) status = c.breached ? 'Not yet — tracked milestone, no action (EPF never trimmed)' : 'Reached — tracked milestone';
    else if (c.breached && was && was.breached) status = `Breached at this and the ${monthLabel(review.month)} review — your rule: trim`;
    else if (c.breached) status = 'Breached — your rule: stop new money into that sleeve';
    else status = 'Within the cap';
    const tone = c.breached && !c.milestone ? 'negative' : '';
    return `<tr><td>${snapEsc(c.label)}${c.detail ? ` <span class="attr-muted">${snapEsc(attrShort(c.detail, 28))}</span>` : ''}</td>
      <td class="num ${tone}"><b>${allocPct(c.pct)}</b></td>
      <td class="num">${was ? allocPct(was.pct) : '—'}</td>
      <td class="${tone}">${snapEsc(status)}</td></tr>`;
  }).join('');
  return fsCard('Caps', `
    <div class="report-table-wrap"><table class="report-table attr-table alloc-table">
      <thead><tr><th>Cap</th><th class="num">Today</th><th class="num">${review ? snapEsc(monthLabel(review.month)) + ' review' : 'Last review'}</th><th>Status</th></tr></thead>
      <tbody>${body}</tbody></table></div>
    <div class="fs-foot">Idle cash = uninvested USD beyond one wire cycle (${fmtRupees(a.totals.usCash)} held; the latest wire's ₹ is exempt) —
      ${fmtRupees(a.totals.idle)} counts. ${review ? `The review column is the ${snapEsc(monthLabel(review.month))} snapshot (bank balances are not in snapshots).`
      : 'No December snapshot yet, so there is no earlier review to compare.'}</div>`, '', 'alloc_caps');
}


// ── Render ────────────────────────────────────────────────────────────────────

function renderAllocationTab(container, rawData) {
  const scope = document.createElement('div');
  scope.className = 'fs-scope';
  const dec = new Date().getMonth() + 1 === ALLOC_BANDS.reviewMonth;
  scope.textContent = `Your asset-allocation bands at today's values. ${dec ? 'This is the review month (December): your rules act on what is breached now.'
    : 'Between reviews these are tracking only; your rules act at the December review.'} Roles of bank accounts, debt funds and land are set on Manage. The filters above do not apply.`;
  container.appendChild(scope);
  const body = document.createElement('div');
  body.id = 'allocation-body';
  body.appendChild(fsCard('Allocation', '<p class="chart-empty">Loading…</p>'));
  container.appendChild(body);
  requestAnimationFrame(() => { drawAllocation(body, rawData); });
}

async function drawAllocation(body, rawData) {
  const account = String(ACCOUNTS.current);
  const req = ++_allocReq;
  let snap = null;
  try {
    await ROLES.load();
    const data = await fetchFactsheetData(account);
    if (!data.redeploy) snap = data.snap;
  } catch (_) { /* the review column stays empty */ }
  if (!body.isConnected || req !== _allocReq || String(ACCOUNTS.current) !== account) return;
  body.innerHTML = '';
  const today = localYMD(new Date());
  const opts = iso => ({ bands: ALLOC_BANDS, mixes: FUND_CAP_MIX, lastWire: allocLastWire(iso) });
  let a, review = null;
  try {
    a = computeAllocation(buildAllocHoldings(rawData), opts(today));
    const r = allocReviewHoldings(snap);
    if (r) review = { month: r.month, a: computeAllocation(r.holdings, opts(r.d)) };
  } catch (e) {
    body.appendChild(fsCard('Allocation', `<p class="chart-empty">Allocation unavailable: ${snapEsc(e.message)}</p>`));
    return;
  }
  body.appendChild(buildAllocNetworth(a));
  body.appendChild(buildAllocInvestable(a));
  body.appendChild(buildAllocCaps(a, review));
}
