// Speech transport is independent of OCR, navigation and the reader UI.
export function speechLanguage(lang = 'en') {
  return ({ iw: 'he', jw: 'jv', tl: 'fil' })[lang] || lang.replace('_', '-');
}

export function matchingVoices(voices, lang) {
  const code = speechLanguage(lang).toLowerCase();
  return voices.filter(v => v.lang.toLowerCase().replace('_', '-').split('-')[0] === code.split('-')[0])
    .sort((a, b) => Number(b.lang.toLowerCase() === code) - Number(a.lang.toLowerCase() === code)
      || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name));
}

// Group adjacent bubbles into rows, then follow the source's reading direction.
// Panel boundaries and speaker identities cannot be inferred from OCR alone.
export function speechItems(blocks, texts, rtl = false) {
  const rows = [];
  for (const item of blocks.map((block, index) => ({ block, index, text: String(texts?.[index] ?? '').trim() }))
    .filter(item => item.text).sort((a, b) => a.block.y - b.block.y)) {
    const { y, h } = item.block;
    const row = rows.find(r => Math.min(r.bottom, y + h) - Math.max(r.top, y) >= Math.min(r.bottom - r.top, h) * .5);
    if (row) { row.items.push(item); row.top = Math.max(row.top, y); row.bottom = Math.min(row.bottom, y + h); }
    else rows.push({ top: y, bottom: y + h, items: [item] });
  }
  return rows.flatMap(row => row.items.sort((a, b) => (a.block.x - b.block.x) * (rtl ? -1 : 1)));
}

export function speechChunks(text, limit = 180) {
  const chars = Array.from(text.replace(/\s+/gu, ' ').trim()), chunks = [];
  while (chars.length) {
    let size = Math.min(limit, chars.length);
    if (size < chars.length) {
      for (let i = size - 1; i >= Math.floor(limit / 2); i--) {
        if (/[\s.!?。！？、,;:]/u.test(chars[i])) { size = i + 1; break; }
      }
    }
    const chunk = chars.splice(0, size).join('').trim();
    if (chunk) chunks.push(chunk);
  }
  return chunks;
}

export function createSpeech({ synth, Utterance, onChange = () => {}, onComplete = () => {} }) {
  let items = [], index = 0, chunk = 0, chunks = [], lang = 'en', voiceURI = '', rate = 1;
  let status = 'idle', error = '', generation = 0, utterance = null, disposed = false;
  let speakTimer = null, cancelledAt = -Infinity;
  const supported = !!(synth && Utterance);
  const state = () => ({ supported, status, error, index, items, lang, item: items[index] || null });
  const emit = () => { if (!disposed) onChange(state()); };
  function cancel() {
    generation++; clearTimeout(speakTimer); speakTimer = null;
    if (utterance) { synth?.cancel(); cancelledAt = Date.now(); }
    utterance = null;
  }
  function speak() {
    if (disposed || !supported || !items.length) return;
    cancel();
    const voices = synth.getVoices();
    const matches = matchingVoices(voices, lang);
    if (voices.length && !matches.length) {
      status = 'error'; error = `No voice for ${lang}. Add a voice for this language in your device settings.`; emit(); return;
    }
    const token = generation;
    const u = utterance = new Utterance(chunks[chunk]);
    u.lang = speechLanguage(lang); u.rate = rate;
    const voice = matches.find(v => v.voiceURI === voiceURI) || matches[0];
    if (voice) u.voice = voice;
    status = 'playing'; error = '';
    u.onend = () => {
      if (disposed || token !== generation) return;
      utterance = null;
      if (++chunk < chunks.length) { speak(); return; }
      if (++index < items.length) { chunk = 0; chunks = speechChunks(items[index].text); speak(); return; }
      index = Math.max(0, items.length - 1); chunk = 0; status = 'ended'; emit(); onComplete();
    };
    u.onerror = event => {
      if (disposed || token !== generation) return;
      utterance = null; status = 'error';
      error = event.error === 'not-allowed' ? 'Tap Play to allow audio.' : 'Speech stopped. Try another voice or tap Play again.';
      emit();
    };
    emit();
    const start = () => {
      speakTimer = null;
      if (disposed || token !== generation) return;
      try { if (status === 'playing' && synth.paused) synth.resume(); synth.speak(u); } catch { u.onerror({ error: 'synthesis-failed' }); }
    };
    // Native cancellation is asynchronous on macOS. Let it settle before a
    // replacement utterance so rapid skip/stop/play cannot leave a silent queue.
    const wait = 60 - (Date.now() - cancelledAt);
    if (wait > 0) speakTimer = setTimeout(start, wait); else start();
  }
  return {
    state,
    load(next, language) { cancel(); items = next; lang = language; index = chunk = 0; chunks = speechChunks(items[0]?.text || ''); status = 'ready'; error = ''; emit(); },
    play() {
      if (status === 'paused' && utterance) { synth.resume(); status = 'playing'; emit(); return; }
      if (status === 'ended') { index = chunk = 0; chunks = speechChunks(items[0]?.text || ''); }
      speak();
    },
    pause() { if (status !== 'playing') return; synth.pause(); status = 'paused'; emit(); },
    stop() { cancel(); index = chunk = 0; chunks = speechChunks(items[0]?.text || ''); status = items.length ? 'ready' : 'idle'; error = ''; emit(); },
    clear() { cancel(); items = []; index = chunk = 0; status = 'idle'; error = ''; emit(); },
    jump(next) {
      if (!items.length) return;
      const wasPlaying = status === 'playing'; cancel();
      index = Math.max(0, Math.min(items.length - 1, next)); chunk = 0; chunks = speechChunks(items[index].text);
      status = 'ready'; error = ''; if (wasPlaying) speak(); else emit();
    },
    configure(options) {
      voiceURI = options.voiceURI ?? voiceURI;
      const value = Number(options.rate ?? rate); rate = Number.isFinite(value) ? Math.max(.5, Math.min(2, value)) : 1;
      if (status === 'playing') speak();
      else if (status === 'paused') { cancel(); status = 'ready'; emit(); }
    },
    dispose() { cancel(); disposed = true; items = []; },
  };
}
