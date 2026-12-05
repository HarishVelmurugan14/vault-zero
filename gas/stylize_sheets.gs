/**
 * VaultZero — COSMETIC layout for the backend spreadsheet. Formatting only: it never reads or
 * writes a cell value, so your data is untouched. Safe to re-run.
 *
 *   Run:  organizeTabs()          (stylizeSheets() does the same — kept for old notes)
 *   Undo: resetVaultZeroStyles()  (colours, banding, header shading; shows every tab again)
 *
 * organizeTabs() puts the tabs in this order, one colour per group:
 *   1. Setup        buckets, categories, subcategories, accounts, manual_prices, *_master   grey
 *   2. Each asset type: its list, then its transactions, in the category colour
 *   3. Anything it doesn't know                                                     grey, visible
 *   4. App data     snapshots, benchmarks, notes, feed, roles, hidden items        rose, HIDDEN
 *   5. StockIQ      SCREENER_* and _GF_SCRATCH (separate app)                      slate, HIDDEN
 * Hidden tabs keep working (the app and StockIQ read them as before); right-click the tab bar →
 * "Show sheet" brings one back. StockIQ tabs only get a tab colour and are hidden — their cells
 * and formatting are never touched.
 *
 * Rows the app adds later get the same look when they are written (vzStyleNewRows_, called by
 * appendRow / upsertBySourceRef in Code.gs).
 */

// Light, subtle shades per group:  tab (soft) · header (light) · band (very light)
var VZ_STYLE = {
  setup:      { tab: '#B0B7C3', header: '#E8EAED', band: '#F5F6F8' }, // buckets/categories/accounts/manual prices/masters
  eqmf:       { tab: '#8FB0DD', header: '#DCE8F6', band: '#F2F7FC' }, // Indian EQ MF
  debt:       { tab: '#8FCBA1', header: '#DEEFE3', band: '#F3FAF5' }, // Debt & Hybrid
  stocks:     { tab: '#80C6D2', header: '#D8EDF1', band: '#F1FAFB' }, // Indian Equity Stocks
  usibkr:     { tab: '#A28FDA', header: '#E4DCF4', band: '#F6F3FC' }, // US Equity (IBKR) + wires/repat/income
  metals:     { tab: '#DCBD79', header: '#F5ECD9', band: '#FCF8EE' }, // Precious Metals
  crypto:     { tab: '#E3AD7F', header: '#F7E6D8', band: '#FDF6EF' }, // Cryptocurrency
  realestate: { tab: '#C7AD8F', header: '#EDE5DB', band: '#FAF6F0' }, // Real Estate
  cash:       { tab: '#98C3A8', header: '#E5EEE8', band: '#F5F9F6' }, // EPF / Bank
  other:      { tab: '#B0B7C3', header: '#E8EAED', band: '#F5F6F8' }, // a tab organizeTabs() doesn't know
  appdata:    { tab: '#D7A1B5', header: '#F3E1E8', band: '#FBF4F7' }, // written by the app itself
  stockiq:    { tab: '#4B5563', header: null,      band: null      }, // separate StockIQ app: tab colour only
};

// Tab order inside each group. Tabs not listed but matched by vzGroupFor_ follow their group's list.
var VZ_TAB_ORDER = {
  setup:      ['buckets', 'categories', 'subcategories', 'accounts', 'manual_prices'],
  eqmf:       ['equity_funds', 'equity_transactions'],
  debt:       ['debt_hybrid_funds', 'debt_hybrid_transactions'],
  stocks:     ['indian_equity_stocks_assets', 'indian_equity_stocks_transactions'],
  usibkr:     ['us_equity_assets', 'us_equity_transactions', 'us_wires', 'us_repatriations', 'us_income'],
  metals:     ['precious_metal_etf_assets', 'precious_metal_etf_transactions',
               'precious_metal_physical_assets', 'precious_metal_physical_transactions'],
  crypto:     ['crypto_assets', 'crypto_transactions'],
  realestate: ['real_estate_assets', 'real_estate_transactions'],
  cash:       ['epf_assets', 'epf_transactions', 'bank_assets'],
  other:      [],
  appdata:    ['snapshots', 'snapshot_lines', 'benchmark_prices', 'manager_notes', 'pattern_history',
               'asset_roles', 'hidden_items'],
  stockiq:    [],
};
var VZ_GROUP_ORDER = ['setup', 'eqmf', 'debt', 'stocks', 'usibkr', 'metals', 'crypto', 'realestate', 'cash',
                      'other', 'appdata', 'stockiq'];
