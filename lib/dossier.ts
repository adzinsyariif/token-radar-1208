// The dashboard dossier for token-radar-01, written from the bounty spec.
//
// A dossier is one JSON object, written as canonical JSON (object keys in
// code-unit order, no whitespace): the schema name, the cover index, the
// screenshots as base64 with their sha256, and a text of the dashboard's
// source capped at a byte limit. The text opens with a "## Dashboard" block
// listing every dashboard file with its size, then a "## Source" section
// per text file, each file in path order, whole while it fits; the first
// file that does not fit whole is shown up to its last complete line that
// fits, with a note of how many of its lines are hidden, and a final line
// counts the whole files and bytes left out. Files that are not source
// (.html .css .js .json .mjs .svg .md .txt) are listed, never shown.
//
// This is an independent implementation of that spec, written for this
// entry. It throws DossierError whenever a cap cannot be kept.

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const DOSSIER_SCHEMA = 'makefun/dossier/v1';
export const DOSSIER_MAX_BYTES = 4 * 1024 * 1024;
export const DOSSIER_MAX_IMAGES = 8;

const NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SOURCE_EXT = /\.(?:html|css|js|json|mjs|svg|md|txt)$/;

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEAD = [0xff, 0xd8, 0xff];

export class DossierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DossierError';
  }
}

export interface DossierCaps {
  text_max_bytes: number;
  screenshots?: { max: number; max_bytes: number };
  dashboard?: { max_files: number; max_bytes: number };
}

const utf8Len = (s: string): number => Buffer.byteLength(s, 'utf8');
const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const startsWith = (b: Uint8Array, magic: readonly number[]): boolean =>
  b.length >= magic.length && magic.every((x, i) => b[i] === x);

/** Canonical JSON: sorted keys, no whitespace, plain values only. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: ${value} is not finite`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('canonicalJson: only plain objects and arrays');
    }
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort(cmpStr)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
}

/**
 * A regular file's bytes, at most `cap` long. Symlinks, directories and
 * missing files are refused; the file is opened without following links
 * and re-checked after opening, so a file that grows past the cap mid-read
 * is refused too.
 */
function readPlain(path: string, cap: number, what: string): Uint8Array {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new DossierError(`buildDossier: ${what} cannot be read`);
  }
  if (!st.isFile()) throw new DossierError(`buildDossier: ${what} is not a regular file`);
  if (st.size > cap) throw new DossierError(`buildDossier: ${what} is ${st.size} bytes, over the ${cap} a dossier reads`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new DossierError(`buildDossier: ${what} is not a regular file`);
  }
  try {
    const size = fstatSync(fd).size;
    if (size > cap) throw new DossierError(`buildDossier: ${what} is ${size} bytes, over the ${cap} a dossier reads`);
    const buf = Buffer.alloc(size);
    let at = 0;
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at);
      if (n === 0) break;
      at += n;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, at);
  } finally {
    closeSync(fd);
  }
}

/** Lines in a byte string: newlines, plus one for a trailing partial line. */
function countLines(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  let n = 0;
  for (const b of bytes) if (b === 0x0a) n++;
  return bytes[bytes.length - 1] === 0x0a ? n : n + 1;
}

/** A fence one backtick longer than the longest backtick run in the body. */
function fenceFor(body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

function langOf(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  return ext === 'mjs' ? 'js' : ext;
}

interface DashEntry {
  path: string;
  size: number;
}

/**
 * Every regular file under the dashboard directory, in path order.
 * Dot-directories, bad names, non-file entries and the optional caps are
 * refused. The walk pops directories off a stack, so siblings are visited
 * in readdir order and the final list is sorted by path.
 */
function walkDashboard(root: string, caps: { max_files: number; max_bytes: number } | null): DashEntry[] {
  let st;
  try {
    st = lstatSync(root);
  } catch {
    throw new DossierError('buildDossier: no dashboard/ directory: the page and its source are what the judge reads');
  }
  if (!st.isDirectory()) throw new DossierError('buildDossier: dashboard is not a directory');
  const found: DashEntry[] = [];
  let total = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    const dir = rel === '' ? root : join(root, rel);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) throw new DossierError(`buildDossier: dashboard/${p} is a dot-directory`);
        stack.push(p);
      } else if (e.isFile()) {
        if (!NAME_OK.test(e.name)) {
          throw new DossierError(`buildDossier: dashboard/${p}: a file's name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
        }
        const size = lstatSync(join(root, p)).size;
        found.push({ path: p, size });
        total += size;
        if (caps !== null && found.length > caps.max_files) {
          throw new DossierError(`buildDossier: dashboard/ holds more than the ${caps.max_files} files it may`);
        }
        if (caps !== null && total > caps.max_bytes) {
          throw new DossierError(`buildDossier: dashboard/'s files come to more than the ${caps.max_bytes} bytes they may`);
        }
      } else {
        throw new DossierError(`buildDossier: dashboard/${p} is neither a file nor a directory`);
      }
    }
  }
  return found.sort((a, b) => cmpStr(a.path, b.path));
}

