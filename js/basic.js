// Insights → Basic: "is it going well?" in a few numbers, for everything you hold.
//   1. Returns: invested, value, gain, absolute %, held for, XIRR and the same money in each
//      holding's own market (its index, or an FD for debt funds) — by category → subcategory → holding (tap a row to open it).
//   2. Money put in by month: the last 12 months; pick a month to see where it went.
// Engine: computeBasicLeaves / computeBasicGroup / computeBasicMonthly (js/fund-engine.js).
// Everything else lives under Insights → Advanced.

const BASIC_UI = { open: new Set(), monthOpen: new Set(), month: '' };
let _basicReq = 0;
let _basicModel = null;

// Basic / Advanced, remembered on this device only.
const INSIGHTS_MODE_KEY = 'vz_insights_mode';
function insightsMode() {
  try { return localStorage.getItem(INSIGHTS_MODE_KEY) === 'advanced' ? 'advanced' : 'basic'; } catch (_) { return 'basic'; }
}
function setInsightsMode(mode) {
  try { localStorage.setItem(INSIGHTS_MODE_KEY, mode); } catch (_) {}
}

function renderBasicTab(container, rawData) {
  const scope = document.createElement('div');
  scope.className = 'fs-scope';
  scope.textContent = 'Everything you hold, in the selected account. The filters above do not apply here.';
  container.appendChild(scope);
  const body = document.createElement('div');
  body.id = 'basic-body';
  body.appendChild(fsCard('Returns', '<p class="chart-empty">Loading…</p>'));
  container.appendChild(body);
  requestAnimationFrame(() => { drawBasic(rawData); });
}

// ── Data ──────────────────────────────────────────────────────────────────────

// EPF, bank and uninvested US dollars of the selected account (the same items the portfolio card
// counts): today's numbers, and EPF entries for the monthly view.
function buildBasicStatics(rawData, inAccount) {
  const statics = [], ledgers = [];
  (rawData || []).forEach(entry => {
    const { stream } = entry;
    if (HIDDEN.isCat(entry.catId)) return;
    if (stream.usEquity) {                                              // uninvested USD, as on Allocation
      const assets = entry.assets.filter(inAccount), ids = new Set(assets.map(a => String(a.id)));
      const usd = usEquityCashUsd(entry.txns.filter(t => ids.has(String(t[stream.assetIdCol]))),
        _usAux.wires.filter(inAccount), _usAux.repats.filter(inAccount), _usAux.income.filter(inAccount));
      const inr = usd * usEquityLiveRate(entry.assets, _usAux.wires, stream);
      if (Math.abs(inr) > 0.5) statics.push({ key: 'us_cash|' + ACCOUNTS.current, name: 'Uninvested USD', cat: entry.catId, sub: 0,
                                              account: ACCOUNTS.current, invested: inr, value: inr, kind: 'cash' });
    }
    if (!stream.staticBalance) return;
    entry.assets.filter(a => inAccount(a) && String(a.is_active).toUpperCase() === 'TRUE' &&
                             !HIDDEN.isAsset(stream.assetTable, a.id) && !HIDDEN.isSub(a.subcategory_id)).forEach(a => {
      const key = stream.assetTable + '|' + a.id;
      const b = staticBalanceOf(stream, a, entry.allTxns || entry.txns, entry.allTxns);
      const base = { key, name: String(a[stream.assetNameCol] || 'Account'), cat: entry.catId, sub: Number(a.subcategory_id) || 0, account: a.account_id };
      statics.push(Object.assign({}, base, { invested: b.invested, value: b.value, kind: stream.ledger ? 'epf' : 'bank' }));
      if (stream.ledger) {
        const mine = (entry.txns || []).filter(t => String(t[stream.assetIdCol]) === assetKey(stream, a));
        ledgers.push(Object.assign({}, base, { entries: mine.map(t => {
          const amt = parseFloat(t.amount || 0) || 0;
          return { d: localYMD(t.txn_date), inr: t.txn_type === 'Contribution' ? amt : t.txn_type === 'Withdrawal' ? -amt : 0 };
        }).filter(e => e.d && e.inr) }));
      }
    });
  });
  return { statics, ledgers };
}

