/**
 * VaultZero — relational schema & constraints (the SQL-equivalent layer).
 *
 * Google Sheets enforces nothing, so every write path checks these rules before it writes:
 * the web app (appendRow / updateRows / deleteRow / upsertBySourceRef in Code.gs). The
 * Coin / Tradebook importers live in a separate Apps Script project and write ONLY through
 * upsertBySourceRef, so they hit the same constraints, write lock and id sequences.
 *
 *   PRIMARY KEY   id — numeric, unique, assigned by the server as MAX(id)+1, immutable
 *   UNIQUE        the natural keys below. A blank value is NULL and never collides (as in
 *                 SQL), except keys marked nullsEqual (hidden_items: '' = "all accounts").
 *   FOREIGN KEY   child.col → parent.id, plus two polymorphic refs (manual_prices.asset_id,
 *                 hidden_items.ref). ON DELETE RESTRICT; hidden_items rows CASCADE.
 *   CHECK         enum lists, booleans, real dates, subcategory belongs to the right category
 *   NOT NULL      required columns
 *   SERVER-ONLY   snapshots / snapshot_lines / benchmark_prices / manager_notes / pattern_history:
 *                 written only by the snapshot code (gas/snapshot.gs) — the web app refuses every
 *                 insert / update / delete (notes and patterns arrive through their own actions).
 *
 * checkConstraints() — read-only audit of the whole database against this schema.
 * Writes are only accepted for tables listed here (StockIQ's tabs are not, by design).
 */

