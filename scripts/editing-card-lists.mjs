// The keys between the open card's text and its lists of cards
// (SPEC_KEYBOARD.md, «Списки карточек открытой карточки», СК1–СК8), part of
// the editing page's browser check (`editing-audit.mjs`). On `/__editing` with
// `?rows=on` the card has two Related notes and fourteen cards of the same
// author; the check drives it with real presses and real held keys
// (Playwright's `keyboard.down` again on a held key sends `repeat`), in the
// full page and in a box of the card's window, with the list under the text
// and beside it, and reads where the focus stands, the caret, the row's light
// and the scroll after each key.

import { COLD_START_MS } from './audit-vite.mjs';

const PAGE = '/__editing';
const WIDE = { width: 1600, height: 800 };
const NARROW = { width: 900, height: 800 };
/** How long ↓ is held on the root at most, and how many presses that scroll
 *  nothing tell it has stopped. */
const MAX_HELD_PRESSES = 400;
const STILL_PRESSES = 5;
/** Two Related notes and fourteen cards of the author (EditingPage.tsx). */
const ROW_COUNT = 16;

/** Where the check opens the card: the list beside or under the text. */
const SURFACES = [
  { name: 'the full page, the list beside the text', viewport: WIDE, query: '', place: 'beside' },
  { name: 'the full page, the list under the text', viewport: NARROW, query: '', place: 'below' },
  { name: 'the card\'s window, the list beside the text', viewport: WIDE, query: '&frame=rail', place: 'beside' },
  { name: 'the card\'s window, the list under the text', viewport: WIDE, query: '&frame=stacked', place: 'below' },
];

/** Where the keyboard stands, read in the page: the text with its caret, the
 *  card's root, a row by its place with its light and whether its part of the
 *  card shows it whole, or something else. */
function where() {
  const active = document.activeElement;
  const content = document.querySelector('.mine-note-editor .cm-content');
  const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
  const items = [...document.querySelectorAll('[data-panel-row-key] > button')];
  const index = items.indexOf(active);
  const menus = document.querySelectorAll('[role="menu"]').length;
  if (active === content) return { at: 'text', menus };
  if (active === root) return { at: 'root', menus, scrollTop: root.scrollTop };
  if (index < 0) return { at: active?.tagName ?? 'none', menus };
  const row = active.closest('[data-panel-row-key]');
  const scroller = row.closest('[data-metadata-scroll], [data-detail-scroll]');
  const box = row.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return {
    at: `row ${index}`,
    index,
    menus,
    // The row's layer `state-active` (CardRow), which a row out of focus lacks.
    lit: row.matches(':has(:focus-visible)') && getComputedStyle(row).backgroundImage !== 'none',
    whole: box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
    slug: row.dataset.panelRowSlug,
  };
}

/** The first row seen whole in its part of the card (СК4). */
function firstWholeRow() {
  const items = [...document.querySelectorAll('[data-panel-row-key] > button')];
  return items.findIndex((item) => {
    const row = item.closest('[data-panel-row-key]');
    const view = row.closest('[data-metadata-scroll], [data-detail-scroll]').getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
  });
}

async function open(browser, origin, surface, body) {
  const page = await browser.newPage({ viewport: surface.viewport });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // The menus on the page, where the check can see them (SPEC_MENU_WINDOW.md, МО33).
  await page.addInitScript(() => window.localStorage.setItem('mine.menus', 'web'));
  await page.goto(`${origin}${PAGE}?theme=light&rows=on${body ? `&body=${body}` : ''}${surface.query}`, { waitUntil: 'domcontentloaded', timeout: COLD_START_MS });
  await page.waitForSelector('.mine-note-editor .cm-content', { timeout: COLD_START_MS });
  await page.waitForFunction((count) => document.querySelectorAll('[data-panel-row-key] > button').length === count, ROW_COUNT, { timeout: COLD_START_MS });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  return { page, errors };
}

const state = (page) => page.evaluate(where);
const textLength = (page) => page.evaluate(async () => (await window.__editing.editor.text()).length);
const caret = (page) => page.evaluate(() => window.__editing.editor.selection());