async function drawBasic(rawData) {
  const body = document.getElementById('basic-body');
  if (!body) return;
  const account = String(ACCOUNTS.current);
  const req = ++_basicReq;
  let data = null, snapError = '';
  try { data = await fetchFactsheetData(account); } catch (e) { snapError = e.message; }
  if (!body.isConnected || req !== _basicReq || String(ACCOUNTS.current) !== account) return;
  if (data && data.redeploy) { data = null; snapError = SNAP_REDEPLOY; }

  const today = localYMD(new Date());
  const inAccount = a => ACCOUNTS.matches(a.account_id);
  const series = data ? computeBenchSeries(data.benchRows) : {};
  const usSellRate = d => computeBenchNavs(series, 'usd_inr', [{ d }])[0] || 0;   // 0 → today's rate
  const positions = buildPositionInputs(rawData, inAccount, (cat, table) => table !== 'epf_assets' && table !== 'bank_assets', usSellRate);
  const { statics, ledgers } = buildBasicStatics(rawData, inAccount);
  const snapEnd = data ? basicSnapEnd(data.snap) : null;
  const ret = computeBasicLeaves(positions, statics, snapEnd, series, today);
  const monthly = computeBasicMonthly(positions, ledgers, today);
  if (!BASIC_UI.month || monthly.months.indexOf(BASIC_UI.month) < 0) {
    const withMoney = monthly.months.filter(m => monthly.total[m].in > 0 || monthly.total[m].movedIn > 0 || monthly.total[m].movedOut > 0 || monthly.total[m].out > 0);
    BASIC_UI.month = monthly.total[monthly.months[monthly.months.length - 1]].in > 0 || !withMoney.length
      ? monthly.months[monthly.months.length - 1] : withMoney[withMoney.length - 1];
  }
  _basicModel = { today, ret, monthly, snapError, benchError: data ? data.benchError : '' };
  renderBasic(body);
}

// ── Layout ────────────────────────────────────────────────────────────────────

function renderBasic(body) {
  const m = _basicModel;
  if (!m) return;
  body.innerHTML = '';
  body.appendChild(buildBasicReturns(m));
  body.appendChild(buildBasicMonthly(m));
  wireBasic(body);
}

function basicCatName(cat) {
  const c = CATEGORIES.find(x => x.id === Number(cat));
  return c ? c.name : 'Other';
}
function basicSubName(sub, cat) {
  if (!sub && Number(cat) === 3) return 'Uninvested USD';
  return SUBCAT_NAMES[sub] || '';
}
function basicLeafName(l) {
  const who = ACCOUNTS.isAll() && ACCOUNTS.list.length > 1 ? ACCOUNTS.name(l.account) : '';
  return l.name + (who ? ` · ${who}` : '');
}

// Leaves → [{ level, key, parent, label, leaves }] in display order: category → subcategory → holding.
// A category with one subcategory (or none) skips the subcategory level.
function basicTree(all, sortKey) {
  const rows = [];
  const leaves = all.filter(l => !l.closed);
  const withClosed = list => list.concat(all.filter(l => l.closed && list.some(x => Number(x.cat) === Number(l.cat) &&
                                                     (Number(x.sub) || 0) === (Number(l.sub) || 0))));
  const cats = [...new Set(leaves.map(l => Number(l.cat)))]
    .sort((a, b) => CATEGORIES.findIndex(c => c.id === a) - CATEGORIES.findIndex(c => c.id === b));
  cats.forEach(cat => {
    const inCat = leaves.filter(l => Number(l.cat) === cat);
    const ck = 'c' + cat;
    rows.push({ level: 0, key: ck, parent: '', label: basicCatName(cat), leaves: inCat.concat(all.filter(l => l.closed && Number(l.cat) === cat)) });
    const subs = [...new Set(inCat.map(l => Number(l.sub) || 0))].sort((a, b) => a - b);
    const leafRows = (list, parent, level) => list.slice().sort(sortKey).forEach(l =>
      rows.push({ level, key: 'l' + l.key, parent, label: basicLeafName(l), leaves: [l], leaf: l }));
    if (subs.length <= 1) { leafRows(inCat, ck, 1); return; }
    subs.forEach(sub => {
      const inSub = inCat.filter(l => (Number(l.sub) || 0) === sub);
      const sk = ck + 's' + sub;
      rows.push({ level: 1, key: sk, parent: ck, label: basicSubName(sub, cat) || 'Other', leaves: withClosed(inSub) });
      leafRows(inSub, sk, 2);
    });
  });
  return rows;
}

// Visible when every ancestor is open.
function basicVisible(row, rows, open) {
  let p = row.parent;
  while (p) {
    if (!open.has(p)) return false;
    p = (rows.find(r => r.key === p) || {}).parent || '';
  }
  return true;
}

function basicToggle(label, open) {
  return `<button type="button" class="basic-toggle" aria-expanded="${open}"><span class="basic-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>${snapEsc(label)}</button>`;
}

