import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { acceptsGzip } from './http-transport.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

/**
 * @param {string} publicDir
 * @param {Record<string, string>} securityHeaders
 */
export function createStaticTransport(publicDir, securityHeaders) {
  const root = path.resolve(publicDir);

  return async (req, res, pathName, authenticated) => {
    const filePath = pathName === '/' ? '/index.html' : pathName;
    const resolved = path.normalize(path.join(root, filePath));
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders });
      res.end('Forbidden');
      return;
    }

    let stat;
    try {
      stat = await fs.promises.stat(resolved);
    } catch {
      stat = null;
    }
    if (!stat?.isFile()) {
      if (!authenticated) {
        res.writeHead(302, { Location: '/', ...securityHeaders });
        res.end();
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders });
        res.end('Not found');
      }
      return;
    }

    const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const revalidated = String(req.headers['if-none-match'] ?? '')
      .split(',')
      .map((value) => value.trim().replace(/^W\//, ''))
      .some((value) => value === '*' || value === etag);
    if (revalidated) {
      res.writeHead(304, { 'Cache-Control': 'no-cache', ETag: etag, ...securityHeaders });
      res.end();
      return;
    }

    const extension = path.extname(resolved);
    const compressible = ['.html', '.js', '.css', '.svg', '.json', '.webmanifest'].includes(extension);
    const gzip = compressible && stat.size >= 1024 && acceptsGzip(req);
    res.writeHead(200, {
      'Content-Type': MIME[extension] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
      Vary: 'Accept-Encoding',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : { 'Content-Length': stat.size }),
      ...securityHeaders,
    });
    const source = fs.createReadStream(resolved);
    try {
      if (gzip) await pipeline(source, zlib.createGzip(), res);
      else await pipeline(source, res);
    } catch (err) {
      if (!res.destroyed) res.destroy(err);
    }
  };
}
