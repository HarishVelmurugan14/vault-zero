/**
 * VaultZero — instrument masters at run time (the 6 tradable asset types; see VZ_MASTERS in
 * schema.gs). A holding row (equity_funds, …) = one account's holding: account_id, master_id,
 * is_active. The instrument — name, code / ticker, ISIN, subcategory, price formula — lives once
 * in its master tab (equity_funds_master, …), shared by every account that holds it.
 *
 *   Reads   readSheet / vzsLoad_ copy the master's facts onto each holding row (vzHydrate_), so
 *           the app, snapshots and Insights see the same row shape as before.
 *   Insert  a new holding finds its instrument by master_id, else by ISIN / code / ticker, else
 *           creates it (appendRow → vzFindOrPlanMaster_ / vzWriteMaster_).
 *   Update  instrument fields sent for a holding go to its master (all accounts see the change);
 *           the rest stays on the holding (updateRows → vzSplitUpdates_).
 *
 * Converting an existing sheet: gas/migrate_masters.gs.
 */

function vzIsTrue_(v) { return v === true || String(v).trim().toUpperCase() === 'TRUE'; }

// The master's name column (fund_name / company_name / name).
function vzMasterNameCol_(masterTable) {
  const spec = VZ_SCHEMA[masterTable] || {};
  return (spec.notNull || []).filter(c => c !== 'subcategory_id')[0] || 'name';
}

// Which instrument a new holding belongs to. row.master_id (picked in the form) wins; else the
// first of VZ_MASTERS[table].keys (ISIN, then code / ticker) that matches an existing master;
// else a new master planned from the row's facts (not written yet — see vzWriteMaster_).
// → { id, name, create: masterRowObject | null }
function vzFindOrPlanMaster_(ss, ctx, table, row) {
  const cfg = VZ_MASTERS[table];
  const mt = ctx.table(cfg.master);
  const nameCol = vzMasterNameCol_(cfg.master);
  if (!vzBlank_(row.master_id)) {
    const m = mt.rows.find(r => vzKey_(r.id) === vzKey_(row.master_id));
    if (!m) throw new Error(cfg.master + ' has no instrument with id ' + vzKey_(row.master_id));
    return { id: Number(vzKey_(m.id)), name: String(m[nameCol] || ''), create: null };
  }
  for (let i = 0; i < cfg.keys.length; i++) {
    const k = cfg.keys[i];
    if (vzBlank_(row[k])) continue;
    const want = vzKey_(row[k]).toLowerCase();
    const m = mt.rows.find(r => vzKey_(r[k]).toLowerCase() === want);
    if (!m) continue;
    if (!vzBlank_(row.subcategory_id) && vzKey_(row.subcategory_id) !== vzKey_(m.subcategory_id)) {
      const sub = ctx.table('subcategories').rows.find(s => vzKey_(s.id) === vzKey_(m.subcategory_id));
      throw new Error(k + ' ' + vzKey_(row[k]) + ' is already ' + (m[nameCol] || 'an instrument') + ' under ' +
                      (sub ? sub.name : 'subcategory ' + vzKey_(m.subcategory_id)) + ' — add it from that subcategory (pick it under "Already held in another account?")');
    }
    return { id: Number(vzKey_(m.id)), name: String(m[nameCol] || ''), create: null };
  }
  const obj = {};
  cfg.cols.forEach(c => { if (VZ_PRICE_COLS.indexOf(c) < 0) obj[c] = row[c] !== undefined ? row[c] : ''; });
  const maxId = mt.rows.reduce((mx, r) => Math.max(mx, Number(r.id) || 0), 0);
  obj.id = vzNextId_(cfg.master, maxId);
  obj.created_at = new Date().toISOString();
  return { id: obj.id, name: String(obj[nameCol] || ''), create: obj };
}

