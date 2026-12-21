// Finds the direct, streamable URLs hiding behind a MediaSource (blob:) video. Pure, like resolve.js.
// Every MSE page fetches real media over the network (on X.com: .m3u8 and .mp4 from video.twimg.com), and those URLs
// are visible in Resource Timing even cross-origin — only the timing details are hidden without
// Timing-Allow-Origin. Safari's AirPlay can send any of them directly, so content.js appends a tiny hidden
// <video> pointed at one and beams that instead of the uncancellable blob:.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeamRescue = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // Preference: an HLS playlist lets Safari follow the stream itself; a full file next; a single fragment (.ts/.m4s)
  // last — it plays but stops at its end. The query and hash are stripped only for classification; signed URLs keep
  // them in what is returned, because dropping e.g. ?tag= breaks the request.
  const TIERS = [
    { rank: 3, re: /\.m3u8(\?|#|$)/i },
    { rank: 2, re: /\.(mp4|m4v|mov|webm)(\?|#|$)/i },
    { rank: 1, re: /\.(ts|m4s)(\?|#|$)/i },
  ];

  // entries: resource-timing entries (objects with .name) or plain URL strings. Returns the best direct media URL, or null.
  function pickDirectUrl(entries) {
    if (!Array.isArray(entries)) return null;
    let best = null;
    for (const e of entries) {
      const url = typeof e === 'string' ? e : (e && e.name);
      if (typeof url !== 'string' || url.indexOf('blob:') === 0 || url.indexOf('data:') === 0) continue;
      let tier = null;
      for (const t of TIERS) { if (t.re.test(url)) { tier = t.rank; break; } }
      if (!tier) continue;
      // Within a rank, the most recently started media wins: on timeline pages that is usually the video being watched.
      const start = typeof (e && e.startTime) === 'number' ? e.startTime : 0;
      if (!best || tier > best.tier || (tier === best.tier && start >= best.start)) best = { url, tier, start };
    }
    return best ? best.url : null;
  }

  return { pickDirectUrl };
});