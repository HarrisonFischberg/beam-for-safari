const test = require('node:test');
const assert = require('node:assert/strict');
const { pickDirectUrl } = require('../extension/lib/rescue.js');

test('a playlist beats a full file, which beats a fragment', () => {
  const entries = [
    'https://video.twimg.com/ext_tw_video/a/ts/1.ts',
    'https://video.twimg.com/ext_tw_video/a/vid.mp4',
    'https://video.twimg.com/ext_tw_video/a/playlist.m3u8',
  ];
  assert.equal(pickDirectUrl(entries), 'https://video.twimg.com/ext_tw_video/a/playlist.m3u8');
});

test('signed query strings survive and still classify by their path extension', () => {
  const url = 'https://video.twimg.com/ext_tw_video/a/vid.mp4?tag=12&ext=vmp4-twtr';
  assert.equal(pickDirectUrl(['https://x.com/analytics.js', '/app.css', url]), url);
});

test('within one rank the most recently started media wins, ties go to later entries', () => {
  const older = { name: 'https://x.com/old.m3u8', startTime: 100 };
  const newer = { name: 'https://x.com/new.m3u8', startTime: 900 };
  assert.equal(pickDirectUrl([newer, older]), 'https://x.com/new.m3u8');
  assert.equal(pickDirectUrl([older, newer]), 'https://x.com/new.m3u8'); // equal startTime: later entry wins
});

test('blob:, data:, and non-media entries are ignored; junk input returns null', () => {
  assert.equal(pickDirectUrl(['blob:https://x.com/uuid', 'data:video/mp4;base64,AA', '/app.js', '/a.png']), null);
  assert.equal(pickDirectUrl([]), null);
  assert.equal(pickDirectUrl(null), null);
  assert.equal(pickDirectUrl(undefined), null);
});

test('fragments are used only when nothing better exists', () => {
  const url = 'https://cdn.example.com/seg-3.m4s';
  assert.equal(pickDirectUrl([url, 'https://cdn.example.com/page.html']), url);
  // a full file outranks fragments even if the fragment started later
  const lateFrag = { name: 'https://cdn.example.com/late.mp4.ts', startTime: 900 };
  const earlyFile = { name: 'https://cdn.example.com/file.webm', startTime: 100 };
  assert.equal(pickDirectUrl([earlyFile, lateFrag]), 'https://cdn.example.com/file.webm');
});

test('resource-timing entry objects and plain strings are both accepted', () => {
  assert.equal(pickDirectUrl([{ name: 'https://x.com/a.mp4' }, 'blob:x']), 'https://x.com/a.mp4');
  assert.equal(pickDirectUrl([{}, null, 3]), null);
});