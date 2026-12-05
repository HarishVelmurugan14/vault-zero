/**
 * VaultZero — ONE-TIME split of the 6 tradable asset tabs into instrument masters + holdings.
 *
 *   1. migrateToMastersPlan()    read-only: what will happen, and anything that blocks it
 *   2. migrateToMastersApply()   makes a backup copy of the spreadsheet, then splits
 *
 * For each of equity_funds, debt_hybrid_funds, indian_equity_stocks_assets, us_equity_assets,
 * precious_metal_etf_assets, crypto_assets (schema.gs VZ_MASTERS):
 *   - rows of the same instrument (same ISIN / code / ticker) in different accounts become ONE
 *     row in the new <type>_master tab (name, codes, subcategory, price formula);
 *   - the asset tab keeps every row and every id — transactions, snapshots, hidden items,
 *     allocation roles and the importers' fund ids stay valid — gains master_id, and loses the
 *     instrument columns (they now live on the master).
 * A blank value on one copy is filled from the other (e.g. account 3's missing AMFI code). Two
 * DIFFERENT non-blank values (names, subcategories …) block the run: make them equal in the sheet,
 * then run the plan again. Columns the split doesn't know stay on the asset tab untouched.
 * Safe to re-run: a tab already split is skipped (a half-finished one is completed).
 *
 * ORDER (each step must be done before the next):
 *   1. paste the new gas/*.gs into the VaultZero project and Deploy → Manage deployments → New version
 *      (the app must already run code that understands the split when the tabs change);
 *   2. paste the new import_from_tradebook.gs into the separate Tradebook project (its fund lookup
 *      reads the master tabs after the split; the old copy would skip every trade);
 *   3. push the js/ changes (GitHub Pages);
 *   4. migrateToMastersPlan(), then migrateToMastersApply().
 *
 * Indian stocks are skipped while StockIQ copies trades into them (see VZ_STOCKIQ_TABLES).
 *
 * Undo: the backup copy (its link is in the log) holds the sheet exactly as it was.
 */

function migrateToMastersPlan() {
  const plan = vzMastersPlan_(getSpreadsheet());
  vzMastersReport_('PLAN — nothing changed yet', plan);
  return plan;
}

function migrateToMastersApply() {
  const ss = getSpreadsheet();
  return withWriteLock_(() => {
    const plan = vzMastersPlan_(ss);
    if (plan.blockers.length) { vzMastersReport_('ABORTED — fix the blockers first. Nothing was changed', plan); return plan; }
    if (!plan.tables.some(t => t.state === 'todo' || t.state === 'partial')) {
      vzMastersReport_('Nothing to do — every asset tab is already split', plan); return plan;
    }
    const stamp = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HHmm');
    plan.backupUrl = ss.copy('VaultZero backup — before masters split ' + stamp).getUrl();
    Logger.log('Backup copy (before any change): ' + plan.backupUrl);
    vzLayoutReset_();                                  // readers work the layout out live while the tabs change

    try {
      plan.tables.forEach(t => {
        if (t.state === 'todo') vzMastersWrite_(ss, t);
        if (t.state === 'todo' || t.state === 'partial') vzMastersDropCols_(ss, t);
      });
      SpreadsheetApp.flush();
    } finally {
      vzLayoutReset_();                                // even after a failure: no stale cached layout
    }
                                                       // re-read the layout: the tabs are split now
    vzApplyLayout_(ss);
    const audit = vzCheckAll_(ss).violations.filter(v => plan.tables.some(t => v.indexOf(t.table) === 0 || v.indexOf(VZ_MASTERS[t.table].master) === 0));
    const skipped = plan.tables.filter(t => t.state === 'skipped').map(t => t.table);     // already explained above
    plan.after = audit.concat(checkMasters().filter(l => !skipped.some(t => l.indexOf(t + ': not split yet') === 0)));
    try { organizeTabs(); } catch (e) { plan.after.push('organizeTabs: ' + e.message + ' — run it by hand'); }
    vzMastersReport_('DONE', plan);
    return plan;
  });
}

