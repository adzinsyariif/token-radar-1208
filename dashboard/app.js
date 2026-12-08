// Token Radar — the page. Renders window.RADAR (written by main.ts from the
// sealed snapshot) into a sortable, filterable board with a detail view.
//
// The value model, as code: a row's implied value is its TVL times the
// category multiple times the three factors, each factor already derived
// from the snapshot's own figures by main.ts. modelBreakdown recomputes
// the arithmetic from the row so the detail view shows every step.
(function () {
  'use strict';
  var data = window.RADAR;
  if (!data || !Array.isArray(data.rows)) {
    document.getElementById('rows').innerHTML =
      '<tr><td colspan="9">No radar data loaded.</td></tr>';
    return;
  }
  var rows = data.rows;

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function usd(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function pct(v) {
    if (v === null || v === undefined) return '<span class="flat">n/a</span>';
    var cls = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }
  function age(v) {
    if (v === null || v === undefined) return '<span class="flat">n/a</span>';
    if (v < 30) return v + 'd';
    if (v < 365) return (v / 30).toFixed(1) + 'mo';
    return (v / 365).toFixed(1) + 'y';
  }

  // The model's arithmetic, recomputed from the row for the detail view.
  function modelBreakdown(r) {
    var base = r.tvl_usd * r.multiple;
    return {
      base: base,
      afterGrowth: base * r.growth_factor,
      afterMaturity: base * r.growth_factor * r.maturity_factor,
      implied: base * r.growth_factor * r.maturity_factor * r.breadth_factor,
    };
  }

  // ---- header stats -------------------------------------------------------
  var top = rows[0];
  document.getElementById('stats').innerHTML =
    stat(usd(data.total_implied_usd), 'total implied value') +
    stat(String(rows.length), 'protocols ranked') +
    stat(String(data.watchlist_size), 'watchlist covered') +
    stat(money(top ? top.implied_value_usd : 0), 'rank 1 implied');
  function stat(value, label) {
    return '<div class="stat"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
  }
  document.getElementById('asof').textContent = data.as_of;
  document.getElementById('asof2').textContent = data.as_of;

  // ---- controls -----------------------------------------------------------
  var cats = [];
  rows.forEach(function (r) { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  var catSel = document.getElementById('cat');
  cats.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    catSel.appendChild(o);
  });

  var qEl = document.getElementById('q');
  var sortEl = document.getElementById('sort');
  var watchEl = document.getElementById('watchonly');
  var countEl = document.getElementById('count');
  var tbody = document.getElementById('rows');
  var detailEl = document.getElementById('detail');
  var activeSlug = null;

  function stateFromHash() {
    var h = new URLSearchParams(location.hash.slice(1));
    return {
      detail: h.get('detail') || null,
      cat: h.get('cat') || '',
      watch: h.get('watchlist') === '1',
    };
  }
  function applyHashToControls() {
    var s = stateFromHash();
    if (s.cat && cats.indexOf(s.cat) >= 0) catSel.value = s.cat;
    watchEl.checked = s.watch;
    return s;
  }

  function filtered() {
    var q = qEl.value.trim().toLowerCase();
    var cat = catSel.value;
    var watch = watchEl.checked;
    var list = rows.filter(function (r) {
      if (watch && !r.watchlist) return false;
      if (cat && r.category !== cat) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
    var sort = sortEl.value;
    var cmp = {
      rank: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      change: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0); },
      name: function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; },
    }[sort] || function (a, b) { return a.rank - b.rank; };
    return list.slice().sort(cmp);
  }

  function render() {
    var list = filtered();
    countEl.textContent = list.length + ' of ' + rows.length + ' shown';
    document.getElementById('empty').hidden = list.length > 0;
    tbody.innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === activeSlug ? ' class="active"' : '') + '>' +
        '<td class="num rank">' + r.rank + '</td>' +
        '<td class="name"><b>' + esc(r.name) + '</b><small>' + esc(r.slug) +
          (r.watchlist ? '<span class="badge">Watchlist</span>' : '') + '</small></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + age(r.age_days) + '</td>' +
        '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
        '<td><button class="farm-btn" data-farm="' + esc(r.slug) + '">Farm →</button></td>' +
        '</tr>';
    }).join('');
  }

  function showDetail(slug) {
    var r = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) { r = rows[i]; break; }
    activeSlug = r ? r.slug : null;
    if (!r) { detailEl.hidden = true; detailEl.innerHTML = ''; render(); return; }
    var m = modelBreakdown(r);
    detailEl.innerHTML =
      '<button class="close" id="closeDetail">Close ×</button>' +
      '<h2>#' + r.rank + ' · ' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.slug) + ' · ' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) +
      (r.watchlist ? ' · <span class="badge">Watchlist</span>' : '') + '</p>' +
      '<div class="grid">' +
      cell(usd(r.implied_value_usd), 'implied value') +
      cell(money(r.tvl_usd), 'TVL') +
      cell(r.change_7d === null ? 'n/a' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%', 'TVL change, 7d') +
      cell(r.age_days === null ? 'n/a' : r.age_days + ' days', 'tracked with no token') +
      cell('×' + r.multiple.toFixed(3), 'category multiple') +
      cell(r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), 'chains') +
      '</div>' +
      '<div class="math"><strong>Value model:</strong> ' + money(r.tvl_usd) + ' TVL × ' + r.multiple.toFixed(3) +
      ' multiple = <code>' + usd(m.base) + '</code> → × ' + r.growth_factor.toFixed(3) + ' growth = <code>' + usd(m.afterGrowth) +
      '</code> → × ' + r.maturity_factor.toFixed(3) + ' maturity = <code>' + usd(m.afterMaturity) +
      '</code> → × ' + r.breadth_factor.toFixed(3) + ' breadth = <code>' + usd(m.implied) + '</code>. ' +
      'The multiple is the median mcap/TVL of token-bearing ' + esc(r.category) + ' protocols in this snapshot.</div>' +
      '<h3>How to farm it</h3><ol>' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol>' +
      '<p class="fine">This protocol records no token in the snapshot — that is not a promise it will issue one, ' +
      'and no step here guarantees any distribution.</p>';
    detailEl.hidden = false;
    document.getElementById('closeDetail').addEventListener('click', function () {
      var h = new URLSearchParams(location.hash.slice(1));
      h.delete('detail');
      location.hash = h.toString() ? '#' + h.toString() : '';
      showDetail(null);
    });
    render();
  }
  function cell(value, label) {
    return '<div class="cell"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
  }

  tbody.addEventListener('click', function (ev) {
    var tr = ev.target.closest('tr[data-slug]');
    if (!tr) return;
    var slug = tr.getAttribute('data-slug');
    var h = new URLSearchParams(location.hash.slice(1));
    h.set('detail', slug);
    location.hash = '#' + h.toString();
    showDetail(slug);
    detailEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  [qEl, catSel, sortEl, watchEl].forEach(function (el) {
    el.addEventListener('input', render);
    el.addEventListener('change', render);
  });
  window.addEventListener('hashchange', function () {
    var s = applyHashToControls();
    render();
    showDetail(s.detail);
  });

  var initial = applyHashToControls();
  render();
  showDetail(initial.detail);
})();