// Validates a planned new master and the holding that will point at it, before anything is
// written (so a bad holding never leaves an orphan instrument behind).
function vzHoldingAssert_(ctx, table, row, linked) {
  const master = VZ_MASTERS[table].master;
  if (linked.create) {
    vzAssertRow_(ctx, master, linked.create, null);
    ctx.add(master, linked.create);
  }
  vzAssertRow_(ctx, table, row, null);
}

// Appends one master row (ids / codes as text), writes its price formula and styles the row.
function vzWriteMaster_(ss, masterTable, obj) {
  const sh = ss.getSheetByName(masterTable);
  if (!sh) throw new Error('Sheet not found: ' + masterTable);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(h => String(h).trim());
  const rowNum = sh.getLastRow() + 1;
  vzEnsureRows_(sh, rowNum);
  headers.forEach((h, i) => { if (VZ_TEXT_ID_COLS.indexOf(h) >= 0) sh.getRange(rowNum, i + 1).setNumberFormat('@'); });
  const arr = headers.map(h => (obj[h] === undefined || obj[h] === null) ? '' :
                               (VZ_TEXT_ID_COLS.indexOf(h) >= 0 ? String(obj[h]).trim() : obj[h]));
  sh.getRange(rowNum, 1, 1, headers.length).setValues([arr]);
  writePriceFormula(sh, masterTable, headers, rowNum);
  vzStyleNewRows_(sh, rowNum, 1);
  SpreadsheetApp.flush();
  vzMasterCacheReset_();
}

// updates for a split holding table → { holding: [{id, data}], master: [{id, data}] }.
// Instrument fields go to the holding's master (price columns are formulas and are dropped);
// master_id itself may be changed on the holding (it is validated as a foreign key).
function vzSplitUpdates_(ss, table, updates) {
  const cfg = VZ_MASTERS[table];
  const rows = vzCtx_(ss).table(table).rows;
  const holding = [], byMaster = {};
  (updates || []).forEach(u => {
    const cur = rows.find(r => vzKey_(r.id) === vzKey_(u.id));
    if (!cur) throw new Error('Row not found: id=' + u.id);
    const fields = u.data || {}, own = {}, inst = {};
    Object.keys(fields).forEach(k => {
      if (VZ_PRICE_COLS.indexOf(k) >= 0) return;
      if (cfg.cols.indexOf(k) >= 0) inst[k] = fields[k]; else own[k] = fields[k];
    });
    holding.push({ id: u.id, data: own });
    if (Object.keys(inst).length) {
      const mid = vzKey_(own.master_id !== undefined ? own.master_id : cur.master_id);
      byMaster[mid] = Object.assign(byMaster[mid] || {}, inst);
    }
  });
  return { holding, master: Object.keys(byMaster).map(id => ({ id, data: byMaster[id] })) };
}

// Read-only audit of the split: holdings whose master is missing, and instruments no account
// holds any more (harmless — they stay pickable in the Add form). Logged; also returned.
function checkMasters() {
  const ss = getSpreadsheet();
  const out = [];
  Object.keys(VZ_MASTERS).forEach(t => {
    if (!vzIsSplit_(ss, t)) { out.push(t + ': not split yet (run migrateToMastersPlan / migrateToMastersApply)'); return; }
    const cfg = VZ_MASTERS[t], map = vzMasterMap_(ss, cfg.master), ctx = vzCtx_(ss);
    const held = new Set();
    ctx.table(t).rows.forEach(r => {
      const k = vzKey_(r.master_id);
      held.add(k);
      if (!map[k]) out.push(t + ' id ' + vzKey_(r.id) + ': master_id ' + (k || '(blank)') + ' is not in ' + cfg.master);
    });
    const unused = Object.keys(map).filter(k => !held.has(k));
    if (unused.length) out.push(cfg.master + ': ' + unused.length + ' instrument(s) held by no account (ids ' + unused.join(', ') + ')');
  });
  Logger.log(out.length ? out.join('\n') : 'Masters: every holding has its instrument ✓');
  return out;
}
