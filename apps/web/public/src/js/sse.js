export class SseParser {
  constructor({ onData, onDone = () => {}, maxBufferChars = 1_000_000 } = {}) {
    this.onData = onData ?? (() => {});
    this.onDone = onDone;
    this.maxBufferChars = maxBufferChars;
    this.decoder = new TextDecoder();
    this.buffer = '';
    this.sawDone = false;
  }

  processEvent(raw) {
    const data = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
      .trim();
    if (!data) return;
    if (data === '[DONE]') {
      this.sawDone = true;
      this.onDone();
      return;
    }
    this.onData(data);
  }

  drain(final = false) {
    while (true) {
      const match = this.buffer.match(/\r?\n\r?\n/);
      if (!match) break;
      const raw = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      this.processEvent(raw);
    }
    if (final && this.buffer.trim()) {
      const raw = this.buffer;
      this.buffer = '';
      this.processEvent(raw);
    }
    if (this.buffer.length > this.maxBufferChars) throw new Error('SSE buffer exceeded its limit');
  }

  push(value) {
    this.buffer += this.decoder.decode(value, { stream: true });
    this.drain();
  }

  end() {
    this.buffer += this.decoder.decode();
    this.drain(true);
    return this.sawDone;
  }
}
