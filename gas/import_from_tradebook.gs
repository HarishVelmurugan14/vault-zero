/**
 * VaultZero — Import equity/debt transactions from a Zerodha Tradebook CSV into a
 * chosen VaultZero account (Self, Thulasi, Harini, …).
 *
 * ⚠️ LIVES IN THE TRADEBOOK APPS SCRIPT PROJECT (bound to the Tradebook sheet), together with
 * import_from_coin.gs — NOT in the VaultZero project. It READS VaultZero directly (fund lists)
 * but WRITES only through the VaultZero web app (action upsertBySourceRef), so every row
 * passes VaultZero's constraints, write lock and id sequence (gas/schema.gs there).
 *
 * ONE-TIME SETUP (in this project): run setVaultZeroApiToken('<the same API key the app uses>').
 *
 * HOW TO USE:
 *   1. Paste one tradebook CSV into the "Tradebook" (or "Sheet1") tab (A1, incl. header)
 *   2. Run importTradebook()  → prompts which account,
 *      or run importTradebook_Self() / _Thulasi() / _Harini().
 *   3. Clear the tab, paste the next CSV, run again.
 *
 * WHY per-account: a transaction's account is derived from its fund_id
 * (fund → fund.account_id), so each account needs its OWN fund rows in VaultZero.
 *
 * PER-PERSON FUND LISTS: each account has its own ISIN → fund map below
 * (ISIN_TO_FUND_A3 = Thulasi, ISIN_TO_FUND_A4 = Harini, …). To add a fund:
 *   1. In the VaultZero app, switch to that person and add the fund.
 *   2. Copy the new row's `id` from equity_funds / debt_hybrid_funds.
 *   3. Add  'ISIN': { id: <that id>, name: '...' }  to that person's map.
 *      (Not needed once VaultZero is split into masters and the fund's ISIN is filled in: the
 *       importer then finds that person's fund by its ISIN on its own.)
 * Safety check: an id must belong to THAT account, or the row is skipped — so a
 * typo can never drop Thulasi's trades into your account.
 *
 * Shortcut: a fund Self also holds can be left out of a person's map — the importer
 * matches it automatically by scheme `code` against that person's own fund rows.
 *
 * Upsert key: source_ref (UNIQUE) = the broker order_id — account 1 uses it raw, every
 * other account `order_id-a<accountId>`, so two people's demats reusing an order_id stay
 * distinct. Existing → financial fields updated (notes/created_at kept); new → inserted
 * with a fresh VaultZero id. ⚠️ Never import the same trades into two accounts.
 */

// ── ISIN catalog = Self's funds (account 1). Also reused by import_from_coin.gs ──
const ISIN_TO_FUND = {
  'INF966L01986': { id: 1,  name: 'Quant ELSS Tax Saver' },
  'INF200K01UM9': { id: 2,  name: 'SBI ELSS Tax Saver' },
  'INF740K01OK1': { id: 3,  name: 'DSP ELSS Tax Saver' },
  'INF179K01XQ0': { id: 4,  name: 'HDFC Mid Cap' },
  'INF277K011O1': { id: 5,  name: 'Tata Small Cap' },
  'INF109K016L0': { id: 6,  name: 'ICICI Large Cap' },
  'INF109KC12U0': { id: 7,  name: 'ICICI LargeMidcap 250 Index' },
  'INF879O01027': { id: 8,  name: 'Parag Parikh Flexi Cap' },
  'INF179K01UT0': { id: 9,  name: 'HDFC Flexi Cap' },
  'INF843K01AO4': { id: 10, name: 'Edelweiss Mid Cap' },
  'INF959L01FP2': { id: 11, name: 'Navi Nifty 50 Index' },
  'INF204K01K15': { id: 12, name: 'Nippon India Small Cap' },
};
const DEBT_ISIN_TO_FUND = {
  'INF109K01T04': { id: 1, name: 'ICICI Prudential Ultra Short Term' },
  'INF204K01YH3': { id: 2, name: 'Nippon India Ultra Short Duration' },
  'INF174K01LC6': { id: 3, name: 'Kotak Arbitrage' },
  'INF109K016O4': { id: 4, name: 'ICICI Prudential Equity Arbitrage' },
  'INF109K01Q49': { id: 5, name: 'ICICI Liquid' },
  'INF846K01CX4': { id: 6, name: 'Axis Liquid' },
  'INF205K01KR8': { id: 7, name: 'Invesco India Arbitrage' },
};