const VZ_SCHEMA = {
  buckets:       { notNull: ['name'], unique: [['name']] },
  categories:    { notNull: ['bucket_id', 'name'], unique: [['name']], fk: { bucket_id: 'buckets' } },
  subcategories: { notNull: ['category_id', 'name'], unique: [['category_id', 'name']], fk: { category_id: 'categories' } },
  accounts:      { notNull: ['name'], unique: [['name']], bool: ['is_active'] },

  // Assets. The 6 tradable types are split in two (see VZ_MASTERS below):
  //   <type>_master — the instrument, typed once: name, code / ticker, ISIN, subcategory, price formula
  //   the asset tab   — one row per (account, instrument): account_id, master_id, is_active
  // Their specs below are the split layout; vzApplyLayout_ swaps in the older one-tab layout for
  // a sheet migrateToMastersApply() hasn't converted yet. Category ids follow the range scheme
  // (1–9 in bucket order; subcategory = category×100 + n).
  equity_funds_master:            vzMaster_(1, 'fund_name',    [['code'], ['isin']]),
  debt_hybrid_funds_master:       vzMaster_(5, 'fund_name',    [['code'], ['isin']]),
  indian_equity_stocks_master:    vzMaster_(2, 'company_name', [['ticker']]),
  us_equity_master:               vzMaster_(3, 'name',         [['ticker']], { asset_type: ['ETF', 'STOCK'] }),
  precious_metal_etf_master:      vzMaster_(8, 'name',         [['code']]),
  crypto_master:                  vzMaster_(9, 'name',         [['ticker']]),
  equity_funds:                   vzHolding_('equity_funds_master'),
  debt_hybrid_funds:              vzHolding_('debt_hybrid_funds_master'),
  indian_equity_stocks_assets:    vzHolding_('indian_equity_stocks_master', { strategy: ['Long Term', 'Dividend', 'Short Term'] }),
  us_equity_assets:               vzHolding_('us_equity_master'),
  precious_metal_etf_assets:      vzHolding_('precious_metal_etf_master'),
  crypto_assets:                  vzHolding_('crypto_master'),
  // One-tab assets: one row per (account, natural key); subcategory must belong to the given category.
  precious_metal_physical_assets: vzAsset_(8,    'name',         ['name'],   { metal_type: ['Gold', 'Silver'], form: ['Coin', 'Bar', 'Jewellery'] }),
  real_estate_assets:             vzAsset_(4,    'name',         ['name'],   { unit_of_measure: ['Cents', 'Sq.ft', 'Acres', 'Sq.m'] }),
  epf_assets:                     vzAsset_(null, 'account_name', ['account_name'], null, [['account_id']]),   // one EPF per account
  bank_assets:                    vzAsset_(null, 'account_name', ['account_name'], { account_type: ['Savings', 'Current', 'FD', 'RD'] }),

  // Transactions. source_ref = the broker's order id (UNIQUE) — the importers' upsert key.
  equity_transactions:                  vzTxn_('fund_id',  'equity_funds',                   ['Buy', 'Sell'], { sourceRef: true }),
  debt_hybrid_transactions:             vzTxn_('fund_id',  'debt_hybrid_funds',              ['Buy', 'Sell'], { sourceRef: true }),
  indian_equity_stocks_transactions:    vzTxn_('asset_id', 'indian_equity_stocks_assets',    ['Buy', 'Sell']),
  us_equity_transactions:               vzTxn_('asset_id', 'us_equity_assets',               ['BUY', 'SELL'], { fk: { wire_id: 'us_wires' } }),
  precious_metal_etf_transactions:      vzTxn_('asset_id', 'precious_metal_etf_assets',      ['Buy', 'Sell']),
  precious_metal_physical_transactions: vzTxn_('asset_id', 'precious_metal_physical_assets', ['Buy', 'Sell']),
  crypto_transactions:                  vzTxn_('asset_id', 'crypto_assets',                  ['Buy', 'Sell']),
  real_estate_transactions:             vzTxn_('asset_id', 'real_estate_assets',             ['Buy', 'Sell']),
  // EPF passbook entries, per account (each account has one EPF — epf_assets):
  // Contribution = your + employer EPF share; Interest = the yearly credit.
  epf_transactions: Object.assign(vzTxn_('account_id', 'accounts', ['Contribution', 'Interest', 'Withdrawal']),
                                  { notNull: ['account_id', 'txn_type', 'txn_date', 'amount'] }),

  us_wires:         { notNull: ['account_id', 'wire_date'], fk: { account_id: 'accounts' }, dates: ['wire_date'],
                      enums: { status: ['received', 'sent'] } },   // payment_reference repeats (IBKR's account text) — not a key
  us_repatriations: { notNull: ['account_id', 'repat_date'], fk: { account_id: 'accounts' }, dates: ['repat_date'],
                      enums: { status: ['received', 'sent'] } },
  us_income:        { notNull: ['account_id', 'income_type', 'income_date'], fk: { account_id: 'accounts' },
                      dates: ['income_date'], enums: { income_type: ['Dividend', 'Interest'] } },

  // A price log — several entries per asset are expected, so no unique key here.
  manual_prices: { notNull: ['asset_type', 'asset_id', 'price_date'], dates: ['price_date'],
                   enums: { asset_type: ['physical_precious_metal', 'real_estate'] },
                   poly: { asset_id: { by: 'asset_type', map: { physical_precious_metal: 'precious_metal_physical_assets',
                                                                real_estate: 'real_estate_assets' } } } },
  // UI hide preferences. account_id '' = every account. ref → category / subcategory / "table|id".
  hidden_items: { notNull: ['kind', 'ref'], fk: { account_id: 'accounts' },
                  enums: { kind: ['category', 'subcategory', 'asset'] },
                  unique: [{ cols: ['account_id', 'kind', 'ref'], nullsEqual: true }], hiddenRef: true },

  // Each holding's role in the asset-allocation bands (Insights → Allocation), set on Manage. Only
  // overrides are stored; no row = the category's default (bank and debt fund → safety net
  // (emergency), land → investment property). staging = money waiting to go to the US (counts as US). asset_table|asset_id names the holding (no FK: a role outlives nothing).
  asset_roles: { notNull: ['asset_table', 'asset_id', 'role'], unique: [['asset_table', 'asset_id']],
                 enums: { asset_table: ['bank_assets', 'debt_hybrid_funds', 'real_estate_assets'],
                          role: ['safety', 'safety_other', 'staging', 'opportunity', 'earmarked', 'property', 'home'] } },

  // Monthly snapshots — immutable history (gas/snapshot.gs). Lines copy the asset name and
  // carry NO foreign key to the asset tables on purpose: a past month must survive the asset
  // being sold, edited or deleted later.
  // snapshot_date is TEXT 'yyyy-mm-01' (never a Date cell), so a spreadsheet timezone change can't relabel months.
  snapshots:      { notNull: ['month', 'snapshot_date', 'source'], unique: [['month']],          // one per month
                    patterns: { month: '^\\d{4}-\\d{2}$', snapshot_date: '^\\d{4}-\\d{2}-\\d{2}$' },   // as-of day: any day
                    enums: { source: ['backfill', 'manual'] }, serverOnly: true },
  snapshot_lines: { notNull: ['snapshot_id', 'snapshot_date', 'category_id', 'asset_table', 'asset_id', 'asset_name',
                              'invested_value', 'current_value', 'price_source'],
                    fk: { snapshot_id: 'snapshots' }, unique: [['snapshot_id', 'asset_table', 'asset_id']],
                    patterns: { snapshot_date: '^\\d{4}-\\d{2}-\\d{2}$', price_date: '^\\d{4}-\\d{2}-\\d{2}$' },
                    enums: { price_source: ['sheet', 'amfi', 'yahoo', 'manual', 'cost', 'epf', 'estimate'] }, serverOnly: true },
  // Benchmark total-return series for Insights, one value per (as-of date, series key), written at
  // each snapshot and by backfillBenchmarks() (gas/snapshot.gs). Dates are TEXT 'yyyy-mm-dd';
  // source = where the value came from (e.g. 'amfi:120716', 'yahoo:VOO×INR=X'); price_date /
  // fx_date = the dates of the source prices it used.
  benchmark_prices: { notNull: ['date', 'code', 'nav', 'source', 'price_date'], unique: [['date', 'code']],
                      patterns: { date: '^\\d{4}-\\d{2}-\\d{2}$', price_date: '^\\d{4}-\\d{2}-\\d{2}$',
                                  fx_date: '^\\d{4}-\\d{2}-\\d{2}$' }, serverOnly: true },
  // The Factsheet's monthly note, one per (month, account) — account 'all' or an account id.
  manager_notes: { notNull: ['month', 'account', 'note'], unique: [['month', 'account']],
                   patterns: { month: '^\\d{4}-\\d{2}$' }, serverOnly: true },
  // Each month's "What's happening" feed: one row per pattern (holding '' = fund-level).
  pattern_history: { notNull: ['month', 'account', 'pattern_id', 'headline'],
                     unique: [{ cols: ['month', 'account', 'pattern_id', 'holding'], nullsEqual: true }],
                     patterns: { month: '^\\d{4}-\\d{2}$' }, serverOnly: true },
};