// ── Plan ─────────────────────────────────────────────────────────────────────

// StockIQ (separate app, SCREENER_* tabs) copies its trades straight into these tabs, by the old
// column layout, when its SCREENER_CONFIG paper_trade_mode is FALSE. Such a tab is not split while
// that is so (only read here — StockIQ's tabs are never changed).
const VZ_STOCKIQ_TABLES = ['indian_equity_stocks_assets'];
function vzStockIqMirrors_(ss) {
  const sh = ss.getSheetByName('SCREENER_CONFIG');
  if (!sh || sh.getLastRow() < 1) return false;
  const row = sh.getDataRange().getValues().find(r => String(r[0]).trim().toLowerCase() === 'paper_trade_mode');
  if (!row) return false;
  return !vzIsTrue_(row[1]) && String(row[1]).trim() !== '1';
}

// → { tables: [{ table, master, state, rows, masters: [{ obj, holdingIds }], fills, notes, dropCols }], blockers }
// state: 'todo' (to split) · 'partial' (master_id exists, instrument columns left) · 'split' · 'missing'
function vzMastersPlan_(ss) {
  const plan = { tables: [], blockers: [] };
  Object.keys(VZ_MASTERS).forEach(table => {
    const cfg = VZ_MASTERS[table];
    const t = { table, master: cfg.master, state: 'todo', rows: 0, masters: [], fills: [], notes: [], dropCols: [] };
    plan.tables.push(t);
    const sh = ss.getSheetByName(table);
    if (!sh || sh.getLastColumn() < 1) { t.state = 'missing'; t.notes.push('tab not found — skipped'); return; }
    const values = sh.getDataRange().getValues();
    const headers = values[0].map(h => String(h).trim());
    t.dropCols = cfg.cols.filter(c => headers.indexOf(c) >= 0);
    if (headers.indexOf('master_id') >= 0) {
      t.state = t.dropCols.length ? 'partial' : 'split';
      if (!ss.getSheetByName(cfg.master)) { plan.blockers.push(table + ' has master_id but ' + cfg.master + ' is missing — restore it from the backup copy'); return; }
      if (t.state === 'partial') {
        // Only finish (drop the leftover columns) when every holding already points at a real master.
        t.notes.push('already has master_id — only the leftover columns ' + t.dropCols.join(', ') + ' will be removed');
        const masters = vzMasterMap_(ss, cfg.master), iM = headers.indexOf('master_id'), iId = headers.indexOf('id');
        const broken = values.slice(1).filter(r => r.some(v => v !== '' && v !== null) && !masters[vzKey_(r[iM])]).map(r => vzKey_(r[iId]));
        if (broken.length) plan.blockers.push(table + ' ids ' + broken.join(', ') + ' have no valid master_id (an interrupted run?) — restore ' + table +
                                              ' and delete ' + cfg.master + ' from the backup copy, then run again');
      }
      return;
    }
    if (VZ_STOCKIQ_TABLES.indexOf(table) >= 0 && vzStockIqMirrors_(ss)) {
      t.state = 'skipped';
      t.notes.push('not split: StockIQ copies its trades into this tab (SCREENER_CONFIG paper_trade_mode is FALSE). ' +
                   'Set paper_trade_mode to TRUE and run the plan again to split it');
      return;
    }
    const msh = ss.getSheetByName(cfg.master);
    if (msh && msh.getLastRow() > 1) {
      plan.blockers.push(cfg.master + ' already has rows but ' + table + ' is not split — delete the ' + cfg.master + ' tab (it is rebuilt) and run again');
    }
    ['id', 'account_id'].concat(cfg.keys.slice(-1)).forEach(c => {
      if (headers.indexOf(c) < 0) plan.blockers.push(table + ': column ' + c + ' not found');
    });
    const known = ['id', 'account_id', 'is_active', 'created_at'].concat(cfg.holdingCols || [], cfg.cols);
    const extra = headers.filter(h => h && known.indexOf(h) < 0);
    if (extra.length) t.notes.push('column(s) ' + extra.join(', ') + ' are not part of the split — kept on ' + table + ' as they are');

    const rows = [];
    values.slice(1).forEach((r, i) => {
      if (!r.some(v => v !== '' && v !== null)) return;
      rows.push({ obj: vzRowObj_(headers, r), sheetRow: i + 2 });
    });
    t.rows = rows.length;

    // Same instrument = shares ANY key value (ISIN or code / ticker), case-insensitive.
    const parent = rows.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const byKey = {};
    rows.forEach((r, i) => cfg.keys.forEach(k => {
      if (vzBlank_(r.obj[k])) return;
      const key = k + ':' + vzKey_(r.obj[k]).toLowerCase();
      if (byKey[key] === undefined) byKey[key] = i; else parent[find(i)] = find(byKey[key]);
    }));
    const groups = {};
    rows.forEach((r, i) => (groups[find(i)] = groups[find(i)] || []).push(r));

    const factCols = cfg.cols.filter(c => VZ_PRICE_COLS.indexOf(c) < 0);
    const nameCol = factCols.find(c => /name$/.test(c)) || 'name';
    const list = Object.keys(groups).map(k => groups[k])
      .sort((a, b) => Math.min.apply(null, a.map(r => Number(r.obj.id) || 0)) - Math.min.apply(null, b.map(r => Number(r.obj.id) || 0)));
    list.forEach((g, n) => {
      const ids = g.map(r => vzKey_(r.obj.id));
      const obj = { id: n + 1 };
      factCols.forEach(c => {
        const vals = [];
        g.forEach(r => { if (!vzBlank_(r.obj[c])) { const v = c === 'subcategory_id' ? vzKey_(r.obj[c]) : String(r.obj[c]).trim(); if (vals.indexOf(v) < 0) vals.push(v); } });
        if (vals.length > 1) {
          plan.blockers.push(table + ' ids ' + ids.join(' + ') + ' are the same instrument but differ in ' + c + ': "' + vals.join('" vs "') +
                             '" — make them the same in the sheet, then run the plan again');
        }
        obj[c] = vals.length ? (c === 'subcategory_id' ? Number(vals[0]) : vals[0]) : '';
        if (vals.length === 1 && g.some(r => vzBlank_(r.obj[c]))) {
          t.fills.push(table + ' ids ' + g.filter(r => vzBlank_(r.obj[c])).map(r => vzKey_(r.obj.id)).join(', ') + ': ' + c + ' blank → "' + vals[0] + '" (from id ' +
                       vzKey_(g.find(r => !vzBlank_(r.obj[c])).obj.id) + ')');
        }
      });
      if (vzBlank_(obj[nameCol])) plan.blockers.push(table + ' id(s) ' + ids.join(', ') + ': ' + nameCol + ' is blank');
      if (vzBlank_(obj.subcategory_id)) plan.blockers.push(table + ' id(s) ' + ids.join(', ') + ': subcategory_id is blank');
      obj.created_at = g.map(r => r.obj.created_at).filter(v => !vzBlank_(v)).sort()[0] || new Date().toISOString();
      if (obj.created_at instanceof Date) obj.created_at = obj.created_at.toISOString();
      t.masters.push({ obj, holdingIds: ids, sheetRows: g.map(r => r.sheetRow) });
    });
  });
  return plan;
}

