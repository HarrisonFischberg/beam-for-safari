// Runs in every frame. Handles the 'beam' message from the background: find the video, check it, switch AirPlay
// on for it, open the picker. Everything up to the picker call is synchronous so Safari treats it as the
// click's user gesture; the pill is drawn afterwards. Only messages from this extension are handled.
(() => {
  const POINT_MAX_AGE_MS = 10000;
  let lastPoint = null;
  const encryptedSeen = new WeakSet();

  // --- MediaSource rescue -------------------------------------------------
  // X.com and many other sites feed <video> through MediaSource: currentSrc is a blob: URL that Safari's AirPlay
  // cannot send (lib/reasons.js refuses it). Behind the blob are real network URLs (.m3u8/.mp4), visible in Resource
  // Timing even cross-origin. Beam appends a tiny hidden "shadow" video pointed at one of those and beams the shadow
  // instead; when nothing is pre-warmed, the original's src is swapped at beam time so the next attempt works.
  // DRM stays refused — there is no way past it (classify: protected).
  const shadows = new Map(); // original element -> its shadow video
  const pausedForCast = new WeakMap(); // original element -> whether it was playing when its shadow went wireless
  const swapped = new WeakSet(); // originals whose src Beam replaced with a direct URL at beam time
  let overrideEl = null; // after a rescue, the element inspect/prepare/openPicker work on for that id

  try { performance.setResourceTimingBufferSize(1000); } catch (e) {} // default buffer fills early on busy pages and silently drops media URLs

  function candidateUrl() {
    try { return BeamRescue.pickDirectUrl(performance.getEntriesByType('resource')); } catch (e) { return null; }
  }

  function isBlobWithoutAlternate(el) {
    return typeof el.currentSrc === 'string' && el.currentSrc.indexOf('blob:') === 0 && !BeamCast.hasAirPlayAlternate(el);
  }

  // Creates or updates the shadow video for `el`. preload="auto" starts fetching metadata as soon as it is in the DOM,
  // so by the time Beam is clicked (after a right-click) the shadow can already be castable. Muted and near-invisible:
  // pre-warming must not show or sound.
  function ensureShadow(el, url) {
    if (!url || typeof el.currentSrc !== 'string') return null;
    let sh = shadows.get(el);
    if (sh && !sh.isConnected) { (document.body || document.documentElement).appendChild(sh); }
    if (!sh) {
      sh = document.createElement('video');
      sh.muted = true;
      sh.preload = 'auto';
      Object.assign(sh.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '.01', pointerEvents: 'none', zIndex: '-2147483648' });
      sh.setAttribute('data-beam-shadow', '');
      sh.__beamShadow = true; // run() excludes shadows from targeting
      shadows.set(el, sh);
      (document.body || document.documentElement).appendChild(sh);
    }
    if (sh.getAttribute('src') !== url) { sh.src = url; sh.load(); }
    return sh;
  }

  // Right-clicking a MediaSource video starts its shadow loading while the context menu is open, so by the time Beam
  // is clicked the shadow usually has metadata. Only blob-without-alternate videos get shadows: an X.com timeline has
  // many small autoplaying MSE videos and pre-warming all of them would be heavy.
  function prewarm(target) {
    const el = target instanceof HTMLVideoElement ? target : (target && typeof target.closest === 'function' ? target.closest('video') : null);
    if (!el || !isBlobWithoutAlternate(el)) return;
    ensureShadow(el, candidateUrl());
  }

  // The rescue adapter for castFlow: called synchronously inside the click's gesture when classify says media-source.
  function rescue(id, els) {
    const el = els[id];
    if (!el || !isBlobWithoutAlternate(el)) return null;
    let sh = shadows.get(el);
    if (sh && !sh.isConnected && document.body) document.body.appendChild(sh);
    if (!sh) sh = ensureShadow(el, candidateUrl());
    // A pre-warmed shadow with metadata is the clean path: beam it instead of the original.
    if (sh && sh.readyState >= 1) {
      try { if (Math.abs(sh.currentTime - el.currentTime) > 2) sh.currentTime = el.currentTime; } catch (e) {} // follow along, not restart
      overrideEl = sh;
      return { ok: true };
    }
    // Nothing is ready yet. Do not waste the click: swap the original's src to a direct URL so it can load as real media.
    // inspect() then reports this video as no longer MediaSource, so classify returns 'not-ready' with its retry action
    // instead of "AirPlay cannot send", which stops being true after the swap.
    const url = sh ? sh.getAttribute('src') : candidateUrl();
    if (!url) return null; // nothing found anywhere: keep the media-source refusal unchanged
    try { el.src = url; swapped.add(el); } catch (e) { return null; }
    overrideEl = null;
    return { ok: true };
  }

  // Shadows follow their originals: when a video leaves the DOM (SPA navigation), its shadow goes with it.
  setInterval(() => {
    for (const [orig, sh] of shadows) if (!orig.isConnected && !sh.isConnected) { sh.remove(); shadows.delete(orig); }
  }, 30000);

  // Debug log fields (lib/debuglog.js): counts and timestamps only.
  if (window === window.top) browser.storage.local.get('loads').then(({ loads = 0 }) => browser.storage.local.set({ loads: loads + 1, loadAt: Date.now() })).catch(() => {});

  // Listening for these two events is what makes Safari watch for AirPlay devices on this page. The T002 spike
  // had these listeners and opened the picker on MediaSource video; the first real build did not and failed
  // there. Kept even though nothing blocks on the values: T005 uses them for the "Playing on Apple TV" state.
  let availability = 'unknown', onWireless = false;
  document.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
    availability = e.availability;
    browser.storage.local.set({ avail: `${e.availability}` }).catch(() => {}); // debug log field
  }, true);
  document.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', (e) => {
    onWireless = Boolean(e.target.webkitCurrentPlaybackTargetIsWireless);
    // When a shadow becomes the remote output: pause and remember its original so audio is not doubled, and unmute
    // the shadow — its pre-warm mute would otherwise mute the TV too. When casting stops, put things back.
    const orig = shadows.has(e.target) && e.target || null;
    for (const [o, sh] of shadows) {
      if (sh !== e.target) continue;
      if (onWireless) { pausedForCast.set(o, !o.paused); o.pause(); e.target.muted = false; }
      else { e.target.muted = true; if (pausedForCast.get(o)) { o.play().catch(() => {}); pausedForCast.delete(o); } }
    }
  }, true);

  // Some players cancel the right-click so Safari never shows its menu, and Beam's item lives in that menu.
  // BitChute's Video.js/Nuevo player sets `oncontextmenu = e => e.preventDefault()` on its wrapper. Over a video,
  // the page does not get to see the right-click at all: this listener is on window in the capture phase, so it
  // runs before the page's own handlers, and stopping propagation there leaves the event uncancelled. Away from
  // videos the page keeps its right-click behaviour.
  window.addEventListener('contextmenu', (e) => {
    lastPoint = { x: e.clientX, y: e.clientY, t: Date.now() };
    if (BeamResolve.videoUnderPoint(document.elementsFromPoint(e.clientX, e.clientY))) e.stopImmediatePropagation();
    prewarm(e.target); // starts a MediaSource shadow loading while the menu is open; a no-op for other videos
  }, true);
  // `encrypted` fires on a <video> that needs DRM keys; it does not bubble, so listen in the capture phase.
  document.addEventListener('encrypted', (e) => { if (e.target instanceof HTMLVideoElement) encryptedSeen.add(e.target); }, true);

  function describe(el, id) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const visible = r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'
      && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    return { id, currentSrc: el.currentSrc, playing: !el.paused && !el.ended && el.readyState > 2, visible, rect: { width: r.width, height: r.height } };
  }

  // Only plain <video> elements in this frame's light DOM are found; videos inside shadow roots are not.
  function run(srcUrl) {
    overrideEl = null;
    // Shadows are Beam's own elements, never a page video the user meant to pick.
    const els = [...document.querySelectorAll('video')].filter((v) => !v.__beamShadow);
    const fresh = lastPoint && Date.now() - lastPoint.t < POINT_MAX_AGE_MS;
    const hitIds = fresh ? document.elementsFromPoint(lastPoint.x, lastPoint.y).map((e) => els.indexOf(e)).filter((i) => i >= 0) : [];
    let overrode = false;
    const result = BeamCast.castFlow({
      videos: els.map(describe),
      srcUrl,
      hitIds,
      inspect: (id) => {
        if (!overrideEl && swapped.has(els[id])) return Object.assign(BeamCast.factsOf(els[id], { encryptedSeen: encryptedSeen.has(els[id]) }), { srcIsBlob: false });
        return BeamCast.factsOf(overrideEl || els[id], { encryptedSeen: encryptedSeen.has(els[id]) });
      },
      prepare: (id) => { overrode = BeamCast.prepare(overrideEl || els[id]); },
      openPicker: (id) => {
        const el = overrideEl || els[id];
        if (typeof el.webkitShowPlaybackTargetPicker !== 'function') throw new Error('AirPlay picker is not available');
        el.webkitShowPlaybackTargetPicker();
      },
      rescue: (id) => rescue(id, els),
    });
    result.overrode = overrode;
    return result;
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== browser.runtime.id || !message || message.type !== 'beam') return undefined;
    browser.storage.local.set({ msgAt: Date.now() }).catch(() => {});
    let result;
    try {
      result = run(message.srcUrl); // synchronous: still inside the click's gesture
    } catch (e) {
      browser.storage.local.set({ contentLast: `threw: ${e && e.message ? e.message : e}`, contentAt: Date.now() }).catch(() => {});
      throw e;
    }
    const rescued = result.rescued ? ' (MediaSource rescued to its direct source)' : '';
    browser.storage.local.set({ contentLast: result.ok ? `picker called${result.overrode ? ', AirPlay switched back on for this video' : ''}${rescued}` : `refused: ${result.reason}${rescued}`, contentAt: Date.now() }).catch(() => {});
    if (result.ok) BeamPill.show('Choose your Apple TV…', 'go').catch(() => {});
    else BeamPill.show(BeamReasons.explain(result.reason).text, 'blocked').catch(() => {});
    return Promise.resolve({ ok: result.ok, reason: result.reason });
  });
})();