// ── Instrument masters (the 6 tradable asset types) ──────────────────────────
// Each asset tab row = one account's holding; the instrument's facts live once in its master.
// cols = the master columns copied onto each holding row when it is read (vzHydrate_), so code
// that reads row.fund_name / row.current_nav keeps working. keys = how a new holding finds an
// existing instrument (first non-blank match wins). Price columns hold GOOGLEFINANCE formulas.
const VZ_MASTERS = {
  equity_funds:                { master: 'equity_funds_master',         keys: ['isin', 'code'],
                                 cols: ['subcategory_id', 'fund_name', 'fund_house', 'code', 'isin', 'amfi_code', 'current_nav'] },
  debt_hybrid_funds:           { master: 'debt_hybrid_funds_master',    keys: ['isin', 'code'],
                                 cols: ['subcategory_id', 'fund_name', 'fund_house', 'code', 'isin', 'amfi_code', 'current_nav'] },
  indian_equity_stocks_assets: { master: 'indian_equity_stocks_master', keys: ['ticker'],
                                 cols: ['subcategory_id', 'company_name', 'ticker', 'current_price'], holdingCols: ['strategy'] },
  us_equity_assets:            { master: 'us_equity_master',            keys: ['ticker'],
                                 cols: ['subcategory_id', 'ticker', 'name', 'asset_type', 'current_price_usd', 'current_price'] },
  precious_metal_etf_assets:   { master: 'precious_metal_etf_master',   keys: ['code'],
                                 cols: ['subcategory_id', 'name', 'code', 'current_price'] },
  crypto_assets:               { master: 'crypto_master',               keys: ['ticker'],
                                 cols: ['subcategory_id', 'name', 'ticker', 'current_price'] },
};
const VZ_PRICE_COLS = ['current_nav', 'current_price', 'current_price_usd'];   // formulas — never copied as values
const VZ_TEXT_ID_COLS = ['code', 'ticker', 'isin', 'amfi_code'];              // stored as text ('@')
function vzMasterHeaders_(table) { return ['id'].concat(VZ_MASTERS[table].cols, ['created_at']); }
function vzHoldingHeaders_(table) {
  return ['id', 'account_id', 'master_id'].concat(VZ_MASTERS[table].holdingCols || [], ['is_active', 'created_at']);
}
function vzMasterOf_(masterTable) {        // master tab name → its holding tab name (or null)
  return Object.keys(VZ_MASTERS).find(t => VZ_MASTERS[t].master === masterTable) || null;
}

