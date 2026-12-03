// Electron can deliver a final chunk after aborting a URLLoader. Pull one chunk
// at a time and discard in-flight reads after consumer cancellation.
function responseStream(response) {
  const reader=response[Symbol.asyncIterator]();
  let finished=false;
  return new ReadableStream({
    async pull(controller) {
      try {
        const {done,value}=await reader.next();
        if (finished) return;
        if (done) {finished=true; controller.close();}
        else controller.enqueue(value);
      } catch(error) {if (!finished) {finished=true;controller.error(error);}}
    },
    cancel() {finished=true;response.destroy();}
  });
}

// This session is private to the catalog and media cache. Only its own loopback
// proxy gets credentials; HTTP origin challenges never receive them.
function musicNetwork(session, getEndpoint, net = require('electron').net) {
  let desired = null;
  let configured = Promise.resolve();
  async function fetchMusic(input, options = {}, redirects = 0) {
    const endpoint = getEndpoint();
    const key = endpoint ? JSON.stringify([endpoint.host, endpoint.port, endpoint.username]) : '';
    if (key !== desired) {
      desired = key;
      configured = configured.catch(() => {}).then(async () => {
        await session.setProxy(endpoint ? { mode: 'fixed_servers', proxyRules: 'http://' + endpoint.host + ':' + endpoint.port } : { mode: 'system' });
        await session.closeAllConnections();
      }).catch(error => { if (key === desired) desired = null; throw error; });
    }
    await configured;
    options.signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const url = new URL(input);
      const request = net.request({session, url: url.href, method: options.method ?? 'GET', redirect: 'manual'});
      let activeResponse;
      for (const [key, value] of new Headers(options.headers)) request.setHeader(key, value);
      const abort = () => { activeResponse?.destroy(); request.abort(); reject(options.signal.reason ?? Error('已取消')); };
      options.signal?.addEventListener('abort', abort, {once: true});
      request.on('close', () => options.signal?.removeEventListener('abort', abort));
      request.on('error', reject);
      request.on('login', (info, respond) => {
        if (endpoint && info.isProxy && info.host === endpoint.host && info.port === endpoint.port) respond(endpoint.username, endpoint.password);
        else respond();
      });
      request.on('redirect', (_status, _method, location) => {
        request.abort();
        if (redirects >= 8 || new URL(location).protocol !== 'https:') reject(Error('音乐资源重定向无效'));
        else resolve(fetchMusic(location, options, redirects + 1));
      });
      request.on('response', response => {
        try {
          activeResponse=response;
          // Chromium may decode Content-Disposition filenames to Unicode. The cache
          // uses its own catalog filenames and only needs these HTTP metadata fields.
          const headers = new Headers();
          const incoming = response.headers;
          // Electron exposes a singleton as a string and repeated headers as arrays.
          // Chromium has already decoded the body, so encoded byte offsets do not apply.
          const codings = String(incoming['content-encoding'] ?? '').toLowerCase().split(',');
          const decoded = codings.some(coding => coding.trim() !== '' && coding.trim() !== 'identity');
          for (const name of ['content-type','content-length','content-range','accept-ranges','etag','last-modified']) {
            if (decoded && ['content-length','content-range','accept-ranges'].includes(name)) continue;
            for (const value of [].concat(incoming[name] ?? [])) {
              if (typeof value === 'string' && /^[\x20-\x7e\t]+$/.test(value)) headers.append(name,value);
            }
          }
          const empty = options.method === 'HEAD' || [204, 205, 304].includes(response.statusCode);
          if (empty) response.resume();
          resolve(new Response(empty ? null : responseStream(response), {status: response.statusCode, headers}));
        } catch(error) {
          response.destroy();
          reject(error);
        }
      });
      request.end();
    });
  }
  return fetchMusic;
}
module.exports = { musicNetwork };
