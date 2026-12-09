/* Matchday Pool frontend — vanilla JS, no build step.
 *
 * Live data comes from the deployed realm on the Onyx testnet
 * (chain onyx-1) via the public RPC's ABCI query endpoints:
 *   - vm/qrender  : the realm's Render() markdown (match list + detail)
 *   - vm/qeval_json: single fields, e.g. GetMatch(id).Creator
 * The RPC answers `Access-Control-Allow-Origin: *`, so a browser page
 * can call it directly. (The gnoweb HTML page does NOT send CORS
 * headers, so it cannot be fetched from a page — it is linked instead.)
 *
 * Actions go through the Adena wallet extension (window.adena) when it
 * is installed; every form also shows the exact gnokey command for the
 * same action, so nothing here depends on the wallet.
 */
'use strict';

var RPC_URL = 'https://rpc.onyx.testnets.gno.land:443';
var PKG_PATH = 'gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool';
var REALM_URL = 'https://onyx.testnets.gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool';
var CHAIN_ID = 'onyx-1';
var UGNOT_PER_GNOT = 1000000;
// Gas observed live on testnet (deploy note): CreateMatch ~2.64M,
// PlaceBet ~3.38M, SettleMatch ~3.27M. 5M wanted + 50k ugnot fee is
// the margin gnokey used successfully.
var GAS_WANTED = 5000000;
var GAS_FEE_UGNOT = 50000;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function b64decode(b64) {
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf-8');
  return decodeURIComponent(escape(atob(b64)));
}

function hexEncode(str) {
  var bytes = new TextEncoder().encode(str);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    out += ('0' + bytes[i].toString(16)).slice(-2);
  }
  return out;
}

// Decode an Amino JSON `N` field: base64 of an 8-byte little-endian int.
function decodeAminoInt(nB64) {
  var raw = typeof Buffer !== 'undefined'
    ? Buffer.from(nB64, 'base64')
    : Uint8Array.from(atob(nB64), function (c) { return c.charCodeAt(0); });
  var v = 0n;
  for (var i = 7; i >= 0; i--) v = (v << 8n) | BigInt(raw[i]);
  if (v >= (1n << 63n)) v -= (1n << 64n); // signed
  return Number(v);
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function shortAddr(addr) {
  if (!addr || addr.length <= 14) return addr || '';
  return addr.slice(0, 8) + '…' + addr.slice(-6);
}

function fmtGnot(ugnot) { return (ugnot / UGNOT_PER_GNOT).toLocaleString('en-GB', { maximumFractionDigits: 6 }); }
function fmtUgnot(ugnot) { return Number(ugnot).toLocaleString('en-GB') + ' ugnot'; }

// "2026-12-09 12:40 UTC" -> Date (UTC).
function parseKickoff(text) {
  var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) UTC$/.exec(text.trim());
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
}

function outcomeName(n) {
  return n === 0 ? 'home win' : n === 1 ? 'draw' : n === 2 ? 'away win' : '—';
}

/* ------------------------------------------------------------------ */
/* RPC reads (pure data — no DOM), testable from node                   */
/* ------------------------------------------------------------------ */

// One ABCI query. Returns the decoded Data string, or throws.
async function abciQuery(path, dataStr) {
  var url = RPC_URL + '/abci_query?path=' + encodeURIComponent('"' + path + '"') +
    '&data=0x' + hexEncode(dataStr);
  var res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!res.ok) throw new Error('RPC request failed (HTTP ' + res.status + ')');
  var body = await res.json();
  var resp = (body.result && body.result.response) || {};
  var base = resp.ResponseBase || resp;
  if (base.Error && base.Error['@type'] && base.Error['@type'] !== '') {
    throw new Error('Chain error: ' + (base.Log || base.Error['@type']));
  }
  if (!base.Data) throw new Error('Empty response from chain (no Data)');
  return b64decode(base.Data);
}

// qrender markdown for the list (suffix '') or one match (suffix '/<id>').
async function qrender(suffix) {
  return abciQuery('vm/qrender', PKG_PATH + ':' + suffix);
}

