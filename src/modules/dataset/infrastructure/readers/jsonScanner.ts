/** What the streaming JSON scanner reports (06 §2.2): records are handed over as raw JSON text, one at a time. */
export type JsonEvent =
  | { kind: 'root'; type: 'array' | 'object' | 'value' }
  /** An element of the root array. */
  | { kind: 'element'; text: string }
  /** A root-object member whose value is not an array. */
  | { kind: 'member'; key: string; text: string }
  /** A root-object member whose value is an array: start, each element, end. */
  | { kind: 'arrayStart'; key: string }
  | { kind: 'memberElement'; key: string; text: string }
  | { kind: 'arrayEnd'; key: string }
  /** A root that is a primitive (`42`, `"x"`). */
  | { kind: 'value'; text: string };

const WS = new Set([' ', '\t', '\n', '\r']);

/**
 * Character-level JSON scanner fed with text pieces: tracks strings / escapes / nesting and cuts the text of every
 * record (root array elements, root object members, elements of arrays inside the root object). Nothing but the
 * record being read is kept. Syntax inside records is checked later by JSON.parse.
 */
export class JsonScanner {
  private depth = 0;
  private inString = false;
  private escape = false;
  private rootType: 'array' | 'object' | 'value' | null = null;
  /** Captured text of the current record / key. */
  private buffer = '';
  private capturing = false;
  /** Root object: the key being read / last key, and whether we are in its array value. */
  private key: string | null = null;
  private readingKey = false;
  private memberArray = false;
  private expectValue = false;
  private readonly events: JsonEvent[] = [];

  push(text: string): JsonEvent[] {
    for (let i = 0; i < text.length; i++) this.char(text[i]);
    return this.events.splice(0);
  }

  end(): JsonEvent[] {
    if (this.rootType === 'value' && this.buffer.trim()) this.events.push({ kind: 'value', text: this.buffer.trim() });
    else if (this.rootType === null) throw new Error('empty JSON');
    else if (this.depth !== 0) throw new Error('unexpected end of JSON input');
    this.buffer = '';
    return this.events.splice(0);
  }

  /** Depth where records start: 1 in a root array, 1 for root-object member values, 2 inside a member array. */
  private recordDepth(): number {
    if (this.rootType === 'array') return 1;
    return this.memberArray ? 2 : 1;
  }

  private emitRecord(): void {
    const text = this.buffer.trim();
    this.buffer = '';
    this.capturing = false;
    if (!text) return;
    if (this.rootType === 'array') this.events.push({ kind: 'element', text });
    else if (this.memberArray) this.events.push({ kind: 'memberElement', key: this.key ?? '', text });
    else {
      this.events.push({ kind: 'member', key: this.key ?? '', text });
      this.expectValue = false;
    }
  }

  private char(ch: string): void {
    if (this.inString) {
      if (this.capturing || this.readingKey || this.rootType === 'value') this.buffer += ch;
      if (this.escape) this.escape = false;
      else if (ch === '\\') this.escape = true;
      else if (ch === '"') {
        this.inString = false;
        if (this.readingKey) {
          this.key = JSON.parse(this.buffer) as string;
          this.buffer = '';
          this.readingKey = false;
        }
      }
      return;
    }
    if (this.rootType === null) {
      if (WS.has(ch) || ch === '﻿') return;
      if (ch === '[') {
        this.rootType = 'array';
        this.depth = 1;
        this.events.push({ kind: 'root', type: 'array' });
      } else if (ch === '{') {
        this.rootType = 'object';
        this.depth = 1;
        this.events.push({ kind: 'root', type: 'object' });
      } else {
        this.rootType = 'value';
        this.events.push({ kind: 'root', type: 'value' });
        this.buffer = ch;
        if (ch === '"') this.inString = true;
      }
      return;
    }
    if (this.rootType === 'value') {
      this.buffer += ch;
      if (ch === '"') this.inString = true;
      return;
    }

    const recordDepth = this.recordDepth();
    // Root object, depth 1, outside any value: keys, ':' and ','.
    if (this.rootType === 'object' && this.depth === 1 && !this.capturing) {
      if (WS.has(ch) || ch === ',') return;
      if (ch === '}') {
        this.depth = 0;
        return;
      }
      if (!this.expectValue) {
        if (ch === '"') {
          this.readingKey = true;
          this.inString = true;
          this.buffer = '"';
          return;
        }
        if (ch === ':') {
          this.expectValue = true;
          return;
        }
        throw new Error(`unexpected "${ch}" in JSON object`);
      }
      if (ch === '[') {
        this.memberArray = true;
        this.depth = 2;
        this.expectValue = false;
        this.events.push({ kind: 'arrayStart', key: this.key ?? '' });
        return;
      }
      // Any other value: capture until the ',' / '}' that closes it at depth 1.
      this.capturing = true;
      this.buffer = '';
    }

    // Between records at record depth: separators and the closing bracket.
    if (!this.capturing && this.depth === recordDepth) {
      if (WS.has(ch) || ch === ',') return;
      if (ch === ']') {
        if (this.memberArray) {
          this.memberArray = false;
          this.depth = 1;
          this.events.push({ kind: 'arrayEnd', key: this.key ?? '' });
        } else this.depth = 0;
        return;
      }
      this.capturing = true;
      this.buffer = '';
    }

    if (this.capturing) {
      // A record ends at a separator / closer seen at its own depth.
      if (this.depth === recordDepth && (ch === ',' || ch === ']' || ch === '}')) {
        this.emitRecord();
        if (ch === ',') return;
        // Re-handle the closer outside the record.
        this.char(ch);
        return;
      }
      this.buffer += ch;
    }
    if (ch === '"') this.inString = true;
    else if (ch === '{' || ch === '[') this.depth++;
    else if (ch === '}' || ch === ']') this.depth--;
  }
}