function basicXirrText(g) {
  if (g.xirr !== null && g.xirr !== undefined) return `<span class="${fsTone(g.xirr * 100)}">${fmtPct(g.xirr)}</span>`;
  if (g.xirrFrom) return `<span class="attr-muted">from ${snapEsc(fmtDay(g.xirrFrom))}</span>`;
  return '<span class="attr-muted">—</span>';
}

function basicVsText(g, leaf) {
  if (g.vs) {
    const part = !leaf && g.compared < g.comparable ? ` <span class="attr-muted">(${g.compared} of ${g.comparable})</span>` : '';
    const raw = g.vs.label || (leaf && leaf.yard ? leaf.yard.label : '');
    const label = raw;
    return `<span class="${fsTone(g.vs.gap, 0)}">${fmtRupees(g.vs.gap, true)}</span> <span class="basic-vs-label">vs ${snapEsc(label)}</span>${part}`;
  }
  const why = leaf ? leaf.vsWhy : (g.hasStatic && !g.comparable ? 'numbers only' : '—');
  return `<span class="attr-muted">${snapEsc(why)}</span>`;
}

function buildBasicReturns(m) {
  const { ret, today } = m;
  const leaves = ret.leaves;
  if (!leaves.length) return fsCard('Returns', '<p class="chart-empty">Nothing held yet.</p>', 'basic-returns', 'basic_returns');
  const total = computeBasicGroup(leaves, today);
  const rows = basicTree(leaves, (a, b) => b.value - a.value);
  const groupOf = r => (r.leaf ? Object.assign({}, r.leaf, { compared: r.leaf.vs ? 1 : 0, comparable: r.leaf.yard ? 1 : 0 }) : computeBasicGroup(r.leaves, today));
  const money = (v, signed = false) => `<td class="${signed ? fsTone(v, 0) : ''}">${fmtRupees(v, signed)}</td>`;
  const body = rows.map(r => {
    const g = groupOf(r);
    const kids = !r.leaf;
    const open = BASIC_UI.open.has(r.key);
    const name = kids ? basicToggle(r.label, open) : snapEsc(r.label) + (r.leaf && r.leaf.unpriced ? ' <span class="attr-muted">at cost</span>' : '');
    return `<tr class="basic-row basic-l${r.level}${kids ? ' basic-group' : ''}" data-key="${snapEsc(r.key)}" data-parent="${snapEsc(r.parent)}"
        ${basicVisible(r, rows, BASIC_UI.open) ? '' : 'hidden'}>
      <td>${name}</td>
      ${money(g.invested)}${money(g.value)}${money(g.gain, true)}
      <td class="${fsTone(g.absPct === null ? null : g.absPct * 100)}">${g.absPct === null ? '—' : fmtPct(g.absPct)}</td>
      <td>${g.days > 0 ? posPeriod(g.days) : '—'}</td>
      <td>${basicXirrText(g)}</td>
      <td class="basic-vs">${basicVsText(g, r.leaf)}</td>
    </tr>`;
  }).join('');
  const asOf = ret.asOf ? fmtDay(ret.asOf) : '';
  const tiles = `<div class="fs-returns pos-tiles">
      ${posTile('Invested', fmtRupees(total.invested))}
      ${posTile('Value now', fmtRupees(total.value))}
      ${posTile('Gain', fmtRupees(total.gain, true), total.absPct === null ? '' : `${fmtPct(total.absPct)} on what you put in`, fsTone(total.gain, 0))}
      ${total.xirr !== null ? posTile('XIRR', fmtPct(total.xirr), 'your yearly return', fsTone(total.xirr * 100))
                            : posTile('XIRR', '—', total.xirrFrom ? `from ${fmtDay(total.xirrFrom)}` : '')}
      ${total.vs ? posTile('vs market', `${total.vs.gap >= 0 ? 'Ahead' : 'Behind'} ${fmtRupees(Math.abs(total.vs.gap))}`,
                          `than the same money in the index / FD · ${asOf}`, fsTone(total.vs.gap, 0))
                 : posTile('vs market', '—', m.snapError ? 'snapshots unavailable' : m.benchError ? 'index values unavailable'
                                                 : ret.asOf ? 'no comparison yet' : 'needs a snapshot')}
      ${posTile('Booked from sales', fmtRupees(ret.booked, true), 'profit already taken', fsTone(ret.booked, 0))}
    </div>`;
  const notes = [];
  if (m.snapError) notes.push(`Snapshots unavailable (${snapEsc(m.snapError)}) — the vs market column needs them.`);
  if (m.benchError) notes.push(`Index values unavailable (${snapEsc(m.benchError)}).`);
  return fsCard('Returns', `${tiles}
    <div class="report-table-wrap"><table class="report-table basic-table">
      <thead><tr><th>Holding</th><th>Invested</th><th>Value</th><th>Gain</th><th>Abs %</th><th>Held for</th><th>XIRR</th>
        <th>vs market${asOf ? ` <span class="attr-muted">${snapEsc(asOf)}</span>` : ''}</th></tr></thead>
      <tbody>${body}
        <tr class="total-row"><td>Total</td>${money(total.invested)}${money(total.value)}${money(total.gain, true)}
          <td class="${fsTone(total.absPct === null ? null : total.absPct * 100)}">${total.absPct === null ? '—' : fmtPct(total.absPct)}</td>
          <td>${total.days > 0 ? posPeriod(total.days) : '—'}</td><td>${basicXirrText(total)}</td>
          <td class="basic-vs">${basicVsText(total, null)}</td></tr>
      </tbody></table></div>
    <div class="fs-foot">Tap a category to open it. Invested = the cost of what you hold now (as on Holdings); Gain and Abs % are
      on that. XIRR counts when each rupee went in and appears once the first purchase is a year old. vs market = how your
      holding did against the same money put on the same days into its market, both valued at the last snapshot${asOf ? ` (${snapEsc(asOf)})` : ''};
      + = your holdings are worth more, − = less:
      funds and stocks → their index, US → S&amp;P 500 / Nasdaq 100, gold / silver → their price, crypto → Bitcoin,
      land → Nifty 50, debt funds → FD at ${(BASIC_FD_RATE * 100).toFixed(2)}%. EPF and bank: numbers only.${notes.length ? '<br>' + notes.join(' ') : ''}</div>`,
    'basic-returns', 'basic_returns',
    `In all: ${fmtRupees(total.invested)} in what you hold, worth ${fmtRupees(total.value)} (${fmtRupees(total.gain, true)}, ${fmtPct(total.absPct)}).` +
    (total.xirr !== null ? ` XIRR ${fmtPct(total.xirr)} a year.` : '') +
    (total.vs ? ` The same money in the index / FD would be ${fmtRupees(total.vs.twinE)} at the last snapshot vs your ${fmtRupees(total.vs.valueE)}.` : ''));
}