// The older one-tab layout of the 6 asset types — used until migrateToMastersApply() runs.
const VZ_LEGACY_SPECS = {
  equity_funds:                vzAsset_(1, 'fund_name',    ['code'], null, [['account_id', 'isin']]),
  debt_hybrid_funds:           vzAsset_(5, 'fund_name',    ['code'], null, [['account_id', 'isin']]),
  indian_equity_stocks_assets: vzAsset_(2, 'company_name', ['ticker'], { strategy: ['Long Term', 'Dividend', 'Short Term'] }),
  us_equity_assets:            vzAsset_(3, 'name',         ['ticker'], { asset_type: ['ETF', 'STOCK'] }),
  precious_metal_etf_assets:   vzAsset_(8, 'name',         ['code']),
  crypto_assets:               vzAsset_(9, 'name',         ['ticker']),
};

// Per execution: which asset tabs are split (their master tab exists AND the asset tab has a
// master_id column). Unsplit ones get their legacy spec and their master is not writable.
// Called by getSpreadsheet(), so every entry point sees the right layout.
const VZ_LAYOUT = { checked: false, split: {}, specs: null, fromCache: false };
function vzApplyLayout_(ss, noCache) {
  if (VZ_LAYOUT.checked && !(noCache && VZ_LAYOUT.fromCache)) return VZ_LAYOUT.split;
  VZ_LAYOUT.checked = true;
  if (!VZ_LAYOUT.specs) {                              // the split specs, kept before any swap
    VZ_LAYOUT.specs = {};
    Object.keys(VZ_MASTERS).forEach(t => { VZ_LAYOUT.specs[t] = VZ_SCHEMA[t]; VZ_LAYOUT.specs[VZ_MASTERS[t].master] = VZ_SCHEMA[VZ_MASTERS[t].master]; });
  }
  // Reading 12 tabs' headers on every request is slow, so the answer is cached for 10 minutes
  // (migrateToMastersApply clears it; a restored backup is picked up within 10 minutes).
  let cached = null;
  if (!noCache) { try { cached = JSON.parse(CacheService.getScriptCache().get(VZ_LAYOUT_CACHE_KEY) || 'null'); } catch (e) {} }
  VZ_LAYOUT.fromCache = !!cached;
  const found = {};
  Object.keys(VZ_MASTERS).forEach(t => {
    const cfg = VZ_MASTERS[t];
    let split = false;
    if (cached && typeof cached[t] === 'boolean') split = cached[t];
    else {
      const m = ss.getSheetByName(cfg.master), h = ss.getSheetByName(t);
      if (m && h && h.getLastColumn() > 0) {
        split = h.getRange(1, 1, 1, h.getLastColumn()).getValues()[0].map(x => String(x).trim()).indexOf('master_id') >= 0;
      }
    }
    found[t] = split;
    VZ_LAYOUT.split[t] = split;
    if (split) { VZ_SCHEMA[t] = VZ_LAYOUT.specs[t]; VZ_SCHEMA[cfg.master] = VZ_LAYOUT.specs[cfg.master]; }
    else       { VZ_SCHEMA[t] = VZ_LEGACY_SPECS[t]; delete VZ_SCHEMA[cfg.master]; }
  });
  try {
    const cache = CacheService.getScriptCache();
    if (!cached && !noCache) cache.put(VZ_LAYOUT_CACHE_KEY, JSON.stringify(found), 600);
    // A write never fills the cache (it may run mid-migration) but clears one that disagrees.
    if (noCache) { const c = cache.get(VZ_LAYOUT_CACHE_KEY); if (c && c !== JSON.stringify(found)) cache.remove(VZ_LAYOUT_CACHE_KEY); }
  } catch (e) {}
  return VZ_LAYOUT.split;
}
function vzIsSplit_(ss, table) { return !!(VZ_MASTERS[table] && vzApplyLayout_(ss)[table]); }
// Writes never trust the cached answer: called at the start of every locked write (Code.gs).
function vzLayoutForWrite_(ss) { vzApplyLayout_(ss, true); }
const VZ_LAYOUT_CACHE_KEY = 'vz_layout_split_v1';
function vzLayoutReset_() {
  VZ_LAYOUT.checked = false; VZ_LAYOUT.split = {}; vzMasterCacheReset_();
  try { CacheService.getScriptCache().remove(VZ_LAYOUT_CACHE_KEY); } catch (e) {}
}