interface ShownSection {
  heading: string;
  bytes: number; // the file's own bytes, for the left-out count
  size: number; // heading + fenced block, in UTF-8 bytes
  block: string | null; // null when the file is empty
  lines: number;
  text: string;
  fence: string;
  lang: string;
  raw: Uint8Array;
}

/**
 * Build the dossier of `dir` (its dashboard/ and screenshots/): canonical
 * JSON bytes. Throws DossierError on any cap it cannot keep.
 */
export function buildDossier(dir: string, caps: DossierCaps): Uint8Array {
  const max = caps.text_max_bytes;
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new DossierError(`buildDossier: caps.text_max_bytes must be a positive integer, not ${String(max)}`);
  }

  let imageLimit = DOSSIER_MAX_IMAGES;
  let imageByteLimit = DOSSIER_MAX_BYTES;
  if (caps.screenshots !== undefined) {
    const s = caps.screenshots;
    if (typeof s !== 'object' || s === null) throw new DossierError('buildDossier: caps.screenshots must be an object {max, max_bytes}');
    for (const k of ['max', 'max_bytes'] as const) {
      if (typeof s[k] !== 'number' || !Number.isSafeInteger(s[k]) || s[k] <= 0) {
        throw new DossierError(`buildDossier: caps.screenshots.${k} must be a positive integer, not ${String(s[k])}`);
      }
    }
    imageLimit = Math.min(imageLimit, s.max);
    imageByteLimit = Math.min(imageByteLimit, s.max_bytes);
  }
  let dashCaps: { max_files: number; max_bytes: number } | null = null;
  if (caps.dashboard !== undefined) {
    const d = caps.dashboard;
    if (typeof d !== 'object' || d === null) throw new DossierError('buildDossier: caps.dashboard must be an object {max_files, max_bytes}');
    for (const k of ['max_files', 'max_bytes'] as const) {
      if (typeof d[k] !== 'number' || !Number.isSafeInteger(d[k]) || d[k] <= 0) {
        throw new DossierError(`buildDossier: caps.dashboard.${k} must be a positive integer, not ${String(d[k])}`);
      }
    }
    dashCaps = { max_files: d.max_files, max_bytes: d.max_bytes };
  }

  const files = walkDashboard(join(dir, 'dashboard'), dashCaps);

  const shotsDir = join(dir, 'screenshots');
  let shotNames: string[];
  try {
    shotNames = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort(cmpStr);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      throw new DossierError('buildDossier: no screenshots/ directory: the first screenshot is the cover');
    }
    throw new DossierError('buildDossier: screenshots/ cannot be read');
  }
  if (shotNames.length === 0) throw new DossierError('buildDossier: screenshots/ holds no image: the first is the cover');
  if (shotNames.length > imageLimit) {
    throw new DossierError(`buildDossier: screenshots/ holds ${shotNames.length} files, over the ${imageLimit} allowed`);
  }
  const images = shotNames.map((name) => {
    if (!NAME_OK.test(name)) {
      throw new DossierError(`buildDossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    }
    const bytes = readPlain(join(shotsDir, name), imageByteLimit, `screenshots/${name}`);
    const media_type = startsWith(bytes, PNG_HEAD) ? 'image/png' : startsWith(bytes, JPEG_HEAD) ? 'image/jpeg' : null;
    if (media_type === null) throw new DossierError(`buildDossier: screenshots/${name} is neither a PNG nor a JPEG`);
    return { name, media_type, sha256: sha256(bytes), base64: Buffer.from(bytes).toString('base64') };
  });

  const head = [
    '## Dashboard',
    '',
    `Files: ${files.length} (${files.reduce((n, f) => n + f.size, 0)} bytes)`,
    ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
    '',
    '## Source',
    '',
    '',
  ].join('\n');

  const sections: ShownSection[] = files
    .filter((f) => SOURCE_EXT.test(f.path))
    .map((f) => {
      const raw = readPlain(join(dir, 'dashboard', f.path), DOSSIER_MAX_BYTES, `dashboard/${f.path}`);
      const lines = countLines(raw);
      const heading = `### ${f.path}\n\n${raw.length} bytes, ${lines} line${lines === 1 ? '' : 's'}\n\n`;
      if (raw.length === 0) {
        return { heading, bytes: 0, size: utf8Len(heading), block: null, lines, text: '', fence: '', lang: '', raw };
      }
      const text = new TextDecoder('utf-8').decode(raw);
      const fence = fenceFor(text);
      const lang = langOf(f.path);
      const block = `${fence}${lang}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n\n`;
      return { heading, bytes: raw.length, size: utf8Len(heading) + utf8Len(block), block, lines, text, fence, lang, raw };
    });

  // Bytes left out after each section, for the cut line's count.
  const restAfter = new Array<number>(sections.length + 1).fill(0);
  for (let k = sections.length - 1; k >= 0; k--) {
    restAfter[k] = restAfter[k + 1]! + (k + 1 < sections.length ? sections[k + 1]!.bytes : 0);
  }
  const cutLine = (count: number, bytes: number): string =>
    `[Cut at ${max} bytes: ${count} file${count === 1 ? '' : 's'} and ${bytes} bytes left out.]\n`;

  let out = head;
  let used = utf8Len(head);
  if (used + utf8Len(cutLine(0, 0)) > max) {
    throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);
  }
  let kept = 0;
  for (; kept < sections.length; kept++) {
    const section = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const tail = restCount === 0 ? 0 : utf8Len(cutLine(restCount, restAfter[kept]!));
    if (used + section.size + tail > max) break;
    out += section.block === null ? section.heading : `${section.heading}${section.block}`;
    used += section.size;
  }
  if (kept < sections.length) {
    const first = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const after = restAfter[kept]!;
    const partial = first.block === null ? null : cutSectionHead(first, max - used, (hidden) => cutLine(restCount, after + hidden));
    out += partial ?? cutLine(restCount + 1, after + first.bytes);
  }
  if (utf8Len(out) > max) {
    throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);
  }

  const doc = { schema: DOSSIER_SCHEMA, cover: 0, text: out.replace(/\n+$/, '\n'), images };
  const bytes = Buffer.from(canonicalJson(doc), 'utf8');
  if (bytes.length > DOSSIER_MAX_BYTES) {
    throw new DossierError(`buildDossier: the dossier is ${bytes.length} bytes, over the ${DOSSIER_MAX_BYTES} one holds`);
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

/**
 * A section cut inside its file: heading, the first k lines in their fence
 * (closed), a line saying how many lines are hidden, then the cut line.
 * k is the most lines, at least one and fewer than all, whose whole fits
 * in `room` bytes; null when not one line fits. Cuts only after a line's
 * LF, which never falls inside a UTF-8 sequence, so no character is split.
 */
function cutSectionHead(section: ShownSection, room: number, tail: (hidden: number) => string): string | null {
  const total = section.lines;
  const lines = section.text.split('\n');
  const open = `${section.fence}${section.lang}\n`;
  const close = `${section.fence}\n\n`;
  const note = (k: number): string => `[${total - k} of this file's ${total} lines not shown.]\n`;
  const fixed = utf8Len(section.heading) + utf8Len(open) + utf8Len(close);
  let best = 0;
  let shownBytes = 0;
  let rawAt = 0;
  for (let k = 1; k < total; k++) {
    shownBytes += utf8Len(lines[k - 1]!) + 1;
    rawAt = section.raw.indexOf(0x0a, rawAt) + 1;
    if (fixed + shownBytes + utf8Len(note(k)) + utf8Len(tail(section.bytes - rawAt)) <= room) best = k;
  }
  if (best === 0) return null;
  let rawEnd = 0;
  for (let k = 0; k < best; k++) rawEnd = section.raw.indexOf(0x0a, rawEnd) + 1;
  const head = lines.slice(0, best).map((l) => `${l}\n`).join('');
  return `${section.heading}${open}${head}${close}${note(best)}${tail(section.bytes - rawEnd)}`;
}
