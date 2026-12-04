// Token Radar's dashboard: it reads window.TOKEN_RADAR (written beside
// dashboard/ by main.ts) and renders the board, the filters, one protocol's
// detail view and the live comparables. No network: every byte it shows
// is in data.js, and the page works from a file on disk.
//
// Deep links the screenshots use: #<slug> opens a protocol's detail,
// ?cat=<category> presets the category filter, ?q=<text> presets search.

(function () {
  'use strict';
  var DATA = window.TOKEN_RADAR;
  if (!DATA || !Array.isArray(DATA.rows)) {
    document.getElementById('meta').textContent = 'data.js did not load: run main.ts first.';
    return;
  }

  var rows = DATA.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  // ------------------------------------------------------------- formatting
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function moneyFull(n) {
    return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    var s = (n > 0 ? '+' : '') + n.toFixed(1) + '%';
    return s;
  }
  function pctClass(n) {
    if (n === null || n === undefined) return 'flat';
    return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 30) return days + 'd';
    if (days < 365) return Math.round(days / 30) + 'mo';
    return (days / 365).toFixed(1) + 'y';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ------------------------------------------------------------------- meta
  var top = rows[0];
  document.getElementById('meta').innerHTML =
    '<span>Snapshot <b>' + esc(DATA.as_of) + '</b></span>' +
    '<span><b>' + rows.length + '</b> protocols ranked</span>' +
    '<span>Floor <b>' + money(DATA.floor_usd) + '</b></span>' +
    '<span>Top implied value <b>' + money(top.implied_value_usd) + '</b></span>';
  document.getElementById('asOf').textContent = DATA.as_of;

  document.getElementById('model').innerHTML =
    '<h2>How the value is computed</h2>' +
    '<div class="formula">implied = TVL × ' + DATA.multiple.toFixed(4) +
    ' × 0.50\n        × growth × patience</div>' +
    '<p>The multiple is the <b>median market-cap / TVL</b> of the <b>' + DATA.multiple_n +
    '</b> token-bearing protocols in this snapshot at or above the $50M floor — read from the data, not typed in.</p>' +
    '<p>The <b>0.50 haircut</b> is the stated price of a token that does not exist yet: no market, no liquidity, no guaranteed launch.</p>' +
    '<p>Growth: the 7-day TVL change, clamped to −30%…+60% and halved. Patience: up to +15% for three years running with no token.</p>';

  // --------------------------------------------------------------- controls
  var catSel = document.getElementById('cat');
  var chainSel = document.getElementById('chain');
  var scopeSel = document.getElementById('scope');
  var tokenSel = document.getElementById('token');
  var qInput = document.getElementById('q');

  var cats = {};
  var chains = {};
  rows.forEach(function (r) {
    if (r.category) cats[r.category] = true;
    r.chains.forEach(function (c) { chains[c] = true; });
  });
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c; catSel.appendChild(o);
  });
  Object.keys(chains).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c; chainSel.appendChild(o);
  });

  // Presets from the URL, so a filtered view is a link, not a click.
  var params = new URLSearchParams(window.location.search);
  if (params.get('cat')) catSel.value = params.get('cat');
  if (params.get('chain')) chainSel.value = params.get('chain');
  if (params.get('scope')) scopeSel.value = params.get('scope');
  if (params.get('q')) qInput.value = params.get('q');
  if (params.get('token') === 'live') tokenSel.value = 'live';

  // ------------------------------------------------------------------ sort
  var sortKey = 'rank';
  var sortDir = 1;
  var comparators = {
    rank: function (a, b) { return a.rank - b.rank; },
    name: function (a, b) { return a.name.localeCompare(b.name); },
    category: function (a, b) { return (a.category || '').localeCompare(b.category || ''); },
    chains: function (a, b) { return (a.chains[0] || '').localeCompare(b.chains[0] || ''); },
    tvl_usd: function (a, b) { return a.tvl_usd - b.tvl_usd; },
    change_7d: function (a, b) { return (a.change_7d || 0) - (b.change_7d || 0); },
    age_days: function (a, b) { return (a.age_days || 0) - (b.age_days || 0); },
    implied_value_usd: function (a, b) { return a.implied_value_usd - b.implied_value_usd; },
  };

  function visibleRows() {
    var q = qInput.value.trim().toLowerCase();
    var cat = catSel.value;
    var chain = chainSel.value;
    var scope = scopeSel.value;
    var out = rows.filter(function (r) {
      if (cat && r.category !== cat) return false;
      if (chain && r.chains.indexOf(chain) === -1) return false;
      if (scope && r.scope !== scope) return false;
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      return true;
    });
    var cmp = comparators[sortKey] || comparators.rank;
    out.sort(function (a, b) { return cmp(a, b) * sortDir; });
    return out;
  }

  function scopeChip(r) {
    if (r.scope === 'watchlist') return ' <span class="chip watch">watchlist</span>';
    if (r.scope === 'versioned-tail') return ' <span class="chip tail">versioned tail</span>';
    return '';
  }

  var tbody = document.getElementById('rows');
  var countEl = document.getElementById('count');
  var boardFoot = document.getElementById('boardFoot');
  var selectedSlug = null;

  function render() {
    var list = visibleRows();
    var html = list.map(function (r) {
      var cls = r.slug === selectedSlug ? ' class="selected"' : '';
      return '<tr data-slug="' + esc(r.slug) + '"' + cls + '>' +
        '<td class="rank' + (r.rank <= 3 ? ' top3' : '') + '">' + r.rank + '</td>' +
        '<td class="name">' + esc(r.name) + '<span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + scopeChip(r) + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '</tr>';
    }).join('');
    tbody.innerHTML = html || '<tr><td colspan="8" class="detail-empty">Nothing matches these filters.</td></tr>';
    countEl.innerHTML = 'Showing <b>' + list.length + '</b> of <b>' + rows.length + '</b>';
    boardFoot.textContent = 'Rank is the model\u2019s claim, not the table\u2019s order: click a column to re-sort. Click a row to open its farm plan.';
    document.querySelectorAll('#board thead th').forEach(function (th) {
      var k = th.getAttribute('data-sort');
      th.classList.toggle('sorted', k === sortKey);
      th.setAttribute('aria-sort', k === sortKey ? (sortDir === 1 ? 'ascending' : 'descending') : 'none');
    });
    document.getElementById('live').hidden = tokenSel.value !== 'live';
  }

  document.querySelectorAll('#board thead th').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-sort');
      if (k === sortKey) sortDir = -sortDir;
      else { sortKey = k; sortDir = k === 'rank' || k === 'name' || k === 'category' || k === 'chains' ? 1 : -1; }
      render();
    });
  });
  [qInput, catSel, chainSel, scopeSel, tokenSel].forEach(function (el) {
    el.addEventListener('input', render);
    el.addEventListener('change', render);
  });
  tbody.addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'), true);
  });

  // ----------------------------------------------------------------- detail
  var detailEl = document.getElementById('detail');
  function openDetail(slug, pushHash) {
    var r = bySlug[slug];
    if (!r) return;
    selectedSlug = slug;
    if (pushHash) window.history.replaceState(null, '', '#' + slug);
    var base = r.tvl_usd * r.multiple * DATA.haircut;
    detailEl.innerHTML =
      '<div class="detail-card">' +
      '<h2>#' + r.rank + ' — ' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.slug) + ' · ' + esc(r.category || 'Uncategorized') + ' · ' + esc(r.chains.join(', ')) +
      ' · ' + (r.scope === 'watchlist' ? 'on the snapshot\u2019s watchlist' : r.scope === 'versioned-tail' ? 'versioned name, in the tail to complete the board' : 'not on the snapshot\u2019s watchlist') +
      ' · records no token</p>' +
      '<div class="breakdown">' +
      '<div class="cell"><div class="k">TVL</div><div class="v">' + moneyFull(r.tvl_usd) + '</div></div>' +
      '<div class="cell"><div class="k">× multiple</div><div class="v">' + r.multiple.toFixed(4) + ' <small>median</small></div></div>' +
      '<div class="cell"><div class="k">× haircut</div><div class="v">0.50 <small>pre-token</small></div></div>' +
      '<div class="cell"><div class="k">× growth / patience</div><div class="v">' + r.growth_mult.toFixed(3) + ' / ' + r.patience_mult.toFixed(3) + '</div></div>' +
      '<div class="cell result"><div class="k">Implied value</div><div class="v">' + moneyFull(r.implied_value_usd) + '</div></div>' +
      '</div>' +
      '<p class="sub">Before the two multipliers the value is ' + moneyFull(Math.round(base)) +
      '; the 7-day change is ' + pct(r.change_7d) + ' and the protocol has run ' +
      (r.age_days === null ? 'an unknown time' : ageText(r.age_days)) + ' with no token recorded.</p>' +
      '<h3>How to farm it</h3>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '</div>';
    render();
    // Instant jump, never a smooth animation: a detail opened from a link
    // (or a screenshot) must be fully in view when the page settles.
    detailEl.scrollIntoView({ behavior: 'auto', block: 'start' });
  }

  // ------------------------------------------------------------ comparables
  var liveRows = document.getElementById('liveRows');
  liveRows.innerHTML = DATA.comparables.map(function (c) {
    return '<tr><td class="name">' + esc(c.name) + '<span class="slug">' + esc(c.slug) + '</span></td>' +
      '<td class="num">' + money(c.tvl_usd) + '</td>' +
      '<td class="num">' + money(c.mcap_usd) + '</td>' +
      '<td class="num">' + c.multiple.toFixed(3) + '×</td></tr>';
  }).join('');

  // -------------------------------------------------------------------- go
  render();
  var hash = window.location.hash.replace(/^#/, '');
  if (hash && bySlug[hash]) openDetail(hash, false);
  else detailEl.innerHTML = '<p class="detail-empty">Click any row to open its detail view: the value breakdown and the six farm steps.</p>';
})();
