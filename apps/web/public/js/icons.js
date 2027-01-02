/**
 * Recolo Crisp Vector Icon Set
 * Uniform 24x24 optical grid, 1.65px stroke, rounded caps & joins.
 * Some icons are adapted from Feather (MIT) and Lucide (ISC). See ./LICENSE.
 */

const PATHS = {
  // Primary Navigation
  decks: '<rect x="3.5" y="4.5" width="17" height="12" rx="2.5"/><path d="M6.5 19.5h11"/><path d="M8.5 9h7"/><path d="M8.5 12.5h4.5"/>',
  review: '<path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 17.5z"/><path d="m9.5 12 2 2 3.5-4"/>',
  browser: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17"/><path d="M9.5 9.5v10"/>',
  editor: '<path d="M12 20h8.5"/><path d="M16.4 3.9a2.1 2.1 0 0 1 3 3L8.2 18.1 4 19.2l1.1-4.2z"/>',
  stats: '<path d="M4.5 19.5h15"/><rect x="6" y="12" width="3" height="7.5" rx="1"/><rect x="10.5" y="7" width="3" height="12.5" rx="1"/><rect x="15" y="10" width="3" height="9.5" rx="1"/>',
  settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.2.6.76 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',

  // Chrome & Layout
  search: '<circle cx="11" cy="11" r="6.8"/><path d="m20 20-4.2-4.2"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2"/><path d="M12 19.3v2.2"/><path d="m4.9 4.9 1.6 1.6"/><path d="m17.5 17.5 1.6 1.6"/><path d="M2.5 12h2.2"/><path d="M19.3 12h2.2"/><path d="m4.9 19.1 1.6-1.6"/><path d="m17.5 6.5 1.6-1.6"/>',
  moon: '<path d="M20.2 14.3A8.2 8.2 0 1 1 9.7 3.8a6.6 6.6 0 0 0 10.5 10.5z"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  inspector: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  focus: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9"/><path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9"/><path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
  exitFocus: '<path d="M9 4v3.5A1.5 1.5 0 0 1 7.5 9H4"/><path d="M20 9h-3.5A1.5 1.5 0 0 1 15 7.5V4"/><path d="M15 20v-3.5a1.5 1.5 0 0 1 1.5-1.5H20"/><path d="M4 15h3.5A1.5 1.5 0 0 1 9 16.5V20"/>',
  menu: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>',
  moreHorizontal: '<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>',

  // Arrows & Chevrons
  chevronDown: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  chevronRight: '<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>',
  chevronLeft: '<path d="m14.5 6.5-5.5 5.5 5.5 5.5"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  arrowUp: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>',

  // View Modes & Card Controls
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  list: '<path d="M8.5 6.5h11.5"/><path d="M8.5 12h11.5"/><path d="M8.5 17.5h11.5"/><circle cx="4.8" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.8" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.8" cy="17.5" r="1.1" fill="currentColor" stroke="none"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  rotateCcw: '<path d="M3.5 12a8.5 8.5 0 1 0 2.3-5.8L3.5 8.5"/><path d="M3.5 3.8v4.7h4.7"/>',
  bury: '<path d="M4 7.5h16"/><path d="M6 7.5v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-10"/><path d="M10 12h4"/>',
  suspend: '<circle cx="12" cy="12" r="8.5"/><path d="M9.8 9v6"/><path d="M14.2 9v6"/>',

  // Media & Audio
  play: '<polygon points="8 5.5 19 12 8 18.5 8 5.5" fill="currentColor" stroke="currentColor" stroke-linejoin="round"/>',
  pause: '<rect x="7" y="5.5" width="3.6" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.4" y="5.5" width="3.6" height="13" rx="1" fill="currentColor" stroke="none"/>',
  volume: '<path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="M15.4 8.8a4.6 4.6 0 0 1 0 6.4"/><path d="M18.3 6.2a8.2 8.2 0 0 1 0 11.6"/>',

  // Feedback, CRUD & Transfers
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="8.8"/><path d="m8.6 12.4 2.3 2.3 4.7-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  trash: '<path d="M4 6.5h16"/><path d="M9.5 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7"/><path d="M6.5 6.5l.8 12.2A1.8 1.8 0 0 0 9.1 20.4h5.8a1.8 1.8 0 0 0 1.8-1.7l.8-12.2"/><path d="M10 10.5v5.8"/><path d="M14 10.5v5.8"/>',
  upload: '<path d="M12 15.5V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4.5 15.5v2.5A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',
  download: '<path d="M12 4.5v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M4.5 15.5v2.5A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',

  // Metrics, Objects & Editing
  sparkles: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 3.5v3"/><path d="M17.5 5h3"/><path d="M5 17.5v3"/><path d="M3.5 19h3"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4"/><path d="M16 3v4"/><path d="M3.5 10h17"/>',
  flame: '<path d="M12.2 3.2c.3 3.2-2 4.8-2.8 6.4-.8 1.5-.3 3.2 1 4 .1-1.3.9-2.2 2-2.9.6 1.7 2.4 2.5 2.4 4.7a4.8 4.8 0 0 1-9.6 0c0-3.6 2.8-6.4 4.2-8.7.9-1.4 1.8-2.6 2.8-3.5z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 1.8"/>',
  tag: '<path d="M12.4 3.8H6a2.2 2.2 0 0 0-2.2 2.2v6.4a2.2 2.2 0 0 0 .64 1.55l6.8 6.8a2.2 2.2 0 0 0 3.1 0l5.2-5.2a2.2 2.2 0 0 0 0-3.1l-6.8-6.8a2.2 2.2 0 0 0-1.54-.65z"/><circle cx="8.2" cy="8.2" r="1.2" fill="currentColor" stroke="none"/>',
  folder: '<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l1.8 2h7.2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  edit: '<path d="M11 4.5H5.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V13"/><path d="M18.3 3.7a2.1 2.1 0 0 1 3 3L12.5 15.5 8.8 16.5l1-3.7z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-13.7-5.6L4 7.7"/><path d="M4 3.5v4.2h4.2"/><path d="M4 13a8 8 0 0 0 13.7 5.6L20 16.3"/><path d="M20 20.5v-4.2h-4.2"/>',
  sliders: '<path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 12h4"/><path d="M12 12h8"/><circle cx="10" cy="12" r="2"/><path d="M4 17h11"/><path d="M19 17h1"/><circle cx="17" cy="17" r="2"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5a13 13 0 0 1 0 17"/><path d="M12 3.5a13 13 0 0 0 0 17"/>',
  keyboard: '<rect x="2.8" y="5.5" width="18.4" height="13" rx="2.5"/><path d="M6.5 9.5h.01"/><path d="M10 9.5h.01"/><path d="M13.5 9.5h.01"/><path d="M17 9.5h.01"/><path d="M7.5 13h.01"/><path d="M11.5 13h.01"/><path d="M15.5 13h.01"/><path d="M8.5 15.8h7"/>',
  command: '<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 0 0 0-6z"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/>',
  alert: '<path d="m10.3 4.2-7 12.4A1.9 1.9 0 0 0 5 19.5h14a1.9 1.9 0 0 0 1.7-2.9l-7-12.4a1.9 1.9 0 0 0-3.4 0z"/><path d="M12 9.2v4.3"/><circle cx="12" cy="16.4" r="0.9" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11.2v5"/><circle cx="12" cy="8.2" r="0.9" fill="currentColor" stroke="none"/>',
  external: '<path d="M14.5 4.5h5v5"/><path d="M19.5 4.5 11 13"/><path d="M17.5 13.5v4a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h4"/>',
  eye: '<path d="M2.5 12s3.6-6.5 9.5-6.5S21.5 12 21.5 12s-3.6 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/>',
  code: '<path d="m8.5 7.5-5 4.5 5 4.5"/><path d="m15.5 7.5 5 4.5-5 4.5"/><path d="m13.5 5.5-3 13"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M14 5h-4"/><path d="M14 19H6"/><path d="M13 5 9 19"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17"/><path d="M3.5 14.5h17"/><path d="M9.5 4.5v15"/><path d="M15 4.5v15"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.8" cy="9.2" r="1.5"/><path d="m20.5 15.5-4.6-4.6a1.5 1.5 0 0 0-2.1 0L6 18.7"/>',
  mic: '<rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5v3"/><path d="M8.5 20.5h7"/>',
  pin: '<path d="m15 4.5 4.5 4.5-3.2 3.2.8 4.3-4.3-4.3-4.8 4.8"/><path d="m15 4.5-3.2 3.2-4.3-.8 4.3 4.3"/>',
  help: '<circle cx="12" cy="12" r="8.8"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.9 2.1c-.9.6-1.5 1.1-1.5 2.2"/><circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none"/>',
  zap: '<polygon points="13 3 4.5 13.5 11.5 13.5 10.5 21 19.5 10.5 12.5 10.5 13 3"/>',
  activity: '<path d="M3.5 12h3.8l2.4-6.2 4.4 12.4 2.6-6.2h3.8"/>',
  shield: '<path d="M12 3.5 19 6.5v5.3c0 4.6-3 7.7-7 8.9-4-1.2-7-4.3-7-8.9V6.5z"/><path d="m9.2 12.2 1.9 1.9 3.8-4"/>',
  sort: '<path d="m8 9 4-4 4 4"/><path d="m16 15-4 4-4-4"/>',
  database: '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 3v3"/><path d="M15 3v3"/><path d="M9 18v3"/><path d="M15 18v3"/><path d="M3 9h3"/><path d="M3 15h3"/><path d="M18 9h3"/><path d="M18 15h3"/>',
};

/**
 * Return an inline crisp 1.65px-stroke rounded-cap SVG icon string.
 * @param {string} name
 * @param {number} [size=18]
 * @param {string} [cls='']
 * @returns {string}
 */
export function icon(name, size = 18, cls = '') {
  const body = PATHS[name] || PATHS.info;
  const classAttr = cls ? ` class="${cls}"` : '';
  return `<svg${classAttr} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
