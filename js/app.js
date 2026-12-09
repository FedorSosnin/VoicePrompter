(() => {
  const defaultScript = `Welcome to VoicePrompter.

Paste your own script by clicking Edit Script.

When you press Start Listening, the teleprompter listens through your microphone and follows the words you are saying.

It does not simply scroll at a fixed speed. Instead, it searches ahead in your script, finds the phrase you are currently speaking, and moves that phrase toward the guide line.

Speak naturally. Small changes in wording are okay, but staying close to the script will give the most accurate results.

Use the manual play mode as a backup, adjust the font size for your camera distance, and enable mirror mode when using reflective teleprompter glass.`;

  const els = {
    stage: document.getElementById('stage'),
    script: document.getElementById('script'),
    editor: document.getElementById('editor'),
    scriptInput: document.getElementById('scriptInput'),
    editBtn: document.getElementById('editBtn'),
    closeEditor: document.getElementById('closeEditor'),
    saveBtn: document.getElementById('saveBtn'),
    clearBtn: document.getElementById('clearBtn'),
    listenBtn: document.getElementById('listenBtn'),
    resetBtn: document.getElementById('resetBtn'),
    fontSize: document.getElementById('fontSize'),
    lineHeight: document.getElementById('lineHeight'),
    followStrength: document.getElementById('followStrength'),
    mirrorBtn: document.getElementById('mirrorBtn'),
    toolbar: document.getElementById('toolbar'),
    mobileMenuBtn: document.getElementById('mobileMenuBtn'),
    mobileMenuClose: document.getElementById('mobileMenuClose'),
    mobileMenuOverlay: document.getElementById('mobileMenuOverlay'),
    manualSpeed: document.getElementById('manualSpeed'),
    manualBtn: document.getElementById('manualBtn'),
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    toast: document.getElementById('toast')
  };

  const noSleep = typeof window.NoSleep === 'function' ? new window.NoSleep() : null;
  let noSleepEnabled = false;

  let wakeLock = null;
  let wantWake = false;

  async function requestWakeLock() {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      return true;
    } catch (_) {
      wakeLock = null;
      return false;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (wantWake && !wakeLock && document.visibilityState === 'visible' && 'wakeLock' in navigator) requestWakeLock();
  });

  function enableNoSleep() {
    wantWake = true;
    if ('wakeLock' in navigator) {
      if (!wakeLock) requestWakeLock().then(ok => { if (!ok) enableNoSleepVideo(); });
      return;
    }
    enableNoSleepVideo();
  }

  function enableNoSleepVideo() {
    if (!noSleep || noSleepEnabled) return;
    try {
      const result = noSleep.enable();
      noSleepEnabled = true;
      if (result && typeof result.catch === 'function') {
        result.catch(() => { noSleepEnabled = false; });
      }
    } catch (_) {
      noSleepEnabled = false;
    }
  }

  function disableNoSleep() {
    wantWake = false;
    if (wakeLock) { try { wakeLock.release(); } catch (_) {} wakeLock = null; }
    if (!noSleep || !noSleepEnabled) return;
    try { noSleep.disable(); } catch (_) {}
    noSleepEnabled = false;
  }

  const state = {
    rawScript: localStorage.getItem('voiceprompter-script') || defaultScript,
    tokens: [],
    normalizedTokens: [],
    currentIndex: 0,
    recognition: null,
    listening: false,
    restartRecognition: false,
    manualPlaying: false,
    manualFrame: null,
    lastFrameTime: 0,
    spokenTrail: [],
    lastMatchedIndex: 0,
    restartFailures: 0,
    manualPos: 0
  };

  // One scroll animation for the whole app (no stacked smooth scrolls).
  const scroller = { target: null, frame: null, last: 0 };

  function maxScroll() {
    return Math.max(0, els.stage.scrollHeight - els.stage.clientHeight);
  }

  function scrollStep(now) {
    if (scroller.target === null) { scroller.frame = null; return; }
    const dt = scroller.last ? Math.min(0.1, (now - scroller.last) / 1000) : 1 / 60;
    scroller.last = now;
    const rate = Number(els.followStrength.value) * 10;
    const current = els.stage.scrollTop;
    const diff = scroller.target - current;
    if (Math.abs(diff) < 0.5) {
      els.stage.scrollTop = scroller.target;
      scroller.target = null;
      scroller.frame = null;
      return;
    }
    els.stage.scrollTop = current + diff * (1 - Math.exp(-dt * rate));
    scroller.frame = requestAnimationFrame(scrollStep);
  }

  function followScrollBy(delta) {
    const base = scroller.target === null ? els.stage.scrollTop : scroller.target;
    scroller.target = Math.max(0, Math.min(maxScroll(), base + delta));
    if (!scroller.frame) {
      scroller.last = 0;
      scroller.frame = requestAnimationFrame(scrollStep);
    }
  }

  function cancelFollowScroll() {
    scroller.target = null;
    if (scroller.frame) cancelAnimationFrame(scroller.frame);
    scroller.frame = null;
  }

  function normalizeWord(word) {
    return word
      .toLowerCase()
      .replace(/[’']/g, '')
      .replace(/[^a-z0-9]+/g, '');
  }

  function tokenize(text) {
    return text.match(/\S+|\s+/g) || [];
  }

  function renderScript() {
    const pieces = tokenize(state.rawScript);
    state.tokens = [];
    state.normalizedTokens = [];
    els.script.innerHTML = '';

    pieces.forEach(piece => {
      if (/^\s+$/.test(piece)) {
        els.script.appendChild(document.createTextNode(piece));
        return;
      }
      const span = document.createElement('span');
      span.className = 'word upcoming';
      span.textContent = piece;
      span.dataset.wordIndex = state.tokens.length;
      els.script.appendChild(span);
      state.tokens.push(span);
      state.normalizedTokens.push(normalizeWord(piece));
    });

    state.currentIndex = 0;
    state.lastMatchedIndex = 0;
    applyClasses(-1, 0);
  }

  function classFor(i, index) {
    const before = Math.max(0, index - 8);
    return 'word ' + (i < before ? 'past' : i === index ? 'current' : 'upcoming');
  }

  // Only touch the few words whose look actually changes.
  function applyClasses(oldIndex, newIndex) {
    const tokens = state.tokens;
    if (oldIndex < 0) {
      for (let i = 0; i < tokens.length; i++) tokens[i].className = classFor(i, newIndex);
      return;
    }
    const oldBefore = Math.max(0, oldIndex - 8);
    const newBefore = Math.max(0, newIndex - 8);
    const lo = Math.min(oldBefore, newBefore);
    const hi = Math.max(oldBefore, newBefore);
    for (let i = lo; i < hi && i < tokens.length; i++) tokens[i].className = classFor(i, newIndex);
    if (tokens[oldIndex]) tokens[oldIndex].className = classFor(oldIndex, newIndex);
    if (tokens[newIndex]) tokens[newIndex].className = classFor(newIndex, newIndex);
  }

  function setCurrentIndex(index, shouldScroll = true) {
    index = Math.max(0, Math.min(index, state.tokens.length - 1));
    const oldIndex = state.currentIndex;
    state.currentIndex = index;
    state.lastMatchedIndex = Math.max(state.lastMatchedIndex, index);
    if (oldIndex !== index) applyClasses(oldIndex, index);

    if (shouldScroll && state.tokens[index]) {
      const token = state.tokens[index];
      const stageRect = els.stage.getBoundingClientRect();
      const tokenRect = token.getBoundingClientRect();
      const desiredY = stageRect.top + stageRect.height * 0.42;
      // Where the word will be once the scroll already under way finishes.
      const pending = scroller.target === null ? 0 : scroller.target - els.stage.scrollTop;
      followScrollBy(tokenRect.top - pending - desiredY);
    }
  }

  function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length > 4 && b.length > 4 && (a.startsWith(b) || b.startsWith(a))) return 0.82;

    const max = Math.max(a.length, b.length);
    const min = Math.min(a.length, b.length);
    if (min / max < 0.55) return 0;

    let matches = 0;
    const used = new Set();
    for (const ch of a) {
      for (let i = 0; i < b.length; i++) {
        if (!used.has(i) && b[i] === ch) {
          matches++;
          used.add(i);
          break;
        }
      }
    }
    return matches / max;
  }

  function getVisibleWordRange() {
    const stageRect = els.stage.getBoundingClientRect();
    const topLimit = stageRect.top + 8;
    const bottomLimit = stageRect.bottom - 8;
    const tokens = state.tokens;
    let first = null;
    let last = null;

    // Words are in reading order, so their tops only go down: binary search.
    let lo = 0, hi = tokens.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tokens[mid].getBoundingClientRect().bottom >= topLimit) { found = mid; hi = mid - 1; }
      else lo = mid + 1;
    }
    if (found !== -1 && tokens[found].getBoundingClientRect().top <= bottomLimit) {
      first = found;
      lo = found; hi = tokens.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (tokens[mid].getBoundingClientRect().top <= bottomLimit) { last = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
    }

    if (first === null) {
      first = state.currentIndex;
      last = Math.min(state.tokens.length - 1, state.currentIndex + 10);
    }

    return { first, last };
  }

  function findBestMatch(spokenWords) {
    const clean = spokenWords.map(normalizeWord).filter(Boolean);
    if (!clean.length) return null;

    const visible = getVisibleWordRange();
    const phrase = clean.slice(-5);

    // Only consider words that are already visible and close to the current position.
    const start = Math.max(state.currentIndex - 2, visible.first);
    const end = Math.min(
      state.normalizedTokens.length,
      visible.last + 1,
      state.currentIndex + 18
    );

    let best = { score: 0, index: state.currentIndex };

    for (let candidate = start; candidate < end; candidate++) {
      let score = 0;
      let comparisons = 0;

      for (let offset = 0; offset < phrase.length; offset++) {
        const scriptIndex = candidate - phrase.length + 1 + offset;
        if (scriptIndex < start || scriptIndex >= end) continue;
        const s = similarity(phrase[offset], state.normalizedTokens[scriptIndex]);
        score += s * (0.8 + offset / phrase.length);
        comparisons++;
      }

      if (comparisons) score /= comparisons;

      // Strongly prefer the next few words over farther visible duplicates.
      const forwardDistance = candidate - state.currentIndex;
      if (forwardDistance < 0) score -= 0.18;
      else score -= Math.min(forwardDistance * 0.018, 0.22);

      if (score > best.score) best = { score, index: candidate };
    }

    return best.score >= 0.48 ? best : null;
  }

  function handleTranscript(text, isFinal) {
    // iOS Safari resends everything said so far; only the last words matter.
    if (text.length > 240) text = text.slice(-240).replace(/^\S*\s/, '');
    const words = text.trim().split(/\s+/).filter(Boolean).slice(-14);
    if (!words.length) return;

    if (isFinal) {
      state.spokenTrail.push(...words);
      state.spokenTrail = state.spokenTrail.slice(-14);
    }

    const working = [...state.spokenTrail, ...words].slice(-14);
    const result = findBestMatch(working);

    if (result) {
      // Advance only a small amount at a time, and move to the word after the one just spoken.
      const cappedIndex = Math.min(result.index, state.currentIndex + 6);
      const nextIndex = Math.min(state.tokens.length - 1, Math.max(state.currentIndex, cappedIndex + 1));
      if (nextIndex > state.currentIndex) {
        setCurrentIndex(nextIndex, true);
      }
      const status = `Following: “${words.slice(-4).join(' ')}”`;
      if (els.statusText.textContent !== status) els.statusText.textContent = status;
    }
  }

  // ---- Diagnostics: only when the address ends in #diag ----
  const diag = (() => {
    if (!/diag/.test(location.hash)) return null;
    const t0 = performance.now();
    const lines = [];
    const counts = {};
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:200;left:6px;right:6px;top:env(safe-area-inset-top,0);max-height:46vh;overflow:auto;background:rgba(0,0,0,.86);color:#9f9;font:11px/1.3 ui-monospace,Menlo,monospace;padding:6px 8px;border-radius:8px;white-space:pre-wrap;pointer-events:auto';
    const head = document.createElement('div');
    const btn = document.createElement('button');
    btn.textContent = 'Copy log';
    btn.style.cssText = 'min-height:0;width:auto;padding:3px 8px;font-size:11px;float:right';
    btn.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(head.textContent + '\n' + lines.join('\n')).then(() => toast('Log copied')); };
    const body = document.createElement('div');
    box.append(btn, head, body);
    document.body.appendChild(box);
    const t = () => ((performance.now() - t0) / 1000).toFixed(2);
    let maxGap = 0, longFrames = 0;
    function paintHead() {
      head.textContent = navigator.userAgent.replace(/^Mozilla\/5.0 /, '') + '\n' +
        Object.entries(counts).map(([k, v]) => k + ':' + v).join('  ') +
        `\nworst frame ${Math.round(maxGap)}ms, frames>250ms: ${longFrames}, words: ${state.tokens.length}`;
    }
    function log(msg) {
      lines.push(t() + ' ' + msg);
      if (lines.length > 60) lines.shift();
      body.textContent = lines.slice().reverse().join('\n');
      paintHead();
    }
    function count(k) { counts[k] = (counts[k] || 0) + 1; }
    let last = performance.now();
    (function frame(now) {
      const gap = now - last; last = now;
      if (gap > maxGap) maxGap = gap;
      if (gap > 250 && document.visibilityState === 'visible') { longFrames++; log(`FREEZE ${Math.round(gap)}ms`); }
      requestAnimationFrame(frame);
    })(last);
    setInterval(paintHead, 1000);
    paintHead();
    return { log, count };
  })();

  const pendingSpeech = { interim: '', final: '', frame: null };
  function flushSpeech() {
    pendingSpeech.frame = null;
    const { interim, final } = pendingSpeech;
    pendingSpeech.interim = '';
    pendingSpeech.final = '';
    if (!state.listening && !state.restartRecognition) return;
    if (final) handleTranscript(final, true);
    if (interim) handleTranscript(interim, false);
  }

  function setupRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return null;

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      state.listening = true;
      state.sessionStart = performance.now();
      state.sessionHeard = false;
      state.sessionError = '';
      els.listenBtn.textContent = 'Stop Listening';
      els.listenBtn.classList.add('active');
      els.statusDot.classList.add('listening');
      els.statusText.textContent = 'Listening…';
    };

    if (diag) {
      ['start', 'end', 'audiostart', 'audioend', 'soundstart', 'soundend', 'speechstart', 'speechend', 'nomatch'].forEach(type =>
        recognition.addEventListener(type, () => { diag.count(type); diag.log(type); }));
      recognition.addEventListener('error', e => { diag.count('error'); diag.log('error ' + e.error + (e.message ? ' ' + e.message : '')); });
      recognition.addEventListener('result', e => {
        diag.count('result');
        const r = e.results[e.results.length - 1];
        diag.log(`result idx=${e.resultIndex}/${e.results.length} final=${r.isFinal} len=${r[0].transcript.length} "${r[0].transcript.slice(-40)}"`);
      });
    }

    recognition.onresult = event => {
      const h0 = performance.now();
      state.restartFailures = 0;
      state.sessionHeard = true;
      let interim = '';
      let finalText = '';
      // Only the last few results matter; iOS can keep hundreds in the list.
      for (let i = Math.max(event.resultIndex, event.results.length - 6); i < event.results.length; i++) {
        let transcript = event.results[i][0].transcript;
        if (transcript.length > 240) transcript = transcript.slice(-240);
        if (event.results[i].isFinal) finalText += transcript + ' ';
        else interim += transcript + ' ';
      }
      // Do the real work at most once per screen frame, however fast results arrive.
      if (finalText) pendingSpeech.final = (pendingSpeech.final + finalText).slice(-240);
      if (interim) pendingSpeech.interim = interim;
      if (!pendingSpeech.frame) pendingSpeech.frame = requestAnimationFrame(flushSpeech);
      if (diag) { const ms = performance.now() - h0; if (ms > 8) diag.log(`slow handler ${ms.toFixed(0)}ms`); }
    };

    recognition.onerror = event => {
      state.sessionError = event.error + ' ' + (event.message || '');
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        state.restartRecognition = false;
        stopListening();
        toast('Microphone permission was denied.');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        els.statusText.textContent = `Speech error: ${event.error}`;
      }
    };

    recognition.onend = () => {
      state.listening = false;
      // iOS's speech service can fail the moment it starts (Siri/Dictation error),
      // and every retry then hangs Safari for 20-40 s. Never retry that: stop and say why.
      const failedInstantly = state.restartRecognition && !state.sessionHeard && state.sessionError &&
        !/^no-speech/.test(state.sessionError) && performance.now() - (state.sessionStart || 0) < 3000;
      if (failedInstantly) {
        if (diag) diag.log('instant failure, not restarting: ' + state.sessionError);
        const code = (state.sessionError.match(/error (\d+)/) || [])[1];
        stopListening();
        els.statusText.textContent = 'Speech recognition failed' + (code ? ` (iOS error ${code})` : '');
        toast(isIOS
          ? 'iPhone speech recognition is not working (Siri/Dictation). Try Settings > General > Keyboard > Dictation off and on, or use Manual Play.'
          : 'Speech recognition stopped working. Use Manual Play or try again.', 9000);
        return;
      }
      if (state.restartRecognition) {
        const delay = Math.min(250 * Math.pow(2, state.restartFailures), 4000);
        state.restartFailures++;
        if (diag) diag.log(`restart in ${delay}ms`);
        setTimeout(() => {
          if (!state.restartRecognition) return;
          const s0 = performance.now();
          try { recognition.start(); } catch (err) { if (diag) diag.log('start() threw ' + err.name); }
          if (diag) diag.log(`start() took ${(performance.now() - s0).toFixed(0)}ms`);
        }, delay);
      } else {
        els.listenBtn.textContent = 'Start Listening';
        els.listenBtn.classList.remove('active');
        els.statusDot.classList.remove('listening');
        els.statusText.textContent = 'Ready';
      }
    };

    return recognition;
  }

  function startListening() {
    enableNoSleep();
    stopManual();
    if (!state.recognition) state.recognition = setupRecognition();
    if (!state.recognition) {
      toast(isIOS ? 'Voice recognition is unavailable in this Safari version. Update iOS or use Manual Play.' : 'Speech recognition is not available in this browser. Try Chrome, Edge, or Safari.');
      els.statusText.textContent = 'Speech recognition unavailable';
      disableNoSleep();
      return;
    }
    state.restartRecognition = true;
    state.restartFailures = 0;
    state.spokenTrail = [];
    try { state.recognition.start(); }
    catch (_) { /* already starting */ }
  }

  function stopListening() {
    disableNoSleep();
    state.restartRecognition = false;
    if (state.recognition) {
      try { state.recognition.stop(); } catch (_) {}
    }
    state.listening = false;
    els.listenBtn.textContent = 'Start Listening';
    els.listenBtn.classList.remove('active');
    els.statusDot.classList.remove('listening');
    els.statusText.textContent = 'Ready';
  }

  function manualLoop(timestamp) {
    if (!state.manualPlaying) return;
    if (!state.lastFrameTime) state.lastFrameTime = timestamp;
    const delta = (timestamp - state.lastFrameTime) / 1000;
    state.lastFrameTime = timestamp;
    const speed = Number(els.manualSpeed.value);
    // If the user dragged the text, carry on from where they left it.
    if (Math.abs(els.stage.scrollTop - state.manualPos) > 2) state.manualPos = els.stage.scrollTop;
    state.manualPos = Math.min(maxScroll(), state.manualPos + speed * Math.min(delta, 0.25));
    els.stage.scrollTop = state.manualPos;
    state.manualFrame = requestAnimationFrame(manualLoop);
  }

  function startManual() {
    stopListening();
    cancelFollowScroll();
    state.manualPlaying = true;
    state.lastFrameTime = 0;
    state.manualPos = els.stage.scrollTop;
    els.manualBtn.textContent = 'Pause Manual';
    els.manualBtn.classList.add('active');
    els.statusText.textContent = 'Manual scrolling';
    state.manualFrame = requestAnimationFrame(manualLoop);
  }

  function stopManual() {
    state.manualPlaying = false;
    els.manualBtn.textContent = 'Manual Play';
    els.manualBtn.classList.remove('active');
    if (state.manualFrame) cancelAnimationFrame(state.manualFrame);
    state.manualFrame = null;
    state.lastFrameTime = 0;
  }

  function reset() {
    stopManual();
    stopListening();
    state.spokenTrail = [];
    state.lastMatchedIndex = 0;
    cancelFollowScroll();
    els.stage.scrollTop = 0;
    setCurrentIndex(0, false);
  }

  function toast(message, ms = 2400) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => els.toast.classList.remove('show'), ms);
  }

  els.editBtn.onclick = () => {
    els.scriptInput.value = state.rawScript;
    els.editor.classList.add('open');
    els.scriptInput.focus();
  };
  els.closeEditor.onclick = () => els.editor.classList.remove('open');
  els.clearBtn.onclick = () => els.scriptInput.value = '';
  els.saveBtn.onclick = () => {
    const text = els.scriptInput.value.trim();
    if (!text) return toast('Paste a script first.');
    state.rawScript = text;
    localStorage.setItem('voiceprompter-script', text);
    cancelFollowScroll();
    renderScript();
    els.stage.scrollTop = 0;
    els.editor.classList.remove('open');
    toast('Script loaded.');
  };

  els.listenBtn.onclick = () => state.listening || state.restartRecognition ? stopListening() : startListening();
  els.resetBtn.onclick = reset;
  els.manualBtn.onclick = () => state.manualPlaying ? stopManual() : startManual();

  els.fontSize.oninput = () => document.documentElement.style.setProperty('--font-size', `${els.fontSize.value}px`);
  els.lineHeight.oninput = () => document.documentElement.style.setProperty('--line-height', (els.lineHeight.value / 100).toFixed(2));

  els.mirrorBtn.onclick = () => {
    els.stage.classList.toggle('mirror');
    els.mirrorBtn.classList.toggle('active');
  };

  function setMobileMenu(open) {
    els.toolbar.classList.toggle('open', open);
    els.mobileMenuOverlay.classList.toggle('open', open);
    els.mobileMenuBtn.setAttribute('aria-expanded', String(open));
  }

  els.mobileMenuBtn.onclick = () => setMobileMenu(true);
  els.mobileMenuClose.onclick = () => setMobileMenu(false);
  els.mobileMenuOverlay.onclick = () => setMobileMenu(false);

  els.toolbar.addEventListener('click', event => {
    if (window.matchMedia('(hover: none), (pointer: coarse)').matches && event.target.matches('button:not(#mobileMenuClose)')) {
      setMobileMenu(false);
    }
  });


  document.addEventListener('keydown', event => {
    if (els.editor.classList.contains('open')) {
      if (event.key === 'Escape') els.editor.classList.remove('open');
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      state.listening || state.restartRecognition ? stopListening() : startListening();
    }
    if (event.key.toLowerCase() === 'r') reset();
    if (event.key.toLowerCase() === 'm') els.mirrorBtn.click();
    if (event.key === 'ArrowDown') els.stage.scrollBy({ top: 80, behavior: 'smooth' });
    if (event.key === 'ArrowUp') els.stage.scrollBy({ top: -80, behavior: 'smooth' });
  });

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

  if (!window.isSecureContext && location.protocol !== 'file:') {
    els.statusText.textContent = 'HTTPS required for microphone access';
    setTimeout(() => toast('Microphone access requires an HTTPS-hosted page.'), 500);
  } else if (isIOS && isSafari) {
    els.statusText.textContent = 'Ready for iOS Safari';
  }

  els.stage.addEventListener('touchstart', cancelFollowScroll, { passive: true });
  els.stage.addEventListener('wheel', cancelFollowScroll, { passive: true });

  if (location.hash === '#debug') window.__vp = { handleTranscript, state };

  renderScript();
})();
