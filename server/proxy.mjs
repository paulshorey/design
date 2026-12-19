import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function rewriteUrlPath(originalUrl, stripPrefixPath) {
  if (!stripPrefixPath) return originalUrl;
  const qIndex = originalUrl.indexOf('?');
  const rawPath = qIndex >= 0 ? originalUrl.slice(0, qIndex) : originalUrl;
  const search = qIndex >= 0 ? originalUrl.slice(qIndex) : '';
  let stripped = rawPath.startsWith(stripPrefixPath)
    ? rawPath.slice(stripPrefixPath.length)
    : rawPath;
  if (!stripped.startsWith('/')) {
    stripped = '/' + stripped;
  }
  return stripped + search;
}

/**
 * Reverse-proxy a standard HTTP request to an upstream target URL.
 */
export function proxyHttpRequest(req, res, targetBaseUrl, options = {}) {
  const target = new URL(targetBaseUrl);
  const isHttps = target.protocol === 'https:';
  const transport = isHttps ? https : http;
  const upstreamPath = rewriteUrlPath(req.url || '/', options.stripPrefixPath);

  const headers = { ...req.headers };
  headers.host = target.host;
  headers['x-forwarded-host'] = req.headers.host || '';
  headers['x-forwarded-proto'] = req.socket.encrypted ? 'https' : 'http';
  const remoteAddr = req.socket.remoteAddress || '';
  headers['x-forwarded-for'] = headers['x-forwarded-for']
    ? `${headers['x-forwarded-for']}, ${remoteAddr}`
    : remoteAddr;

  const proxyReq = transport.request(
    {
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: upstreamPath,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(
        `Upstream dev/app server unavailable (${targetBaseUrl}): ${err.message}\n`,
      );
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq);
}

/**
 * Reverse-proxy a WebSocket upgrade (e.g., Vite HMR or custom WS servers).
 */
export function proxyWsUpgrade(req, clientSocket, head, targetBaseUrl, options = {}) {
  const target = new URL(targetBaseUrl);
  const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
  const upstreamPath = rewriteUrlPath(req.url || '/', options.stripPrefixPath);

  const upstreamSocket = net.connect(port, target.hostname, () => {
    const rawHeaders = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1];
      if (name.toLowerCase() === 'host') {
        rawHeaders.push(`Host: ${target.host}`);
      } else {
        rawHeaders.push(`${name}: ${value}`);
      }
    }

    const requestLine = `${req.method} ${upstreamPath} HTTP/${req.httpVersion}\r\n`;
    upstreamSocket.write(requestLine + rawHeaders.join('\r\n') + '\r\n\r\n');
    if (head && head.length > 0) {
      upstreamSocket.write(head);
    }

    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  if (options.closeOnEnd) {
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      if (!clientSocket.destroyed) clientSocket.destroy();
    };

    upstreamSocket.on('error', cleanup);
    upstreamSocket.on('close', cleanup);
    clientSocket.on('error', cleanup);
    clientSocket.on('close', cleanup);
  } else {
    upstreamSocket.on('error', () => {
      clientSocket.destroy();
    });

    clientSocket.on('error', () => {
      upstreamSocket.destroy();
    });
  }
}
