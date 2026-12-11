/* General Trivia Show - standalone static quiz. No runtime network needs except lazy same-origin audio clips. */
(function () {
  'use strict';

  var PACK = window.PACK || { voiced: [], more: [], clips: [], attribution: {} };
  var CLIPS = {};
  (PACK.clips || []).forEach(function (id) { CLIPS[id] = true; });
  var ROUNDS = [
    { name: 'Warm-up', d: 'Easy' },
    { name: 'Head-to-Head', d: 'Medium' },
    { name: 'Expert', d: 'Hard' }
  ];
  var PER_ROUND = 6;
  var PRACTICE_SIZE = 10;
  var AUDIO_CACHE = 'gts-audio-v1';
  var CLIP_WAIT_MS = 1200; // never hold a question up longer than this waiting for a clip
  var LETTERS = ['A', 'B', 'C', 'D'];

  // ---------- storage ----------
  var store = {
    get: function (k, def) { try { var v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  var seen = store.get('gts.seen', {});
  var soundOn = store.get('gts.sound', true);

  // ---------- pure helpers (also used by tests) ----------
  function shuffle(a, rnd) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  // Same wording as the recorded clips: question, then "A. x. B. y. C. z. D. w."
  function spokenText(c) {
    return c.q + ' ' + c.o.map(function (item, i) { return LETTERS[i] + '. ' + String(item).replace(/\.+$/, '') + '.'; }).join(' ');
  }
  // One card per topic for a level; unseen first, bucket resets once exhausted.
  function pickRound(pool, level, seenMap, rnd, size) {
    var cards = pool.filter(function (c) { return c.d === level; });
    var cats = [];
    cards.forEach(function (c) { if (cats.indexOf(c.cat) < 0) cats.push(c.cat); });
    shuffle(cats, rnd);
    var out = [];
    function take(list) {
      var fresh = list.filter(function (c) { return !seenMap[c.id] && out.indexOf(c) < 0; });
      if (!fresh.length) {
        list.forEach(function (c) { if (out.indexOf(c) < 0) delete seenMap[c.id]; });
        fresh = list.filter(function (c) { return out.indexOf(c) < 0; });
      }
      if (!fresh.length) return false;
      var c = fresh[Math.floor(rnd() * fresh.length)];
      seenMap[c.id] = 1; out.push(c);
      return true;
    }
    cats.slice(0, size).forEach(function (cat) { take(cards.filter(function (c) { return c.cat === cat; })); });
    while (out.length < size && out.length < cards.length) { if (!take(cards)) break; }
    return shuffle(out, rnd);
  }
  function buildShow(pool, seenMap, rnd) {
    return ROUNDS.map(function (r) {
      return { name: r.name, d: r.d, cards: pickRound(pool, r.d, seenMap, rnd, PER_ROUND), results: [] };
    }).filter(function (r) { return r.cards.length; });
  }
  function buildPractice(pool, cat, diff, seenMap, rnd) {
    var list = pool.filter(function (c) { return (!cat || c.cat === cat) && (!diff || c.d === diff); });
    var fresh = shuffle(list.filter(function (c) { return !seenMap[c.id]; }), rnd);
    var old = shuffle(list.filter(function (c) { return seenMap[c.id]; }), rnd);
    var cards = fresh.concat(old).slice(0, PRACTICE_SIZE);
    cards.forEach(function (c) { seenMap[c.id] = 1; });
    return cards.length ? [{ name: 'Practice', d: diff || 'Mixed', cards: cards, results: [] }] : [];
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }

  // ---------- audio ----------
  var SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  var player = null, ctx = null, unlocked = false, playToken = 0, blobUrls = {}, pending = {};
  var voiceLog = []; // what was voiced and how ("clip" | "tts" | "none"), for diagnostics/tests

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    try { var AC = window.AudioContext || window.webkitAudioContext; if (AC) { ctx = new AC(); if (ctx.resume) ctx.resume(); } } catch (e) { ctx = null; }
    try { player = new Audio(); player.preload = 'auto'; player.src = SILENT; var p = player.play(); if (p && p.catch) p.catch(function () {}); } catch (e) { player = null; }
    try { if (window.speechSynthesis) { var u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch (e) { /* no TTS */ }
  }
  function stopVoice() {
    playToken++;
    try { if (player) player.pause(); } catch (e) { /* ignore */ }
    try { if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  }
  function pickVoice() {
    try {
      var vs = speechSynthesis.getVoices() || [];
      var prefs = [/^en[-_]AU/i, /^en[-_]GB/i, /^en[-_]NZ/i, /^en/i];
      for (var i = 0; i < prefs.length; i++) {
        var local = vs.filter(function (v) { return prefs[i].test(v.lang) && v.localService; })[0];
        var any = local || vs.filter(function (v) { return prefs[i].test(v.lang); })[0];
        if (any) return any;
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  function tts(text) {
    try {
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { voiceLog.push('none'); return; }
      var u = new SpeechSynthesisUtterance(text);
      var v = pickVoice();
      if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = 'en-AU'; }
      u.rate = 1.15;
      speechSynthesis.speak(u);
      voiceLog.push('tts');
    } catch (e) { voiceLog.push('none'); }
  }
  // Resolve a playable URL for a recorded clip: memory -> Cache Storage -> network (then cached). Null if unavailable.
  function clipUrl(id) {
    if (blobUrls[id]) return Promise.resolve(blobUrls[id]);
    if (pending[id]) return pending[id];
    var url = 'audio/' + id + '.mp3';
    var hasCache = typeof caches !== 'undefined';
    var p = (hasCache ? caches.match(url).catch(function () { return null; }) : Promise.resolve(null)).then(function (hit) {
      if (hit) return hit;
      if (navigator.onLine === false) return null;
      return fetch(url).then(function (res) {
        if (!res || !res.ok) return null;
        if (hasCache) {
          var copy = res.clone();
          caches.open(AUDIO_CACHE).then(function (c) { return c.put(url, copy); }).catch(function () {});
        }
        return res;
      });
    }).then(function (res) {
      if (!res) return null;
      return res.blob().then(function (b) {
        if (!b || b.size < 1000) return null;
        blobUrls[id] = URL.createObjectURL(b);
        return blobUrls[id];
      });
    }).catch(function () { return null; }).then(function (u) { delete pending[id]; return u; });
    pending[id] = p;
    return p;
  }
  function speakCard(c) {
    stopVoice();
    if (!soundOn) return;
    var token = playToken;
    var text = spokenText(c);
    if (!CLIPS[c.id] || !player) { tts(text); return; }
    var settled = false;
    function fallback() { if (settled || token !== playToken) return; settled = true; tts(text); }
    var timer = setTimeout(fallback, CLIP_WAIT_MS);
    clipUrl(c.id).then(function (u) {
      if (settled || token !== playToken) return;
      if (!u) { clearTimeout(timer); fallback(); return; }
      clearTimeout(timer); settled = true;
      try {
        player.src = u; player.currentTime = 0;
        var p = player.play();
        voiceLog.push('clip');
        if (p && p.catch) p.catch(function () { if (token === playToken) { voiceLog.pop(); tts(text); } });
      } catch (e) { tts(text); }
    });
  }
  function prefetch(c) { if (c && CLIPS[c.id] && soundOn) clipUrl(c.id); }
  function tone(freq, start, dur, type, gain) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(gain, ctx.currentTime + start + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(ctx.currentTime + start); o.stop(ctx.currentTime + start + dur + 0.02);
  }
  function sfx(good) {
    try { if (navigator.vibrate) navigator.vibrate(good ? 30 : [50, 40, 50]); } catch (e) { /* optional */ }
    if (!soundOn || !ctx) return;
    try {
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      if (good) { tone(660, 0, 0.11, 'sine', 0.25); tone(990, 0.1, 0.16, 'sine', 0.25); }
      else { tone(196, 0, 0.13, 'square', 0.12); tone(147, 0.13, 0.2, 'square', 0.12); }
    } catch (e) { /* ignore */ }
  }

  // ---------- state + rendering ----------
  var panel = document.getElementById('panel');
  var S = { screen: 'home', mode: null, rounds: [], ri: 0, qi: 0, score: 0, picked: null, practice: { cat: '', diff: '' } };
  var ICON = {
    progress: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M5 12h14M5 18h8"/></svg>',
    trophy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v4M8 20h8"/></svg>',
    replay: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>'
  };
  function allCards() { return PACK.voiced.concat(PACK.more); }
  function cur() { var r = S.rounds[S.ri]; return r && r.cards[S.qi]; }
  function totalAnswered() { return S.rounds.reduce(function (n, r) { return n + r.results.length; }, 0); }
  function totalCards() { return S.rounds.reduce(function (n, r) { return n + r.cards.length; }, 0); }
  function saveSeen() { store.set('gts.seen', seen); }

  function renderHome() {
    S.screen = 'home'; stopVoice();
    var cats = [];
    allCards().forEach(function (c) { if (cats.indexOf(c.cat) < 0) cats.push(c.cat); });
    var at = PACK.attribution || {};
    panel.className = 'home';
    panel.innerHTML =
      '<h1>General Trivia Show</h1>' +
      '<p class="lead">Three rounds, six topics, eighteen questions.</p>' +
      '<div class="stack">' +
        '<button class="primary big" data-act="show">Play Show</button>' +
        (PACK.more.length ? '<button data-act="more">Bonus Rounds</button>' : '') +
        '<details><summary>Practice</summary>' +
          '<div class="row">' +
            '<label>Topic<select id="pcat"><option value="">Any topic</option>' + cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select></label>' +
            '<label>Difficulty<select id="pdiff"><option value="">Any level</option><option>Easy</option><option>Medium</option><option>Hard</option></select></label>' +
          '</div><button data-act="practice" style="width:100%">Start Practice</button>' +
        '</details>' +
        '<button data-act="sound" aria-pressed="' + soundOn + '">Sound: ' + (soundOn ? 'On' : 'Off') + '</button>' +
      '</div>' +
      '<div class="credits">' +
        '<p>Show pack: ' + PACK.voiced.length + ' original questions. More Questions: ' + PACK.more.length + ' questions from the ' +
        '<a href="' + esc(at.url || 'https://opentdb.com') + '" rel="noopener noreferrer" target="_blank">Open Trivia Database</a>, licensed ' +
        '<a href="' + esc(at.licence_url || 'https://creativecommons.org/licenses/by-sa/4.0/') + '" rel="noopener noreferrer" target="_blank">CC BY-SA 4.0</a>; ' +
        'answer order was shuffled and topics regrouped, and that adapted data is shared under the same licence.</p>' +
        '<p>Narration: ' + esc(PACK.voice || 'recorded voice') + ', AI-generated speech (' + (PACK.clips || []).length + ' clips). All playable questions are recorded. Your device voice is only a fallback if a recording cannot load.</p>' +
        '<p>Fact references: OpenStax <i>Anatomy and Physiology 2e</i> (CC BY 4.0) and NASA Solar System Exploration.</p>' +
      '</div>';
    document.getElementById('pcat').value = S.practice.cat;
    document.getElementById('pdiff').value = S.practice.diff;
  }

  function start(mode) {
    unlock();
    var rounds;
    if (mode === 'show') rounds = buildShow(PACK.voiced, seen, Math.random);
    else if (mode === 'more') rounds = buildShow(PACK.more, seen, Math.random);
    else {
      S.practice = { cat: document.getElementById('pcat').value, diff: document.getElementById('pdiff').value };
      rounds = buildPractice(allCards(), S.practice.cat, S.practice.diff, seen, Math.random);
    }
    if (!rounds.length) return;
    saveSeen();
    S.mode = mode; S.rounds = rounds; S.ri = 0; S.qi = 0; S.score = 0;
    renderQuestion(true);
  }

  function renderQuestion(speak) {
    var r = S.rounds[S.ri], c = cur();
    S.screen = 'play'; S.picked = null;
    panel.className = 'play';
    panel.innerHTML =
      '<header>' +
        '<span class="stat" id="progress" aria-label="Question ' + (S.qi + 1) + ' of ' + r.cards.length + '">' + ICON.progress + '<span>' + (S.qi + 1) + '/' + r.cards.length + '</span></span>' +
        '<span class="stat" id="score" aria-label="Score ' + S.score + '">' + ICON.trophy + '<span>' + S.score + '/' + totalAnswered() + '</span></span>' +
        '<button class="replayIcon" data-act="replay" aria-label="Replay question">' + ICON.replay + '</button>' +
      '</header>' +
      '<div class="qarea">' +
        '<h1 id="question">' + esc(c.q) + '</h1>' +
      '</div>' +
      '<div class="controls">' +
        '<div class="answers">' + LETTERS.map(function (L, i) { return '<button class="option ' + L.toLowerCase() + '" data-act="answer" data-i="' + i + '" aria-label="Answer ' + L + '">' + L + '</button>'; }).join('') + '</div>' +
        '<p id="feedback" aria-live="polite"></p>' +
        '<div class="bar"><button class="primary" id="advance" data-act="next" aria-hidden="true" disabled>Next</button></div>' +
      '</div>';
    if (speak) speakCard(c);
    var r2 = S.rounds[S.ri];
    prefetch(r2.cards[S.qi + 1] || (S.rounds[S.ri + 1] && S.rounds[S.ri + 1].cards[0]));
  }

  function answer(i) {
    if (S.screen !== 'play' || S.picked !== null) return;
    var r = S.rounds[S.ri], c = cur(), ok = i === c.a;
    S.picked = i;
    stopVoice();          // nothing is spoken on answering
    sfx(ok);              // only a brief positive/negative sound (+ optional haptic)
    r.results.push(ok);
    if (ok) S.score++;
    var btns = panel.querySelectorAll('button.option');
    for (var k = 0; k < btns.length; k++) {
      btns[k].disabled = true;
      if (k === c.a) btns[k].classList.add('correct');
      else if (k === i) btns[k].classList.add('wrong');
      else btns[k].classList.add('dim');
    }
    var li = panel.querySelector('.choices li[data-i="' + c.a + '"]');
    if (li) li.classList.add('right');
    panel.querySelector('#score span').textContent = S.score + '/' + totalAnswered();
    panel.querySelector('#score').setAttribute('aria-label', 'Score ' + S.score);
    var fb = document.getElementById('feedback');
    fb.className = ok ? 'good' : 'bad';
    fb.textContent = c.o[c.a];
    var adv = document.getElementById('advance');
    adv.disabled = false; adv.setAttribute('aria-hidden', 'false');
    adv.textContent = S.qi + 1 < r.cards.length ? 'Next' : 'Round Summary';
  }

  function next() {
    if (S.screen !== 'play' || S.picked === null) return;
    var r = S.rounds[S.ri];
    if (S.qi + 1 < r.cards.length) { S.qi++; renderQuestion(true); }
    else renderSummary();
  }

  function dots(results) {
    return '<div class="dots">' + results.map(function (ok) { return '<span class="dot ' + (ok ? 'ok' : 'no') + '">' + (ok ? '✓' : '×') + '</span>'; }).join('') + '</div>';
  }
  function roundScore(r) { return r.results.filter(Boolean).length; }

  // Quiet, visual-only round summary. Audio resumes only after the Next Round click.
  function renderSummary() {
    stopVoice();
    var r = S.rounds[S.ri], last = S.ri + 1 >= S.rounds.length;
    if (last) return renderFinal();
    S.screen = 'summary';
    panel.className = 'summary';
    panel.innerHTML =
      '<p class="kicker">' + esc(r.name) + ' complete</p>' +
      '<div class="bigscore" id="roundscore">' + roundScore(r) + '<small> / ' + r.cards.length + '</small></div>' +
      dots(r.results) +
      '<p class="muted" id="running">Total so far: ' + S.score + '</p>' +
      '<div class="stack"><button class="primary big" data-act="nextround">Next Round</button>' +
      '<p class="muted" style="margin:6px 0 0">Up next: ' + esc(S.rounds[S.ri + 1].name) + '</p></div>';
  }
  function renderFinal() {
    stopVoice();
    S.screen = 'final';
    panel.className = 'summary';
    panel.innerHTML =
      '<div class="trophy">' + ICON.trophy + '</div>' +
      '<p class="kicker">Total score</p>' +
      '<div class="bigscore" id="total">' + S.score + '<small> / ' + totalCards() + '</small></div>' +
      '<div class="rounds">' + S.rounds.map(function (r) { return '<div><span>' + esc(r.name) + '</span><span>' + roundScore(r) + ' / ' + r.cards.length + '</span></div>'; }).join('') + '</div>' +
      '<div class="stack"><button class="primary big" data-act="again">Play Again</button><button class="small" data-act="home">Home</button></div>';
  }

  panel.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el || el.disabled) return;
    var act = el.getAttribute('data-act');
    if (act === 'show' || act === 'more' || act === 'practice') start(act);
    else if (act === 'sound') { soundOn = !soundOn; store.set('gts.sound', soundOn); if (!soundOn) stopVoice(); renderHome(); }
    else if (act === 'answer') answer(+el.getAttribute('data-i'));
    else if (act === 'next') next();
    else if (act === 'replay') { unlock(); var c = cur(); if (c) speakCard(c); }
    else if (act === 'nextround') { unlock(); S.ri++; S.qi = 0; renderQuestion(true); }
    else if (act === 'again') {
      if (S.mode === 'practice') { var rs = buildPractice(allCards(), S.practice.cat, S.practice.diff, seen, Math.random); if (rs.length) { saveSeen(); S.rounds = rs; S.ri = 0; S.qi = 0; S.score = 0; renderQuestion(true); } }
      else start(S.mode);
    }
    else if (act === 'home') renderHome();
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden) stopVoice(); });
  try { if (window.speechSynthesis && speechSynthesis.getVoices) speechSynthesis.getVoices(); } catch (e) { /* warm voice list */ }

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  // Diagnostics hook used by the automated checks; harmless in production.
  window.__quiz = {
    state: S, rounds: ROUNDS, voiceLog: voiceLog, clips: CLIPS,
    spokenText: spokenText, pickRound: pickRound, buildShow: buildShow, buildPractice: buildPractice,
    isSoundOn: function () { return soundOn; }
  };

  renderHome();
})();