function buildBasicMonthly(m) {
  const mo = m.monthly;
  const sel = BASIC_UI.month;
  const zero = { in: 0, movedIn: 0, movedOut: 0, out: 0 };
  const movedOf = c => Math.max(c.movedIn, c.movedOut);
  const max = Math.max(1, ...mo.months.map(k => mo.total[k].in));
  const bars = mo.months.map(k => {
    const t = mo.total[k];
    const h = t.in > 0 ? Math.max(4, Math.round((t.in / max) * 100)) : 0;
    const extra = (movedOf(t) ? `, moved between holdings ${fmtRupees(movedOf(t))}` : '') + (t.out ? `, taken out ${fmtRupees(t.out)}` : '');
    return `<button type="button" class="basic-bar${k === sel ? ' active' : ''}" data-month="${k}" aria-pressed="${k === sel}"
        aria-label="${snapEsc(fmtMonth(k))}: new money ${fmtRupees(t.in)}${extra}" title="${snapEsc(fmtMonth(k))}: new money ${fmtRupees(t.in)}${extra}">
      <span class="basic-bar-track"><span class="basic-bar-fill${t.in > 0 ? '' : ' empty'}" style="height:${h}%"></span></span>
      <span class="basic-bar-label">${snapEsc(fmtMonth(k).split(' ')[0])}</span>
    </button>`;
  }).join('');
  const active = mo.leaves.filter(l => l.by[sel]).map(l => Object.assign({}, l, { cell: l.by[sel] }));
  const rows = basicTree(active, (a, b) => b.cell.in - a.cell.in || movedOf(b.cell) - movedOf(a.cell) || b.cell.out - a.cell.out);
  const sumOf = list => list.reduce((x, l) => ({ in: x.in + l.cell.in, movedIn: x.movedIn + l.cell.movedIn,
                                                movedOut: x.movedOut + l.cell.movedOut, out: x.out + l.cell.out }), Object.assign({}, zero));
  // Moved: + into this row, − out of it; a group whose moves stayed inside it shows "within".
  const movedText = c => {
    const net = c.movedIn - c.movedOut;
    if (!(c.movedIn > 0.5) && !(c.movedOut > 0.5)) return '—';
    if (Math.abs(net) < 0.5) return `<span class="attr-muted">${fmtRupees(c.movedIn)} within</span>`;
    return `<span class="basic-moved">${fmtRupees(net, true)}</span>`;
  };
  const body = rows.map(r => {
    const c = sumOf(r.leaves);
    const kids = !r.leaf;
    const open = BASIC_UI.monthOpen.has(r.key);
    return `<tr class="basic-row basic-l${r.level}${kids ? ' basic-group' : ''}" data-key="${snapEsc(r.key)}" data-parent="${snapEsc(r.parent)}"
        ${basicVisible(r, rows, BASIC_UI.monthOpen) ? '' : 'hidden'}>
      <td>${kids ? basicToggle(r.label, open) : snapEsc(r.label)}</td>
      <td>${c.in > 0.5 ? fmtRupees(c.in) : '—'}</td><td>${movedText(c)}</td><td>${c.out > 0.5 ? fmtRupees(c.out) : '—'}</td>
    </tr>`;
  }).join('');
  const t = mo.total[sel] || zero;
  const months12 = mo.months.map(k => mo.total[k].in);
  const avg = months12.reduce((x, v) => x + v, 0) / months12.length;
  const table = active.length
    ? `<div class="report-table-wrap"><table class="report-table basic-table basic-month-table" data-tree="month">
        <thead><tr><th>${snapEsc(fmtMonth(sel))}</th><th>New money</th><th>Moved</th><th>Taken out</th></tr></thead>
        <tbody>${body}<tr class="total-row"><td>Total</td><td>${fmtRupees(t.in)}</td>
          <td>${movedOf(t) > 0.5 ? fmtRupees(movedOf(t)) : '—'}</td><td>${t.out > 0.5 ? fmtRupees(t.out) : '—'}</td></tr></tbody>
      </table></div>`
    : `<p class="chart-empty">No money in, out or moved in ${snapEsc(fmtMonth(sel))}.</p>`;
  return fsCard('Money put in, by month', `
    <div class="basic-bars" role="group" aria-label="Pick a month">${bars}</div>
    <div class="basic-month-sum">${snapEsc(fmtMonth(sel))}: new money <strong>${fmtRupees(t.in)}</strong>${movedOf(t) > 0.5 ? ` · moved between holdings <strong>${fmtRupees(movedOf(t))}</strong>` : ''}${t.out > 0.5 ? ` · taken out <strong>${fmtRupees(t.out)}</strong>` : ''}
      <span class="attr-muted"> · 12-month average new money ${fmtRupees(avg)}</span></div>
    ${table}
    <div class="fs-foot">New money = purchases paid from outside (SIP instalments and one-off amounts) and EPF contributions.
      Moved = the part of a purchase or sale you marked Moved (₹) when logging or importing it — a switch, or each step of an
      STP (A → debt fund → C): + into that holding, − out of it. It is the same money changing place, so it is not new money.
      Taken out = the rest of a sale (it left your investments), EPF withdrawals. Bars show new money only. US: ₹ at the rate
      you paid, sales at the rate on the sale day; their Moved box is in $. Under All accounts, every account adds up.
      Tap a bar to pick a month, a category to open it.</div>`,
    'basic-monthly', 'basic_monthly',
    `${fmtMonth(sel)}: ${fmtRupees(t.in)} new money${movedOf(t) > 0.5 ? `, ${fmtRupees(movedOf(t))} moved between holdings` : ''}${t.out > 0.5 ? `, ${fmtRupees(t.out)} taken out` : ''}. Over the last 12 months ${fmtRupees(avg)} of new money a month on average.`);
}