// ── Account 3 (Thulasi) — her own funds (ids from her rows in VaultZero) ────────
const ISIN_TO_FUND_A3 = {
  // 'INF879O01027': { id: 31, name: 'Parag Parikh Flexi Cap' },
};
const DEBT_ISIN_TO_FUND_A3 = {
  // 'INF109K01Q49': { id: 11, name: 'ICICI Liquid' },
};

// ── Account 4 (Harini) — her own funds ─────────────────────────────────────────
const ISIN_TO_FUND_A4 = {
  // 'INF...': { id: 41, name: '...' },
};
const DEBT_ISIN_TO_FUND_A4 = {
  // 'INF...': { id: 21, name: '...' },
};

// Registry: account id → { name, equity, debt }. Add a block + a row per new account.
// The id must match the person's row in VaultZero's `accounts` tab (create it in the app first).
const ACCOUNT_MAPS = {
  1: { name: 'Self',    equity: ISIN_TO_FUND,    debt: DEBT_ISIN_TO_FUND },
  3: { name: 'Thulasi', equity: ISIN_TO_FUND_A3, debt: DEBT_ISIN_TO_FUND_A3 },
  4: { name: 'Harini',  equity: ISIN_TO_FUND_A4, debt: DEBT_ISIN_TO_FUND_A4 },
};

// ── Run these ─────────────────────────────────────────────────────────────────
function importTradebook_Self()    { importTradebookForAccount(1); }
function importTradebook_Thulasi() { importTradebookForAccount(3); }
function importTradebook_Harini()  { importTradebookForAccount(4); }
function importFromTradebook()     { importTradebookForAccount(1); }  // back-compat alias