// Master rows by id, read once per execution (cleared after a master write).
const VZ_MASTER_CACHE = {};
function vzMasterCacheReset_() { Object.keys(VZ_MASTER_CACHE).forEach(k => delete VZ_MASTER_CACHE[k]); }
function vzMasterMap_(ss, masterTable) {
  if (!VZ_MASTER_CACHE[masterTable]) {
    const map = {};
    const sh = ss.getSheetByName(masterTable);
    if (sh && sh.getLastRow() >= 2) {
      const v = sh.getDataRange().getValues();
      const h = v[0].map(x => String(x).trim());
      v.slice(1).forEach(r => { const o = vzRowObj_(h, r); if (vzKey_(o.id) !== '') map[vzKey_(o.id)] = o; });
    }
    VZ_MASTER_CACHE[masterTable] = map;
  }
  return VZ_MASTER_CACHE[masterTable];
}

// Copies each holding's instrument facts (VZ_MASTERS[table].cols) from its master onto the row,
// in place. The holding's own id / account_id / is_active / created_at are never touched. A
// holding whose master_id matches nothing gets blank facts (and is reported by the callers'
// checks). No-op for other tables and for an unsplit sheet. Returns rows.
function vzHydrate_(ss, table, rows) {
  if (!vzIsSplit_(ss, table)) return rows;
  const cfg = VZ_MASTERS[table], map = vzMasterMap_(ss, cfg.master);
  rows.forEach(r => {
    const m = map[vzKey_(r.master_id)];
    cfg.cols.forEach(c => { r[c] = m ? m[c] : ''; });
  });
  return rows;
}

function vzMaster_(categoryId, nameCol, unique, enums) {
  return {
    notNull: [nameCol, 'subcategory_id'],
    unique:  unique,
    fk:      { subcategory_id: 'subcategories' },
    subcategoryOf: categoryId,
    enums:   enums || {},
  };
}

function vzHolding_(masterTable, enums) {
  return {
    notNull: ['account_id', 'master_id'],
    unique:  [['account_id', 'master_id']],
    fk:      { account_id: 'accounts', master_id: masterTable },
    bool:    ['is_active'],
    enums:   enums || {},
  };
}

function vzAsset_(categoryId, nameCol, keyCols, enums, extraUnique) {
  return {
    notNull: ['account_id', nameCol].concat(categoryId ? ['subcategory_id'] : []),
    unique:  [['account_id'].concat(keyCols)].concat(extraUnique || []),
    fk:      categoryId ? { account_id: 'accounts', subcategory_id: 'subcategories' } : { account_id: 'accounts' },
    subcategoryOf: categoryId,
    bool:    ['is_active'],
    enums:   enums || {},
  };
}

function vzTxn_(fkCol, parent, txnTypes, opts) {
  opts = opts || {};
  return {
    notNull: [fkCol, 'txn_type', 'txn_date'],
    fk:      Object.assign({ [fkCol]: parent }, opts.fk || {}),
    enums:   { txn_type: txnTypes },
    dates:   ['txn_date'],
    nonNegative: ['moved_amount'],   // ₹ of it that only moved between holdings (switch / STP step); blank = none
    unique:  opts.sourceRef ? [['source_ref']] : [],
  };
}

// ── PRIMARY KEY sequence (like SQL AUTO_INCREMENT: a deleted id is never reused) ──
// Call only while holding the script write lock. currentMax = MAX(id) in the sheet now.
function vzNextId_(table, currentMax) {
  const props = PropertiesService.getScriptProperties();
  const key = 'vz_seq_' + table;
  const next = Math.max(Number(props.getProperty(key)) || 0, Number(currentMax) || 0) + 1;
  props.setProperty(key, String(next));
  return next;
}

// A run of ids for a bulk write with ONE property read + ONE write (Script Properties have a
// daily quota, and each call is slow). Call commit() after the rows are written.
function vzIdBlock_(table, currentMax) {
  const props = PropertiesService.getScriptProperties();
  const key = 'vz_seq_' + table;
  let last = Math.max(Number(props.getProperty(key)) || 0, Number(currentMax) || 0);
  return { next() { return ++last; }, commit() { props.setProperty(key, String(last)); } };
}

// A range write (getRange(...).setValues) cannot go past the sheet's grid — appendRow grows it,
// setValues does not. Make sure rows up to `lastRow` exist before writing a block.
function vzEnsureRows_(sh, lastRow) {
  const max = sh.getMaxRows();
  if (lastRow > max) sh.insertRowsAfter(max, lastRow - max);
}