// ── Apply (inside the write lock) ────────────────────────────────────────────

// Writes the master tab (values, then price formulas) and the holdings' master_id column.
function vzMastersWrite_(ss, t) {
  const headers = vzMasterHeaders_(t.table);
  let msh = ss.getSheetByName(t.master);
  if (!msh) msh = ss.insertSheet(t.master);
  msh.clear();
  msh.getRange(1, 1, 1, headers.length).setValues([headers]);
  msh.setFrozenRows(1);
  headers.forEach((h, i) => { if (VZ_TEXT_ID_COLS.indexOf(h) >= 0) msh.getRange(1, i + 1, msh.getMaxRows(), 1).setNumberFormat('@'); });
  const n = t.masters.length;
  if (n) {
    vzEnsureRows_(msh, n + 1);
    msh.getRange(2, 1, n, headers.length).setValues(t.masters.map(m => headers.map(h =>
      VZ_PRICE_COLS.indexOf(h) >= 0 ? '' : (m.obj[h] === undefined ? '' : (VZ_TEXT_ID_COLS.indexOf(h) >= 0 ? String(m.obj[h]) : m.obj[h])))));
    for (let r = 2; r <= n + 1; r++) writePriceFormula(msh, t.master, headers, r);
  }
  vzBumpSequence_(t.master, n);

  const sh = ss.getSheetByName(t.table);
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(x => String(x).trim());
  const at = h.indexOf('account_id') + 1;              // master_id goes right after account_id
  sh.insertColumnAfter(at);
  sh.getRange(1, at + 1).setValue('master_id');
  const last = sh.getLastRow();
  if (last >= 2) {
    const col = Array.from({ length: last - 1 }, () => ['']);
    t.masters.forEach(m => m.sheetRows.forEach(r => { col[r - 2][0] = m.obj.id; }));
    sh.getRange(2, at + 1, last - 1, 1).setNumberFormat('0').setValues(col);
  }
}

