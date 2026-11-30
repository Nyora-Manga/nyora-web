import { el, btn, modal } from '../../core/ui.js';
import { createSpeech, matchingVoices, speechItems } from './speech.js';

export function createReadAloud({ getPage, prepare, advance, onActivity, onState, prefs = {}, save }) {
  let key = '', request = 0, busy = false, message = '', disposed = false;
  let panel = null, closePanel = null, clearHighlight = () => {};
  const synth = window.speechSynthesis;
  const options = { rate: Number(prefs.rate) || 1, voiceURI: prefs.voiceURI || '', continuous: prefs.continuous !== false };
  const speech = createSpeech({ synth, Utterance: window.SpeechSynthesisUtterance, onChange: update, onComplete: complete });
  speech.configure(options);
  function persist() { save({ ...options }); }
  function progress(p) {
    if (!p) return;
    message = p.label || ({ queued: 'Waiting to read text…', detect: 'Finding text…', ocr: 'Reading text…', translate: 'Translating…', refine: 'Refining translation…' })[p.stage] || 'Preparing text…';
    if (p.stage === 'download') {
      if (Number.isFinite(p.pct)) message += ` ${p.pct}%`;
      if (p.total > 0) message += ` · ${((p.loaded || 0) / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(1)} MB`;
    } else if (p.stage === 'ocr' && p.total) message += ` ${p.done}/${p.total}`;
    update();
  }
  async function prepareCurrent(autoplay = false) {
    const page = getPage();
    if (disposed || !page?.url || busy) return;
    onActivity(); speech.clear(); key = page.key;
    const token = ++request;
    busy = true; message = 'Preparing text…'; update();
    const active = () => !disposed && token === request && getPage()?.key === page.key;
    try {
      const result = await prepare(page, p => { if (active()) progress(p); }, active);
      if (!active()) return;
      busy = false;
      const items = speechItems(result.blocks, result.texts, result.rtl);
      message = items.length ? 'Ready to read' : 'No readable text found on this page.';
      speech.load(items, result.lang);
      refreshVoices();
      if (autoplay && items.length) speech.play();
      else if (autoplay && options.continuous) complete();
    } catch (error) {
      if (!active()) return;
      busy = false; message = error?.name === 'AbortError' ? 'Preparation stopped. Try again.' : `Could not read this page: ${error?.message || error}`;
      update();
    }
  }
  function complete() {
    if (disposed || !options.continuous || document.hidden) return;
    // advance() updates reader position synchronously; syncPage clears the old job.
    if (advance()) prepareCurrent(true);
  }
  function stop() { request++; busy = false; message = ''; speech.stop(); }
  function syncPage() {
    const next = getPage()?.key || '';
    if (next === key) return;
    request++; busy = false; key = next; message = ''; speech.clear();
  }
  function highlight(item) {
    clearHighlight(); clearHighlight = () => {};
    if (!item) return;
    const img = getPage()?.img;
    if (!img?.isConnected || !img.naturalWidth) return;
    const box = el('div', { class: 'reader-speech-highlight', 'aria-hidden': 'true' });
    const parent = img.closest('.reader-slide') || img.parentElement;
    parent.appendChild(box);
    function position() {
      const b = item.block;
      box.style.left = (img.offsetLeft + b.x / img.naturalWidth * img.offsetWidth) + 'px';
      box.style.top = (img.offsetTop + b.y / img.naturalHeight * img.offsetHeight) + 'px';
      box.style.width = (b.w / img.naturalWidth * img.offsetWidth) + 'px';
      box.style.height = (b.h / img.naturalHeight * img.offsetHeight) + 'px';
    }
    const ro = new ResizeObserver(position); ro.observe(img); ro.observe(parent);
    const scroller = img.closest('.reader');
    scroller?.addEventListener('scroll', position, { passive: true });
    position();
    clearHighlight = () => { ro.disconnect(); scroller?.removeEventListener('scroll', position); box.remove(); };
  }
  function update(state = speech.state()) {
    if (disposed) return;
    const playing = state.status === 'playing', paused = state.status === 'paused';
    highlight(playing || paused ? state.item : null);
    onState(playing || paused || busy);
    if (!panel?.root.isConnected) return;
    panel.status.textContent = !state.supported ? 'Read aloud is not supported in this browser.'
      : busy ? message : state.error || (playing ? 'Reading aloud…' : paused ? 'Paused' : state.status === 'ended' ? 'Page finished' : message) || (state.items.length ? 'Ready to read' : 'Prepare this page to read it aloud.');
    panel.play.textContent = playing ? 'Pause' : paused ? 'Resume' : 'Play';
    panel.play.disabled = busy || !state.supported || !state.items.length;
    panel.prepare.disabled = busy || !state.supported;
    panel.stop.disabled = !busy && !playing && !paused;
    panel.prev.disabled = busy || !state.items.length || state.index === 0;
    panel.next.disabled = busy || !state.items.length || state.index >= state.items.length - 1;
    panel.position.textContent = state.items.length ? `Bubble ${state.index + 1} of ${state.items.length}` : '';
    if (panel.items !== state.items) {
      panel.items = state.items;
      panel.transcript.replaceChildren(...state.items.map((item, index) => el('button', {
        type: 'button', dir: 'auto', class: 'speech-line', onClick: () => speech.jump(index),
        'aria-label': `Read from bubble ${index + 1}: ${item.text}`,
      }, item.text)));
    }
    [...panel.transcript.children].forEach((node, i) => {
      node.classList.toggle('current', i === state.index);
      if (i === state.index) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current');
    });
  }
  function refreshVoices() {
    if (!panel?.root.isConnected) return;
    const voices = matchingVoices(synth?.getVoices() || [], speech.state().lang);
    panel.voice.replaceChildren(el('option', { value: '' }, 'Automatic voice'),
      ...voices.map(v => el('option', { value: v.voiceURI }, `${v.name} · ${v.lang}`)));
    panel.voice.value = voices.some(v => v.voiceURI === options.voiceURI) ? options.voiceURI : '';
  }
  function open() {
    if (disposed) return;
    syncPage(); closePanel?.();
    const status = el('p', { class: 'speech-status', role: 'status', 'aria-live': 'polite' });
    const voice = el('select', { 'aria-label': 'Voice', onChange: () => { options.voiceURI = voice.value; speech.configure(options); persist(); } });
    const speed = el('select', { 'aria-label': 'Speech speed', onChange: () => { options.rate = Number(speed.value); speech.configure(options); persist(); } },
      ...[.5, .75, 1, 1.25, 1.5, 1.75, 2].map(rate => el('option', { value: String(rate) }, `${rate}×`)));
    speed.value = String(options.rate);
    const continuous = el('input', { type: 'checkbox', onChange: () => { options.continuous = continuous.checked; persist(); } });
    continuous.checked = options.continuous;
    const play = btn('Play', { primary: true, onClick: () => {
      message = ''; onActivity(); if (speech.state().status === 'playing') speech.pause(); else speech.play();
    } });
    const prepareButton = btn('Prepare page', { onClick: () => prepareCurrent() });
    const stopButton = btn('Stop', { onClick: stop });
    const prev = btn('Previous', { onClick: () => speech.jump(speech.state().index - 1) });
    const next = btn('Next', { onClick: () => speech.jump(speech.state().index + 1) });
    prev.setAttribute('aria-label', 'Previous bubble'); next.setAttribute('aria-label', 'Next bubble');
    const position = el('span', { class: 'speech-position' });
    const transcript = el('div', { class: 'speech-transcript', role: 'group', 'aria-label': 'Page text' });
    const root = el('div', { class: 'read-aloud' },
      el('p', { class: 'speech-description' }, 'Reads translated text when translation is on, otherwise the original text. Preparing a page may download the text recognition model.'),
      status, el('div', { class: 'speech-controls' }, prepareButton, play, stopButton),
      el('div', { class: 'speech-fields' }, el('label', null, 'Voice', voice), el('label', null, 'Speed', speed)),
      el('label', { class: 'speech-continuous' }, continuous, 'Continue through this chapter'),
      el('div', { class: 'speech-navigation' }, prev, position, next), transcript,
      el('p', { class: 'speech-note' }, 'Keep Nyora open while listening. Voices depend on your device; bubble order is estimated from the page.'),
    );
    panel = { root, status, voice, play, stop: stopButton, prepare: prepareButton, prev, next, position, transcript };
    closePanel = modal({ title: 'Read aloud', body: root });
    update(); refreshVoices();
  }
  function hidden() { if (document.hidden) stop(); }
  synth?.addEventListener('voiceschanged', refreshVoices);
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('pagehide', stop);
  return {
    open, syncPage, stop,
    reset() { stop(); key = ''; speech.clear(); },
    active: () => busy || ['playing', 'paused'].includes(speech.state().status),
    dispose() {
      stop(); disposed = true; speech.dispose(); clearHighlight(); closePanel?.();
      synth?.removeEventListener('voiceschanged', refreshVoices);
      document.removeEventListener('visibilitychange', hidden); window.removeEventListener('pagehide', stop);
      panel = null;
    },
  };
}