/** Hold `key` for `presses` presses: the first one new, the rest repeats. */
async function hold(page, key, presses, between = 0) {
  for (let press = 0; press < presses; press += 1) {
    await page.keyboard.down(key);
    if (between > 0) await page.waitForTimeout(between);
  }
  await page.keyboard.up(key);
}

/** СК1–СК8 on one surface. */
async function onSurface(browser, origin, surface, check) {
  const label = `card lists, ${surface.name}`;
  const into = surface.place === 'below' ? 'ArrowDown' : 'ArrowRight';
  const back = surface.place === 'below' ? 'ArrowUp' : 'ArrowLeft';
  const { page, errors } = await open(browser, origin, surface, 'short');
  const placed = await page.evaluate(() => document.querySelector('[data-detail-layout-mode]')?.getAttribute('data-detail-layout-mode'));
  check(label, `the card lays out ${surface.place === 'below' ? 'stacked' : 'with the panel beside'} (СК2)`, placed === (surface.place === 'below' ? 'stacked' : 'rail'), placed);
  const end = await textLength(page);

  // СК3: short of the end the key is the caret's.
  await page.evaluate(() => window.__editing.editor.select(3));
  await page.keyboard.press(into);
  const short = await state(page);
  const moved = await caret(page);
  check(label, `${into} short of the text's end moves the caret and stays in the text (СК3)`, short.at === 'text' && moved.head > 3 && moved.head < end, JSON.stringify({ short, moved }));

  // СК3, СК7: at the very end it puts the focus on the first row, lit, shown whole.
  await page.evaluate((at) => window.__editing.editor.select(at), end);
  await page.keyboard.press(into);
  const entered = await state(page);
  const expectedFirst = surface.place === 'below' ? 0 : await page.evaluate(firstWholeRow);
  check(label, `${into} at the text's very end puts the focus on the first ${surface.place === 'below' ? '' : 'visible '}row, lit and shown whole (СК3, СК7)`, entered.at === `row ${expectedFirst}` && entered.lit && entered.whole, JSON.stringify(entered));

  // СК5: back to the text's end.
  await page.keyboard.press(back);
  const returned = await state(page);
  const returnedCaret = await caret(page);
  check(label, `${back} on the first row gives the caret back at the text's end (СК5)`, returned.at === 'text' && returnedCaret.head === end && returnedCaret.anchor === end, JSON.stringify({ returned, returnedCaret }));

  // СК6: a held key stops at the text's end; the next new press crosses.
  await page.evaluate(() => window.__editing.editor.select(0));
  await hold(page, into, surface.place === 'below' ? 8 : end + 8);
  const held = await state(page);
  const heldCaret = await caret(page);
  check(label, `${into} held from the text's start stops at its end and does not cross (СК6)`, held.at === 'text' && heldCaret.head === end, JSON.stringify({ held, heldCaret }));
  await page.keyboard.press(into);
  check(label, `the next new ${into} crosses onto a row (СК6)`, (await state(page)).at.startsWith('row '), JSON.stringify(await state(page)));

  // СК5, СК6, СК7: ↓ held walks every row of both blocks, each shown whole at once, and stops on the last.
  const from = (await state(page)).index;
  const steps = [];
  for (let press = 0; press < ROW_COUNT + 3; press += 1) {
    await page.keyboard.down('ArrowDown');
    steps.push(await state(page));
  }
  await page.keyboard.up('ArrowDown');
  const last = steps.at(-1);
  const inTurn = steps.every((step, press) => step.index === Math.min(from + press + 1, ROW_COUNT - 1));
  check(label, '↓ held walks the rows of Related notes and of the author\'s block in turn, each lit and shown whole right after its key (СК5, СК7)', inTurn && steps.every((step) => step.lit && step.whole), JSON.stringify(steps.filter((step, press) => !step.whole || !step.lit || step.index !== Math.min(from + press + 1, ROW_COUNT - 1)).slice(0, 3)));
  check(label, '↓ held stops on the last row (СК5, СК6)', last.index === ROW_COUNT - 1, JSON.stringify(last));
  await page.keyboard.press('ArrowDown');
  check(label, '↓ on the last row does nothing', (await state(page)).index === ROW_COUNT - 1, JSON.stringify(await state(page)));

  // ↑ held stops on the first row and never leaves the list.
  await hold(page, 'ArrowUp', ROW_COUNT + 4);
  const top = await state(page);
  check(label, '↑ held stops on the first row and does not leave the list (СК6)', top.index === 0 && top.whole, JSON.stringify(top));
  if (surface.place === 'beside') {
    await page.keyboard.press('ArrowUp');
    check(label, '↑ on the first row of a list beside the text does nothing (СК5)', (await state(page)).index === 0, JSON.stringify(await state(page)));
    await hold(page, 'ArrowDown', 3);
    await page.keyboard.press('ArrowLeft');
    const firstLeft = await state(page);
    check(label, '← from any row of a list beside the text goes back to the text\'s end (СК5)', firstLeft.at === 'text' && (await caret(page)).head === end, JSON.stringify(firstLeft));
  } else {
    await page.keyboard.press('ArrowUp');
    check(label, '↑ pressed anew on the first row goes back to the text\'s end (СК5)', (await state(page)).at === 'text' && (await caret(page)).head === end, JSON.stringify(await state(page)));
  }

  // СК4: from the card's root. The editor shows its caret in its next frame
  // (CodeMirror scrolls in its measure): the card stands still first.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check(label, 'Escape leaves the text for the card\'s root (Л16)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  if (surface.place === 'beside') {
    // The panel's column scrolled to its end, its first rows out of view: →
    // takes the first row seen whole.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-metadata-scroll]');
      scroller.scrollTop = scroller.scrollHeight;
    });
    const firstWhole = await page.evaluate(firstWholeRow);
    await page.keyboard.press('ArrowRight');
    const fromRoot = await state(page);
    check(label, '→ on the card\'s root puts the focus on the first row seen whole in the panel\'s column (СК4)', firstWhole > 0 && fromRoot.at === `row ${firstWhole}` && fromRoot.whole, JSON.stringify({ firstWhole, fromRoot }));
    await page.keyboard.press('ArrowLeft');
    check(label, '← from a row reached from the root goes back to the root (СК5)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  } else {
    const before = (await state(page)).scrollTop;
    await page.keyboard.press('ArrowDown');
    const fromRoot = await state(page);
    check(label, '↓ on the card\'s root with the first row in view puts the focus on it without scrolling (СК4)', fromRoot.at === 'row 0' && (await page.evaluate(() => document.querySelector('[data-detail-root] [data-detail-scroll]').scrollTop)) === before, JSON.stringify({ before, fromRoot }));
    await page.keyboard.press('ArrowUp');
    check(label, '↑ on the first row reached from the root goes back to the root (СК5)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  }

  // СК5: Enter opens the row's card once, held or not.
  await page.keyboard.press(into);
  await page.keyboard.press('ArrowDown');
  const target = await state(page);
  await hold(page, 'Enter', 3);
  const opened = await page.evaluate(() => window.__editing.record.opened);
  check(label, 'Enter opens the row\'s card as a click does, once however long it is held (СК5, СК6)', opened.length === 1 && opened[0] === target.slug, JSON.stringify({ opened, target: target.slug }));

  // СК5: ⌘K opens the row's menu, not the card's; Escape and ⌘K close it back onto the row.
  await page.keyboard.press('Meta+k');
  await page.waitForTimeout(250);
  const menu = await page.evaluate(() => {
    const menus = [...document.querySelectorAll('[role="menu"]')];
    const row = document.activeElement?.closest('[data-panel-row-key]') ?? null;
    const trigger = document.querySelector('[data-panel-row-key] [aria-label="Element actions"][aria-expanded="true"]');
    return { count: menus.length, ofRow: trigger !== null && trigger.closest('[data-panel-row-key]')?.dataset.panelRowSlug, rowFocused: row !== null };
  });
  check(label, '⌘K on a row opens that row\'s menu and no other (СК5)', menu.count === 1 && menu.ofRow === target.slug, JSON.stringify(menu));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const afterEscape = await state(page);
  check(label, 'Escape closes the row\'s menu and the focus is back on the row (СК5, М7)', afterEscape.menus === 0 && afterEscape.at === target.at, JSON.stringify(afterEscape));
  await page.keyboard.press('Meta+k');
  await page.waitForTimeout(250);
  await page.keyboard.press('Meta+k');
  await page.waitForTimeout(250);
  const afterToggle = await state(page);
  check(label, '⌘K opens the row\'s menu again and ⌘K closes it back onto the row (СК5)', afterToggle.menus === 0 && afterToggle.at === target.at, JSON.stringify(afterToggle));

  // СК5, Л16: Escape on a row goes to the root, the next closes the card.
  const closes = await page.evaluate(() => window.__editing.record.closes);
  await page.keyboard.press('Escape');
  const escaped = await state(page);
  check(label, 'Escape on a row puts the focus on the card\'s root and keeps the card (СК5)', escaped.at === 'root' && (await page.evaluate(() => window.__editing.record.closes)) === closes, JSON.stringify(escaped));
  await page.keyboard.press('Escape');
  check(label, 'the next Escape closes the card (Л16)', (await page.evaluate(() => window.__editing.record.closes)) === closes + 1);

  check(label, 'no page errors', errors.length === 0, errors.join(' | '));
  await page.close();
}

/** СК4, СК6 with the list under a long text: ↓ held on the root scrolls as
 *  before until the first row is seen whole, and stops there; the next new
 *  press puts the focus on it without scrolling. */
async function heldOnTheRoot(browser, origin, surface, check) {
  const label = `card lists, ${surface.name}, a long text`;
  const { page, errors } = await open(browser, origin, surface, null);
  await page.keyboard.press('Escape');
  // The root a little above the place where the first row comes into view.
  await page.evaluate(() => {
    const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
    root.focus({ preventScroll: true });
    const row = document.querySelector('[data-panel-row-key]').getBoundingClientRect();
    const view = root.getBoundingClientRect();
    root.scrollTop += row.bottom - view.bottom - 300;
  });
  const reveal = () => page.evaluate(() => {
    const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
    const row = document.querySelector('[data-panel-row-key]').getBoundingClientRect();
    return { below: row.bottom - root.getBoundingClientRect().bottom, scrollTop: root.scrollTop, focus: document.activeElement === root ? 'root' : 'other' };
  });
  const start = await reveal();
  // Held at the system's repeat, about 30 ms a press, until the card stops: the
  // editor's lines take their real heights as they come into view, so the row
  // moves on while the card scrolls to it.
  await page.keyboard.down('ArrowDown');
  let stopped = await reveal();
  for (let press = 0, still = 0; press < MAX_HELD_PRESSES && still < STILL_PRESSES; press += 1) {
    await page.waitForTimeout(30);
    await page.keyboard.down('ArrowDown');
    await page.waitForTimeout(120);
    const now = await reveal();
    still = now.scrollTop === stopped.scrollTop ? still + 1 : 0;
    stopped = now;
  }
  await page.keyboard.up('ArrowDown');
  await page.waitForTimeout(400);
  stopped = await reveal();
  check(label, '↓ held on the root scrolls the card until the first row is seen whole, and the focus stays on the root (СК4, СК6)', start.below > 0 && stopped.below <= 0 && stopped.focus === 'root', JSON.stringify({ start, stopped }));
  check(label, '↓ held stops exactly where the first row came into view, its bottom on the card\'s (СК6)', Math.abs(stopped.below) <= 1, JSON.stringify(stopped));
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  const crossed = await state(page);
  const after = await reveal();
  check(label, 'the next new ↓ puts the focus on the first row and does not scroll (СК4)', crossed.at === 'row 0' && after.scrollTop === stopped.scrollTop, JSON.stringify({ crossed, after, stopped }));
  check(label, 'no page errors', errors.length === 0, errors.join(' | '));
  await page.close();
}

/** Every check of the card's lists. `check(label, name, ok, detail)` records
 *  one result, as the editing check's own. */
export async function checkCardLists(browser, origin, check) {
  for (const surface of SURFACES) await onSurface(browser, origin, surface, check);
  for (const surface of SURFACES.filter((candidate) => candidate.place === 'below')) await heldOnTheRoot(browser, origin, surface, check);
}
