// radar-3 dashboard. Reads window.RADAR (data.js, written by main.ts beside
// dashboard/) and re-derives every row in the page from the published model
// constants, so what you see is checked against board.json, not just copied.
'use strict';
const R = window.RADAR;
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const usd = (n) => {
  const a = Math.abs(n);
  const s = a >= 1e9 ? '$' + (a / 1e9).toFixed(2) + 'B'
    : a >= 1e6 ? '$' + (a / 1e6).toFixed(1) + 'M'
    : a >= 1e3 ? '$' + (a / 1e3).toFixed(1) + 'k'
    : '$' + a.toFixed(a < 10 ? 2 : 0);
  return (n < 0 ? '-' : '') + s;
};
const usdFull = (n) => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
const pct = (x, d) => (x * 100).toFixed(d == null ? 0 : d) + '%';
const fold = (x) => x.toFixed(2) + 'x';

// ---- model mirror: same formulas as lib/model.ts, from published constants
const V = R.value, O = R.odds;
function valueParts(row) {
  const parts = [['alpha (intercept)', V.alpha],
    ['beta ' + V.beta.toFixed(3) + ' x log10 TVL', V.beta * Math.log10(Math.max(row.tvl_usd, 1))]];
  const age = row.age_days == null ? V.medianAgeDays : row.age_days;
  const raw = {
    growth: clamp(row.change_7d || 0, -60, 120) / 100,
    age: Math.log10(age + 30),
    chains: Math.log10(1 + row.chains.length),
    placebo: row.slug.length / 10,
  };
  for (const t of V.terms) {
    if (t === 'category') parts.push(['category effect (' + (row.category || 'none') + ')',
      V.catEffects[row.category] || 0]);
    else parts.push([t + ' term', (V.coefs[t] || 0) * raw[t]]);
  }
  const log = parts.reduce((s, p) => s + p[1], 0);
  const uncapped = Math.pow(10, log);
  return { parts, log, uncapped, value: clamp(uncapped, 10000, V.cap) };
}
function oddsParts(row) {
  const raw = {
    age: row.age_days == null ? O.medianAgeYears : row.age_days / 365.25,
    size: Math.log10(Math.max(row.tvl_usd, 1)),
    growth: clamp(row.change_7d || 0, -60, 120),
    category: O.looCatRates[row.slug] != null ? O.looCatRates[row.slug]
      : (O.catRates[row.category] != null ? O.catRates[row.category] : O.baseRate),
    chains: row.chains.length,
    placebo: row.slug.length,
  };
  const parts = [['intercept', O.intercept]];
  for (const t of O.terms) {
    parts.push([t + ' (raw ' + raw[t].toFixed(2) + ')',
      O.coefs[t] * ((raw[t] - O.mean[t]) / O.sd[t])]);
  }
  const z = parts.reduce((s, p) => s + p[1], 0);
  return { parts, z, odds: 1 / (1 + Math.exp(-clamp(z, -30, 30))) };
}
const GAS = { Solana: 0.25, Ethereum: 3, Bitcoin: 2 };
const L2 = new Set(['Base', 'Arbitrum', 'Optimism', 'Polygon', 'zkSync Era', 'Linea', 'Scroll',
  'Blast', 'Mantle', 'Mode', 'Unichain', 'Ink', 'Soneium', 'World Chain', 'Taiko', 'xDai',
  'Polygon zkEVM', 'Manta', 'Zora', 'Fraxtal', 'Boba', 'Metis', 'Abstract', 'Katana',
  'Robinhood Chain', 'Plasma', 'Monad', 'Hyperliquid L1', 'Sonic', 'Berachain', 'Sei']);