// Raise a table's sequence so ids up to `n` are never handed out again.
function vzBumpSequence_(table, n) {
  const props = PropertiesService.getScriptProperties();
  const key = 'vz_seq_' + table;
  if ((Number(props.getProperty(key)) || 0) < n) props.setProperty(key, String(n));
}

// ── Read context (each table read at most once per execution) ────────────────

function vzCtx_(ss) {
  const cache = {};
  return {
    ss,
    table(name) {
      if (!cache[name]) {
        const sh = ss.getSheetByName(name);
        if (!sh || sh.getLastRow() < 1) { cache[name] = { headers: [], rows: [] }; return cache[name]; }
        const data = sh.getDataRange().getValues();
        const headers = data[0].map(h => String(h).trim());
        const rows = data.slice(1)
          .filter(r => r.some(v => v !== '' && v !== null))
          .map(r => { const o = {}; headers.forEach((h, i) => { o[h] = r[i]; }); return o; });
        cache[name] = { headers, rows };
      }
      return cache[name];
    },
    ids(name) {
      const t = this.table(name);
      if (!t.idSet) t.idSet = new Set(t.rows.map(r => vzKey_(r.id)));
      return t.idSet;
    },
    // UNIQUE index: Map(normalised key → [ids]) per (table, cols) — O(1) lookups, built on first use.
    uidx(name, cols, nullsEqual) {
      const t = this.table(name);
      const k = cols.join('|') + (nullsEqual ? '|=' : '');
      t.uidx = t.uidx || {};
      if (!t.uidx[k]) {
        const m = new Map();
        t.rows.forEach(r => vzIdxPut_(m, vzUKey_(r, cols, nullsEqual), vzKey_(r.id)));
        t.uidx[k] = { m, cols, nullsEqual };
      }
      return t.uidx[k].m;
    },
    add(name, row) {                        // keep the cache true while a batch is written
      const t = this.table(name);
      t.rows.push(row);
      if (t.idSet) t.idSet.add(vzKey_(row.id));
      Object.values(t.uidx || {}).forEach(ix => vzIdxPut_(ix.m, vzUKey_(row, ix.cols, ix.nullsEqual), vzKey_(row.id)));
    },
    replace(name, id, row) {
      const t = this.table(name);
      const i = t.rows.findIndex(r => vzKey_(r.id) === vzKey_(id));
      if (i < 0) return;
      Object.values(t.uidx || {}).forEach(ix => {
        const old = vzUKey_(t.rows[i], ix.cols, ix.nullsEqual);
        if (old !== null && ix.m.has(old)) ix.m.set(old, ix.m.get(old).filter(x => x !== vzKey_(id)));
        vzIdxPut_(ix.m, vzUKey_(row, ix.cols, ix.nullsEqual), vzKey_(row.id));
      });
      if (t.idSet) { t.idSet.delete(vzKey_(id)); t.idSet.add(vzKey_(row.id)); }   // a replacement may carry a new id
      t.rows[i] = row;
    },
  };
}

// 3, 3.0 and "3" compare equal; blanks become ''.
function vzKey_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString();
  const s = String(v).trim();
  const n = Number(s);
  return s !== '' && isFinite(n) ? String(n) : s;
}

function vzBlank_(v) { return v === null || v === undefined || String(v).trim() === ''; }

// Normalised UNIQUE key for a row (null when a column is blank and blanks don't collide).
function vzUKey_(row, cols, nullsEqual) {
  if (!nullsEqual && cols.some(c => vzBlank_(row[c]))) return null;
  return cols.map(c => vzKey_(row[c]).toLowerCase()).join('|');
}

function vzIdxPut_(m, key, id) {
  if (key === null) return;
  if (!m.has(key)) m.set(key, []);
  m.get(key).push(id);
}

function vzIsDate_(v) {
  if (v instanceof Date) return !isNaN(v.getTime());
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(v.trim()) && !isNaN(new Date(v.trim()).getTime());
}

// headers + value array → { header: value }
function vzRowObj_(headers, arr) {
  const o = {};
  headers.forEach((h, i) => { o[h] = arr[i]; });
  return o;
}

// Before writing: turn 'yyyy-mm-dd' strings in the table's date columns into real Date
// cells (midnight in the sheet's timezone), so stored dates never depend on Sheets
// guessing at a string. rows = arrays aligned to headers. Returns new arrays.
function vzCoerceDates_(table, headers, rows, tz) {
  const idx = ((VZ_SCHEMA[table] || {}).dates || []).map(c => headers.indexOf(c)).filter(i => i >= 0);
  if (!idx.length) return rows;
  return rows.map(r => {
    const out = r.slice();
    idx.forEach(i => {
      const v = out[i];
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) out[i] = Utilities.parseDate(v.trim(), tz, 'yyyy-MM-dd');
    });
    return out;
  });
}

