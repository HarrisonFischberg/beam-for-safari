const test = require('node:test');
const assert = require('node:assert/strict');
const { castFlow, factsOf, prepare } = require('../extension/lib/cast.js');
const { classify } = require('../extension/lib/reasons.js');

const vid = (id, o = {}) => ({ id, currentSrc: `https://example.org/${id}.mp4`, playing: false, visible: true, rect: { width: 640, height: 360 }, ...o });
// Records the order of calls so the tests can prove prepare() runs before the picker and only on success.
function io(over = {}) {
  const calls = [];
  const base = {
    videos: [vid('a')], srcUrl: undefined, hitIds: [],
    inspect: () => ({ readyState: 4, availability: 'unknown' }),
    prepare: (id) => calls.push(['prepare', id]),
    openPicker: (id) => calls.push(['picker', id]),
  };
  return { calls, io: { ...base, ...over } };
}

test('success: override first, then exactly one picker call, on the resolved video', () => {
  const { calls, io: i } = io({ videos: [vid('a'), vid('b')], hitIds: ['b'] });
  assert.deepEqual(castFlow(i), { ok: true, id: 'b' });
  assert.deepEqual(calls, [['prepare', 'b'], ['picker', 'b']]);
});

test('no video: reason no-video, nothing touched', () => {
  const { calls, io: i } = io({ videos: [] });
  assert.deepEqual(castFlow(i), { ok: false, reason: 'no-video' });
  assert.deepEqual(calls, []);
});

test('not ready: reason returned, video left untouched, picker never called', () => {
  const { calls, io: i } = io({ inspect: () => ({ readyState: 0, availability: 'unknown' }) });
  assert.deepEqual(castFlow(i), { ok: false, reason: 'not-ready', id: 'a' });
  assert.deepEqual(calls, []);
});

test('protected video is refused without being touched', () => {
  const { calls, io: i } = io({ inspect: () => ({ readyState: 4, hasMediaKeys: true }) });
  assert.equal(castFlow(i).reason, 'protected');
  assert.deepEqual(calls, []);
});

test('picker throwing becomes picker-failed with the error text', () => {
  const { io: i } = io({ openPicker: () => { throw new Error('boom'); } });
  const r = castFlow(i);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'picker-failed');
  assert.match(r.error, /boom/);
});

test('srcUrl from the menu picks the matching video', () => {
  const { calls, io: i } = io({ videos: [vid('a'), vid('b')], srcUrl: 'https://example.org/b.mp4' });
  castFlow(i);
  assert.deepEqual(calls, [['prepare', 'b'], ['picker', 'b']]);
});

test('factsOf never reports the page opt-out or availability, so they cannot block a cast', () => {
  const optedOut = { readyState: 4, disableRemotePlayback: true, currentSrc: 'https://x/y.mp4', mediaKeys: null, getAttribute: () => 'deny' };
  const f = factsOf(optedOut);
  assert.equal(f.disableRemotePlayback, false);
  assert.equal(f.airplayAttr, null);
  assert.equal(f.availability, 'unknown');
  assert.equal(classify(f), null);
});

test('factsOf: protected needs MediaKeys AND an encrypted event; blob sources are flagged', () => {
  assert.equal(factsOf({ readyState: 4, mediaKeys: {} }).hasMediaKeys, false);
  assert.equal(factsOf({ readyState: 4, mediaKeys: {} }, { encryptedSeen: true }).hasMediaKeys, true);
  assert.equal(factsOf({ readyState: 4, mediaKeys: null }, { encryptedSeen: true }).hasMediaKeys, false);
  assert.equal(factsOf({ readyState: 4, currentSrc: 'blob:http://x/1' }).srcIsBlob, true);
  assert.equal(factsOf({ readyState: 4, currentSrc: 'https://x/1.mp4' }).srcIsBlob, false);
  assert.equal(classify(factsOf({ readyState: 4, mediaKeys: {} }, { encryptedSeen: true })), 'protected');
});

const fake = (o) => ({ disableRemotePlayback: false, attrs: {}, ...o,
  hasAttribute(n) { return n in this.attrs; }, getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
  removeAttribute(n) { delete this.attrs[n]; }, setAttribute(n, v) { this.attrs[n] = v; } });

test('prepare overrides every way a page can switch AirPlay off, on that element only', () => {
  const el = fake({ disableRemotePlayback: true, attrs: { disableremoteplayback: '', 'x-webkit-airplay': 'deny' } });
  const other = fake({ disableRemotePlayback: true });
  assert.equal(prepare(el), true);
  assert.equal(el.disableRemotePlayback, false);
  assert.equal('disableremoteplayback' in el.attrs, false);
  assert.equal(el.attrs['x-webkit-airplay'], 'allow');
  assert.equal(other.disableRemotePlayback, true);
});