const gasOf = (c) => (GAS[c] != null ? GAS[c] : L2.has(c) ? 0.6 : 1);
function farm(row, position, weeks) {
  const chain = row.chains.slice().sort((a, b) => gasOf(a) - gasOf(b) || a.localeCompare(b))[0] || 'Ethereum';
  const capture = R.scenario.dropShare * row.implied_value_usd * (position / (row.tvl_usd + position));
  const fees = gasOf(chain) * 16;
  const carry = position * R.scenario.carryRate * (weeks / 52);
  const net = capture - fees - carry;
  const perHour = net / (0.75 + (10 / 60) * weeks);
  return { chain, capture, fees, carry, net, perHour,
    verdict: perHour >= 25 ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP' };
}
function checksum(rows) {
  let h = 0x811c9dc5;
  const text = rows.map((r) => r.slug + ':' + r.rank + ':' + r.implied_value_usd).join('\n');
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ---- integrity, recomputed here rather than asserted
const rows = R.rows;
const recomputed = rows.map((r) => Math.max(1, Math.round(valueParts(r).value * oddsParts(r).odds)));
const exactMatches = recomputed.filter((v, i) => v === rows[i].implied_value_usd).length;
const maxRecomputeDiff = Math.max(...recomputed.map((v, i) => Math.abs(v - rows[i].implied_value_usd)));
const ledgerTotal = R.ledger.reduce((s, b) => s + b.count, 0);
const watchCovered = rows.filter((r) => r.tier === 'watchlist').length;
const integrity = [
  ['board checksum recomputed in page', checksum(rows) === R.checksum, checksum(rows)],
  ['ranks run 1-' + rows.length + ' once each',
    rows.every((r, i) => r.rank === i + 1), rows.length + ' rows'],
  ['implied value never rises down the board',
    rows.every((r, i) => i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd), ''],
  ['watchlist covered', watchCovered === R.watchlistSize, watchCovered + '/' + R.watchlistSize],
  ['protocol ledger accounts for every protocol', ledgerTotal === R.totalProtocols,
    ledgerTotal + '/' + R.totalProtocols],
  ['page recomputation lands on board dollars', maxRecomputeDiff <= 1,
    exactMatches + '/' + rows.length + ' exact, max diff $' + maxRecomputeDiff],
  ['placebo (slug length) rejected by both models',
    V.tests.concat(O.tests).filter((t) => t.term === 'placebo').every((t) => !t.kept), ''],
];
const termsSurvived = V.tests.filter((t) => t.kept).length + O.tests.filter((t) => t.kept).length;
const termsOffered = V.tests.length + O.tests.length;

function termTable(title, tests, baseA, baseB, colA, colB, fmt) {
  const body = tests.map((t) => '<tr class="' + (t.kept ? 'kept' : 'rejected') + '"><td>' +
    esc(t.label) + '</td><td class="num">' + fmt(t.loo) + '</td><td class="num">' + fmt(t.wf) +
    '</td><td>' + (t.kept ? '<b>kept</b>' : 'rejected') + '</td></tr>').join('');
  return '<h3>' + title + '</h3><table><thead><tr><th>term offered</th><th class="num">' + colA +
    '</th><th class="num">' + colB + '</th><th>verdict</th></tr></thead><tbody>' +
    '<tr><td>starting point (no extra term)</td><td class="num">' + fmt(baseA) +
    '</td><td class="num">' + fmt(baseB) + '</td><td></td></tr>' + body + '</tbody></table>' +
    '<p class="small">A term survives only if it improves <b>both</b> held-out scores.</p>';
}

const state = {
  tab: 'board', q: '', category: '', chain: '', verdict: '', tier: '',
  sortKey: 'rank', sortDir: 1, position: R.scenario.position, weeks: R.scenario.weeks,
  detailSlug: null, ledgerQ: '', ledgerBucket: '',
};

function coverHtml() {
  const vc = R.verdictCounts;
  const kpi = (k, v, d) => '<div class="kpi"><div class="k">' + k + '</div><div class="v">' + v +
    '</div><div class="d">' + d + '</div></div>';
  const ledgerRows = R.ledger.map((b) => '<tr><td>' + esc(b.bucket) + '</td><td class="num">' +
    b.count + '</td></tr>').join('');
  const never = R.neverFarm.map((n) => '<tr><td>' + esc(n.name) + '</td><td class="num neg">' +
    usdFull(n.net) + '</td><td class="num neg">' + usdFull(n.netPerHour) + '/h</td></tr>').join('');
  return '<header class="top"><div><h1>Token Radar <span style="color:var(--rust)">radar-3</span></h1>' +
    '<p class="formula">implied value = <b>value if it launches</b> &times; <b>odds it ever launches</b></p>' +
    '<p class="small">Pre-token protocols ranked by that product. Both halves are fitted from the ' +
    'snapshot itself and validated held-out; nothing is hand-picked.</p></div>' +
    '<div class="meta">snapshot ' + esc(R.asOf) + ' &middot; ' + R.totalProtocols + ' protocols<br>' +
    'model radar-3 &middot; board checksum <code>' + R.checksum + '</code><br>' +
    esc(R.source.replace('DefiLlama ', 'DefiLlama · ')) + '</div></header>' +

    '<section class="kpis">' +
    kpi('walk-forward median miss', fold(V.finalWf),
      'value model, fit on older comps, tested on newer; flat 0.25xTVL misses ' + fold(V.flatBaselineMiss)) +
    kpi('band honesty (measured)', pct(V.inside2575) + ' / ' + pct(V.inside1090),
      'share of ' + V.compCount + ' comp caps inside P25-P75 / P10-P90 bands') +
    kpi('token-odds accuracy', 'Brier ' + O.finalBrier10.toFixed(3),
      '10-fold, vs ' + O.baseBrier10.toFixed(3) + ' for the base rate; AUC ' + O.auc.toFixed(3)) +
    kpi('terms survived', termsSurvived + ' of ' + termsOffered,
      'offered one at a time; both placebos rejected') +
    kpi('worth farming', vc.FARM + ' of ' + rows.length,
      'FARM at $' + R.scenario.position.toLocaleString('en-US') + ' / ' + R.scenario.weeks +
      ' weeks; ' + vc.MARGINAL + ' marginal, ' + vc.SKIP + ' skip') +
    kpi('watchlist covered', watchCovered + '/' + R.watchlistSize,
      'plus ' + (rows.length - R.watchlistSize) + ' off-list and early rows') +
    '</section>' +

    '<section class="grid">' +
    '<div class="panel"><h2>Protocol accounting — all ' + R.totalProtocols + '</h2><table>' +
    '<thead><tr><th>bucket</th><th class="num">count</th></tr></thead><tbody>' + ledgerRows +
    '<tr><td><b>total</b></td><td class="num"><b>' + ledgerTotal + '</b></td></tr></tbody></table>' +
    '<p class="small">Biggest protocol never ranked: <b>' + esc(R.biggestAside.name) + '</b> (' +
    usd(R.biggestAside.tvl) + ' TVL, ' + esc(R.biggestAside.category) + ') — ' +
    esc(R.biggestAside.bucket) + '. Bridges, liquid staking, exchanges and wrapped/versioned ' +
    'products are set aside because their token, if any, is not theirs to launch.</p></div>' +

    '<div class="panel"><h2>Integrity — recomputed in this page</h2><ul class="checks">' +
    integrity.map(([label, ok, extra]) => '<li><span class="' + (ok ? 'ok' : 'no') + '">' +
      (ok ? '✓' : '✗') + '</span> ' + esc(label) + (extra ? ' <span class="small">(' + esc(extra) + ')</span>' : '') +
      '</li>').join('') + '</ul>' +
    '<p class="small">Farm scenario, stated once and used everywhere: position $' +
    R.scenario.position.toLocaleString('en-US') + ', ' + R.scenario.weeks + ' weeks, a drop worth ' +
    pct(R.scenario.dropShare, 1) + ' of implied value shared pro-rata to TVL, gas on the cheapest ' +
    'chain (Solana $0.25, L2 $0.60, Ethereum $3, Bitcoin $2, other $1) x16 transactions, carry ' +
    pct(R.scenario.carryRate) + '/yr, 2.75 hours of work. FARM needs net &ge; $25/hour.</p></div>' +

    '<div class="panel"><h2>Never farm these five</h2><table><thead><tr><th>protocol</th>' +
    '<th class="num">net</th><th class="num">net/hour</th></tr></thead><tbody>' + never +
    '</tbody></table><p class="small">Worst net-per-hour on the board at the stated scenario. ' +
    'A big implied value spread over a huge TVL pays the individual farmer almost nothing.</p></div>' +
    '</section>';
}

// ---- board
const SORTS = {
  rank: (r) => r.rank, name: (r) => r.name.toLowerCase(), tvl: (r) => r.tvl_usd,
  change: (r) => (r.change_7d == null ? -999 : r.change_7d),
  age: (r) => (r.age_days == null ? -1 : r.age_days),
  odds: (r) => r.odds, value: (r) => r.value_if_launches_usd,
  implied: (r) => r.implied_value_usd,
  net: (r) => farm(r, state.position, state.weeks).net,
  perHour: (r) => farm(r, state.position, state.weeks).perHour,
};
function visibleRows() {
  const q = state.q.toLowerCase();
  const out = rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!state.category || r.category === state.category) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.tier || r.tier === state.tier) &&
    (!state.verdict || farm(r, state.position, state.weeks).verdict === state.verdict));
  const key = SORTS[state.sortKey];
  out.sort((a, b) => {
    const x = key(a), y = key(b);
    const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return (c || a.rank - b.rank) * state.sortDir;
  });
  return out;
}
const tierTag = (r) => '<span class="tag ' +
  (r.tier === 'watchlist' ? 'watch' : r.tier === 'early' ? 'early' : '') + '">' + r.tier + '</span>';