var VZ_HIDDEN_GROUPS = { appdata: true, stockiq: true };

function vzGroupFor_(name) {
  var n = String(name).trim().toLowerCase();
  for (var g in VZ_TAB_ORDER) if (VZ_TAB_ORDER[g].indexOf(n) >= 0) return g;
  if (n.indexOf('screener') === 0 || n.charAt(0) === '_') return 'stockiq';   // SCREENER_*, _GF_SCRATCH
  if (/_master$/.test(n))                          return 'setup';      // instrument lists
  if (n.indexOf('equity_') === 0)                  return 'eqmf';
  if (n.indexOf('debt_hybrid') === 0)              return 'debt';
  if (n.indexOf('indian_equity_stocks') === 0)     return 'stocks';
  if (n.indexOf('us_') === 0)                      return 'usibkr';
  if (n.indexOf('precious_metal') === 0)           return 'metals';
  if (n.indexOf('crypto') === 0)                   return 'crypto';
  if (n.indexOf('real_estate') === 0)              return 'realestate';
  if (n.indexOf('epf_') === 0 || n.indexOf('bank_') === 0) return 'cash';
  return 'other';
}

function vzStyleSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet() || getSpreadsheet();
}
function vzStyleToast_(ss, msg) {
  try { ss.toast(msg, 'VaultZero', 6); } catch (e) {}
  Logger.log(msg);
}

// The VaultZero look for one tab: frozen shaded header, banding on the data rows, clipped
// middle-aligned cells, even row heights, yyyy-mm-dd on its date columns.
function vzStyleTab_(sh, style) {
  var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
  if (lastCol < 1 || lastRow < 1) return;

  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, lastCol)
    .setBackground(style.header).setFontWeight('bold').setFontColor('#1f2937').setVerticalAlignment('middle')
    .setBorder(null, null, true, null, null, null, '#c3c8ce', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);

  sh.getBandings().forEach(function (b) { b.remove(); });
  if (lastRow >= 2) {
    sh.getRange(2, 1, lastRow - 1, lastCol)
      .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false)
      .setFirstRowColor('#ffffff').setSecondRowColor(style.band);
  }
  sh.getRange(1, 1, lastRow, lastCol)
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP).setVerticalAlignment('middle');
  sh.setRowHeightsForced(1, 1, 30);
  if (lastRow >= 2) {
    sh.setRowHeightsForced(2, lastRow - 1, 25);
    vzStyleDates_(sh, 2, lastRow - 1, lastCol);
  }
}

// Date columns (the schema's `dates` list) shown as yyyy-mm-dd — display only, values unchanged.
function vzStyleDates_(sh, first, n, lastCol) {
  var spec = (typeof VZ_SCHEMA !== 'undefined' && VZ_SCHEMA[sh.getName()]) || {};
  if (!spec.dates || !spec.dates.length) return;
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  spec.dates.forEach(function (c) {
    var i = headers.indexOf(c);
    if (i >= 0) sh.getRange(first, i + 1, n, 1).setNumberFormat('yyyy-mm-dd');
  });
}

