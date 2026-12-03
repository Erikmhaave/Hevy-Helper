import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(MODULE_DIR, '..', 'data');

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function keyFromSecret(secret, salt) {
  return crypto.scryptSync(String(secret), salt, 32);
}

export function encryptJson(obj, secret) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = keyFromSecret(secret, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(obj), 'utf8');
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 2,
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: enc.toString('hex'),
  });
}

export function decryptJson(payload, secret) {
  const { v, salt, iv, tag, data } = JSON.parse(payload);
  let key;
  if (v === 2) {
    key = keyFromSecret(secret, Buffer.from(salt, 'hex'));
  } else {
    key = crypto.createHash('sha256').update(String(secret)).digest();
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]);
  return JSON.parse(dec.toString('utf8'));
}

export class SecureFileStore {
  constructor(filename, secret) {
    ensureDataDir();
    this.file = path.join(DATA_DIR, filename);
    this.secret = secret;
    this.data = this.#load();
  }

  #load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      return decryptJson(raw, this.secret);
    } catch {
      return {};
    }
  }

  get(key) {
    return this.data[key];
  }

  keys() {
    return Object.keys(this.data);
  }

  set(key, value) {
    this.data[key] = value;
    this.#persist();
  }

  delete(key) {
    delete this.data[key];
    this.#persist();
  }

  #persist() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, encryptJson(this.data, this.secret), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

export class JsonCache {
  constructor(filename, secret = '') {
    ensureDataDir();
    this.file = path.join(DATA_DIR, filename);
    this.secret = secret;
    this.data = this.#load();
  }

  #load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      return {};
    }
    if (this.secret) {
      try {
        return decryptJson(raw, this.secret);
      } catch {
        const parsed = this.#parsePlain(raw);
        if (parsed && (parsed.iv || parsed.v !== undefined)) return {};
        return parsed;
      }
    }
    return this.#parsePlain(raw);
  }

  #parsePlain(raw) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    const tmp = this.file + '.tmp';
    const payload = this.secret ? encryptJson(this.data, this.secret) : JSON.stringify(this.data);
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
