// From cloc-fusion 1.7.0 (commit b76fa537f106), MIT licence; this product's own copy.
// Archive downloads without Node's fetch. Node's fetch always sends "Sec-Fetch-Mode: cors", a
// browser header it cannot be told to drop, and GitLab's archive endpoint refuses any request
// carrying it as hotlinking (HTTP 406). A plain http(s) request sends only the headers given.
// HTTPS_PROXY / HTTP_PROXY are honoured (a CONNECT tunnel for https), and NO_PROXY with exact
// hosts, domain suffixes and IPv4 ranges. Redirects are returned, not followed, like
// fetch(..., { redirect: 'manual' }), so ApiClient keeps deciding where credentials may go.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';

const ipv4 = (s) => (net.isIPv4(s) ? s.split('.').reduce((n, x) => (n << 8) + Number(x), 0) >>> 0 : null);

/** Whether NO_PROXY exempts this host: "*", exact names, ".suffix" / "*.suffix" / "suffix", IPv4 and IPv4/CIDR. */
export function bypassesProxy(host, noProxy = '') {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  for (const raw of noProxy.split(',')) {
    const e = raw.trim().toLowerCase().replace(/:\d+$/, '');
    if (!e) continue;
    if (e === '*' || e === h) return true;
    const cidr = e.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
    if (cidr && ipv4(h) !== null) {
      const bits = Number(cidr[2]);
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      if (((ipv4(h) & mask) >>> 0) === ((ipv4(cidr[1]) & mask) >>> 0)) return true;
      continue;
    }
    const suffix = e.replace(/^\*?\./, '');
    if (ipv4(h) === null && (h === suffix || h.endsWith(`.${suffix}`))) return true;
  }
  return false;
}

/** The proxy URL to use for a target, or null. */
export function proxyFor(target, env = process.env) {
  const u = new URL(target);
  const proxy = u.protocol === 'https:' ? env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy : env.HTTP_PROXY || env.http_proxy;
  if (!proxy || bypassesProxy(u.hostname, env.NO_PROXY ?? env.no_proxy ?? '')) return null;
  try {
    return new URL(proxy);
  } catch {
    return null;
  }
}

/**
 * A Node stream as a web ReadableStream, with backpressure and a single close. Readable.toWeb is
 * not used: on Node 18 a stream converted with it and back (Readable.fromWeb) closes twice and
 * throws "Controller is already closed".
 */
function webStream(res) {
  let done = false;
  const finish = (fn) => {
    if (done) return;
    done = true;
    try {
      fn();
    } catch {}
  };
  return new ReadableStream({
    start(c) {
      res.on('data', (chunk) => {
        if (done) return;
        c.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if (c.desiredSize <= 0) res.pause();
      });
      res.on('end', () => finish(() => c.close()));
      res.on('error', (err) => finish(() => c.error(err)));
      res.on('aborted', () => finish(() => c.error(new Error('the download was cut off'))));
    },
    pull() {
      res.resume();
    },
    cancel() {
      done = true;
      res.destroy();
    },
  });
}

const proxyAuth = (p) => (p.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}` } : {});

/** A fetch-compatible GET/HEAD for downloads: (url, { method, headers, signal }) → Response. */
export function nodeFetch(url, { method = 'GET', headers = {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const secure = u.protocol === 'https:';
    const port = Number(u.port) || (secure ? 443 : 80);
    const proxy = proxyFor(u.href);
    const respond = (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
      const status = res.statusCode;
      const empty = method === 'HEAD' || [204, 205, 304].includes(status);
      if (empty) res.resume();
      resolve(new Response(empty ? null : webStream(res), { status, statusText: res.statusMessage, headers: h }));
    };
    const send = (options) => {
      const req = (secure ? https : http).request({ method, headers: { ...headers, Host: u.host }, signal, ...options }, respond);
      req.on('error', reject);
      req.end();
    };
    if (!proxy) return send({ host: u.hostname, port, path: u.pathname + u.search });
    const pPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
    if (!secure) {
      // Plain http through the proxy: the absolute URL as the request target.
      const req = http.request({ host: proxy.hostname, port: pPort, method, path: u.href, headers: { ...headers, Host: u.host, ...proxyAuth(proxy) }, signal }, respond);
      req.on('error', reject);
      return req.end();
    }
    const connect = http.request({ host: proxy.hostname, port: pPort, method: 'CONNECT', path: `${u.hostname}:${port}`, headers: { Host: `${u.hostname}:${port}`, ...proxyAuth(proxy) }, signal });
    connect.on('connect', (res, socket) => {
      // The proxy may reset the tunnel once a transfer is done: errors while one is running reach
      // the request through the TLS socket on top; a late reset is harmless and must not crash the run.
      socket.on('error', () => {});
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`the proxy refused a tunnel to ${u.host} (HTTP ${res.statusCode})`));
      }
      send({ host: u.hostname, port, path: u.pathname + u.search, agent: false, createConnection: () => tls.connect({ socket, servername: u.hostname }) });
    });
    connect.on('error', reject);
    connect.end();
  });
}
