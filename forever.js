/*
  forever.js - makes the browser tab look like it is loading forever,
  while the page itself keeps working normally.

  Use it by adding ONE line to any page, near the top of <head>:
      <script src="forever.js"></script>

  How it works: the page quietly opens a hidden frame whose content never
  finishes arriving. Browsers show the loading spinner for as long as any
  frame is still loading. This one file does two jobs: on the page it
  starts the hidden frame, and it also runs as the tiny background worker
  that answers the hidden frame with a response that never ends.

  To turn it off for a visit, run  stopForeverLoading()  in the console,
  or just remove the script line.
*/
(function () {
  'use strict';

  // ===== Job 1: running as the background worker =====
  if (typeof window === 'undefined') {
    self.addEventListener('install', () => self.skipWaiting());
    self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', event => {
      const enc = new TextEncoder();
      // A page that starts arriving and then never finishes.
      const body = new ReadableStream({
        start(c) { c.enqueue(enc.encode('<!doctype html><meta charset="utf-8"><title></title>')); },
        pull() { return new Promise(() => {}); }
      });
      event.respondWith(new Response(body, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
      }));
    });
    return;
  }

  // ===== Job 2: running on the page =====
  if (window.__foreverLoading) return; // already running
  window.__foreverLoading = true;

  const scriptUrl = document.currentScript && document.currentScript.src;
  const hangUrl = scriptUrl ? new URL('hang/', scriptUrl).href : null; // a made-up address only the worker answers
  let stopped = false, frame = null, mode = 'sw', createdAt = 0, quickFails = 0, timer = null;

  function waitUntilActive(reg) {
    return new Promise((resolve, reject) => {
      const worker = reg.installing || reg.waiting || reg.active;
      if (!worker) return reject(new Error('no worker'));
      const check = () => {
        if (worker.state === 'activated') resolve();
        else if (worker.state === 'redundant') reject(new Error('worker failed'));
      };
      worker.addEventListener('statechange', check);
      check();
      setTimeout(() => reject(new Error('worker took too long')), 10000);
    });
  }

  async function setUpWorker() {
    if (!('serviceWorker' in navigator) || !hangUrl) throw new Error('no service worker here');
    const reg = await navigator.serviceWorker.register(scriptUrl, { scope: hangUrl });
    await waitUntilActive(reg);
  }

  function hold() {
    if (stopped) return;
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.title = '';
    frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;';
    createdAt = Date.now();
    if (mode === 'sw') frame.src = hangUrl + '?t=' + createdAt;
    (document.body || document.documentElement).appendChild(frame);
    if (mode !== 'sw') {
      // Fallback with no worker: open a blank document in the frame and never close it.
      try { frame.contentDocument.open(); } catch (e) {}
    }
  }

  function stillLoading() {
    if (!frame || !frame.isConnected) return false;
    try { const d = frame.contentDocument; return !!d && d.readyState === 'loading'; }
    catch (e) { return false; } // frame turned into an error page
  }

  function watch() {
    if (stopped || Date.now() - createdAt < 4000 || stillLoading()) { if (stillLoading()) quickFails = 0; return; }
    // The hidden frame ended (the browser cut it off). Start a fresh one.
    quickFails++;
    if (mode === 'sw' && quickFails >= 3) mode = 'open';
    hold();
  }

  async function start() {
    try { await setUpWorker(); mode = 'sw'; } catch (e) { mode = 'open'; }
    hold();
    timer = setInterval(watch, 3000);
  }

  window.stopForeverLoading = function () {
    stopped = true;
    clearInterval(timer);
    if (frame) frame.remove();
    if (hangUrl && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration(hangUrl).then(r => r && r.unregister()).catch(() => {});
    }
    window.__foreverLoading = false;
  };

  window.addEventListener('pageshow', e => { if (e.persisted) hold(); }); // coming back via the Back button
  start();
})();
