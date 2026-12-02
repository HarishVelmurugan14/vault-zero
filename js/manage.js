// VaultZero — Manage (visibility show/hide)

let _manageData = null;

async function renderManage() {
  const header    = document.getElementById('manage-header');
  const container = document.getElementById('manage-content');
  if (!container) return;

  if (header) {
    header.innerHTML = '';
    const h2 = document.createElement('h2');
    h2.textContent = 'Manage Visibility';
    const btn = document.createElement('button');
    btn.className = 'btn-outline btn-sm';
    btn.textContent = '↻ Refresh';
    btn.addEventListener('click', () => { _manageData = null; HIDDEN._loaded = false; ROLES._loaded = false; renderManage(); });
    header.appendChild(h2);
    header.appendChild(btn);
  }

  container.innerHTML = '<div class="insights-loading"><div class="spinner"></div><p>Loading items…</p></div>';
  const setMsg = m => { const p = container.querySelector('.insights-loading p'); if (p) p.textContent = m; };
  try {
    console.time('[manage] load');
    setMsg('Loading accounts…');
    await ACCOUNTS.load();
    await HIDDEN.load();
    await ROLES.load();
    if (!_manageData) {
      setMsg('Fetching holdings…');
      _manageData = await fetchManageData();
    }
    buildManageTree(container, _manageData);
    console.timeEnd('[manage] load');
  } catch (err) {
    console.timeEnd('[manage] load');
    container.innerHTML = `<div class="insights-empty">Failed to load: ${err.message}</div>`;
  }
}

// Asset tables backing a category (precious metals spans two)
function manageCategoryTables(cat) {
  if (cat.stream === 'precious_metals') return ['precious_metal_etf_assets', 'precious_metal_physical_assets'];
  const s = STREAMS[cat.stream];
  return s && s.assetTable ? [s.assetTable] : [];
}

async function fetchManageData() {
  const tables = [...new Set(CATEGORIES.flatMap(manageCategoryTables))];
  const res = {};

  // Reuse asset rows already fetched by Insights (its background warm-up). Manage
  // only needs id/name/subcategory_id/account_id per asset — the same rows Insights
  // holds — so this avoids a duplicate round-trip that would queue behind the
  // warm-up's heavy transaction pulls (Apps Script serialises per-user requests).
  if (typeof _insightsCache !== 'undefined' && Array.isArray(_insightsCache)) {
    _insightsCache.forEach(e => {
      if (e && e.stream && e.stream.assetTable && Array.isArray(e.assets)) {
        res[e.stream.assetTable] = { rows: e.assets };
      }
    });
  }

  const need = [...tables.filter(t => !res[t]), 'subcategories'];
  try {
    Object.assign(res, await API.batchGet(need));
  } catch (_) {
    const results = await Promise.allSettled(need.map(async s => [s, await API.get(s, { limit: 1000 })]));
    results.forEach(r => { if (r.status === 'fulfilled') res[r.value[0]] = r.value[1]; });
  }
  return {
    res,
    subcats: res['subcategories']?.rows || [],
  };
}

function buildManageTree(container, data) {
  const { res, subcats } = data;
  container.innerHTML = '';

  const hint = document.createElement('p');
  hint.className = 'goal-manage-hint';
  hint.textContent = ACCOUNTS.isAll()
    ? 'Viewing All Accounts — toggles hide items globally (every account). Hidden items are excluded from Log, History, Holdings, Insights and every total.'
    : `Viewing "${ACCOUNTS.currentName()}" — toggles hide items only for this account. Hidden items are excluded from its Log, History, Holdings, Insights and totals.`;
  container.appendChild(hint);

  CATEGORIES.forEach(cat => {
    const box = document.createElement('div');
    box.className = 'manage-cat';

    box.appendChild(makeManageRow(cat.name, 'cat', HIDDEN.isCat(cat.id),
      async () => { await toggleHidden('category', cat.id, cat.name, !HIDDEN.isCat(cat.id)); buildManageTree(container, data); }));

    const tables  = manageCategoryTables(cat);
    const assets  = tables.flatMap(t => (res[t]?.rows || []).map(a => ({ ...a, _table: t })))
      .filter(a => ACCOUNTS.matches(a.account_id));
    const catSubs = subcats.filter(s => String(s.category_id) === String(cat.id));
    const subIds  = new Set(catSubs.map(s => String(s.id)));

    catSubs.forEach(sub => {
      box.appendChild(makeManageRow(sub.name, 'sub', HIDDEN.isSub(sub.id),
        async () => { await toggleHidden('subcategory', sub.id, sub.name, !HIDDEN.isSub(sub.id)); buildManageTree(container, data); }));
      assets.filter(a => String(a.subcategory_id) === String(sub.id))
        .forEach(a => appendAssetRow(box, cat, a, () => buildManageTree(container, data)));
    });

    // Assets with no (or an unlisted) subcategory — directly under the category
    assets.filter(a => !a.subcategory_id || !subIds.has(String(a.subcategory_id)))
      .forEach(a => appendAssetRow(box, cat, a, () => buildManageTree(container, data)));

    container.appendChild(box);
  });
}

