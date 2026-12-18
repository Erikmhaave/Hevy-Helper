import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode, errorMessage } from './errors.js';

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

function keyFromSecretAsync(secret, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(secret), salt, 32, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

function temporaryFile(file) {
  return `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
}

function writeFileAtomicSync(file, payload) {
  const tmp = temporaryFile(file);
  try {
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function writeFileAtomic(file, payload) {
  const tmp = temporaryFile(file);
  try {
    await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } finally {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
  }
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

async function encryptJsonAsync(obj, secret) {
  const plain = Buffer.from(JSON.stringify(obj), 'utf8');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await keyFromSecretAsync(secret, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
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

function commitSnapshot(target, snapshot) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, snapshot);
}

class FileStore {
  #file;
  #data;
  #serializeSync;
  #serializeAsync;
  #version = 0;
  #persistedVersion = 0;
  #pendingData = null;
  #writer = /** @type {Promise<void> | null} */ (null);

  constructor(file, data, serializeSync, serializeAsync) {
    this.#file = file;
    this.#data = data;
    this.#serializeSync = serializeSync;
    this.#serializeAsync = serializeAsync;
  }

  updateSync(mutator) {
    if (this.#writer) throw new Error(`Cannot synchronously write ${this.#file} while an async write is pending`);
    const draft = structuredClone(this.#data);
    mutator(draft);
    const payload = this.#serializeSync(draft);
    writeFileAtomicSync(this.#file, payload);
    commitSnapshot(this.#data, draft);
    this.#version += 1;
    this.#persistedVersion = this.#version;
  }

  updateAsync(mutator) {
    const draft = structuredClone(this.#pendingData ?? this.#data);
    mutator(draft);
    this.#pendingData = draft;
    this.#version += 1;
    return this.#ensureWriter();
  }

  #ensureWriter() {
    if (!this.#writer) {
      let resolveWriter = (value) => {};
      let rejectWriter = (err) => {};
      const writer = /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
        resolveWriter = resolve;
        rejectWriter = reject;
      }));
      this.#writer = writer;
      this.#drain().then(() => resolveWriter(undefined), (err) => rejectWriter(err));
    }
    return this.#writer;
  }

  async #drain() {
    try {
      while (this.#persistedVersion < this.#version) {
        const version = this.#version;
        const snapshot = structuredClone(this.#pendingData ?? this.#data);
        const payload = await this.#serializeAsync(snapshot);
        await writeFileAtomic(this.#file, payload);
        commitSnapshot(this.#data, snapshot);
        this.#persistedVersion = version;
        if (version === this.#version) this.#pendingData = null;
      }
    } catch (err) {
      this.#pendingData = null;
      this.#version = this.#persistedVersion;
      throw err;
    } finally {
      this.#writer = null;
    }
  }

  flush() {
    if (!this.#writer && this.#persistedVersion < this.#version) this.#ensureWriter();
    return this.#writer ?? Promise.resolve();
  }
}

export class SecureFileStore {
  /**
   * @param {string} filename
   * @param {string} secret
   * @param {((value: any, key: string) => void) | null} [validateEntry]
   */
  constructor(filename, secret, validateEntry = null) {
    ensureDataDir();
    this.file = path.join(DATA_DIR, filename);
    this.secret = secret;
    this.validateEntry = validateEntry;
    this.data = this.#load();
    this.#validateAll();
    this.writer = new FileStore(
      this.file,
      this.data,
      (data) => encryptJson(data, this.secret),
      (data) => encryptJsonAsync(data, this.secret),
    );
  }

  #load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return {};
      throw err;
    }
    try {
      return decryptJson(raw, this.secret);
    } catch (err) {
      throw new Error(`Could not decrypt store ${this.file}: ${errorMessage(err, 'invalid encrypted data')}`, { cause: err });
    }
  }

  #validateAll() {
    if (!this.validateEntry) return;
    for (const [key, value] of Object.entries(this.data)) this.validateEntry(value, key);
  }

  get(key) {
    return this.data[key];
  }

  keys() {
    return Object.keys(this.data);
  }

  set(key, value) {
    this.validateEntry?.(value, key);
    this.writer.updateSync((draft) => {
      draft[key] = value;
    });
  }

  setAsync(key, value) {
    this.validateEntry?.(value, key);
    return this.writer.updateAsync((draft) => {
      draft[key] = value;
    });
  }

  delete(key) {
    this.writer.updateSync((draft) => {
      delete draft[key];
    });
  }

  deleteAsync(key) {
    return this.writer.updateAsync((draft) => {
      delete draft[key];
    });
  }

  flush() {
    return this.writer.flush();
  }
}

export class JsonCache {
  /**
   * @param {string} filename
   * @param {string} [secret]
   * @param {((value: any, key: string) => void) | null} [validateEntry]
   */
  constructor(filename, secret = '', validateEntry = null) {
    ensureDataDir();
    this.file = path.join(DATA_DIR, filename);
    this.secret = secret;
    this.validateEntry = validateEntry;
    this.data = this.#load();
    this.#validateAll();
    this.writer = new FileStore(
      this.file,
      this.data,
      (data) => this.secret ? encryptJson(data, this.secret) : JSON.stringify(data),
      async (data) => this.secret ? encryptJsonAsync(data, this.secret) : JSON.stringify(data),
    );
  }

  #load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return {};
      throw err;
    }
    if (this.secret) {
      try {
        return decryptJson(raw, this.secret);
      } catch (err) {
        throw new Error(`Could not decrypt cache ${this.file}; refusing to use plaintext or discard data: ${errorMessage(err, 'invalid encrypted data')}`, { cause: err });
      }
    }
    return this.#parsePlain(raw);
  }

  #parsePlain(raw) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Invalid cache data in ${this.file}`);
    return parsed;
  }

  #validateAll() {
    if (!this.validateEntry) return;
    for (const [key, value] of Object.entries(this.data)) this.validateEntry(value, key);
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.validateEntry?.(value, key);
    this.writer.updateSync((draft) => {
      draft[key] = value;
    });
  }

  setAsync(key, value) {
    this.validateEntry?.(value, key);
    return this.writer.updateAsync((draft) => {
      draft[key] = value;
    });
  }

  flush() {
    return this.writer.flush();
  }
}
