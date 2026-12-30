// Run the actual WKUserScript against a minimal event target on any host.
// This checks the script and message vocabulary. It cannot verify AppKit focus.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../pkg/platform_mac/mac/surface_mac.m', import.meta.url), 'utf8');
const block = source.split('NSString *keyScript =')[1]?.split('WKUserScript *userScript')[0];
assert.ok(block);
const script = [...block.matchAll(/@("(?:[^"\\]|\\.)*")/g)].map(m => JSON.parse(m[1])).join('');
const messages = [];
const events = new Map();
const listen = (type, handler) => events.set(type, handler);
let doc = '18446744073709551610';
let cleared = 0;
const document = {
  addEventListener: listen,
  documentElement: {getAttribute: key => key === 'data-card-document' ? doc : null},
};
const window = {
  addEventListener: listen,
  webkit: {messageHandlers: {recoloKey: {postMessage: value => messages.push({...value})}}},
  getSelection: () => ({isCollapsed: false, removeAllRanges: () => { cleared++; }}),
};
runInNewContext(script, {window, document, setTimeout: fn => fn()}, {timeout: 1000});

function press(key, extra = {}) {
  let taken = false;
  events.get('keydown')({key, preventDefault: () => { taken = true; }, ...extra});
  return taken;
}

const meta = {metaKey: true};
const mappings = [
  [' ', {}, 'space'], ['R', {}, 'r'], ['E', {}, 'e'], ['@', {shiftKey: true}, '@'], ['-', {}, '-'],
  ['Escape', {}, 'escape'], ['F', {...meta, shiftKey: true}, 'cmd+shift+f'],
  ...[...'1234'].map(k => [k, {}, k]),
  ...[...'123456nkbsiz[],'].map(k => [k, meta, 'cmd+' + k]),
];
for (const [key, mods, token] of mappings) {
  assert.equal(press(key, mods), true);
  for (let i = 0; i < 18; i++) assert.equal(press(key, {...mods, repeat: true}), true);
  assert.deepEqual(messages.splice(0), [{key: token, document: doc}]);
  assert.ok(source.includes('isEqualToString:@"' + token + '"'), 'missing native receiver for ' + token);
}
assert.equal(cleared, mappings.length);

for (const flags of [{isComposing: true}, {keyCode: 229}, {defaultPrevented: true},
  {ctrlKey: true}, {altKey: true}, {target: {isContentEditable: true}},
  {target: {closest: q => q.includes('input')}}]) {
  for (const [key, mods] of mappings) assert.equal(press(key, {...mods, ...flags}), false);
}
assert.equal(press(' ', {target: {closest: q => q.includes('summary')}}), false);
assert.equal(press('c', meta), false);
assert.equal(press('z', {...meta, shiftKey: true}), false);
events.get('mousedown')();
assert.equal(press('3'), false);
events.get('mouseup')();
events.get('mousedown')();
events.get('blur')();
assert.deepEqual(messages, []);
assert.equal(cleared, mappings.length);

events.get('copy')();
assert.deepEqual(messages.pop(), {key: 'focus-metal', document: doc});
press(' ');
press(' ');
assert.deepEqual(messages.splice(0).map(m => m.key), ['space', 'space']);
doc = null;
press('3');
assert.deepEqual(messages, []);
console.log('PASS', mappings.length, 'card shortcuts, repeat, IME, text entry, selection, copy and document identity');
