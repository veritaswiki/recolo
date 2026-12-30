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
    const name = mediaName(raw);
    if (name) audio.add(name);
    return '';
  });
}

// The browser decodes escaped filenames when building the /media/ URL.
function mediaPath(name) {
  try { return 'media/' + decodeURIComponent(name); }
  catch { return 'media/' + name; }
}

// Only rebuild known attributes. Never copy raw markup, event handlers,
// external URLs or srcset from a template into a review or editor preview.
const imageTag = /(<img(?=\s|\/?>)(?:[^<>"']|"[^"<]*"|'[^'<]*')*>)/gi;
const imageAttr = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gy;
function templateImage(tag, refs) {
  const attrs = new Map();
  for (const [,key,dq,sq,bare] of tag.slice(4).matchAll(imageAttr)) {
    const attr = key.toLowerCase();
    if (!attrs.has(attr)) attrs.set(attr,dq ?? sq ?? bare ?? '');
  }
  const src = attrs.get('src');
  if (!src || src.includes('\\')) return '';
  const name = mediaName(md.utils.unescapeAll(src));
  if (!name) return '';
  const path = mediaPath(name);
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

// Keep literal attachments in conditional branches even if the branch is
// hidden on every current card or the template has no notes yet.
export function templateMedia(templates) {
  const audio = new Set(), refs = new Set();
  for (const {qfmt,afmt} of templates) {
    for (const format of [qfmt,afmt]) {
      const tokens = format.split(templateTag);
      for (let i=0; i<tokens.length; i+=2) {
        const text = extractSounds(tokens[i],audio);
        for (const [tag] of text.matchAll(imageTag)) templateImage(tag,refs);
      }
    }
  }
  for (const name of audio) refs.add(mediaPath(name));
  return [...refs];
}

// Parse whole deletions before splitting off their hints. Nested answers are
// unwrapped for an active parent and retained when studying a child instead.
function clozeField(value, active, back = false) {
  const ids = [], answers = [];
  function visit(source, depth, masked) {
    if (depth >= 8 || !source.includes('{{')) return source;
    let result = '', cursor = 0, level = 0, start, body, hint, ordinal;
    for (const m of source.matchAll(/\{\{c([1-9]\d{0,3})::|::|\}\}/gi)) {
      if (m[1]) {
        if (level++ === 0) {
          start = m.index;
          body = start + m[0].length;
          ordinal = +m[1];
          hint = null;
        }
      } else if (m[0] === '::') {
        if (level === 1) hint ??= m.index;
      } else if (level && --level === 0) {
        ids.push(ordinal);
        if (active === 0) active = ordinal;
        const selected = !masked && ordinal === active;
        const answer = visit(source.slice(body,hint ?? m.index),depth+1,masked || selected);
        result += source.slice(cursor,start);
        if (selected) {
          answers.push(answer);
          const label = hint == null ? '' : source.slice(hint+2,m.index);
          result += '\uE002' + (back ? answer : '[' + (label || '…') + ']') + '\uE003';
        } else result += answer;
        cursor = m.index + 2;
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

export function mediaRefs(fields) {
  const found = new Set();
  const audio = new Set();
  function add(path) {
    let file = path.replace(mediaPrefix, '');
    try { file = decodeURIComponent(file); } catch { return; }
    if (file && !/[:\\\0]/.test(file) && !file.split('/').some(p => !p || p === '..' || p === '.')) found.add('media/' + file);
  }
  function images(tokens) {
    for (const token of tokens) {
      if (token.type === 'image') add(token.attrGet('src').split(/[?#]/,1)[0]);
      else if (token.children) images(token.children);
    }
  }
  for (const value of fields) {
    extractSounds(value,audio);
    for (const m of value.matchAll(/<(?:img|audio|video)\b[^>]*?\bsrc=["']([^"']+)["']/gi)) {
      add(m[1].split(/[?#]/,1)[0]);
    }
    // Parse the whole field: reference definitions may appear in later blocks.
    if (value.includes('![')) images(md.parse(markdownSource(value,new Set(),[]),{}));
  }
  for (const name of audio) found.add(mediaPath(name));
  return [...found];
}

// Native full backups validate both the explicit manifest and references
// embedded in the fields, including notes retained for review history.
export function noteMedia(note) {
  const paths = JSON.parse(note.media_refs_json).map(p => p.startsWith('media/') ? p : 'media/' + p);
  return new Set([...paths,...mediaRefs(JSON.parse(note.fields_json))]);
}

// Escape raw HTML first. Reintroduce only the small set of inert formatting
// tags used by the built-in templates. Math delimiters must survive Markdown.
function markdownSource(source, audio, formulas) {
  return extractSounds(source.replace(/[\uE000\uE001]/g, ''),audio)
    .replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (_, path) => `![](${path.replace(/[()\s]/g, encodeURIComponent)})`)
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
    const file = encodeURIComponent(mediaPath(clip).slice(6).toWellFormed());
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
        const filled = !!data.get(key.slice(1).trim())?.trim();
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