function organizeTabs() {
  var ss = vzStyleSpreadsheet_();
  var sheets = ss.getSheets();
  var groups = {};
  VZ_GROUP_ORDER.forEach(function (g) { groups[g] = []; });
  sheets.forEach(function (sh) { groups[vzGroupFor_(sh.getName())].push(sh); });

  // Order: each group in VZ_GROUP_ORDER; inside it, listed tabs first (in list order), then the rest A→Z.
  var ordered = [];
  VZ_GROUP_ORDER.forEach(function (g) {
    var list = VZ_TAB_ORDER[g];
    groups[g].sort(function (a, b) {
      var ia = list.indexOf(a.getName().trim().toLowerCase()), ib = list.indexOf(b.getName().trim().toLowerCase());
      if (ia < 0) ia = 1e6; if (ib < 0) ib = 1e6;
      return ia !== ib ? ia - ib : a.getName().localeCompare(b.getName());
    });
    groups[g].forEach(function (sh) { ordered.push({ sh: sh, g: g }); });
  });

  // Show every tab first (a tab can't be moved while it is hidden in some clients), then move.
  ordered.forEach(function (o) { if (o.sh.isSheetHidden()) o.sh.showSheet(); });
  ordered.forEach(function (o, i) { ss.setActiveSheet(o.sh); ss.moveActiveSheet(i + 1); });

  var styled = 0, hidden = 0;
  ordered.forEach(function (o) {
    var style = VZ_STYLE[o.g];
    o.sh.setTabColor(style.tab);
    if (style.header) { vzStyleTab_(o.sh, style); styled++; }
  });

  // Hide app data + StockIQ, leaving the first Setup tab active (a hidden tab can't stay active).
  var first = ordered.filter(function (o) { return !VZ_HIDDEN_GROUPS[o.g]; })[0];
  if (first) ss.setActiveSheet(first.sh);
  ordered.forEach(function (o) {
    if (VZ_HIDDEN_GROUPS[o.g] && first) { o.sh.hideSheet(); hidden++; }
  });

  vzStyleToast_(ss, ordered.length + ' tabs ordered, ' + styled + ' styled, ' + hidden + ' hidden — formatting only, no data touched.');
}

// Old name, same job.
function stylizeSheets() { organizeTabs(); }

// Called right after rows are written (Code.gs appendRow / upsertBySourceRef): gives rows
// first..first+n-1 the look organizeTabs() gave the rows above. Cosmetic only — any failure is
// swallowed so it can never fail a save.
function vzStyleNewRows_(sh, first, n) {
  try {
    if (!sh || n < 1 || first < 2) return;
    var group = vzGroupFor_(sh.getName());
    if (group === 'stockiq') return;
    var lastCol = sh.getLastColumn(), last = first + n - 1;
    sh.getRange(first, 1, n, lastCol)
      .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP).setVerticalAlignment('middle');
    sh.setRowHeightsForced(first, n, 25);
    vzStyleDates_(sh, first, n, lastCol);
    // Grow the tab's banding over the new rows (a band range never grows by itself); a tab that
    // had only its header when organizeTabs() ran gets its group's banding now.
    var bands = sh.getBandings();
    if (bands.length) {
      var r = bands[0].getRange();
      if (r.getLastRow() < last || r.getLastColumn() < lastCol) {
        bands[0].setRange(sh.getRange(2, 1, Math.max(last, r.getLastRow()) - 1, Math.max(lastCol, r.getLastColumn())));
      }
    } else if (VZ_STYLE[group] && VZ_STYLE[group].band && sh.getFrozenRows() === 1) {
      sh.getRange(2, 1, last - 1, lastCol)
        .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false)
        .setFirstRowColor('#ffffff').setSecondRowColor(VZ_STYLE[group].band);
    }
  } catch (e) {
    Logger.log('vzStyleNewRows_ (' + (sh && sh.getName()) + '): ' + e.message);
  }
}

// Revert everything organizeTabs() — and the older stylizeSheets(), which also styled the StockIQ
// tabs — applied (tab colours, banding, header shading) and show every tab again. Tab order is
// left as it is.
function resetVaultZeroStyles() {
  var ss = vzStyleSpreadsheet_();
  ss.getSheets().forEach(function (sh) {
    if (sh.isSheetHidden()) sh.showSheet();
    sh.setTabColor(null);
    sh.getBandings().forEach(function (b) { b.remove(); });
    sh.setFrozenRows(0);
    var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
    if (lastCol >= 1 && lastRow >= 1) {
      var header = sh.getRange(1, 1, 1, lastCol);
      header.setBackground(null).setFontWeight('normal').setFontColor(null);
      header.setBorder(false, false, false, false, false, false);
      sh.getRange(1, 1, lastRow, lastCol)
        .setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW)
        .setVerticalAlignment('bottom');
      sh.setRowHeights(1, lastRow, 21);   // Sheets default height
    }
  });
  vzStyleToast_(ss, 'VaultZero styles removed; every tab shown.');
}