// ── Row validation ───────────────────────────────────────────────────────────

// Every constraint violation for `row` in `table`. selfId = the row's own id when it is an
// existing row (excluded from the UNIQUE scan), null for a new row.
function vzValidateRow_(ctx, table, row, selfId) {
  const spec = VZ_SCHEMA[table];
  if (!spec) return ['writes are not allowed to "' + table + '" (not a VaultZero table)'];
  const errs = [];
  const val = c => row[c];

  (spec.notNull || []).forEach(c => { if (vzBlank_(val(c))) errs.push(c + ' is required'); });

  Object.keys(spec.enums || {}).forEach(c => {
    if (!vzBlank_(val(c)) && spec.enums[c].indexOf(String(val(c))) < 0) {
      errs.push(c + ' = "' + val(c) + '" — must be one of ' + spec.enums[c].join(' / '));
    }
  });
  (spec.bool || []).forEach(c => {
    const v = val(c);
    if (!vzBlank_(v) && v !== true && v !== false && ['TRUE', 'FALSE'].indexOf(String(v).toUpperCase()) < 0) {
      errs.push(c + ' = "' + v + '" — must be TRUE or FALSE');
    }
  });
  Object.keys(spec.patterns || {}).forEach(c => {
    if (!vzBlank_(val(c)) && !(typeof val(c) === 'string' && new RegExp(spec.patterns[c]).test(val(c)))) {
      errs.push(c + ' = "' + val(c) + '" — must match ' + spec.patterns[c] + ' (stored as text)');
    }
  });
  (spec.dates || []).forEach(c => {
    if (!vzBlank_(val(c)) && !vzIsDate_(val(c))) errs.push(c + ' = "' + val(c) + '" — must be a real date (yyyy-mm-dd)');
  });
  (spec.nonNegative || []).forEach(c => {
    if (!vzBlank_(val(c)) && !(isFinite(Number(val(c))) && Number(val(c)) >= 0)) errs.push(c + ' = "' + val(c) + '" — must be a number ≥ 0 (or blank)');
  });

  Object.keys(spec.fk || {}).forEach(c => {
    if (!vzBlank_(val(c)) && !ctx.ids(spec.fk[c]).has(vzKey_(val(c)))) {
      errs.push(c + ' = ' + vzKey_(val(c)) + ' — no such row in ' + spec.fk[c]);
    }
  });
  Object.keys(spec.poly || {}).forEach(c => {
    const p = spec.poly[c];
    const parent = p.map[String(val(p.by))];
    if (parent && !vzBlank_(val(c)) && !ctx.ids(parent).has(vzKey_(val(c)))) {
      errs.push(c + ' = ' + vzKey_(val(c)) + ' — no such row in ' + parent);
    }
  });
  if (spec.subcategoryOf && !vzBlank_(val('subcategory_id'))) {
    const sub = ctx.table('subcategories').rows.find(s => vzKey_(s.id) === vzKey_(val('subcategory_id')));
    if (sub && vzKey_(sub.category_id) !== String(spec.subcategoryOf)) {
      errs.push('subcategory_id = ' + vzKey_(val('subcategory_id')) + ' belongs to category ' + vzKey_(sub.category_id) +
                ', not ' + spec.subcategoryOf);
    }
  }
  if (spec.hiddenRef && !vzBlank_(val('ref'))) {
    const kind = String(val('kind')), ref = String(val('ref'));
    if (kind === 'category'    && !ctx.ids('categories').has(vzKey_(ref)))    errs.push('ref = ' + ref + ' — no such category');
    if (kind === 'subcategory' && !ctx.ids('subcategories').has(vzKey_(ref))) errs.push('ref = ' + ref + ' — no such subcategory');
    if (kind === 'asset') {
      const parts = ref.split('|');
      if (!VZ_SCHEMA[parts[0]] || vzMasterOf_(parts[0]) || !ctx.ids(parts[0]).has(vzKey_(parts[1]))) errs.push('ref = ' + ref + ' — no such asset');
    }
  }

  (spec.unique || []).forEach(u => {
    const cols = Array.isArray(u) ? u : u.cols;
    const nullsEqual = !Array.isArray(u) && u.nullsEqual;
    const key = vzUKey_(row, cols, nullsEqual);
    if (key === null) return;                                         // NULL never collides
    const clash = (ctx.uidx(table, cols, nullsEqual).get(key) || []).find(id => id !== vzKey_(selfId));
    if (clash !== undefined) errs.push('UNIQUE (' + cols.join(', ') + ') = (' + cols.map(c => vzKey_(val(c))).join(', ') +
                                       ') already used by id ' + clash);
  });

  return errs;
}

