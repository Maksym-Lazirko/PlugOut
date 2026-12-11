/* PlugOut — client for the local test DAW service.
   The service runs on 127.0.0.1:8124 and is started with `node host/server.js`. */
(function () {
  'use strict';

  const BASE = 'http://127.0.0.1:8124';

  function toBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function encodeEntries(entries) {
    return entries.map(function (entry) {
      if (entry.text != null) return { path: entry.path, text: entry.text };
      return { path: entry.path, data: toBase64(entry.data) };
    });
  }

  async function request(route, body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 240000);
    try {
      let response;
      try {
        response = await fetch(BASE + route, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal
        });
      } catch (err) {
        throw new Error('The local test host is not running. Start it with: node host/server.js');
      }
      const data = await response.json();
      if (!response.ok && !data.error) throw new Error('The test host answered HTTP ' + response.status + '.');
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('The test host did not answer in time.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  window.PlugOutHost = {
    base: BASE,
    health: function () { return request('/api/health', null, 5000); },
    disk: function () { return request('/api/disk', null, 2500); },
    icon: function (payload) { return request('/api/icon', payload, 15000); },
    shortcut: function () { return request('/api/shortcut', {}, 20000); },
    test: function (payload) { return request('/api/test', payload, 300000); },
    buildTest: function (payload) { return request('/api/build-test', payload, 300000); },
    buildOnly: function (payload) { return request('/api/build-only', payload, 300000); },
    encodeEntries: encodeEntries
  };
})();