// Asks which account (when a UI is available), else defaults to Self.
function importTradebook() {
  var accountId = 1;
  try {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt('Import Tradebook', 'Which account?   ' + accountOptions_(), ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    accountId = parseInt(res.getResponseText().trim(), 10);
  } catch (e) { /* headless — default to Self */ }
  importTradebookForAccount(accountId);
}

// Core importer for a given VaultZero account: reads the tradebook, then asks which rows were moves
// (vzImportOrAsk_) and writes them.
function importTradebookForAccount(accountId) {
  const parsed = tbParse_(accountId);
  if (parsed.error) { notify_(parsed.error); return; }
  vzImportOrAsk_('tradebook', accountId, parsed);
}

// The tradebook tab → { acct, eq, debt, skipped } (rows queued for the upsert), or { error }.
function tbParse_(accountId) {
  const dataSS = vaultDataSpreadsheet_();
  const acct   = resolveAccountMaps_(accountId, dataSS);
  if (!acct) return { error: 'Unknown account ' + accountId + '. Choose one of: ' + accountOptions_() + '\n(Add new accounts to ACCOUNT_MAPS in import_from_tradebook.gs.)' };

  const srcSS       = vaultSpreadsheet_();
  const tradebookSh = srcSS.getSheetByName('Tradebook') || srcSS.getSheetByName('Sheet1');
  if (!tradebookSh) return { error: 'Paste the tradebook CSV into a "Tradebook" or "Sheet1" tab, then run again.' };

  const rawData = tradebookSh.getDataRange().getValues();
  if (rawData.length < 2) return { error: 'Tradebook sheet is empty.' };
  const srcTz = srcSS.getSpreadsheetTimeZone();

  const headerRow = rawData[0].map(c => String(c).trim().toLowerCase());
  const C = {
    symbol:  headerRow.indexOf('symbol'),
    isin:    headerRow.indexOf('isin'),
    date:    headerRow.indexOf('trade_date'),
    type:    headerRow.indexOf('trade_type'),
    auction: headerRow.indexOf('auction'),
    qty:     headerRow.indexOf('quantity'),
    price:   headerRow.indexOf('price'),
    orderId: headerRow.indexOf('order_id'),
  };
  if (C.isin === -1 || C.date === -1 || C.orderId === -1) return { error: 'Could not find required columns (isin, trade_date, order_id).' };

  // Account-scoped source_ref so the same order id can live under multiple accounts.
  // Account 1 keeps the raw order_id (matches existing Self rows).
  const refFor = oid => (String(accountId) === '1' ? oid : oid + '-a' + accountId);

  const eq = [], debt = [];
  const skipped = [];

  for (let i = 1; i < rawData.length; i++) {
    const row     = rawData[i].map(c => String(c).trim());
    const isin    = row[C.isin];
    const symbol  = row[C.symbol];
    const dateStr = cellDateISO_(rawData[i][C.date], srcTz) || row[C.date];
    const type    = (row[C.type] || '').toLowerCase();
    const auction = C.auction >= 0 ? (row[C.auction] || '').toLowerCase() : 'false';
    const qty     = parseFloat(row[C.qty]);
    const price   = parseFloat(row[C.price]);
    const orderId = row[C.orderId];

    if (!isin || !dateStr || !orderId) continue;
    if (auction === 'true') { skipped.push({ line: i + 1, symbol, isin, reason: 'Auction row' }); continue; }
    if (isNaN(qty) || isNaN(price) || qty <= 0 || price <= 0) {
      skipped.push({ line: i + 1, symbol, isin, reason: `Invalid qty=${row[C.qty]} or price=${row[C.price]}` });
      continue;
    }

    const txnType = type === 'sell' ? 'Sell' : 'Buy';
    const amount  = Math.round(qty * price * 100) / 100;
    const dateMs  = new Date(dateStr).getTime();
    const managed = { source_ref: refFor(orderId), txn_type: txnType, txn_date: dateStr, units: qty, nav: price, amount };

    const eqFund = acct.equity[isin];
    if (eqFund) {
      managed.fund_id = eqFund.id;
      pushUpsert(eq, eqFund.id, managed, dateMs, '', eqFund.name);
      continue;
    }
    const debtFund = acct.debt[isin];
    if (debtFund) {
      managed.fund_id = debtFund.id;
      pushUpsert(debt, debtFund.id, managed, dateMs, '', debtFund.name);
      continue;
    }
    skipped.push({ line: i + 1, symbol, isin, reason: acct.unmappedReason(isin) });
  }

  return { acct, eq, debt, skipped: skipped.map(s => ({ line: s.line, label: s.symbol || s.isin, reason: s.reason })) };
}

// ── Account resolution (shared with import_from_coin.gs) ───────────────────────

// Full ISIN → { id, name } maps for one account: that account's own list first
// (each id verified to be one of ITS fund rows), then funds shared with Self are
// auto-matched by scheme `code`, then — once VaultZero is split into masters — any fund the
// account holds is matched by the ISIN on its master. Returns null for an unknown account.
function resolveAccountMaps_(accountId, dataSS) {
  const base = ACCOUNT_MAPS[accountId];
  if (!base) return null;
  const want = String(accountId);
  const out = { name: base.name, equity: {}, debt: {} };
  const bad = {};     // ISIN → reason, for list entries that failed the safety check
  const known = {};   // ISIN → { kind, code } for Self-catalog ISINs (auto-match candidates)

  [['equity', 'equity_funds', ISIN_TO_FUND], ['debt', 'debt_hybrid_funds', DEBT_ISIN_TO_FUND]].forEach(spec => {
    const kind = spec[0], table = spec[1], selfMap = spec[2], funds = readFundRows_(dataSS, table);
    const byId = {}, mineByCode = {}, mineByIsin = {};
    funds.forEach(f => {
      byId[f.id] = f;
      if (f.account === want && f.code) mineByCode[f.code] = f;
      if (f.account === want && f.isin) mineByIsin[f.isin] = f;
    });

    // 1) this account's own list — id must exist AND belong to this account
    const list = base[kind] || {};
    Object.keys(list).forEach(isin => {
      const id = String(list[isin].id), f = byId[id];
      if (!f)                    bad[isin] = `${base.name}'s list points to ${kind} fund id ${id}, which doesn't exist in ${table}`;
      else if (f.account !== want) bad[isin] = `${base.name}'s list points to fund id ${id}, but that fund belongs to account ${f.account} — fix the id`;
      else out[kind][isin] = { id: Number(id), name: list[isin].name || f.name };
    });

    // 2) funds shared with Self → match this account's fund by scheme code
    Object.keys(selfMap).forEach(isin => {
      const self = byId[String(selfMap[isin].id)];
      if (!self || !self.code) return;
      known[isin] = { kind: kind, code: self.code };
      if (out[kind][isin] || bad[isin]) return;
      const f = mineByCode[self.code];
      if (f) out[kind][isin] = { id: Number(f.id), name: f.name };
    });

    // 3) any other fund this account holds whose ISIN is recorded in VaultZero (its master)
    Object.keys(mineByIsin).forEach(isin => {
      if (out[kind][isin] || bad[isin]) return;
      out[kind][isin] = { id: Number(mineByIsin[isin].id), name: mineByIsin[isin].name };
    });
  });

  out.unmappedReason = isin => bad[isin]
    || (known[isin]
      ? `${base.name} has no fund for this scheme yet — add it in VaultZero under ${base.name}`
      : `ISIN not in ${base.name}'s list — add it to ACCOUNT_MAPS[${accountId}]'s map in import_from_tradebook.gs`);
  return out;
}

// One row per account's fund: { id, account, code, name, isin }. UPDATE THIS FILE IN THE TRADEBOOK
// PROJECT BEFORE VaultZero's migrateToMastersApply() runs — the older copy reads code / fund_name off
// the fund tab, which the split removes. Since the masters split
// (VaultZero gas/migrate_masters.gs) the fund tab holds account_id + master_id and the name / code /
// ISIN live once in <table>_master — joined here. The older one-tab layout still works.
function readFundRows_(ss, table) {
  const sh = ss.getSheetByName(table);
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  if (v.length < 2) return [];
  const h = v[0].map(x => String(x).trim());
  const key = x => String(x).trim().replace(/\.0$/, '');
  const iId = h.indexOf('id'), iAcc = h.indexOf('account_id'), iMaster = h.indexOf('master_id');
  let facts = r => r, fh = h;                        // where code / fund_name / isin are read from
  if (iMaster >= 0) {
    const msh = ss.getSheetByName(table + '_master');
    const mv = msh && msh.getLastRow() >= 2 ? msh.getDataRange().getValues() : [[]];
    fh = mv[0].map(x => String(x).trim());
    const byId = {};
    mv.slice(1).forEach(m => { byId[key(m[fh.indexOf('id')])] = m; });
    facts = r => byId[key(r[iMaster])] || [];
  }
  const iCode = fh.indexOf('code'), iName = fh.indexOf('fund_name'), iIsin = fh.indexOf('isin');
  return v.slice(1).filter(r => String(r[iId]).trim() !== '').map(r => {
    const f = facts(r);
    return {
      id:      key(r[iId]),
      account: iAcc >= 0 ? (key(r[iAcc]) || '1') : '1',   // legacy blank = Self
      code:    iCode >= 0 ? String(f[iCode] === undefined ? '' : f[iCode]).trim() : '',
      name:    iName >= 0 ? String(f[iName] === undefined ? '' : f[iName]).trim() : '',
      isin:    iIsin >= 0 ? String(f[iIsin] === undefined ? '' : f[iIsin]).trim().toUpperCase() : '',
    };
  });
}

function accountOptions_() {
  return Object.keys(ACCOUNT_MAPS).map(k => k + ' = ' + ACCOUNT_MAPS[k].name).join(',  ');
}

// ── Shared helpers (used by import_from_coin.gs too) ──────────────────────────

// Queue one row for the VaultZero upsert. `fields` are written on insert AND update;
// `onInsert` only on insert (so notes typed later in VaultZero are never overwritten).
// name: the fund's name, shown in the "mark moves" window (not sent).
function pushUpsert(list, fundId, managed, dateMs, notes, name) {
  list.push({ dateMs, fundId, name: name || '', fields: managed, onInsert: { notes: notes || '' } });
}

// ── Moves (switch / STP): asked once per import ───────────────────────────────
// A tradebook / Coin file has only buys and sells. Before writing, a window lists every row of
// the import with a "Moved ₹" box: the part of that buy or sale that only moved between funds
// (a switch, or a step of an STP — fund A → a debt fund → fund C). Empty = normal (a buy is new
// money, a sale is taken out). Rows already in VaultZero show the value saved before, so a
// re-import keeps it. VaultZero's Insights → Basic → Money put in reads it (moved_amount).
// Without a spreadsheet UI (a trigger) the import runs straight away and keeps saved values.

function vzImportOrAsk_(kind, accountId, parsed) {
  const saved = vzSavedMoves_();
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { /* no UI */ }
  const items = parsed.eq.concat(parsed.debt);
  if (!ui || !items.length) { notify_(vzFinishImport_(kind, accountId, parsed, saved)); return; }
  const rows = items.slice().sort((a, b) => a.dateMs - b.dateMs).map(it => ({
    ref: String(it.fields.source_ref), date: it.fields.txn_date, name: it.name || ('fund ' + it.fundId),
    type: it.fields.txn_type, amount: it.fields.amount,
    moved: saved[String(it.fields.source_ref)] === undefined ? '' : saved[String(it.fields.source_ref)] }));
  const t = HtmlService.createTemplate(VZ_MOVES_HTML_);
  t.data = JSON.stringify({ kind, accountId, name: parsed.acct.name, rows, skipped: parsed.skipped.length }).replace(/</g, '\\u003c');
  ui.showModalDialog(t.evaluate().setWidth(820).setHeight(600), 'Import — ' + parsed.acct.name + ': mark moves');
  Logger.log('Opened the "mark moves" window in the spreadsheet tab — fill it there and press Import.');
}

// Called by the window's Import button: reads the file again and writes it with the moves entered.
function importWithMoves(kind, accountId, moves) {
  const parsed = kind === 'coin' ? coinParse_(accountId) : tbParse_(accountId);
  if (parsed.error) return parsed.error;
  // A row the window did not show (the sheet changed meanwhile) keeps the value saved before.
  return vzFinishImport_(kind, accountId, parsed, Object.assign(vzSavedMoves_(), moves || {}));
}

// Writes the queued rows with moved_amount from `moves` (source_ref → ₹ or '') → the summary text.
function vzFinishImport_(kind, accountId, p, moves) {
  [p.eq, p.debt].forEach(list => list.forEach(it => {
    const v = moves[String(it.fields.source_ref)];
    const n = v === undefined || v === null || String(v).trim() === '' ? '' : Number(v);
    if (n !== '' && !(n >= 0)) throw new Error('Moved for ' + it.name + ' (' + it.fields.txn_date + ') must be a number ≥ 0');
    it.fields.moved_amount = n === '' ? '' : Math.min(n, Number(it.fields.amount) || n);
  }));
  const eqRes   = vzApiUpsert_('equity_transactions', p.eq);
  const debtRes = vzApiUpsert_('debt_hybrid_transactions', p.debt);
  const marked  = p.eq.concat(p.debt).filter(it => it.fields.moved_amount !== '').length;
  const skipLines = p.skipped.length
    ? '\n\nSkipped:\n' + p.skipped.slice(0, 8).map(s => `• Line ${s.line}: ${s.label} — ${s.reason}`).join('\n') +
      (p.skipped.length > 8 ? `\n… and ${p.skipped.length - 8} more` : '')
    : '';
  return `✅  Done — ${p.acct.name} (account ${accountId}, ${kind === 'coin' ? 'Coin' : 'tradebook'})\n\nequity_transactions\n  Inserted : ${eqRes.inserted}   Updated : ${eqRes.updated}\n\n` +
    `debt_hybrid_transactions\n  Inserted : ${debtRes.inserted}   Updated : ${debtRes.updated}\n\nMarked as moves : ${marked}\nSkipped : ${p.skipped.length}` + skipLines;
}

// source_ref → moved_amount already saved in VaultZero (read-only), so a re-import keeps it.
function vzSavedMoves_() {
  const out = {};
  try {
    const ss = vaultDataSpreadsheet_();
    ['equity_transactions', 'debt_hybrid_transactions'].forEach(t => {
      const sh = ss.getSheetByName(t);
      if (!sh || sh.getLastRow() < 2) return;
      const v = sh.getDataRange().getValues(), h = v[0].map(x => String(x).trim());
      const iRef = h.indexOf('source_ref'), iMv = h.indexOf('moved_amount');
      if (iRef < 0 || iMv < 0) return;
      v.slice(1).forEach(r => { if (String(r[iRef]).trim() !== '' && r[iMv] !== '' && r[iMv] !== null) out[String(r[iRef]).trim()] = Number(r[iMv]); });
    });
  } catch (e) { Logger.log('Could not read saved moves: ' + e.message); }
  return out;
}

const VZ_MOVES_HTML_ = `<!doctype html><html><head><base target="_top"><meta charset="utf-8">
<style>
  body { font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1f2937; margin: 0; padding: 14px 16px; }
  p { margin: 0 0 10px; color: #4b5563; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: middle; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; position: sticky; top: 0; background: #fff; }
  td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .sell { color: #b91c1c; font-weight: 600; } .buy { color: #15803d; font-weight: 600; }
  input { width: 110px; padding: 5px 6px; border: 1px solid #d1d5db; border-radius: 6px; font: inherit; text-align: right; }
  button { font: inherit; border-radius: 6px; cursor: pointer; }
  .all { border: 1px solid #d1d5db; background: #f9fafb; padding: 4px 8px; margin-left: 4px; }
  .wrap { max-height: 420px; overflow: auto; border: 1px solid #e5e7eb; border-radius: 8px; }
  .bar { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; align-items: center; }
  .go { background: #2563eb; color: #fff; border: none; padding: 8px 18px; font-weight: 600; }
  .go:disabled { background: #93c5fd; cursor: default; }
  .cancel { background: #fff; border: 1px solid #d1d5db; padding: 8px 14px; }
  #msg { white-space: pre-wrap; margin-top: 10px; }
</style></head><body>
<p>Fill <b>Moved ₹</b> only for rows where money went from one fund to another (a switch, or a step of an STP).
Leave it empty for a normal buy (new money) or sale (money you took out). Example: sold ₹1,00,000 of A and put ₹80,000 into a debt fund
→ type 80000 on the sale of A and 80000 on the debt-fund buy.</p>
<div class="wrap"><table><thead><tr><th>Date</th><th>Fund</th><th>Type</th><th style="text-align:right">Amount ₹</th><th>Moved ₹</th></tr></thead>
<tbody id="rows"></tbody></table></div>
<div id="msg"></div>
<div class="bar"><span id="count" style="color:#6b7280;margin-right:auto"></span>
  <button class="cancel" onclick="google.script.host.close()">Cancel</button>
  <button class="go" id="go">Import</button></div>
<script>
  const D = <?!= data ?>;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  document.getElementById('rows').innerHTML = D.rows.map((r, i) => '<tr><td>' + esc(r.date) + '</td><td>' + esc(r.name) + '</td>' +
    '<td class="' + (r.type === 'Sell' ? 'sell' : 'buy') + '">' + esc(r.type) + '</td><td class="num">' + fmt(r.amount) + '</td>' +
    '<td><input type="text" inputmode="decimal" data-i="' + i + '" value="' + (r.moved === '' ? '' : esc(r.moved)) + '" aria-label="Moved for ' + esc(r.name) + ' ' + esc(r.date) + '">' +
    '<button class="all" data-i="' + i + '" type="button">All</button></td></tr>').join('');
  const count = () => { const n = [...document.querySelectorAll('input')].filter(x => x.value !== '').length;
    document.getElementById('count').textContent = D.rows.length + ' rows · ' + n + ' marked as moves' + (D.skipped ? ' · ' + D.skipped + ' skipped (listed after import)' : ''); };
  document.querySelectorAll('.all').forEach(b => b.onclick = () => { const r = D.rows[b.dataset.i]; document.querySelector('input[data-i="' + b.dataset.i + '"]').value = r.amount; count(); });
  document.querySelectorAll('input').forEach(x => x.oninput = count);
  count();
  document.getElementById('go').onclick = () => {
    const moves = {}; let bad = '';
    document.querySelectorAll('input').forEach(x => { const r = D.rows[x.dataset.i]; const v = x.value.replace(/[,\s₹]/g, '');
      if (v !== '' && (!/^\d+(\.\d+)?$/.test(v) || Number(v) > Number(r.amount) + 0.005)) bad = bad || (r.name + ' ' + r.date + ': Moved must be a number between 0 and ' + fmt(r.amount));
      moves[r.ref] = v; });
    if (bad) { document.getElementById('msg').textContent = '⚠ ' + bad; return; }
    document.getElementById('msg').textContent = '';
    const go = document.getElementById('go'); go.disabled = true; go.textContent = 'Importing…';
    google.script.run
      .withSuccessHandler(t => { document.getElementById('msg').textContent = t; go.textContent = 'Done'; document.querySelector('.cancel').textContent = 'Close'; })
      .withFailureHandler(e => { document.getElementById('msg').textContent = '⚠ ' + e.message; go.disabled = false; go.textContent = 'Import'; })
      .importWithMoves(D.kind, D.accountId, moves);
  };
</script></body></html>`;

// VaultZero web app (same URL as js/config.js). Writes go through it — never directly.
const VZ_API_URL = 'https://script.google.com/macros/s/AKfycbwv8qssFUIA0aUDSDCrQ1CBWbVHM-Y0nFMO5ViruYshTJFJXuxYfu240Vb8MRsrIVPO/exec';

// Run once in this project: setVaultZeroApiToken('<the API key you use in the VaultZero app>')
function setVaultZeroApiToken(token) {
  PropertiesService.getScriptProperties().setProperty('VZ_API_TOKEN', String(token || '').trim());
  Logger.log('VZ_API_TOKEN ' + (token ? 'set' : 'cleared'));
}

// Send one table's rows to VaultZero. Rows are sent oldest-first so new ids follow trade
// order. VaultZero validates the whole batch: one bad row → nothing is written, and the
// constraint error is thrown here.
function vzApiUpsert_(table, list) {
  if (!list.length) return { inserted: 0, updated: 0 };
  list.sort((a, b) => a.dateMs - b.dateMs || a.fundId - b.fundId);
  const res = UrlFetchApp.fetch(VZ_API_URL, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    payload: JSON.stringify({
      action: 'upsertBySourceRef',
      sheet: table,
      rows: list.map(x => ({ fields: x.fields, onInsert: x.onInsert })),
      token: PropertiesService.getScriptProperties().getProperty('VZ_API_TOKEN') || '',
    }),
  });
  let body;
  try { body = JSON.parse(res.getContentText()); }
  catch (e) { throw new Error('VaultZero returned a non-JSON response (HTTP ' + res.getResponseCode() + ')'); }
  if (body.error === 'unauthorized') throw new Error('VaultZero rejected the API key — run setVaultZeroApiToken(...) with the key the app uses.');
  if (body.error) throw new Error(table + ': ' + body.error);
  return body;
}

// A source sheet often auto-converts its date column to real Date cells. String()
// on those gives "Mon Jun 01 2026 00:00:00 GMT+0530 (India Standard Time)", which
// used to be written into txn_date as TEXT. Returns 'yyyy-MM-dd' for a Date cell
// (in the source sheet's timezone, so the calendar day is preserved), else null.
function cellDateISO_(cell, tz) {
  if (!(cell instanceof Date) || isNaN(cell.getTime())) return null;
  return Utilities.formatDate(cell, tz, 'yyyy-MM-dd');
}

const VAULTZERO_ID_ = '1R4yXbxb6YgXh-rDqnnw3iWOZe2ABcYMD96iN5hvDi5A';

// Where the CSV is pasted — the spreadsheet you're running from (active), else VaultZero.
function vaultSpreadsheet_() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}
  return SpreadsheetApp.openById(VAULTZERO_ID_);
}

// The VaultZero database — read-only from here (fund lists). Writes go via vzApiUpsert_.
function vaultDataSpreadsheet_() {
  return SpreadsheetApp.openById(VAULTZERO_ID_);
}

// Alert when a UI is available, otherwise log — so the function never crashes
// with "Cannot call SpreadsheetApp.getUi() from this context".
function notify_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}
