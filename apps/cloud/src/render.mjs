import MarkdownIt from 'markdown-it';
import { requireValue } from './vault.mjs';

const md = new MarkdownIt({ html: false, linkify: false, breaks: true, maxNesting: 24 });
const escape = md.utils.escapeHtml;
const templateTag = /(\{\{[^{}]{1,150}\}\})/g;
const soundTag = /\[sound:([^\[\]\r\n]*)\]/gi;
const mediaPrefix = /^(?:recolo-asset:\/\/|\.?\/)?media\//;
const utf8 = new TextEncoder();

// Match native flat Anki filenames, also accepting the Web media prefixes.
function mediaName(raw) {
  const name = raw.trim().replace(mediaPrefix,'');
  if (!name || name === '.' || name.includes('..') || /[\x00-\x1f\x7f]/.test(raw) || /[/\\:?#<>"|*]/.test(name) ||
      /%(?:[01][\da-f]|7f|2[ef]|5c|3a)/i.test(name) || utf8.encode(name).length > 255) return null;
  return name;
}

// Strip complete invalid tags, but leave an unfinished tag as text and
// never swallow the next tag.
function extractSounds(text, audio) {
  return text.replace(soundTag, (_, raw) => {
    // Anki sound tags contain filenames. Only explicit Web media URLs
    // carry URL escapes, and the audio list always holds actual filenames.
    let name = mediaName(raw);
    if (name && mediaPrefix.test(raw.trim())) name = mediaName(decodeUrlName(name));
    if (name) audio.add(name);
    return '';
  });
}

function decodeUrlName(name) {
  try { return decodeURIComponent(name); }
  catch { return name; }
}

// Only rebuild known attributes. Never copy raw markup, event handlers,
// external URLs or srcset from a template into a review or editor preview.
const tagTail = String.raw`(?=\s|\/?>)(?:[^<>"']|"[^"<]*"|'[^'<]*')*>`;
const imageTag = new RegExp(`(<img${tagTail})`,'gi');
const mediaTag = new RegExp(`<(?:img|audio|video)${tagTail}`,'gi');
const mediaAttr = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gy;
function mediaAttributes(tag) {
  const attrs = new Map();
  for (const [,key,dq,sq,bare] of tag.replace(/^<\w+/,'').matchAll(mediaAttr)) {
    const attr = key.toLowerCase();
    if (!attrs.has(attr)) attrs.set(attr,dq ?? sq ?? bare ?? '');
  }
  return attrs;
}

function templateImage(tag, refs) {
  const attrs = mediaAttributes(tag);
  const src = attrs.get('src');
  if (!src || src.includes('\\')) return '';
  const name = mediaName(md.utils.unescapeAll(src));
  if (!name) return '';
  const path = 'media/' + decodeUrlName(name);
  if (refs) {
    refs.add(path);
    return '';
  }
  let html = '<img src="/media/' + encodeURIComponent(path.slice(6).toWellFormed()) + '"';
  for (const attr of ['alt','title']) {
    if (attrs.has(attr)) html += ' ' + attr + '="' + escape(md.utils.unescapeAll(attrs.get(attr))) + '"';
  }
  for (const attr of ['width','height']) {
    const value = attrs.get(attr);
    if (/^\d{1,5}$/.test(value)) html += ' ' + attr + '="' + value + '"';
  }
  return html + '>';
}

const cssMediaPrefix = /^(?:recolo-asset:\/\/|\.?\/)?media\//i;

function isCssWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
}

function isCssIdentPrev(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
    c === 45 || c === 95 || c === 92 || c >= 128;
}

function skipCssComment(css, start) {
  const end = css.indexOf('*/', start + 2);
  return end === -1 ? css.length : end + 2;
}

function skipCssWs(css, i) {
  while (i < css.length && isCssWs(css.charCodeAt(i))) i++;
  return i;
}

function skipCssWsAndComments(css, i) {
  while (i < css.length) {
    i = skipCssWs(css, i);
    if (i + 1 < css.length && css.charCodeAt(i) === 47 && css.charCodeAt(i + 1) === 42) {
      i = skipCssComment(css, i);
    } else break;
  }
  return i;
}