function vzAssertRow_(ctx, table, row, selfId) {
  const errs = vzValidateRow_(ctx, table, row, selfId);
  if (errs.length) throw new Error('Constraint violation in ' + table + ': ' + errs.join('; '));
}

// ── Delete rules ─────────────────────────────────────────────────────────────

// Children that point at (table, id). RESTRICT unless every referencing row is a
// hidden_items preference — those are returned so the caller can CASCADE them.
function vzDeleteCheck_(ctx, table, id) {
  const key = vzKey_(id);
  const blockers = [];
  Object.keys(VZ_SCHEMA).forEach(child => {
    const spec = VZ_SCHEMA[child];
    Object.keys(spec.fk || {}).forEach(c => {
      if (spec.fk[c] !== table) return;
      const n = ctx.table(child).rows.filter(r => vzKey_(r[c]) === key).length;
      if (n) blockers.push(n + ' row(s) in ' + child + '.' + c);
    });
    Object.keys(spec.poly || {}).forEach(c => {
      const p = spec.poly[c];
      Object.keys(p.map).forEach(tag => {
        if (p.map[tag] !== table) return;
        const n = ctx.table(child).rows.filter(r => String(r[p.by]) === tag && vzKey_(r[c]) === key).length;
        if (n) blockers.push(n + ' row(s) in ' + child + '.' + c);
      });
    });
  });
  if (table === 'subcategories') {                     // subcategoryOf is a soft FK
    Object.keys(VZ_SCHEMA).forEach(t => {
      if (!VZ_SCHEMA[t].subcategoryOf) return;
      const n = ctx.table(t).rows.filter(r => vzKey_(r.subcategory_id) === key).length;
      if (n) blockers.push(n + ' row(s) in ' + t + '.subcategory_id');
    });
  }
  const cascade = ctx.table('hidden_items').rows.filter(r =>
    (table === 'categories'    && r.kind === 'category'    && vzKey_(r.ref) === key) ||
    (table === 'subcategories' && r.kind === 'subcategory' && vzKey_(r.ref) === key) ||
    (r.kind === 'asset' && String(r.ref).split('|')[0] === table && vzKey_(String(r.ref).split('|')[1]) === key) ||
    (table === 'accounts' && vzKey_(r.account_id) === key));
  return { blockers: [...new Set(blockers)], cascadeHiddenIds: cascade.map(r => r.id) };
}

// ── Whole-database audit ─────────────────────────────────────────────────────

function checkConstraints() {
  const report = vzCheckAll_(getSpreadsheet());
  const lines = ['VaultZero constraint check — ' + (report.violations.length ? report.violations.length + ' violation(s)' : 'clean ✓'), ''];
  report.violations.forEach(v => lines.push('  • ' + v));
  if (report.missingTables.length) lines.push('', 'Missing tables: ' + report.missingTables.join(', '));
  Logger.log(lines.join('\n'));
  try { SpreadsheetApp.getUi().alert(lines.slice(0, 40).join('\n')); } catch (e) { /* editor: log only */ }
  return report;
}

function vzCheckAll_(ss) {
  const ctx = vzCtx_(ss);
  const violations = [];
  const missingTables = [];
  Object.keys(VZ_SCHEMA).forEach(t => {
    if (!ss.getSheetByName(t)) { missingTables.push(t); return; }
    const tab = ctx.table(t);
    if (tab.headers.indexOf('id') < 0) { violations.push(t + ': no id column'); return; }
    const seen = {};
    tab.rows.forEach(r => {
      const id = vzKey_(r.id);
      if (id === '')                    violations.push(t + ': row with NULL id');
      else if (!isFinite(Number(id)))   violations.push(t + ' id ' + id + ': id must be numeric');
      else if (seen[id])                violations.push(t + ' id ' + id + ': duplicate PRIMARY KEY');
      seen[id] = true;
      vzValidateRow_(ctx, t, r, r.id).forEach(e => violations.push(t + ' id ' + id + ': ' + e));
    });
  });
  return { violations, missingTables };
}