// ── Interaction ───────────────────────────────────────────────────────────────

function wireBasic(body) {
  const toggle = row => {
    const table = row.closest('table');
    const set = table.dataset.tree === 'month' ? BASIC_UI.monthOpen : BASIC_UI.open;
    const key = row.dataset.key;
    if (set.has(key)) {
      set.delete(key);
      [...set].filter(k => k.startsWith(key)).forEach(k => set.delete(k));   // closing a category closes its subcategories
    } else set.add(key);
    renderBasic(body);
    const again = [...body.querySelectorAll(`table${table.dataset.tree ? `[data-tree="${table.dataset.tree}"]` : ':not([data-tree])'} tr.basic-group`)]
      .find(r => r.dataset.key === key);
    const btn = again && again.querySelector('.basic-toggle');
    if (btn) btn.focus({ preventScroll: true });
  };
  body.querySelectorAll('tr.basic-group').forEach(row => row.addEventListener('click', () => toggle(row)));   // button or anywhere on the row
  body.querySelectorAll('.basic-bar').forEach(b => b.addEventListener('click', () => {
    BASIC_UI.month = b.dataset.month;
    BASIC_UI.monthOpen.clear();
    renderBasic(body);
    const again = body.querySelector(`.basic-bar[data-month="${b.dataset.month}"]`);
    if (again) again.focus();
  }));
}