function skipCssString(css, start) {
  const quote = css.charCodeAt(start);
  let i = start + 1;
  while (i < css.length) {
    const c = css.charCodeAt(i);
    if (c === quote) return i + 1;
    if (c === 10 || c === 13 || c === 12) return i;
    if (c === 92) {
      if (i + 1 >= css.length) return css.length;
      if (css.charCodeAt(i + 1) === 13 && i + 2 < css.length && css.charCodeAt(i + 2) === 10) i += 3;
      else i += 2;
      continue;
    }
    i++;
  }
  return css.length;
}

function cssMediaName(raw) {
  if (!raw || /[\x00-\x1f\x7f\\]/.test(raw)) return null;
  let path = raw.split(/[?#]/, 1)[0].replace(/^ +| +$/g, '');
  if (!path) return null;
  if (cssMediaPrefix.test(path)) {
    path = path.replace(cssMediaPrefix, '');
  } else if (path.startsWith('/') || path.startsWith('./') || path.startsWith('../') || path.includes(':')) {
    return null;
  }
  if (!path) return null;
  let decoded;
  try { decoded = decodeURIComponent(path); }
  catch { return null; }
  if (/[\x00-\x1f\x7f]/.test(decoded)) return null;
  const name = decoded.replace(/^ +| +$/g, '');
  if (!name || name === '.' || name.includes('..') || /[/\\:?#<>"|*]/.test(name) ||
      /%(?:[01][\da-f]|7f|2[ef]|5c|3a)/i.test(name) || utf8.encode(name).length > 255) return null;
  return name;
}

function hexDigit(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

// CSS Syntax Level 3 §4.3.7: consume an escaped code point (k points at '\',
// caller already checked k + 1 < n and css[k + 1] is not a newline).
function consumeCssEscape(css, k) {
  const n = css.length;
  let j = k + 1, cp = 0, count = 0;
  while (j < n && count < 6) {
    const d = hexDigit(css.charCodeAt(j));
    if (d < 0) break;
    cp = cp * 16 + d;
    j++;
    count++;
  }
  if (count > 0) {
    if (j < n) {
      const ws = css.charCodeAt(j);
      if (ws === 13 && j + 1 < n && css.charCodeAt(j + 1) === 10) j += 2;
      else if (isCssWs(ws)) j++;
    }
    if (cp === 0 || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) cp = 0xfffd;
    return [String.fromCodePoint(cp), j];
  }
  const lit = css.codePointAt(j);
  return [String.fromCodePoint(lit), j + (lit > 0xffff ? 2 : 1)];
}

function extractCssMedia(css, refs) {
  const n = css.length;
  let i = 0;
  while (i < n) {
    const c = css.charCodeAt(i);
    if (c === 47 && i + 1 < n && css.charCodeAt(i + 1) === 42) {
      i = skipCssComment(css, i);
      continue;
    }
    if (c === 34 || c === 39) {
      i = skipCssString(css, i);
      continue;
    }
    if ((c === 117 || c === 85) && i + 4 <= n &&
        (css.charCodeAt(i + 1) | 32) === 114 && (css.charCodeAt(i + 2) | 32) === 108 &&
        css.charCodeAt(i + 3) === 40 && (i === 0 || !isCssIdentPrev(css.charCodeAt(i - 1)))) {
      const j0 = skipCssWs(css, i + 4);
      const j1 = skipCssWsAndComments(css, j0);
      if (j1 < n && (css.charCodeAt(j1) === 34 || css.charCodeAt(j1) === 39)) {
        const quote = css.charCodeAt(j1);
        let k = j1 + 1, raw = '', closed = false;
        while (k < n) {
          const ch = css.charCodeAt(k);
          if (ch === quote) { closed = true; k++; break; }
          if (ch === 10 || ch === 13 || ch === 12) break;
          if (ch === 92) {
            if (k + 1 >= n) { k = n; break; }
            const next = css.charCodeAt(k + 1);
            if (next === 13 && k + 2 < n && css.charCodeAt(k + 2) === 10) { k += 3; continue; }
            if (next === 10 || next === 13 || next === 12) { k += 2; continue; }
            const [decoded, nextK] = consumeCssEscape(css, k);
            raw += decoded;
            k = nextK;
            continue;
          }
          raw += css[k++];
        }
        if (closed) {
          const after = skipCssWsAndComments(css, k);
          if (after < n && css.charCodeAt(after) === 41) {
            const name = cssMediaName(raw);
            if (name) refs.add('media/' + name);
            i = after + 1;
          } else i = after;
        } else i = k;
        continue;
      }
      if (j1 > j0) {
        i = j1;
        continue;
      }
      let k = j0, raw = '', bad = false, hitComment = false;
      while (k < n) {
        const ch = css.charCodeAt(k);
        if (ch === 41 || isCssWs(ch)) break;
        if (ch === 47 && k + 1 < n && css.charCodeAt(k + 1) === 42) { bad = true; hitComment = true; break; }
        if (ch === 92) {
          if (k + 1 >= n) { bad = true; k = n; break; }
          const next = css.charCodeAt(k + 1);
          if (next === 10 || next === 13 || next === 12) { bad = true; break; }
          const [decoded, nextK] = consumeCssEscape(css, k);
          raw += decoded;
          k = nextK;
          continue;
        }
        if (ch === 34 || ch === 39 || ch === 40 || ch < 32 || ch === 127) { bad = true; break; }
        raw += css[k++];
      }
      if (!bad) {
        const after = skipCssWs(css, k);
        if (after < n && css.charCodeAt(after) === 41) {
          const name = cssMediaName(raw);
          if (name) refs.add('media/' + name);
          i = after + 1;
        } else i = after;
      } else if (hitComment) {
        i = skipCssComment(css, k);
      } else if (k < n && (css.charCodeAt(k) === 34 || css.charCodeAt(k) === 39)) {
        i = k;
      } else {
        i = k + 1;
      }
      continue;
    }
    i++;
  }
}

// Keep literal attachments in conditional branches and note-type CSS even if
// a branch is hidden on every current card or the template has no notes yet.
export function noteTypeMedia(type) {
  const audio = new Set(), refs = new Set();
  for (const {qfmt,afmt} of type?.templates || []) {
    for (const format of [qfmt,afmt]) {
      const tokens = format.split(templateTag);
      for (let i=0; i<tokens.length; i+=2) {
        const text = extractSounds(tokens[i],audio);
        for (const [tag] of text.matchAll(imageTag)) templateImage(tag,refs);
      }
    }
  }
  for (const name of audio) refs.add('media/' + name);
  const css = type?.note_type?.css || '';
  if (css) extractCssMedia(css, refs);
  return [...refs];
}

const clozeOpen = /\{\{c([1-9]\d{0,3})::/iy;

// Parse whole deletions before splitting off their hints. Nested answers are
// unwrapped for an active parent and retained when studying a child instead.
function clozeField(value, active, back = false) {
  const ids = [], answers = [];
  function visit(source, depth, masked) {
    if (depth >= 8 || !source.includes('{{')) return source;
    let result = '', cursor = 0, start, body, hint, ordinal;
    const braceStack = [];
    for (let i = 0; i < source.length; ) {
      const ch = source[i];
      if (braceStack.length && ch === '\\' && i + 1 < source.length && (source[i + 1] === '\\' || source[i + 1] === '{' || source[i + 1] === '}')) {
        i += 2;
        continue;
      }
      if (ch === '{' && source[i + 1] === '{') {
        clozeOpen.lastIndex = i;
        const m = clozeOpen.exec(source);
        if (m) {
          if (braceStack.length === 0) {
            start = i;
            body = i + m[0].length;
            ordinal = +m[1];
            hint = null;
          }
          braceStack.push(0);
          i += m[0].length;
          continue;
        }
      }
      if (!braceStack.length) { i++; continue; }
      const top = braceStack.length - 1;
      if (ch === '{') {
        braceStack[top]++;
        i++;
      } else if (ch === '}') {
        if (braceStack[top] === 0 && source[i + 1] === '}') {
          braceStack.pop();
          if (braceStack.length === 0) {
            ids.push(ordinal);
            if (active === 0) active = ordinal;
            const selected = !masked && ordinal === active;
            const answer = visit(source.slice(body, hint ?? i), depth + 1, masked || selected);
            result += source.slice(cursor, start);
            if (selected) {
              answers.push(answer);
              const label = hint == null ? '' : source.slice(hint + 2, i);
              result += '\uE002' + (back ? answer : '[' + (label || '…') + ']') + '\uE003';
            } else result += answer;
            cursor = i + 2;
          }
          i += 2;
        } else {
          if (braceStack[top] > 0) braceStack[top]--;
          i++;
        }
      } else if (braceStack.length === 1 && braceStack[0] === 0 && ch === ':' && source[i + 1] === ':') {
        hint ??= i;
        i += 2;
      } else {
        i++;
      }
    }
    return result + source.slice(cursor);
  }
  return {text:visit(value,0,false), ids, answers};
}

// Unlike search keys, typed answers keep punctuation, including C# and code.
function answerText(answer) {
  const text = answer.replace(/<br\s*\/?>/gi,' ').replace(/<\/?[a-z][^>]{0,1024}>/gi,'').replace(soundTag,'');
  return md.utils.unescapeAll(text).replace(/\s+/g,' ').trim();
}

function fieldTag(key, type) {
  const parts = key.split(':');
  const field = parts.pop().trim();
  const match = type.fields.find(f => f.name === field)
    || type.fields.find(f => f.name.toLowerCase() === field.toLowerCase());
  return {name:match?.name ?? field, filters:parts.map(p=>p.trim().toLowerCase())};
}

export function ordinals(fields, type, previewQuestion) {
  if (type?.note_type.kind === 'cloze') {
    // Only filters on the question create deletions. Unfiltered Extra fields
    // and answer-only tags must not introduce cards without a hidden prompt.
    const names = new Set();
    const questions = previewQuestion == null ? type.templates.map(t=>t.qfmt) : [previewQuestion];
    for (const question of questions) {
      for (const [tag] of question.matchAll(templateTag)) {
        const {name,filters} = fieldTag(tag.slice(2,-2).trim(),type);
        if (name && filters.includes('cloze')) names.add(name);
      }
    }
    if (names.size) fields = fields.filter((_,i)=>names.has(type.fields[i]?.name));
  }
  return [...new Set(fields.flatMap(f => clozeField(f).ids))].sort((a,b) => a-b);
}
export function plain(value) {
  return clozeField(value).text
    .replace(soundTag, '').replace(/<[^>]{1,1024}>|[*\x60#]/g, '').replace(/\s+/g, ' ').trim();
}

function fieldMediaPath(src) {
  let file = src.split(/[?#]/,1)[0].replace(mediaPrefix,'');
  try { file = decodeURIComponent(file); } catch { return null; }
  if (!file || /[:\\\x00-\x1f]/.test(file) || file.split('/').some(p => !p || p === '..' || p === '.')) return null;
  return 'media/' + file;
}

function htmlMediaPath(tag, aliases) {
  const src = mediaAttributes(tag).get('src');
  if (!src || src.includes('\\')) return null;
  // Decode the attribute once, before interpreting a '#' as a URL fragment.
  const path = fieldMediaPath(md.utils.unescapeAll(src).trim());
  if (path && aliases && src.includes('&')) {
    const old = fieldMediaPath(src);
    if (old && old !== path) aliases.set(old,path);
  }
  return path;
}

export function mediaRefs(fields, aliases) {
  const found = new Set();
  const audio = new Set();
  function add(path) {
    if (path) found.add(path);
  }
  function images(tokens) {
    for (const token of tokens) {
      if (token.type === 'image') add(fieldMediaPath(token.attrGet('src')));
      else if (token.children) images(token.children);
    }
  }
  for (const value of fields) {
    extractSounds(value,audio);
    for (const [tag] of value.matchAll(mediaTag)) add(htmlMediaPath(tag,aliases));
    // Parse the whole field: reference definitions may appear in later blocks.
    if (value.includes('![')) images(md.parse(markdownSource(value,new Set(),[]),{}));
  }
  for (const name of audio) {
    const path = 'media/' + name;
    found.add(path);
    if (aliases && name.includes('%')) {
      const old = 'media/' + decodeUrlName(name);
      if (old !== path) aliases.set(old,path);
    }
  }
  return [...found];
}

// Resolve a note's explicit media_refs_json (repairing obsolete aliases when
// the real file exists) alongside inline field references.
export function resolveNoteMedia(note, available) {
  const aliases = available && (note.media_refs_json.includes('&') || note.fields_json.includes('%')) ? new Map() : null;
  const fields = mediaRefs(JSON.parse(note.fields_json),aliases);
  const stored = JSON.parse(note.media_refs_json);
  let changed = false;
  // Earlier imports stored escaped HTML attributes or URL-decoded sound
  // filenames. Repair only a missing alias when the real file exists.
  if (aliases?.size) {
    for (const [i,path] of stored.entries()) {
      const actual = aliases.get(path);
      if (actual && !available.has(path.normalize('NFC')) && available.has(actual.normalize('NFC'))) {
        stored[i] = actual;
        changed = true;
      }
    }
  }
  const storedPaths = [...new Set(stored.map(p => p.startsWith('media/') ? p : 'media/' + p))];
  return {paths:new Set([...storedPaths,...fields]), stored:storedPaths, fields,
    media_refs_json:changed ? JSON.stringify([...new Set(stored)]) : note.media_refs_json};
}

export function noteMedia(note, available) {
  return resolveNoteMedia(note,available).paths;
}

// Escape raw HTML first. Reintroduce only the small set of inert formatting
// tags used by the built-in templates. Math delimiters must survive Markdown.
function markdownSource(source, audio, formulas) {
  return extractSounds(source.replace(/[\uE000\uE001]/g, ''),audio)
    .replace(imageTag, tag => {
      const path = htmlMediaPath(tag);
      if (!path) return '';
      const url = path.split('/').map(part => encodeURIComponent(part.toWellFormed())).join('/');
      return `![](/${url.replaceAll('(','%28').replaceAll(')','%29')})`;
    })
    .replace(/\$\$[^$]+\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^\n$]+\$/g, match => {
      formulas.push(escape(match));
      return `\uE000${formulas.length-1}\uE001`;
    });
}

function richText(source, audio) {
  const formulas = [];
  return md.render(markdownSource(source,audio,formulas))
    .replace(/&lt;(\/?(?:p|div|span))(?: class=&quot;([\w -]+)&quot;)?&gt;/gi,
      (_, tag, cls) => cls ? `<${tag} class="${cls}">` : `<${tag}>`)
    .replace(/&lt;(\/?(?:br|b|strong|i|em|sub|sup|ruby|rt|rp|s|u|mark|hr|code|small))\s*\/?&gt;/gi, '<$1>')
    .replace(/\uE000(\d+)\uE001/g, (_, i) => formulas[+i] || '');
}

function templateText(text) {
  return text.split(imageTag).map((part,i) => i % 2 ? templateImage(part) : templateFormatting(part)).join('');
}

function templateFormatting(text) {
  return escape(text).replace(/&lt;(\/?(?:hr|br|b|strong|i|em|sub|sup|div|span|p|h[1-6]|small|ruby|rt|rp|u|s|mark|blockquote|code|pre|ul|ol|li))(?: (class|id)=(?:&quot;)?([\w -]+)(?:&quot;)?)?\s*\/?&gt;/gi,
    (_, tag, attr, value) => attr ? `<${tag} ${attr}="${value}">` : `<${tag}>`);
}

function renderHint(name, html, clips) {
  // Unmatched </div> tags in pasted fields can close the card wrapper and
  // move the rest of the hint outside <details> during HTML parsing.
  let depth = 0;
  html = html.replace(/<(\/?)div(?: class="[\w -]+")?>/gi,(tag,close) => {
    if (close && !depth) return '';
    depth += close ? -1 : 1;
    return tag;
  });
  html += '</div>'.repeat(depth);
  // Keep these recordings in the disclosure, outside the side's autoplay list.
  for (const clip of clips) {
    const file = encodeURIComponent(clip.toWellFormed());
    html += `<audio src="/media/${file}"></audio>`;
  }
  if (!html.trim()) return '';
  return `<details class="recolo-hint"><summary>Show ${escape(name)}</summary>` +
    `<div class="recolo-hint-body">${html}</div></details>`;
}

export function render(type, fields, deck, tags, ordinal, options = {}) {
  const isCloze = type.note_type.kind === 'cloze';
  const template = type.templates.find(t => t.ord === (isCloze ? 0 : ordinal)) || type.templates[0];
  const values = new Map(type.fields.map((f,i) => [f.name, fields[i] || '']));
  const data = new Map(values);
  data.set('Deck', deck);
  data.set('Subdeck', deck.split('::').at(-1));
  data.set('Type', type.note_type.name);
  data.set('Card', template.name);
  data.set('Tags', tags.join(' '));
  let expected = null;
  let remaining = 300000;
  function side(format, back, audio) {
    let result = '';
    const visible = [true];
    const tokens = format.split(templateTag);
    requireValue(tokens.length < 2000, 'Template too complex');
    for (const token of tokens) {
      if (!token.startsWith('{{') || !token.endsWith('}}')) {
        if (visible.at(-1)) result += templateText(extractSounds(token,audio));
        continue;
      }
      const key = token.slice(2,-2).trim();
      if (key[0] === '#' || key[0] === '^') {
        const rawKey = key.slice(1).trim();
        const {name: secName, filters: secFilters} = fieldTag(rawKey, type);
        const special = ['Deck','Subdeck','Type','Card','Tags','FrontSide'].find(k => k.toLowerCase() === rawKey.toLowerCase());
        const secVal = special ? data.get(special) : data.get(secName);
        const filled = secFilters.includes('cloze')
          ? clozeField(secVal || '', ordinal).ids.includes(ordinal)
          : !!secVal?.trim();
        visible.push(visible.at(-1) && (key[0] === '#' ? filled : !filled));
        continue;
      }
      if (key[0] === '/') {
        if (visible.length > 1) visible.pop();
        continue;
      }
      if (!visible.at(-1)) continue;
      const {name,filters} = fieldTag(key,type);
      const hint = filters.includes('hint');
      let value = (hint ? values : data).get(name) || '';
      remaining -= value.length;
      requireValue(remaining >= 0, 'Rendered card too large');
      if (hint && !value.trim()) continue;
      if (!hint && name === 'FrontSide') { result += value; continue; }
      const clips = hint ? new Set() : audio;
      let html = '';
      if (filters.includes('type')) {
        expected = filters.includes('cloze')
          ? clozeField(value,ordinal).answers.map(answerText).filter(Boolean).join(', ')
          : answerText(value);
        if (back) html = `<div class="recolo-type-diff">${escape(expected)}</div>`;
      } else if (filters.includes('cloze')) {
        value = clozeField(value,ordinal,back).text;
        html = richText(value, clips).replaceAll('\uE002', '<span class="cloze">').replaceAll('\uE003', '</span>');
      } else {
        html = richText(filters.includes('text') ? plain(value) : value, clips);
      }
      result += hint ? renderHint(name,html,clips) : html;
    }
    requireValue(result.length < 500000, 'Rendered card too large');
    return result;
  }
  const frontAudio = new Set(), backAudio = new Set();
  const front = side(options.qfmt ?? template.qfmt, false, frontAudio);
  data.set('FrontSide', front);
  const back = side(options.afmt ?? template.afmt, true, backAudio);
  const wrap = text => `<div class="recolo-note-scope">${text}</div>`;
  return {
    front_html: wrap(front), back_html: wrap(back), css: options.css ?? type.note_type.css,
    front_audio: [...frontAudio], back_audio: [...backAudio],
    type_answer_expected: expected, has_type_answer: expected !== null,
    exact_match: expected !== null && expected.normalize().trim() === String(options.typed_answer ?? '').normalize().trim(),
  };
}

export function renderedCard(ctx, c, options) {
  const note = ctx.notes.get(c.note_uid);
  return render(ctx.types.get(note.note_type_uid), JSON.parse(note.fields_json),
    ctx.decks.get(c.deck_uid).full_path, JSON.parse(note.tags_json), c.ordinal, options);
}
