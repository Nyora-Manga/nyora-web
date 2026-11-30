import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeech, speechChunks, speechItems, matchingVoices } from '../web/screens/reader/speech.js';

function transport() {
  const spoken = [], states = []; let completed = 0, cancelled = 0;
  const synth = { getVoices: () => [{ lang: 'en-US', name: 'English', voiceURI: 'en' }],
    speak: u => spoken.push(u), cancel: () => { cancelled++; spoken.at(-1)?.onend(); }, pause() {}, resume() {} };
  class Utterance { constructor(text) { this.text = text; } }
  const speech = createSpeech({ synth, Utterance, onChange: s => states.push(s), onComplete: () => completed++ });
  speech.load([{ text: 'First bubble.' }, { text: 'Second bubble.' }], 'en');
  return { speech, spoken, synth, states, completed: () => completed, cancelled: () => cancelled };
}

test('speech follows source row order, retaining indices for highlights', () => {
  const blocks = [{ x: 10, y: 100, w: 50, h: 40 }, { x: 10, y: 0, w: 50, h: 40 }, { x: 100, y: 4, w: 50, h: 40 }];
  assert.deepEqual(speechItems(blocks, ['bottom', 'left', 'right'], true).map(i => i.index), [2, 1, 0]);
  assert.deepEqual(speechItems(blocks, ['bottom', '', 'right']).map(i => i.index), [2, 0]);
});

test('speech splits long CJK and emoji text without losing Unicode or empty chunks', () => {
  const text = '漢🙂'.repeat(250);
  const chunks = speechChunks(text);
  assert(chunks.every(s => Array.from(s).length <= 180));
  assert.equal(chunks.join(''), text);
  assert.deepEqual(speechChunks('  '), []);
});

test('voices match language including legacy Google language aliases', () => {
  const voices = [{ name: 'US', lang: 'en-US' }, { name: 'Japanese', lang: 'ja-JP' }, { name: 'Hebrew', lang: 'he-IL' }];
  assert.deepEqual(matchingVoices(voices, 'en'), [voices[0]]);
  assert.deepEqual(matchingVoices(voices, 'iw'), [voices[2]]);
});

test('pause/resume, skip and completion preserve position and ignore cancelled events', async () => {
  const t = transport(); t.speech.play();
  t.speech.pause(); assert.equal(t.speech.state().status, 'paused');
  t.speech.play(); assert.equal(t.spoken.length, 1);
  t.speech.jump(1); await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(t.spoken.at(-1).text, 'Second bubble.');
  t.spoken[0].onend(); assert.equal(t.completed(), 0);
  t.spoken.at(-1).onend(); assert.equal(t.completed(), 1);
  assert.equal(t.speech.state().status, 'ended');
  t.speech.play(); await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(t.spoken.at(-1).text, 'First bubble.');
  t.speech.stop(); assert.equal(t.speech.state().status, 'ready');
  assert.equal(t.completed(), 1);
});

test('navigation clear and teardown prevent late speech callbacks from restarting', () => {
  const t = transport(); t.speech.play(); const old = t.spoken[0];
  t.speech.clear(); old.onend(); old.onerror({ error: 'interrupted' });
  assert.equal(t.speech.state().status, 'idle'); assert.equal(t.spoken.length, 1);
  t.speech.dispose(); old.onend(); assert.equal(t.completed(), 0);
});

test('speech uses selected voice and rate, surfaces missing voices and gesture errors', () => {
  const t = transport(); t.speech.configure({ rate: 1.5, voiceURI: 'en' }); t.speech.play();
  assert.equal(t.spoken[0].rate, 1.5); assert.equal(t.spoken[0].voice.voiceURI, 'en');
  t.spoken[0].onerror({ error: 'not-allowed' }); assert.match(t.speech.state().error, /Tap Play/);
  t.speech.load([{ text: 'こんにちは' }], 'ja'); t.speech.play();
  assert.match(t.speech.state().error, /No voice for ja/); assert.equal(t.spoken.length, 1);
});

test('stop clears a replacement waiting for native cancellation, without late playback', async () => {
  const t = transport(); t.speech.play(); t.speech.jump(1); t.speech.stop();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(t.spoken.length, 1); assert.equal(t.completed(), 0);
});