// Removes the instrument columns from a holding tab (right to left so indexes stay valid).
function vzMastersDropCols_(ss, t) {
  const sh = ss.getSheetByName(t.table);
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(x => String(x).trim());
  VZ_MASTERS[t.table].cols.map(c => h.indexOf(c)).filter(i => i >= 0).sort((a, b) => b - a)
    .forEach(i => sh.deleteColumn(i + 1));
}

// ── Report ───────────────────────────────────────────────────────────────────

function vzMastersReport_(title, plan) {
  const L = ['VaultZero masters split — ' + title, ''];
  if (plan.backupUrl) L.push('Backup copy: ' + plan.backupUrl, '');
  if (plan.blockers.length) { L.push('BLOCKERS (' + plan.blockers.length + '):'); plan.blockers.forEach(b => L.push('  ✗ ' + b)); L.push(''); }
  plan.tables.forEach(t => {
    const shared = t.masters.filter(m => m.holdingIds.length > 1);
    L.push(t.table + ' → ' + t.master + ': ' + (t.state === 'todo'
      ? t.rows + ' row(s) → ' + t.masters.length + ' instrument(s)' + (shared.length ? ' (' + shared.length + ' held in more than one account)' : '')
      : t.state));
    shared.forEach(m => L.push('    • ' + (m.obj.fund_name || m.obj.company_name || m.obj.name) + ' — ids ' + m.holdingIds.join(' + ') + ' → master ' + m.obj.id));
    t.fills.forEach(f => L.push('    fill: ' + f));
    t.notes.forEach(n => L.push('    note: ' + n));
  });
  if (plan.after) { L.push('', plan.after.length ? 'AFTER — check:' : 'AFTER — constraint check clean ✓'); plan.after.forEach(a => L.push('  • ' + a)); }
  const text = L.join('\n');
  Logger.log(text);
  // A toast, never getUi().alert(): an alert waits for a click in the spreadsheet tab, and a run
  // started from the editor then hangs until Apps Script stops it at 6 minutes.
  try { getSpreadsheet().toast(title + (plan.blockers.length ? ' — ' + plan.blockers.length + ' blocker(s)' : '') + ' — see the execution log', 'VaultZero masters', 10); } catch (e) {}
  return text;
}