// qeval_json for one expression; returns the parsed {results:[...]} object.
async function qevalJson(expr) {
  return JSON.parse(await abciQuery('vm/qeval_json', expr));
}

// Parse the Render list:
// "- [1] Arsenal vs Chelsea — kickoff 2026-12-09 12:40 UTC — settled (home win) — pot 200ugnot"
function parseMatchList(md) {
  var out = [];
  var re = /^-\s*\[(\d+)\]\s+(.+?)\s+vs\s+(.+?)\s+—\s+kickoff\s+(.+?)\s+—\s+(open|closed|settled \([^)]+\))\s+—\s+pot\s+(\d+)ugnot\s*$/;
  md.split('\n').forEach(function (line) {
    var m = re.exec(line.trim());
    if (!m) return;
    out.push({
      id: +m[1], home: m[2], away: m[3],
      kickoffText: m[4], kickoff: parseKickoff(m[4]),
      statusText: m[5], pot: +m[6]
    });
  });
  return out;
}

// Parse one match's detail Render.
function parseMatchDetail(md) {
  var d = { totals: { home: 0, draw: 0, away: 0 }, bets: [] };
  var inBets = false;
  md.split('\n').forEach(function (line) {
    var t = line.trim();
    if (t === '## Bets') { inBets = true; return; }
    var m;
    if ((m = /^#\s+(.+?)\s+vs\s+(.+)$/.exec(t))) { d.home = m[1]; d.away = m[2]; return; }
    if ((m = /^-\s*Match:\s*(\d+)$/.exec(t))) { d.id = +m[1]; return; }
    if ((m = /^-\s*Kickoff:\s*(.+)$/.exec(t))) { d.kickoffText = m[1]; d.kickoff = parseKickoff(m[1]); return; }
    if ((m = /^-\s*Status:\s*(.+)$/.exec(t))) { d.statusText = m[1]; return; }
    if ((m = /^-\s*Pot:\s*(\d+)ugnot$/.exec(t))) { d.pot = +m[1]; return; }
    if ((m = /^-\s*Home win:\s*(\d+)ugnot$/.exec(t))) { d.totals.home = +m[1]; return; }
    if ((m = /^-\s*Draw:\s*(\d+)ugnot$/.exec(t))) { d.totals.draw = +m[1]; return; }
    if ((m = /^-\s*Away win:\s*(\d+)ugnot$/.exec(t))) { d.totals.away = +m[1]; return; }
    if (inBets && (m = /^-\s*(g1[0-9a-z]+)\s+—\s+(home win|draw|away win)\s+—\s+(\d+)ugnot$/.exec(t))) {
      d.bets.push({ bettor: m[1], outcome: m[2], amount: +m[3] });
    }
  });
  return d;
}

// Full live load: list + detail + creator for every match.
async function loadMatchesData() {
  var listMd = await qrender('');
  var list = parseMatchList(listMd);
  var matches = [];
  for (var i = 0; i < list.length; i++) {
    var base = list[i];
    var detail = parseMatchDetail(await qrender('/' + base.id));
    var creator = null;
    try {
      var r = await qevalJson(PKG_PATH + '.GetMatch(' + base.id + ').Creator');
      if (r.results && r.results[0] && r.results[0].V) creator = r.results[0].V.value || null;
    } catch (e) { creator = null; } // creator is nice-to-have; detail is the source of truth
    matches.push({
      id: base.id, home: detail.home || base.home, away: detail.away || base.away,
      kickoff: detail.kickoff || base.kickoff, kickoffText: detail.kickoffText || base.kickoffText,
      statusText: detail.statusText || base.statusText, pot: detail.pot != null ? detail.pot : base.pot,
      totals: detail.totals, bets: detail.bets, creator: creator
    });
  }
  return matches;
}

/* ------------------------------------------------------------------ */
/* Adena wallet                                                        */
/* ------------------------------------------------------------------ */

var wallet = { address: null, chainId: null };

function adena() { return (typeof window !== 'undefined' && window.adena) || null; }

function adenaErrorMessage(err) {
  if (err && err.message) return err.message;
  return String(err);
}

async function connectAdena() {
  var a = adena();
  if (!a) throw new Error('Adena is not installed in this browser.');
  var est = await a.AddEstablish('Matchday Pool');
  if (!est || est.status !== 'success') {
    throw new Error('Adena connection was rejected or failed' + (est && est.message ? ': ' + est.message : ''));
  }
  var acc = await a.GetAccount();
  var data = (acc && acc.data) || {};
  var address = data.address || (data.account && data.account.address) || null;
  if (!address) throw new Error('Adena connected but returned no address.');
  wallet.address = address;
  try {
    var net = await a.GetNetwork();
    wallet.chainId = (net && net.data && (net.data.chainId || net.data.chain_id)) || null;
  } catch (e) { wallet.chainId = null; }
  if (wallet.chainId && wallet.chainId !== CHAIN_ID) {
    try {
      await a.SwitchNetwork(CHAIN_ID);
      wallet.chainId = CHAIN_ID;
    } catch (e) {
      throw new Error('Connected, but Adena is on network "' + wallet.chainId +
        '". Switch it to ' + CHAIN_ID + ' (Onyx testnet) in the wallet, or add the network with RPC ' + RPC_URL + '.');
    }
  }
  return wallet;
}

// One realm call through Adena. sendUgnot is 0 for calls with no coins.
async function adenaCall(funcName, args, sendUgnot) {
  var a = adena();
  if (!a) throw new Error('Adena is not installed in this browser.');
  if (!wallet.address) throw new Error('Connect Adena first.');
  var msg = {
    type: '/vm.m_call',
    value: {
      caller: wallet.address,
      send: sendUgnot ? (sendUgnot + 'ugnot') : '',
      pkg_path: PKG_PATH,
      func: funcName,
      args: args.map(function (x) { return String(x); })
    }
  };
  var res = await a.DoContract({
    messages: [msg],
    gasFee: GAS_FEE_UGNOT,
    gasWanted: GAS_WANTED,
    memo: 'Matchday Pool'
  });
  if (!res || res.status !== 'success') {
    throw new Error('Transaction failed' + (res && res.message ? ': ' + res.message : ' (wallet rejected it or the chain refused it)'));
  }
  return res.data || {};
}

/* ------------------------------------------------------------------ */
/* gnokey commands (exact, copyable — the no-wallet path)              */
/* ------------------------------------------------------------------ */

function gnokeyBase() {
  return 'gnokey maketx call -pkgpath "' + PKG_PATH + '" -gas-fee ' + GAS_FEE_UGNOT +
    'ugnot -gas-wanted ' + GAS_WANTED + ' -chainid ' + CHAIN_ID +
    ' -remote ' + RPC_URL;
}
function cmdCreate(home, away, kickoffUnix) {
  return gnokeyBase() + ' -func "CreateMatch" -args \'"' + home + '"\' -args \'"' + away + '"\' -args ' + kickoffUnix + ' <your-key>';
}
function cmdBet(matchId, outcome, stakeUgnot) {
  return gnokeyBase() + ' -func "PlaceBet" -send ' + stakeUgnot + 'ugnot -args ' + matchId + ' -args ' + outcome + ' <your-key>';
}
function cmdSettle(matchId, result) {
  return gnokeyBase() + ' -func "SettleMatch" -args ' + matchId + ' -args ' + result + ' <your-key>';
}

/* ------------------------------------------------------------------ */
/* DOM rendering (browser only)                                        */
/* ------------------------------------------------------------------ */

var TEAM_RE = /^[A-Za-z0-9 \-\.'&]{1,40}$/;

function statusBadge(statusText) {
  var cls = statusText.indexOf('settled') === 0 ? 'settled'
    : statusText === 'closed' ? 'closed' : 'open';
  return '<span class="badge ' + cls + '">' + esc(statusText) + '</span>';
}

function outcomeBar(label, ugnot, pot) {
  var pct = pot > 0 ? Math.round((ugnot / pot) * 100) : 0;
  return '<div class="outcome-row"><span>' + label + '</span>' +
    '<span class="bar"><span style="width:' + pct + '%"></span></span>' +
    '<span class="amt">' + fmtGnot(ugnot) + ' GNOT <span class="pct">(' + pct + '%)</span></span></div>';
}

function matchCard(m, connectedAddress) {
  var kickoffStr = m.kickoff
    ? m.kickoff.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) + ' (' + esc(m.kickoffText || '') + ')'
    : esc(m.kickoffText || '—');
  var isOpen = m.statusText === 'open';
  var isCreator = connectedAddress && m.creator && connectedAddress === m.creator;
  var betsHtml = m.bets.length
    ? '<ul class="bets">' + m.bets.map(function (b) {
        return '<li><span class="addr">' + esc(shortAddr(b.bettor)) + '</span> — ' + esc(b.outcome) +
          ' — ' + fmtGnot(b.amount) + ' GNOT <span class="raw">(' + fmtUgnot(b.amount) + ')</span></li>';
      }).join('') + '</ul>'
    : '<p class="muted small">No bets yet.</p>';
  var cmd = cmdBet(m.id, 0, 1000000);
  return '<article class="card match" id="match-' + m.id + '">' +
    '<div class="match-head"><h3 class="match-teams">' + esc(m.home) + ' vs ' + esc(m.away) + '</h3>' + statusBadge(m.statusText) + '</div>' +
    '<p class="match-meta muted">Match #' + m.id + ' · Kickoff ' + kickoffStr +
    (m.creator ? ' · Creator <span class="addr">' + esc(shortAddr(m.creator)) + '</span>' : '') + '</p>' +
    '<p class="pot">Pot: <strong>' + fmtGnot(m.pot) + ' GNOT</strong> <span class="raw">(' + fmtUgnot(m.pot) + ')</span></p>' +
    '<div class="outcomes">' +
      outcomeBar('Home win', m.totals.home, m.pot) +
      outcomeBar('Draw', m.totals.draw, m.pot) +
      outcomeBar('Away win', m.totals.away, m.pot) +
    '</div>' + betsHtml +
    '<div class="match-actions">' +
      '<form class="action-form bet-form" data-match="' + m.id + '">' +
        '<label>Outcome <select name="outcome"><option value="0">Home win</option><option value="1">Draw</option><option value="2">Away win</option></select></label>' +
        '<label>Stake (GNOT) <input name="stake" type="number" min="0.000001" step="any" placeholder="0.1" required></label>' +
        '<button class="btn primary" type="submit"' + (isOpen ? '' : ' disabled') + '>Place bet</button>' +
        '<span class="status" role="status"></span>' +
      '</form>' +
      '<form class="action-form settle-form" data-match="' + m.id + '">' +
        '<label>Final result <select name="result"><option value="0">Home win</option><option value="1">Draw</option><option value="2">Away win</option></select></label>' +
        '<button class="btn" type="submit"' + (m.statusText !== 'settled' && isCreator ? '' : ' disabled') + '>Settle match</button>' +
        '<span class="status" role="status"></span>' +
        (m.statusText === 'settled' ? '<span class="muted small">Already settled.</span>'
          : isCreator ? '<span class="muted small">You created this match — you can settle it.</span>'
          : '<span class="muted small">Only the match creator can settle.</span>') +
      '</form>' +
      '<details class="cli"><summary>Or run it with gnokey</summary><pre><code>' + esc(cmd) + '</code></pre>' +
      '<button class="btn small" type="button" data-copy-cmd="' + esc(cmd) + '">Copy command</button></details>' +
    '</div></article>';
}

function renderMatches(matches) {
  var box = document.getElementById('matches');
  if (!matches.length) {
    box.innerHTML = '<p class="muted">No matches yet — create the first one below.</p>';
    return;
  }
  box.innerHTML = matches.map(function (m) { return matchCard(m, wallet.address); }).join('');
  wireMatchForms(matches);
}

function setStatus(el, text, kind) {
  if (!el) return;
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function gnotToUgnot(gnotStr) {
  var g = parseFloat(gnotStr);
  if (!isFinite(g) || g <= 0) throw new Error('Enter a stake above 0 GNOT.');
  var ugnot = Math.round(g * UGNOT_PER_GNOT);
  if (ugnot <= 0) throw new Error('Stake is too small — use at least 0.000001 GNOT.');
  if (ugnot > 1000000000000) throw new Error('Stake is unreasonably large.');
  return ugnot;
}

function wireMatchForms(matches) {
  document.querySelectorAll('.bet-form').forEach(function (form) {
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var statusEl = form.querySelector('.status');
      var btn = form.querySelector('button[type="submit"]');
      var matchId = +form.dataset.match;
      var outcome = +form.querySelector('[name="outcome"]').value;
      var stakeUgnot;
      try { stakeUgnot = gnotToUgnot(form.querySelector('[name="stake"]').value); }
      catch (e) { setStatus(statusEl, e.message, 'err'); return; }
      setStatus(statusEl, 'Waiting for Adena…', '');
      btn.disabled = true;
      try {
        var res = await adenaCall('PlaceBet', [matchId, outcome], stakeUgnot);
        setStatus(statusEl, 'Bet sent ✓' + (res.hash ? ' Tx: ' + res.hash : '') + ' — refreshing…', 'ok');
        setTimeout(refreshMatches, 8000);
      } catch (e) {
        setStatus(statusEl, adenaErrorMessage(e), 'err');
      } finally { btn.disabled = false; }
    });
  });
  document.querySelectorAll('.settle-form').forEach(function (form) {
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var statusEl = form.querySelector('.status');
      var btn = form.querySelector('button[type="submit"]');
      var matchId = +form.dataset.match;
      var result = +form.querySelector('[name="result"]').value;
      setStatus(statusEl, 'Waiting for Adena…', '');
      btn.disabled = true;
      try {
        var res = await adenaCall('SettleMatch', [matchId, result], 0);
        setStatus(statusEl, 'Settled ✓' + (res.hash ? ' Tx: ' + res.hash : '') + ' — refreshing…', 'ok');
        setTimeout(refreshMatches, 8000);
      } catch (e) {
        setStatus(statusEl, adenaErrorMessage(e), 'err');
      } finally { btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-copy-cmd]').forEach(function (btn) {
    btn.addEventListener('click', function () { copyText(btn.dataset.copyCmd, btn); });
  });
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    var old = btn.textContent; btn.textContent = 'Copied ✓';
    setTimeout(function () { btn.textContent = old; }, 1500);
  } catch (e) {
    var ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
    btn.textContent = 'Copied ✓';
    setTimeout(function () { btn.textContent = 'Copy command'; }, 1500);
  }
}