test('prepare handles each opt-out mechanism on its own', () => {
  for (const el of [fake({ disableRemotePlayback: true }), fake({ attrs: { disableremoteplayback: '' } }), fake({ attrs: { 'x-webkit-airplay': 'deny' } })]) {
    assert.equal(prepare(el), true);
    assert.equal(el.disableRemotePlayback, false);
    assert.equal(el.attrs['x-webkit-airplay'], 'allow');
  }
});

test('prepare leaves a video the page did not opt out alone (regression: mse.html)', () => {
  const plain = fake({});
  const allowed = fake({ attrs: { 'x-webkit-airplay': 'allow' } });
  assert.equal(prepare(plain), false);
  assert.deepEqual(plain.attrs, {});
  assert.equal(plain.disableRemotePlayback, false);
  assert.equal(prepare(allowed), false);
  assert.deepEqual(allowed.attrs, { 'x-webkit-airplay': 'allow' });
});

test('media-source: a blob video with no HLS alternate is refused untouched; with an HLS alternate it casts', () => {
  const { calls, io: i } = io({ inspect: () => ({ readyState: 4, srcIsBlob: true, hasAirPlayAlternate: false }) });
  assert.deepEqual(castFlow(i), { ok: false, reason: 'media-source', id: 'a' });
  assert.deepEqual(calls, []);
  const withAlt = io({ inspect: () => ({ readyState: 4, srcIsBlob: true, hasAirPlayAlternate: true }) });
  assert.equal(castFlow(withAlt.io).ok, true);
});

const blobFacts = { readyState: 4, srcIsBlob: true, hasAirPlayAlternate: false };

test('rescue retargets a media-source video to its direct source, then beams it once', () => {
  const facts = [blobFacts, { readyState: 4, srcIsBlob: false }]; // after rescue the shadow is real media
  let n = 0;
  const { calls, io: i } = io({ inspect: () => facts[n++], rescue: (id) => { calls.push(['rescue', id]); return { ok: true }; } });
  assert.deepEqual(castFlow(i), { ok: true, id: 'a', rescued: true });
  assert.deepEqual(calls, [['rescue', 'a'], ['prepare', 'a'], ['picker', 'a']]);
});

test('a rescue that finds nothing leaves the media-source refusal exactly as before', () => {
  const { calls, io: i } = io({ inspect: () => blobFacts, rescue: () => null });
  assert.deepEqual(castFlow(i), { ok: false, reason: 'media-source', id: 'a' }); // no `rescued` stamp
  assert.deepEqual(calls, []);
});

test('swapping to a not-yet-loaded direct URL turns the refusal into not-ready with its retry action', () => {
  const facts = [blobFacts, { readyState: 0 }]; // original src swapped mid-gesture, still loading
  let n = 0;
  const { calls, io: i } = io({ inspect: () => facts[n++], rescue: () => ({ ok: true }) });
  assert.deepEqual(castFlow(i), { ok: false, reason: 'not-ready', id: 'a', rescued: true });
  assert.deepEqual(calls, []); // no picker on a video with no metadata yet
});

test('rescue is consulted only for media-source videos, and never when io has no rescue adapter', () => {
  let called = 0;
  const count = () => { called++; return { ok: true }; };
  castFlow(io({ inspect: () => ({ readyState: 4 }), rescue: count }).io); // direct URL, nothing to rescue
  assert.equal(called, 0);
  castFlow(io({ inspect: () => blobFacts })).ok === false; // no io.rescue at all: unchanged refusal
});

test('factsOf finds an HLS alternate by type or by .m3u8 url, and nothing else', () => {
  const withSources = (list) => ({ readyState: 4, currentSrc: 'blob:http://x/1', querySelectorAll: () => list });
  assert.equal(factsOf(withSources([{ type: 'video/mp4', src: 'blob:http://x/1' }, { type: 'application/vnd.apple.mpegurl', src: 'https://x/a' }])).hasAirPlayAlternate, true);
  assert.equal(factsOf(withSources([{ type: '', src: 'https://x/a.m3u8?t=1' }])).hasAirPlayAlternate, true);
  assert.equal(factsOf(withSources([{ type: 'video/mp4', src: 'https://x/a.mp4' }])).hasAirPlayAlternate, false);
  assert.equal(factsOf({ readyState: 4 }).hasAirPlayAlternate, false);
});
