import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index > -1) {
      try {
        out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
      } catch {}
    }
  }
  return out;
}

export function acceptsGzip(req) {
  let gzip = -1;
  let wildcard = -1;
  for (const entry of String(req.headers['accept-encoding'] ?? '').split(',')) {
    const [rawName, ...params] = entry.trim().toLowerCase().split(';');
    const name = rawName.trim();
    const qParam = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const quality = qParam ? Number(qParam.slice(2)) : 1;
    if (name === 'gzip') gzip = Number.isFinite(quality) ? quality : 0;
    else if (name === '*') wildcard = Number.isFinite(quality) ? quality : 0;
  }
  return (gzip >= 0 ? gzip : Math.max(0, wildcard)) > 0;
}

/** @param {Record<string, string>} securityHeaders */
export function createHttpTransport(securityHeaders) {
  function sendBuffer(req, res, status, body, contentType, headers = {}) {
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const gzip = buffer.length >= 1024 && acceptsGzip(req);
    res.writeHead(status, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
      ...securityHeaders,
      ...headers,
    });
    if (!gzip) {
      res.end(buffer);
      return;
    }
    zlib.gzip(buffer, (err, compressed) => {
      if (err) {
        res.destroy(err);
        return;
      }
      res.end(compressed);
    });
  }

  function sendJson(res, status, obj, headers = {}) {
    sendBuffer(res.req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8', headers);
  }

  function sendText(res, status, text, contentType, headers = {}) {
    sendBuffer(res.req, res, status, text, contentType, headers);
  }

  async function sendChunks(req, res, chunks) {
    const source = Readable.from(chunks);
    if (acceptsGzip(req)) await pipeline(source, zlib.createGzip(), res);
    else await pipeline(source, res);
  }

  function readRawBody(req, limit = 512 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let rejected = false;
      const chunks = [];
      req.on('data', (chunk) => {
        if (rejected) return;
        size += chunk.length;
        if (size > limit) {
          rejected = true;
          /** @type {Error & { statusCode?: number }} */
          const error = new Error('Body too large');
          error.statusCode = 413;
          reject(error);
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (err) => {
        if (!rejected) reject(err);
      });
    });
  }

  async function readBody(req, limit = 512 * 1024) {
    const raw = await readRawBody(req, limit);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected an object');
      return parsed;
    } catch {
      /** @type {Error & { statusCode?: number }} */
      const error = new Error('Invalid JSON body; expected an object');
      error.statusCode = 400;
      throw error;
    }
  }

  return { sendBuffer, sendJson, sendText, sendChunks, readRawBody, readBody };
}
