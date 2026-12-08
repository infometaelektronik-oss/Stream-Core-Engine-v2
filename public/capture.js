(function() {
  if (window.__TV_BRO_INJECTED) return;
  window.__TV_BRO_INJECTED = true;

  const SKIP_HOSTS = [
    'doubleclick.net',
    'googlesyndication.com',
    'google-analytics.com',
    'googletagmanager.com',
    'scorecardresearch.com',
    'mc.yandex.ru',
    'yandex.ru',
    'yandex.net',
    'connect.facebook.net',
    'adservice.google.',
    'pagead2.',
    'adskeeper.com',
    'mgid.com',
    'acscdn.com',
    'dtscout.com',
    'popads.net',
    'exoclick',
    'juicyads',
    'taboola.com',
    'outbrain.com',
    'tsyndicate',
    'realsrv',
    'test-streams.mux.dev',
    'devstreaming-cdn.apple.com',
    'vjs.zencdn.net'
  ];

  const reportedUrls = new Set();

  function shouldSkip(url) {
    if (!url || typeof url !== 'string') return false;
    const l = url.toLowerCase();
    return SKIP_HOSTS.some((h) => l.includes(h));
  }

  function isSubPlaylistTrack(url) {
    if (!url || typeof url !== 'string') return false;
    return (
      /\/(?:video~video|eng~audio|tur~audio|[a-z]{2,3}~audio)\.(?:txt|m3u8)(\?|$)/i.test(url) ||
      /\/audio\/[^?\s]+\.(?:m3u8|aac|mp4|txt)(\?|$)/i.test(url) ||
      /\/mp4a\/\d+\/[^?\s]+\.m3u8(\?|$)/i.test(url) ||
      /\/avc1\/(?:480x270|640x360|854x480)\/[^?\s]+\.m3u8(\?|$)/i.test(url) ||
      /\/media-[1-3]\/stream\.m3u8(\?|$)/i.test(url) ||
      /\/tracks-v\d+a\d+\/mono\.m3u8(\?|$)/i.test(url)
    );
  }

  function isStreamUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (shouldSkip(url) || isSubPlaylistTrack(url)) return false;
    const lower = url.toLowerCase();
    return (
      lower.includes('.m3u8') ||
      lower.includes('.mpd') ||
      lower.includes('.mp4') ||
      lower.includes('.webm') ||
      lower.includes('mime=video') ||
      lower.includes('type=m3u8') ||
      lower.includes('playlist.m3u8') ||
      /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
      /hotstream\.club\/(?:list|m3u)\//i.test(lower)
    );
  }

  function detectType(url, contentType) {
    const lower = (url || '').toLowerCase();
    const ct = (contentType || '').toLowerCase();
    if (
      lower.includes('.m3u8') ||
      ct.includes('mpegurl') ||
      /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
      /hotstream\.club\/(?:list|m3u)\//i.test(lower)
    ) return 'hls';
    if (lower.includes('.mpd') || ct.includes('dash+xml')) return 'dash';
    if (lower.includes('.mp4') || lower.includes('.webm') || ct.includes('video/mp4')) return 'mp4';
    return 'other';
  }

  function unwrapProxiedUrl(url) {
    try {
      if (url.includes('/api/browse/proxy?url=')) {
        const u = new URL(url, window.location.origin);
        return u.searchParams.get('url') || url;
      }
    } catch {}
    return url;
  }

  function toProxiedUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
    if (
      rawUrl.startsWith('data:') ||
      rawUrl.startsWith('blob:') ||
      rawUrl.startsWith('javascript:') ||
      rawUrl.startsWith('#') ||
      rawUrl.includes('/api/browse/') ||
      rawUrl.startsWith('/capture.js') ||
      rawUrl.startsWith('/_next/')
    ) {
      return rawUrl;
    }
    let absUrl = rawUrl;
    if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
      try {
        const base = window.__TV_BRO_TARGET_URL || window.location.href;
        absUrl = new URL(rawUrl, base).href;
      } catch {
        return rawUrl;
      }
    }
    if (absUrl.startsWith(window.location.origin)) return rawUrl;
    return '/api/browse/proxy?url=' + encodeURIComponent(absUrl).replace(/%2F/gi, '/') + '&ua=' + encodeURIComponent(getUaParam());
  }

  function postToAncestors(payload) {
    try {
      let win = window;
      while (win.parent && win.parent !== win) {
        win = win.parent;
        try {
          win.postMessage(payload, '*');
        } catch {}
      }
    } catch {}
  }

  // Browser-side Subresource LRU Cache (TTL 120s, max 80 entries)
  const MAX_CACHE_ITEMS = 80;
  const CACHE_TTL_MS = 120000;
  const responseCache = new Map();

  function getCachedResponse(key) {
    const entry = responseCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
      responseCache.delete(key);
      return null;
    }
    responseCache.delete(key);
    responseCache.set(key, entry);
    return new Response(entry.body, {
      status: entry.status,
      headers: { 'Content-Type': entry.contentType || 'text/plain; charset=utf-8' }
    });
  }

  function setCachedResponse(key, status, contentType, body) {
    if (body.length > 200000) return;
    if (responseCache.size >= MAX_CACHE_ITEMS) {
      const oldest = responseCache.keys().next().value;
      if (oldest !== undefined) responseCache.delete(oldest);
    }
    responseCache.set(key, { status, contentType, body, ts: Date.now() });
  }

  // Priority-Aware Request Queue Manager (maxConcurrent = 6, media manifests prioritized)
  const MAX_CONCURRENT = 6;
  const requestQueue = [];
  const inFlight = new Map();
  let activeRequests = 0;

  function pumpQueue() {
    while (activeRequests < MAX_CONCURRENT && requestQueue.length > 0) {
      const job = requestQueue.shift();
      activeRequests += 1;
      Promise.resolve()
        .then(job.run)
        .then(job.resolve, job.reject)
        .finally(() => {
          activeRequests -= 1;
          pumpQueue();
        });
    }
  }

  function enqueueRequest(run, priority, dedupeKey) {
    if (dedupeKey && inFlight.has(dedupeKey)) {
      return inFlight.get(dedupeKey).then((res) => res.clone());
    }
    const p = new Promise((resolve, reject) => {
      requestQueue.push({ run, priority, resolve, reject });
      requestQueue.sort((a, b) => b.priority - a.priority);
      pumpQueue();
    });
    if (dedupeKey) {
      inFlight.set(dedupeKey, p);
      p.finally(() => {
        if (inFlight.get(dedupeKey) === p) inFlight.delete(dedupeKey);
      });
    }
    return p;
  }

  function toAbsoluteTargetUrl(rawUrl) {
    const unwrapped = unwrapProxiedUrl(rawUrl);
    if (!unwrapped || unwrapped.startsWith('data:') || unwrapped.startsWith('blob:')) return unwrapped;
    if (unwrapped.startsWith('http://') || unwrapped.startsWith('https://')) return unwrapped;
    try {
      return new URL(unwrapped, window.__TV_BRO_TARGET_URL || window.location.href).href;
    } catch {
      return unwrapped;
    }
  }

  function reportStream(rawUrl, sourceContext, contentType) {
    const url = toAbsoluteTargetUrl(rawUrl);
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://')) || shouldSkip(url) || isSubPlaylistTrack(url)) return;
    const ct = (contentType || '').toLowerCase();
    const isMimeStream = ct.includes('mpegurl') || ct.includes('dash+xml');
    if (!isMimeStream && !isStreamUrl(url)) return;
    if (reportedUrls.has(url)) return;
    reportedUrls.add(url);

    const payload = {
      type: 'TVBRO_STREAM_CAPTURED',
      stream: {
        url: url,
        streamType: detectType(url, ct),
        title: document.title || window.__TV_BRO_TARGET_URL || sourceContext || 'Web Player',
        referer: window.__TV_BRO_TARGET_URL || window.location.href,
        cookies: document.cookie || '',
        userAgent: navigator.userAgent,
        timestamp: new Date().toISOString()
      }
    };

    postToAncestors(payload);
  }

  function notifyPageReady() {
    postToAncestors({
      type: 'TVBRO_PAGE_READY',
      url: window.__TV_BRO_TARGET_URL || window.location.href,
      title: document.title || ''
    });
  }

  function getUaParam() {
    try {
      return window.__TV_BRO_PROXY_UA || new URLSearchParams(window.location.search).get('ua') || 'tv';
    } catch {
      return 'tv';
    }
  }

  function inspectNetworkPayloadText(rawUrl, contentType, text) {
    if (!text || typeof text !== 'string' || text.length > 250000) return;
    const trimmed = text.trimStart();
    if (trimmed.startsWith('#EXTM3U')) {
      reportStream(rawUrl, 'f12-net-extm3u', 'application/vnd.apple.mpegurl');
      return;
    }
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('json') || ct.includes('text/plain') || /admin-ajax\.php|embed|player|video/i.test(rawUrl)) {
      const unescaped = text.replace(/\\\//g, '/').replace(/&amp;/g, '&');
      const matches = unescaped.match(STREAM_TEXT_RE);
      if (matches) {
        matches.forEach((u) => {
          const clean = u.replace(/[.,;)\]}'"]+$/, '');
          reportStream(clean, 'f12-net-payload');
        });
      }
    }
  }

  // Intercept Fetch with Cache + Priority Queue + F12 Network Body Inspection
  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    const method = (init && init.method ? String(init.method) : 'GET').toUpperCase();

    if (shouldSkip(rawUrl)) {
      return Promise.resolve(new Response('', { status: 200, headers: { 'Content-Type': 'text/plain' } }));
    }

    const isMedia = isStreamUrl(rawUrl);
    if (isMedia) {
      reportStream(rawUrl, 'fetch');
    }

    let finalInput = input;
    let finalUrl = rawUrl;
    if (typeof rawUrl === 'string' && rawUrl) {
      const proxied = toProxiedUrl(rawUrl);
      if (proxied !== rawUrl) {
        finalUrl = proxied;
        if (typeof input === 'string') {
          finalInput = finalUrl;
        } else if (typeof Request !== 'undefined' && input instanceof Request) {
          try {
            finalInput = new Request(finalUrl, input);
          } catch {}
        }
      }
    }

    const isCacheableGet = method === 'GET' && !isMedia && typeof finalInput === 'string' && !finalUrl.includes('/api/browse/capture');
    if (isCacheableGet) {
      const hit = getCachedResponse(finalUrl);
      if (hit) {
        return Promise.resolve(hit);
      }
    }

    const priority = isMedia ? 3 : 1;
    const dedupeKey = isCacheableGet ? finalUrl : undefined;

    return enqueueRequest(() => {
      return origFetch.call(window, finalInput, init).then((res) => {
        if (res) {
          const ct = res.headers.get('content-type') || '';
          if (/mpegurl|dash\+xml/i.test(ct)) {
            reportStream(rawUrl, 'fetch-manifest', ct);
          }
          const isStaticAsset = /\.(css|js|png|jpe?g|gif|webp|svg|woff2?|ttf|ico)(\?|$)/i.test(rawUrl);
          const shouldSniffText =
            !isStaticAsset &&
            res.ok &&
            (/json|text\/plain|text\/html|mpegurl/i.test(ct) || /admin-ajax\.php/i.test(rawUrl));

          if (shouldSniffText) {
            res.clone().text().then((txt) => {
              inspectNetworkPayloadText(rawUrl, ct, txt);
              if (isCacheableGet && /javascript|json|css|text\/plain/i.test(ct)) {
                setCachedResponse(finalUrl, res.status, ct, txt);
              }
            }).catch(() => {});
          }
        }
        return res;
      });
    }, priority, dedupeKey);
  };

  // Intercept XHR with Ad Short-Circuit, URL Sniffer & Response Content-Type + Body Sniffer
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url) {
    const args = Array.prototype.slice.call(arguments);
    if (typeof url === 'string') {
      this.__tvBroOrigUrl = toAbsoluteTargetUrl(url);
      if (shouldSkip(url)) {
        this.__tvBroSkipped = true;
        args[1] = 'data:text/plain,';
        return origOpen.apply(this, args);
      }
      if (isStreamUrl(this.__tvBroOrigUrl)) {
        reportStream(this.__tvBroOrigUrl, 'xhr');
      }
      const proxied = toProxiedUrl(url);
      if (proxied !== url) {
        args[1] = proxied;
      }
    }
    return origOpen.apply(this, args);
  };

  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function() {
    if (!this.__tvBroLoadHooked && !this.__tvBroSkipped) {
      this.__tvBroLoadHooked = true;
      this.addEventListener('load', () => {
        try {
          const ct = this.getResponseHeader('content-type') || '';
          if (/mpegurl|dash\+xml/i.test(ct) && this.__tvBroOrigUrl) {
            reportStream(this.__tvBroOrigUrl, 'xhr-manifest', ct);
          } else if (
            this.__tvBroOrigUrl &&
            (!this.responseType || this.responseType === 'text') &&
            typeof this.responseText === 'string' &&
            /json|text\/plain|text\/html|admin-ajax\.php/i.test(ct + ' ' + this.__tvBroOrigUrl)
          ) {
            inspectNetworkPayloadText(this.__tvBroOrigUrl, ct, this.responseText);
          }
        } catch {}
      });
    }
    return origXhrSend.apply(this, arguments);
  };

  // Intercept window.open so popups stay cleanly inside the proxied iframe
  window.open = function(targetUrl) {
    if (targetUrl && typeof targetUrl === 'string' && !shouldSkip(targetUrl)) {
      window.location.href = toProxiedUrl(unwrapProxiedUrl(targetUrl));
    }
    return window;
  };

  function submitProxiedGetForm(form) {
    try {
      const rawAction = form.getAttribute('action') || window.__TV_BRO_TARGET_URL || '';
      const unwrappedAction = unwrapProxiedUrl(rawAction);
      const base = window.__TV_BRO_TARGET_URL || window.location.href;
      const target = new URL(unwrappedAction || base, base);
      const fd = new FormData(form);
      fd.forEach((value, key) => {
        if (key === 'url' || key === 'ua' || key === 'r') return;
        if (typeof value === 'string') {
          target.searchParams.set(key, value);
        }
      });
      window.location.href = '/api/browse/proxy?url=' + encodeURIComponent(target.href).replace(/%2F/gi, '/') + '&ua=' + encodeURIComponent(getUaParam());
    } catch {}
  }

  // Intercept GET form submissions (e.g. Google Search) on window capture phase so ?url= and form query params are preserved
  window.addEventListener('submit', function(ev) {
    const form = ev.target;
    if (!form || form.tagName !== 'FORM') return;
    const method = (form.getAttribute('method') || 'GET').toUpperCase();
    if (method !== 'GET') return;
    ev.preventDefault();
    ev.stopPropagation();
    submitProxiedGetForm(form);
  }, true);

  // Intercept programmatic form.submit() and form.requestSubmit() calls (e.g. Google Search JS buttons)
  try {
    const origFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function() {
      const method = (this.getAttribute('method') || 'GET').toUpperCase();
      if (method === 'GET' && window.__TV_BRO_TARGET_URL) {
        submitProxiedGetForm(this);
        return;
      }
      return origFormSubmit.apply(this, arguments);
    };
    if (typeof HTMLFormElement.prototype.requestSubmit === 'function') {
      const origRequestSubmit = HTMLFormElement.prototype.requestSubmit;
      HTMLFormElement.prototype.requestSubmit = function() {
        const method = (this.getAttribute('method') || 'GET').toUpperCase();
        if (method === 'GET' && window.__TV_BRO_TARGET_URL) {
          submitProxiedGetForm(this);
          return;
        }
        return origRequestSubmit.apply(this, arguments);
      };
    }
  } catch {}

  // Ensure pressing Enter or clicking search button inside a GET search form (e.g. Google Search) submits cleanly
  window.addEventListener('keydown', function(ev) {
    if (ev.key !== 'Enter' || ev.shiftKey) return;
    const el = ev.target;
    if (!el || !el.closest) return;
    const form = el.closest('form');
    if (!form || (form.getAttribute('method') || 'GET').toUpperCase() !== 'GET') return;
    const qField = form.querySelector('[name="q"]');
    if (!qField) return;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'BUTTON') {
      if (typeof qField.value === 'string' && qField.value.trim().length > 0) {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
        submitProxiedGetForm(form);
      }
    }
  }, true);

  window.addEventListener('click', function(ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button, input[type="submit"]') : null;
    if (!btn) return;
    const form = btn.closest('form');
    if (!form || (form.getAttribute('method') || 'GET').toUpperCase() !== 'GET') return;
    const qField = form.querySelector('[name="q"]');
    if (!qField || typeof qField.value !== 'string' || !qField.value.trim()) return;
    const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
    const isSearchBtn = btn.type === 'submit' || aria.includes('ara') || aria.includes('search');
    if (isSearchBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      submitProxiedGetForm(form);
    }
  }, true);

  // Rewrite dynamic player iframe src attributes (e.g. SetPlay / FastPlay) through TV-Bro proxy
  function rewriteIframeElement(iframe) {
    try {
      if (!iframe || iframe.tagName !== 'IFRAME') return;
      const rawSrc = iframe.getAttribute('src');
      if (!rawSrc || rawSrc.startsWith('about:') || rawSrc.startsWith('data:') || rawSrc.startsWith('blob:') || rawSrc.startsWith('javascript:')) return;
      if (rawSrc.includes('/api/browse/proxy?')) return;
      if (rawSrc.includes('google.com/recaptcha') || rawSrc.includes('gstatic.com')) return;
      const proxied = toProxiedUrl(rawSrc);
      if (proxied && proxied !== rawSrc) {
        iframe.setAttribute('src', proxied);
      }
    } catch {}
  }

  try {
    const iframeSrcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    if (iframeSrcDesc && iframeSrcDesc.set) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        enumerable: true,
        get: iframeSrcDesc.get,
        set: function(val) {
          let nextVal = val;
          if (typeof val === 'string' && val && !val.startsWith('about:') && !val.startsWith('data:') && !val.startsWith('blob:') && !val.includes('/api/browse/proxy?') && !val.includes('google.com/recaptcha')) {
            nextVal = toProxiedUrl(val);
          }
          return iframeSrcDesc.set.call(this, nextVal);
        }
      });
    }
    const origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
      let nextVal = value;
      if (this.tagName === 'IFRAME' && String(name).toLowerCase() === 'src' && typeof value === 'string' && value && !value.startsWith('about:') && !value.startsWith('data:') && !value.startsWith('blob:') && !value.includes('/api/browse/proxy?') && !value.includes('google.com/recaptcha')) {
        nextVal = toProxiedUrl(value);
      }
      return origSetAttr.call(this, name, nextVal);
    };
  } catch {}

  const STREAM_TEXT_RE = /https?:\/\/[^\s'"<>()\\]+?(?:\.(?:m3u8|mp4|mpd)|\/manifests\/[^\s'"<>()\\]+\/master\.txt|hotstream\.club\/(?:list|m3u)\/[^\s'"<>()\\]+)(?:\?[^\s'"<>()\\]*)?/gi;

  // Scan <video>, <source>, <iframe>, and inline player <script> tags in DOM
  function scanDOM() {
    try {
      const googleConsent = document.getElementById('xe7COe');
      if (googleConsent) {
        googleConsent.remove();
        if (document.documentElement) document.documentElement.style.overflow = '';
        if (document.body) document.body.style.overflow = '';
      }

      const videos = document.querySelectorAll('video, video source, source');
      videos.forEach((el) => {
        const src = el.currentSrc || el.src || el.getAttribute('src');
        if (src && !src.startsWith('blob:')) {
          reportStream(src, 'dom');
        }
      });

      const iframes = document.querySelectorAll('iframe');
      iframes.forEach((f) => {
        rewriteIframeElement(f);
        const src = f.src;
        if (src && isStreamUrl(src)) {
          reportStream(src, 'iframe');
        }
      });

      const scripts = document.querySelectorAll('script:not([src])');
      scripts.forEach((s) => {
        const txt = s.textContent;
        if (!txt || txt.length > 250000) return;
        const unescaped = txt.replace(/\\\//g, '/').replace(/&amp;/g, '&');
        const matches = unescaped.match(STREAM_TEXT_RE);
        if (matches) {
          matches.forEach((u) => {
            const clean = u.replace(/[.,;)\]}'"]+$/, '');
            reportStream(clean, 'script');
          });
        }
      });
    } catch {}
  }

  window.addEventListener('message', function(ev) {
    if (ev.data && ev.data.type === 'TVBRO_SCAN_PAGE') {
      scanDOM();
    }
  });

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    notifyPageReady();
    setTimeout(scanDOM, 250);
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      notifyPageReady();
      setTimeout(scanDOM, 250);
    });
  }

  const observer = new MutationObserver(() => {
    scanDOM();
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      }
    });
  }
})();
