import MarkdownIt from 'markdown-it';
import { requireValue } from './vault.mjs';

const md = new MarkdownIt({ html: false, linkify: false, breaks: true, maxNesting: 24 });
const escape = md.utils.escapeHtml;
const clozePattern = /\{\{c([1-9]\d{0,3})::([\s\S]*?)\}\}/gi;
export function ordinals(fields) {
  return [...new Set(fields.flatMap(f => [...f.matchAll(clozePattern)].map(m => +m[1])))].sort((a,b) => a-b);
}
export function plain(value) {
  return value.replace(clozePattern, (_, n, part) => part.split('::')[0])
    .replace(/<[^>]{1,1024}>|\[sound:[^\]]+\]|[*\x60#]/g, '').replace(/\s+/g, ' ').trim();
}

export function mediaRefs(fields) {
  const found = new Set();
  for (const value of fields) {
    const matches = value.matchAll(/\[sound:([^\]]+)\]|<(?:img|audio|video)\b[^>]*?\bsrc=["']([^"']+)["']|!\[[^\]]*\]\(([^)]+)\)/gi);
    for (const m of matches) {
      let file = (m[1] || m[2] || m[3]).replace(/^(?:recolo-asset:\/\/|\.?\/)?media\//, '');
      try { file = decodeURIComponent(file); } catch { continue; }
      if (file && !/[:\\\0]/.test(file) && !file.split('/').some(p => !p || p === '..' || p === '.')) found.add('media/' + file);
    }
  }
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
function richText(source, audio) {
  const formulas = [];
  source = source.replace(/[\uE000\uE001]/g, '')
    .replace(/\[sound:([^\]]+)\]/gi, (_, name) => { audio.add(name); return ''; })
    .replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (_, path) => `![](${path.replace(/[()\s]/g, encodeURIComponent)})`)
    .replace(/\$\$[^$]+\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^\n$]+\$/g, match => {
      formulas.push(escape(match));
      return `\uE000${formulas.length-1}\uE001`;
    });
  return md.render(source)
    .replace(/&lt;(\/?(?:p|div|span))(?: class=&quot;([\w -]+)&quot;)?&gt;/gi,
      (_, tag, cls) => cls ? `<${tag} class="${cls}">` : `<${tag}>`)
    .replace(/&lt;(\/?(?:br|b|strong|i|em|sub|sup|ruby|rt|rp|s|u|mark|hr|code|small))\s*\/?&gt;/gi, '<$1>')
    .replace(/\uE000(\d+)\uE001/g, (_, i) => formulas[+i] || '');
}

function templateText(text) {
  return escape(text).replace(/&lt;(\/?(?:hr|br|b|strong|i|em|sub|sup|div|span|p|h[1-6]|small|ruby|rt|rp|u|s|mark|blockquote|code|pre|ul|ol|li))(?: (class|id)=(?:&quot;)?([\w -]+)(?:&quot;)?)?\s*\/?&gt;/gi,
    (_, tag, attr, value) => attr ? `<${tag} ${attr}="${value}">` : `<${tag}>`);
}

export function render(type, fields, deck, tags, ordinal, options = {}) {
  const isCloze = type.note_type.kind === 'cloze';
  const template = type.templates.find(t => t.ord === (isCloze ? 0 : ordinal)) || type.templates[0];
  const data = new Map(type.fields.map((f,i) => [f.name, fields[i] || '']));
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
    const tokens = format.split(/(\{\{[^{}]{1,150}\}\})/g);
    requireValue(tokens.length < 2000, 'Template too complex');
    for (const token of tokens) {
      if (!token.startsWith('{{') || !token.endsWith('}}')) {
        if (visible.at(-1)) result += templateText(token);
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
      const parts = key.split(':');
      const name = parts.pop().trim();
      let value = data.get(name) || '';
      remaining -= value.length;
      requireValue(remaining >= 0, 'Rendered card too large');
      if (name === 'FrontSide') { result += value; continue; }
      if (parts.includes('type')) {
        expected = plain(value);
        if (back) result += `<div class="recolo-type-diff">${escape(expected)}</div>`;
      } else if (parts.includes('cloze')) {
        value = value.replace(clozePattern, (_, n, raw) => {
          const [answer, hint] = raw.split('::');
          if (+n !== ordinal) return answer;
          return '\uE002' + (back ? answer : '[' + (hint || '…') + ']') + '\uE003';
        });
        result += richText(value, audio).replaceAll('\uE002', '<span class="cloze">').replaceAll('\uE003', '</span>');
      } else {
        result += richText(parts.includes('text') ? plain(value) : value, audio);
      }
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