function appendAssetRow(box, cat, a, redraw) {
  let streamKey = cat.stream;
  if (cat.stream === 'precious_metals') streamKey = a._table.includes('physical') ? 'precious_metals_physical' : 'precious_metals_digital';
  const stream  = STREAMS[streamKey];
  const nameCol = stream?.assetNameCol || 'name';
  const name    = a[nameCol] || a.name || a.fund_name || a.company_name || a.account_name || ('#' + a.id);
  const key     = HIDDEN.assetKey(a._table, a.id);

  const row = makeManageRow(name, 'asset', HIDDEN.isAsset(a._table, a.id),
    async () => { await toggleHidden('asset', key, name, !HIDDEN.isAsset(a._table, a.id)); redraw(); });
  const choices = ROLES.CHOICES[a._table];
  if (choices) {
    const actions = row.querySelector('.manage-actions');
    if (a._table !== 'real_estate_assets') actions.prepend(makeEarmarkInput(a._table, a.id, name));
    actions.prepend(makeRolePicker(a._table, a.id, name, choices));
  }
  box.appendChild(row);
}

// ₹ of a bank account / debt fund set aside for a goal: kept out of the bands; the rest keeps its role.
function makeEarmarkInput(table, id, name) {
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.min = '0';
  inp.step = '1';
  inp.inputMode = 'numeric';
  inp.className = 'manage-earmark';
  inp.placeholder = '₹ earmarked';
  inp.title = 'Part of this set aside for a goal (₹) — left out of the allocation bands';
  inp.setAttribute('aria-label', `₹ of ${name} earmarked for a goal`);
  const v = ROLES.earmarked(table, id);
  if (v) inp.value = v;
  inp.addEventListener('change', async () => {
    const amt = parseFloat(inp.value) || 0;
    if (amt < 0) { showToast('Enter an amount of 0 or more', 'error'); return; }
    inp.disabled = true;
    try {
      await ROLES.set(table, id, ROLES.get(table, id), amt);
      showToast(amt ? `₹${Math.round(amt).toLocaleString('en-IN')} earmarked` : 'Nothing earmarked');
    } catch (e) {
      inp.value = ROLES.earmarked(table, id) || '';
      showToast('Failed: ' + e.message + (/asset_roles|earmarked/.test(e.message) ? ' — run ensureAssetRolesSheet() in Apps Script' : ''), 'error');
    } finally {
      inp.disabled = false;
    }
  });
  return inp;
}

// Its role in the allocation bands (Insights → Allocation): bank accounts, debt funds, land.
function makeRolePicker(table, id, name, choices) {
  const sel = document.createElement('select');
  sel.className = 'manage-role';
  sel.setAttribute('aria-label', `Allocation role of ${name}`);
  sel.innerHTML = choices.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.value = ROLES.get(table, id);
  sel.addEventListener('change', async () => {
    const prev = ROLES.get(table, id);
    sel.disabled = true;
    try {
      await ROLES.set(table, id, sel.value);
      showToast('Role saved');
    } catch (e) {
      sel.value = prev;
      showToast('Failed: ' + e.message + (/asset_roles/.test(e.message) ? ' — run ensureAssetRolesSheet() in Apps Script' : ''), 'error');
    } finally {
      sel.disabled = false;
    }
  });
  return sel;
}

function makeManageRow(label, level, hidden, onToggle, onDelete) {
  const row = document.createElement('div');
  row.className = `manage-row manage-${level}` + (hidden ? ' manage-hidden' : '');
  const name = document.createElement('span');
  name.className = 'manage-label';
  name.textContent = label;
  row.appendChild(name);

  const actions = document.createElement('div');
  actions.className = 'manage-actions';
  if (onDelete) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'manage-delete';
    del.textContent = '🗑 Delete';
    del.addEventListener('click', () => onDelete());
    actions.appendChild(del);
  }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'manage-toggle' + (hidden ? ' is-hidden' : '');
  btn.textContent = hidden ? '🙈 Hidden' : '👁 Shown';
  btn.addEventListener('click', () => onToggle());
  actions.appendChild(btn);

  row.appendChild(actions);
  return row;
}

async function toggleHidden(kind, ref, name, hide) {
  try {
    if (hide) await HIDDEN.hide(kind, ref, name);
    else      await HIDDEN.unhide(kind, ref);
    CACHE._store = {};   // asset dropdowns re-fetch
    showToast(hide ? 'Hidden everywhere' : 'Shown again');
  } catch (e) {
    showToast('Failed: ' + e.message, 'error');
  }
}
