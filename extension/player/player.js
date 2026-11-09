// Runs inside our extension page, framed by youtube.com. Hosts YouTube's embedded player and
// reports back to the YouTube tab (youtube/yt.js) when the video ends.
(() => {
  const { EMBED_MARK } = globalThis.AdNone;
  const YT_ORIGIN = 'https://www.youtube.com';
  const params = new URLSearchParams(location.search);
  const parentOrigin = params.get('origin');
  const yt = document.getElementById('yt');
  let listening = null;

  function load(id, t) {
    if (!/^[\w-]{11}$/.test(id || '')) return;
    const q = new URLSearchParams({
      [EMBED_MARK]: '1', autoplay: '1', enablejsapi: '1', playsinline: '1', rel: '0',
    });
    if (t > 0) q.set('start', String(Math.floor(t)));
    yt.src = `${YT_ORIGIN}/embed/${id}?${q}`;
  }

  // The embed only sends player events after it receives a "listening" message.
  function startListening() {
    clearInterval(listening);
    let tries = 0;
    listening = setInterval(() => {
      if (++tries > 40) return clearInterval(listening);
      yt.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'adnone', channel: 'widget' }), YT_ORIGIN);
    }, 250);
  }
  yt.addEventListener('load', startListening);

  function toParent(msg) {
    if (parentOrigin) window.parent.postMessage({ an: 1, ...msg }, parentOrigin);
  }

  window.addEventListener('message', (e) => {
    if (e.source === yt.contentWindow && e.origin === YT_ORIGIN) {
      let d;
      try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
      if (!d || !d.event) return;
      clearInterval(listening);
      const state = d.event === 'onStateChange' ? d.info : d.info && d.info.playerState;
      if (state === 0) toParent({ type: 'ended' });
      return;
    }
    if (e.source === window.parent && e.origin === parentOrigin && e.data && e.data.an === 1) {
      if (e.data.type === 'load') load(e.data.id, e.data.t);
    }
  });

  load(params.get('v'), Number(params.get('t')) || 0);
})();