const ageText = (r) => r.age_days == null ? 'undated'
  : r.age_days >= 365 ? (r.age_days / 365.25).toFixed(1) + 'y' : r.age_days + 'd';

function boardHtml() {
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  const opt = (v, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>';
  const head = (key, label, num) => '<th class="' + (num ? 'num' : '') + '"><button data-sort="' + key +
    '">' + label + (state.sortKey === key ? (state.sortDir > 0 ? ' ↑' : ' ↓') : '') + '</button></th>';
  const vis = visibleRows();
  const body = vis.map((r) => {
    const f = farm(r, state.position, state.weeks);
    return '<tr data-slug="' + esc(r.slug) + '"><td class="num"><b>' + r.rank + '</b>' +
      '<div class="psub">' + r.rank_lo + '-' + r.rank_hi + '</div></td>' +
      '<td><span class="pname">' + esc(r.name) + '</span> ' + tierTag(r) +
      '<div class="psub">' + esc(r.category || '—') + ' · ' + esc(r.chains.slice(0, 3).join(', ')) +
      (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
      '<td class="num">' + usd(r.tvl_usd) + '</td>' +
      '<td class="num ' + ((r.change_7d || 0) >= 0 ? 'pos' : 'neg') + '">' +
      (r.change_7d == null ? '—' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</td>' +
      '<td class="num">' + ageText(r) + '</td>' +
      '<td class="num"><span class="oddsbar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span>' +
      pct(r.odds) + '</td>' +
      '<td class="num">' + usd(r.value_if_launches_usd) + '</td>' +
      '<td class="num"><b>' + usd(r.implied_value_usd) + '</b><div class="psub">' +
      usd(r.implied_p25_usd) + ' – ' + usd(r.implied_p75_usd) + '</div></td>' +
      '<td class="num"><span class="tag ' + f.verdict + '">' + f.verdict + '</span>' +
      '<div class="psub">' + usdFull(f.net) + ' net</div></td>' +
      '<td class="num ' + (f.perHour >= 0 ? 'pos' : 'neg') + '">' + usdFull(f.perHour) + '/h</td></tr>';
  }).join('');
  return '<div class="controls">' +
    '<label>search<input id="q" type="search" value="' + esc(state.q) + '" placeholder="name or slug"></label>' +
    '<label>category<select id="f-category"><option value="">all</option>' +
    cats.map((c) => opt(c, state.category)).join('') + '</select></label>' +
    '<label>chain<select id="f-chain"><option value="">all</option>' +
    chains.map((c) => opt(c, state.chain)).join('') + '</select></label>' +
    '<label>tier<select id="f-tier"><option value="">all</option>' +
    ['watchlist', 'off-list', 'early'].map((c) => opt(c, state.tier)).join('') + '</select></label>' +
    '<label>verdict<select id="f-verdict"><option value="">all</option>' +
    ['FARM', 'MARGINAL', 'SKIP'].map((c) => opt(c, state.verdict)).join('') + '</select></label>' +
    '<label>position $<input id="position" type="number" min="100" step="100" value="' + state.position + '"></label>' +
    '<label>horizon weeks<input id="weeks" type="number" min="1" max="104" value="' + state.weeks + '"></label>' +
    '<span class="spacer"></span><span class="small">' + vis.length + ' of ' + rows.length + ' rows</span>' +
    '<button class="act ghost" id="csv">CSV</button><button class="act ghost" id="json">JSON</button></div>' +
    '<div id="detail"></div>' +
    '<div class="boardwrap"><table class="board"><thead><tr>' +
    head('rank', 'rank · range', true) + head('name', 'protocol') + head('tvl', 'TVL', true) +
    head('change', '7d', true) + head('age', 'age', true) + head('odds', 'launch odds', true) +
    head('value', 'if launches', true) + head('implied', 'implied · P25-P75', true) +
    head('net', 'verdict · net', true) + head('perHour', 'net/hour', true) +
    '</tr></thead><tbody>' + body + '</tbody></table></div>' +
    '<p class="small">Rank range: 10th-90th percentile rank over 200 bootstrap refits of both models. ' +
    'Implied band: P25-P75 residual multipliers (' + V.bandLo.toFixed(2) + 'x-' + V.bandHi.toFixed(2) +
    'x) measured on the ' + V.compCount + ' comps. Click a row for the full build-up and farm plan. ' +
    'Position/horizon inputs recompute farm economics live; verdicts follow.</p>';
}

function detailHtml(r) {
  const vp = valueParts(r), op = oddsParts(r), f = farm(r, state.position, state.weeks);
  const partRows = (parts, fmt) => parts.map(([k, v]) =>
    '<tr><td>' + esc(k) + '</td><td class="num">' + fmt(v) + '</td></tr>').join('');
  return '<div class="detail"><h2>#' + r.rank + ' ' + esc(r.name) + ' ' + tierTag(r) +
    ' <span class="tag ' + f.verdict + '">' + f.verdict + '</span></h2>' +
    '<p>' + esc(r.category || '—') + ' · ' + esc(r.chains.join(', ')) + ' · TVL ' + usdFull(r.tvl_usd) +
    ' · 7d ' + (r.change_7d == null ? '—' : r.change_7d.toFixed(1) + '%') + ' · age ' + ageText(r) +
    (r.undated ? ' (undated: median peer age used for odds)' : '') +
    ' · bootstrap rank range ' + r.rank_lo + '-' + r.rank_hi + '</p>' +
    '<p class="formula">' + usdFull(r.value_if_launches_usd) + ' if it launches &times; ' +
    pct(r.odds, 1) + ' odds = <b>' + usdFull(r.implied_value_usd) + ' implied</b> ' +
    '<span class="small">(P25-P75 ' + usdFull(r.implied_p25_usd) + ' – ' + usdFull(r.implied_p75_usd) + ')</span></p>' +
    '<div class="cols"><div><h3>Value if it launches, term by term (log10)</h3><table>' +
    partRows(vp.parts, (v) => v.toFixed(3)) +
    '<tr><td><b>log10 value</b></td><td class="num"><b>' + vp.log.toFixed(3) + '</b></td></tr>' +
    '<tr><td>uncapped</td><td class="num">' + usdFull(vp.uncapped) + '</td></tr>' +
    '<tr><td>after cap ' + usd(V.cap) + ' / floor $10k</td><td class="num"><b>' +
    usdFull(r.value_if_launches_usd) + '</b></td></tr></table></div>' +
    '<div><h3>Token odds, term by term (log-odds)</h3><table>' +
    partRows(op.parts, (v) => (v >= 0 ? '+' : '') + v.toFixed(3)) +
    '<tr><td><b>log-odds</b></td><td class="num"><b>' + op.z.toFixed(3) + '</b></td></tr>' +
    '<tr><td><b>odds</b></td><td class="num"><b>' + pct(r.odds, 1) + '</b></td></tr></table>' +
    '<p class="small">Fitted on ' + O.peerCount + ' dated peers, base rate ' + pct(O.baseRate, 1) +
    ' already have a token.</p></div>' +
    '<div><h3>Farm economics at $' + state.position.toLocaleString('en-US') + ' / ' + state.weeks + ' weeks</h3><table>' +
    '<tr><td>expected capture (' + pct(R.scenario.dropShare, 1) + ' of implied, pro-rata)</td><td class="num">' + usdFull(f.capture) + '</td></tr>' +
    '<tr><td>gas, 16 tx on ' + esc(f.chain) + '</td><td class="num">-' + usdFull(f.fees) + '</td></tr>' +
    '<tr><td>carry at ' + pct(R.scenario.carryRate) + '/yr</td><td class="num">-' + usdFull(f.carry) + '</td></tr>' +
    '<tr><td><b>net</b></td><td class="num"><b>' + usdFull(f.net) + '</b></td></tr>' +
    '<tr><td><b>net per hour</b> (' + (0.75 + (10 / 60) * state.weeks).toFixed(2) + 'h)</td><td class="num"><b>' +
    usdFull(f.perHour) + '/h</b></td></tr></table></div></div>' +
    '<h3>Farm plan — 8 steps</h3><ol>' + r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>' +
    '<button class="act ghost" id="close-detail">close detail</button></div>';
}

// ---- other tabs
function ledgerHtml() {
  const q = state.ledgerQ.toLowerCase();
  const vis = R.all.filter((p) => (!q || p.name.toLowerCase().includes(q) || p.slug.includes(q)) &&
    (!state.ledgerBucket || p.bucket === state.ledgerBucket));
  const buckets = R.ledger.map((b) => b.bucket);
  return '<div class="controls"><label>search<input id="lq" type="search" value="' +
    esc(state.ledgerQ) + '" placeholder="name or slug"></label>' +
    '<label>bucket<select id="lbucket"><option value="">all ' + R.totalProtocols + '</option>' +
    buckets.map((b) => '<option value="' + esc(b) + '"' + (b === state.ledgerBucket ? ' selected' : '') +
      '>' + esc(b) + '</option>').join('') + '</select></label>' +
    '<span class="small">' + vis.length + ' protocols</span></div>' +
    '<div class="boardwrap"><table><thead><tr><th>protocol</th><th>category</th>' +
    '<th class="num">TVL</th><th>bucket</th><th></th></tr></thead><tbody>' +
    vis.map((p) => '<tr><td><span class="pname">' + esc(p.name) + '</span>' +
      '<div class="psub">' + esc(p.slug) + '</div></td><td>' + esc(p.category || '—') +
      '</td><td class="num">' + usd(p.tvl) + '</td><td>' + esc(p.bucket) + '</td><td>' +
      (p.watch ? '<span class="tag watch">watchlist</span>' : '') + '</td></tr>').join('') +
    '</tbody></table></div>';
}

function compsHtml() {
  return '<p class="small">The ' + V.compCount + ' clean live-token comps the value curve is fitted ' +
    'on: token recorded, usable market cap, not a bridge / liquid-staking / exchange / wrapped ' +
    'product. Predicted is the final model before the cap; the ratio column is what the bands are ' +
    'measured from. Live tokens are never mixed into the ranking.</p>' +
    '<div class="boardwrap"><table><thead><tr><th>protocol</th><th>category</th>' +
    '<th class="num">TVL</th><th class="num">market cap</th><th class="num">predicted</th>' +
    '<th class="num">actual / predicted</th></tr></thead><tbody>' +
    R.comps.map((c) => '<tr><td><span class="pname">' + esc(c.name) + '</span> ' +
      '<span class="tag">' + esc(c.symbol || '') + '</span><div class="psub">' +
      esc(c.chains.slice(0, 3).join(', ')) + '</div></td><td>' + esc(c.category || '—') +
      '</td><td class="num">' + usd(c.tvl) + '</td><td class="num">' + usd(c.mcap) +
      '</td><td class="num">' + usd(c.predicted) + '</td><td class="num">' +
      (c.mcap / c.predicted).toFixed(2) + 'x</td></tr>').join('') + '</tbody></table></div>';
}

function modelHtml() {
  return '<div class="grid"><div class="panel"><h2>Value-if-launches model</h2>' +
    '<p>log10(value) = <b>' + V.alpha.toFixed(3) + '</b> + <b>' + V.beta.toFixed(3) +
    '</b> x log10(TVL)' + (V.terms.length ? ' + terms: ' + esc(V.terms.join(', ')) : ' (no extra term survived)') +
    ', Huber-fitted on ' + V.compCount + ' clean comps, capped at the comps\' 80th-percentile cap ' +
    usdFull(V.cap) + ', floored at $10k.</p>' +
    '<p>Leave-one-out median miss <b>' + fold(V.finalLoo) + '</b>; walk-forward <b>' + fold(V.finalWf) +
    '</b>; a flat 0.25xTVL rule misses ' + fold(V.flatBaselineMiss) + ' on the same comps.</p>' +
    termTable('value terms offered', V.tests, V.baseLoo, V.baseWf,
      'LOO median miss', 'walk-forward miss', fold) + '</div>' +
    '<div class="panel"><h2>Token-odds model</h2>' +
    '<p>Logistic on ' + O.peerCount + ' dated, non-excluded peers; outcome = a token is recorded; ' +
    'base rate ' + pct(O.baseRate, 1) + '. Surviving terms: <b>' + esc(O.terms.join(', ') || 'none') +
    '</b>. 10-fold Brier <b>' + O.finalBrier10.toFixed(4) + '</b> (base-rate ' + O.baseBrier10.toFixed(4) +
    '), walk-forward Brier ' + O.finalBrierWf.toFixed(4) + ', in-sample AUC ' + O.auc.toFixed(3) + '.</p>' +
    termTable('odds terms offered', O.tests, O.baseBrier10, O.baseBrierWf,
      '10-fold Brier', 'walk-forward Brier', (x) => x.toFixed(4)) + '</div></div>' +
    '<div class="panel"><h2>Range honesty</h2><p>The P25-P75 band is ' + V.bandLo.toFixed(2) + 'x-' +
    V.bandHi.toFixed(2) + 'x implied and the P10-P90 band ' + V.band10.toFixed(2) + 'x-' +
    V.band90.toFixed(2) + 'x, taken from the final model\'s residuals on the comps. Measured, not ' +
    'promised: <b>' + pct(V.inside2575, 1) + '</b> of comp caps fall inside the P25-P75 band and <b>' +
    pct(V.inside1090, 1) + '</b> inside P10-P90 (nominal 50% / 80% — the shortfall is the cap and ' +
    'the fat right tail, printed rather than hidden). Rank ranges are 10th-90th percentile ranks ' +
    'over 200 seeded bootstrap refits of both models.</p>' +
    '<p class="small">Classification is deterministic from the snapshot: ranked = no token recorded ' +
    'and category not in {Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC, ' +
    'CEX} and name not wrapped/staked/versioned/exchange-headed. Tiers: watchlist (the sealed 40), ' +
    'off-list (ranked, TVL &ge; $50M), early (ranked below $50M). Undated rows use the median peer ' +
    'age (' + O.medianAgeYears.toFixed(2) + 'y) for odds and are flagged.</p></div>';
}

// ---- shell + wiring
const TABS = [['board', 'Board'], ['ledger', 'Ledger — all ' + R.totalProtocols],
  ['comps', 'Live tokens (priced comps)'], ['model', 'Model & validation']];
function render() {
  const app = $('#app');
  app.innerHTML = coverHtml() +
    '<nav class="tabs" role="tablist">' + TABS.map(([id, label]) =>
      '<button role="tab" data-tab="' + id + '" aria-selected="' + (state.tab === id) + '">' +
      label + '</button>').join('') + '</nav>' +
    '<section class="sheet">' +
    (state.tab === 'board' ? boardHtml() : state.tab === 'ledger' ? ledgerHtml()
      : state.tab === 'comps' ? compsHtml() : modelHtml()) + '</section>' +
    '<footer>radar-3 · implied = value-if-launches x token odds · snapshot ' + esc(R.asOf) +
    ' · checksum <code>' + R.checksum + '</code> · Estimates from one frozen snapshot, not ' +
    'financial advice; a protocol may never launch, and farming can lose the position.</footer>';
  app.setAttribute('aria-busy', 'false');
  wire();
  if (state.tab === 'board' && state.detailSlug) showDetail(state.detailSlug, false);
}
function showDetail(slug, scroll) {
  const r = rows.find((x) => x.slug === slug);
  const box = $('#detail');
  if (!r || !box) return;
  state.detailSlug = slug;
  box.innerHTML = detailHtml(r);
  const close = $('#close-detail');
  if (close) close.addEventListener('click', () => { state.detailSlug = null; box.innerHTML = ''; });
  if (scroll) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function wire() {
  document.querySelectorAll('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); }));
  document.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    if (state.sortKey === b.dataset.sort) state.sortDir *= -1;
    else { state.sortKey = b.dataset.sort; state.sortDir = b.dataset.sort === 'rank' || b.dataset.sort === 'name' ? 1 : -1; }
    render();
  }));
  const bind = (id, key, num) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => {
      state[key] = num ? clamp(Number(el.value) || 0, num[0], num[1]) : el.value;
      const pos = el.selectionStart;
      render();
      const again = $(id);
      if (again) { again.focus(); if (pos != null && again.setSelectionRange) again.setSelectionRange(pos, pos); }
    });
  };
  bind('#q', 'q'); bind('#f-category', 'category'); bind('#f-chain', 'chain');
  bind('#f-tier', 'tier'); bind('#f-verdict', 'verdict');
  bind('#position', 'position', [100, 1000000]); bind('#weeks', 'weeks', [1, 104]);
  bind('#lq', 'ledgerQ'); bind('#lbucket', 'ledgerBucket');
  document.querySelectorAll('tr[data-slug]').forEach((tr) =>
    tr.addEventListener('click', () => showDetail(tr.dataset.slug, true)));
  const csv = $('#csv'), json = $('#json');
  if (csv) csv.addEventListener('click', () => {
    const cols = ['rank', 'rank_lo', 'rank_hi', 'slug', 'name', 'tier', 'category', 'tvl_usd',
      'change_7d', 'age_days', 'odds', 'value_if_launches_usd', 'implied_value_usd',
      'implied_p25_usd', 'implied_p75_usd', 'verdict', 'net_usd', 'net_per_hour_usd'];
    const lines = [cols.join(',')].concat(visibleRows().map((r) =>
      cols.map((c) => JSON.stringify(r[c] == null ? '' : r[c])).join(',')));
    download('token-radar-board.csv', lines.join('\n'), 'text/csv');
  });
  if (json) json.addEventListener('click', () =>
    download('token-radar-board.json', JSON.stringify({ rows: visibleRows() }, null, 1), 'application/json'));
  // Deep links for screenshots and sharing: #detail=<slug>, #tab=model, #verdict=FARM
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('detail') && state.tab === 'board' && !state.detailSlug) showDetail(hash.get('detail'), false);
}
(function init() {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('tab')) state.tab = hash.get('tab');
  if (hash.get('verdict')) state.verdict = hash.get('verdict');
  if (hash.get('tier')) state.tier = hash.get('tier');
  if (hash.get('category')) state.category = hash.get('category');
  if (hash.get('q')) state.q = hash.get('q');
  render();
})();