async function refreshMatches() {
  var box = document.getElementById('matches');
  var errEl = document.getElementById('load-error');
  var note = document.getElementById('refresh-note');
  errEl.hidden = true;
  try {
    var matches = await loadMatchesData();
    renderMatches(matches);
    note.textContent = 'Live from the Onyx testnet · updated ' + new Date().toLocaleTimeString('en-GB');
  } catch (e) {
    errEl.hidden = false;
    errEl.textContent = 'Could not load live matches from the testnet RPC: ' + e.message +
      ' — no matches are shown rather than invented ones. You can still see the realm directly: ';
    var a = document.createElement('a');
    a.href = REALM_URL; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'open the live realm page ↗';
    errEl.appendChild(a);
    box.innerHTML = '';
  }
}

function updateCreateCmd() {
  var home = document.getElementById('create-home').value.trim();
  var away = document.getElementById('create-away').value.trim();
  var kickoffVal = document.getElementById('create-kickoff').value;
  var kickoffUnix = kickoffVal ? Math.floor(new Date(kickoffVal).getTime() / 1000) : 0;
  document.getElementById('create-cmd').textContent =
    cmdCreate(home || '<home>', away || '<away>', kickoffUnix || '<kickoff-unix>');
}

function init() {
  var connectBtn = document.getElementById('connect-btn');
  var disconnectBtn = document.getElementById('disconnect-btn');
  var walletStatus = document.getElementById('wallet-status');
  var walletDetail = document.getElementById('wallet-detail');
  var walletError = document.getElementById('wallet-error');

  if (!adena()) {
    walletStatus.textContent = 'Adena wallet not detected in this browser. Install Adena (adena.app) to act from this page — or use the gnokey commands under each form instead.';
  }

  connectBtn.addEventListener('click', async function () {
    walletError.hidden = true;
    connectBtn.disabled = true;
    try {
      var w = await connectAdena();
      walletStatus.textContent = 'Connected ✓';
      walletDetail.hidden = false;
      walletDetail.textContent = 'Address ' + w.address +
        (w.chainId ? ' · network ' + w.chainId : ' · network unknown — make sure Adena is on ' + CHAIN_ID) +
        '. You can now create matches, bet and settle.';
      connectBtn.hidden = true;
      disconnectBtn.hidden = false;
      refreshMatches();
    } catch (e) {
      walletError.hidden = false;
      walletError.textContent = adenaErrorMessage(e);
    } finally { connectBtn.disabled = false; }
  });

  disconnectBtn.addEventListener('click', function () {
    wallet.address = null; wallet.chainId = null;
    walletStatus.textContent = 'Disconnected. Connect Adena to act from this page.';
    walletDetail.hidden = true;
    connectBtn.hidden = false;
    disconnectBtn.hidden = true;
    refreshMatches();
  });

  document.getElementById('refresh-btn').addEventListener('click', refreshMatches);

  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      copyText(document.getElementById(btn.dataset.copy).textContent, btn);
    });
  });

  ['create-home', 'create-away', 'create-kickoff'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', updateCreateCmd);
  });
  updateCreateCmd();

  document.getElementById('create-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var statusEl = document.getElementById('create-status');
    var btn = document.getElementById('create-btn');
    var home = document.getElementById('create-home').value.trim();
    var away = document.getElementById('create-away').value.trim();
    var kickoffVal = document.getElementById('create-kickoff').value;
    try {
      if (!TEAM_RE.test(home)) throw new Error('Home team name is invalid — letters, numbers, spaces and - . \' & only, max 40 characters.');
      if (!TEAM_RE.test(away)) throw new Error('Away team name is invalid — letters, numbers, spaces and - . \' & only, max 40 characters.');
      if (home === away) throw new Error('The two teams must differ.');
      if (!kickoffVal) throw new Error('Pick a kickoff time.');
      var kickoffUnix = Math.floor(new Date(kickoffVal).getTime() / 1000);
      if (kickoffUnix * 1000 <= Date.now()) throw new Error('Kickoff must be in the future.');
      setStatus(statusEl, 'Waiting for Adena…', '');
      btn.disabled = true;
      var res = await adenaCall('CreateMatch', [home, away, kickoffUnix], 0);
      setStatus(statusEl, 'Match created ✓' + (res.hash ? ' Tx: ' + res.hash : '') + ' — refreshing…', 'ok');
      ev.target.reset();
      updateCreateCmd();
      setTimeout(refreshMatches, 8000);
    } catch (e) {
      setStatus(statusEl, adenaErrorMessage(e), 'err');
    } finally { btn.disabled = false; }
  });

  refreshMatches();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseMatchList: parseMatchList, parseMatchDetail: parseMatchDetail,
    parseKickoff: parseKickoff, decodeAminoInt: decodeAminoInt,
    loadMatchesData: loadMatchesData, qrender: qrender, qevalJson: qevalJson,
    cmdCreate: cmdCreate, cmdBet: cmdBet, cmdSettle: cmdSettle,
    PKG_PATH: PKG_PATH, RPC_URL: RPC_URL
  };
}
