// The keys between the open element's text and its related lists
// (SPEC_KEYBOARD.md, «Списки элементов открытого элемента», СК1–СК9), part of
// the editing page's browser check (`editing-audit.mjs`). On `/__editing` with
// `?rows=on` the element has two Related notes and twenty elements of the
// same author; the check drives it with real presses and real held keys
// (Playwright's `keyboard.down` again on a held key sends `repeat`), in the
// full page and in a box of the element's window, with the lists under the
// text and beside it, and reads where the focus stands, the caret, the row's
// light, the scroll after each key and the space under the last of the
// content.

import { COLD_START_MS } from './audit-vite.mjs';

const PAGE = '/__editing';
const WIDE = { width: 1600, height: 800 };
const NARROW = { width: 900, height: 800 };
/** How long an arrow is held at most, and how many presses that scroll
 *  nothing tell it has stopped. */
const MAX_HELD_PRESSES = 600;
const STILL_PRESSES = 5;
/** The content's inset at these widths: the space above the content, and
 *  under it since 25.11.2026 (SPEC_FRONTEND.md, Р8). */
const CONTENT_PAD_PX = 16;
/** Two Related notes and twenty elements of the author (EditingPage.tsx). */
const ROW_COUNT = 22;

/** Where the check opens the element: the lists beside or under the text. */
const SURFACES = [
  { name: 'the full page, the lists beside the text', viewport: WIDE, query: '', place: 'beside' },
  { name: 'the full page, the lists under the text', viewport: NARROW, query: '', place: 'below' },
  { name: 'the element\'s window, the lists beside the text', viewport: WIDE, query: '&frame=rail', place: 'beside' },
  { name: 'the element\'s window, the lists under the text', viewport: WIDE, query: '&frame=stacked', place: 'below' },
];

/** Where the keyboard stands, read in the page: the text with its caret, the
 *  element's root, a row by its place with its light and whether its part of
 *  the element shows it whole, or something else. */
function where() {
  const active = document.activeElement;
  const content = document.querySelector('.mine-note-editor .cm-content');
  const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
  const items = [...document.querySelectorAll('[data-panel-row-key] > button')];
  const index = items.indexOf(active);
  const menus = document.querySelectorAll('[role="menu"]').length;
  if (active === content) return { at: 'text', menus };
  if (active === root) return { at: 'root', menus, scrollTop: root.scrollTop };
  // A button under the metadata, by its name, with the buttons' own ring of
  // the keyboard's focus.
  if (active?.matches('[data-detail-action-row] button')) {
    const box = active.getBoundingClientRect();
    const view = active.closest('[data-metadata-scroll], [data-detail-scroll]').getBoundingClientRect();
    return {
      at: `button ${active.textContent.trim()}`,
      menus,
      lit: active.matches(':focus-visible') && getComputedStyle(active).outlineStyle !== 'auto',
      whole: box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
    };
  }
  if (index < 0) return { at: active?.tagName ?? 'none', menus };
  const row = active.closest('[data-panel-row-key]');
  const scroller = row.closest('[data-metadata-scroll], [data-detail-scroll]');
  const box = row.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return {
    at: `row ${index}`,
    index,
    menus,
    // The row's layer `state-active`, which a row out of focus lacks.
    lit: row.matches(':has(:focus-visible)') && getComputedStyle(row).backgroundImage !== 'none',
    whole: box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
    slug: row.dataset.panelRowSlug,
  };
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

/** СК1–СК10 on one surface. */
async function onSurface(browser, origin, surface, check) {
  const label = `related lists, ${surface.name}`;
  const into = surface.place === 'below' ? 'ArrowDown' : 'ArrowRight';
  const back = surface.place === 'below' ? 'ArrowUp' : 'ArrowLeft';
  const { page, errors } = await open(browser, origin, surface, 'short');
  const placed = await page.evaluate(() => document.querySelector('[data-detail-layout-mode]')?.getAttribute('data-detail-layout-mode'));
  check(label, `the element lays out ${surface.place === 'below' ? 'stacked' : 'with the panel beside'} (СК2)`, placed === (surface.place === 'below' ? 'stacked' : 'rail'), placed);
  // Р8: under the last of the content, the inset above it.
  const under = await page.evaluate(() => {
    const pad = (selector) => {
      const node = document.querySelector(selector);
      return node ? parseFloat(getComputedStyle(node).paddingBottom) : null;
    };
    return {
      text: pad('[data-detail-layout-grid="scroll"]'),
      band: pad('[data-detail-stacked-metadata-row]'),
      column: pad('[data-metadata-scroll] > div'),
    };
  });
  const pads = surface.place === 'below' ? [under.band] : [under.text, under.column];
  check(label, `the space under the ${surface.place === 'below' ? 'panel under the text' : 'text and under the panel beside it'} is the inset above the content, ${CONTENT_PAD_PX} px (Р8)`, pads.every((value) => value === CONTENT_PAD_PX), JSON.stringify(under));
  const end = await textLength(page);

  // СК3: short of the end the key is the caret's.
  await page.evaluate(() => window.__editing.editor.select(3));
  await page.keyboard.press(into);
  const short = await state(page);
  const moved = await caret(page);
  check(label, `${into} short of the text's end moves the caret and stays in the text (СК3)`, short.at === 'text' && moved.head > 3 && moved.head < end, JSON.stringify({ short, moved }));

  // СК3, СК6, СК7, СК10: at the very end a single press puts the focus on the
  // left button, Source, ringed and shown whole.
  await page.evaluate((at) => window.__editing.editor.select(at), end);
  await page.keyboard.press(into);
  const entered = await state(page);
  check(label, `a single ${into} at the text's very end puts the focus on the left button, Source, with its ring, shown whole (СК3, СК6, СК10)`, entered.at === 'button Source' && entered.lit && entered.whole, JSON.stringify(entered));

  // СК5, СК10: back to the text's end.
  await page.keyboard.press(back);
  const returned = await state(page);
  const returnedCaret = await caret(page);
  check(label, `${back} on the left button gives the caret back at the text's end (СК5, СК10)`, returned.at === 'text' && returnedCaret.head === end && returnedCaret.anchor === end, JSON.stringify({ returned, returnedCaret }));

  // СК6: a key held from inside the text goes on, past the text's end, as
  // the page's scroll, the caret kept at the end; the next single press crosses.
  await page.evaluate(() => window.__editing.editor.select(0));
  await hold(page, into, surface.place === 'below' ? 8 : end + 8, 30);
  await page.waitForTimeout(500);
  const held = await state(page);
  const heldCaret = await caret(page);
  check(label, `${into} held from the text's start keeps the caret at the text's end and does not cross (СК6)`, held.at === 'text' && heldCaret.head === end, JSON.stringify({ held, heldCaret }));
  await page.keyboard.press(into);
  check(label, `the next single ${into} crosses onto the left button (СК6, СК10)`, (await state(page)).at === 'button Source', JSON.stringify(await state(page)));

  // СК10: ← and → between the buttons, ↓ from them down to the first row, ↑
  // back to the button it came from.
  await page.keyboard.press('ArrowRight');
  const onConnect = await state(page);
  await page.keyboard.press('ArrowRight');
  const stillConnect = await state(page);
  check(label, '→ on Source goes to Connect, with its ring, and → on Connect stays there (СК10)', onConnect.at === 'button Connect' && onConnect.lit && stillConnect.at === 'button Connect', JSON.stringify({ onConnect, stillConnect }));
  await page.keyboard.press('ArrowDown');
  const down = await state(page);
  await page.keyboard.press('ArrowUp');
  const upAgain = await state(page);
  check(label, '↓ on Connect goes to the first row, ↑ there back up to Connect (СК10)', down.at === 'row 0' && down.lit && upAgain.at === 'button Connect', JSON.stringify({ down, upAgain }));
  await page.keyboard.press('ArrowLeft');
  check(label, '← on Connect goes to Source (СК10)', (await state(page)).at === 'button Source', JSON.stringify(await state(page)));

  // СК10: Enter and the space on Source open the source, once however long
  // Enter is held; Enter on Connect opens its menu, and its closing gives the
  // focus back to Connect.
  await hold(page, 'Enter', 3);
  const links = await page.evaluate(() => window.__editing.record.links);
  await page.keyboard.press(' ');
  const linksAfterSpace = await page.evaluate(() => window.__editing.record.links);
  check(label, 'Enter on Source opens the source once however long it is held, the space once more (СК10)', links.length === 1 && links[0] === 'https://example.com/source' && linksAfterSpace.length === 2, JSON.stringify({ links, linksAfterSpace }));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const picker = await state(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const afterPicker = await state(page);
  check(label, 'Enter on Connect opens its menu, and Escape gives the focus back to Connect (СК10)', picker.menus === 1 && afterPicker.menus === 0 && afterPicker.at === 'button Connect', JSON.stringify({ picker, afterPicker }));
  await page.keyboard.press('ArrowLeft');

  // СК5, СК6, СК7: ↓ held walks every row of both lists, each shown whole at once, and stops on the last.
  await page.keyboard.press('ArrowDown');
  const from = (await state(page)).index;
  const steps = [];
  for (let press = 0; press < ROW_COUNT + 3; press += 1) {
    await page.keyboard.down('ArrowDown');
    steps.push(await state(page));
  }
  await page.keyboard.up('ArrowDown');
  const last = steps.at(-1);
  const inTurn = steps.every((step, press) => step.index === Math.min(from + press + 1, ROW_COUNT - 1));
  check(label, '↓ held walks the rows of Related notes and of the author\'s list in turn, each lit and shown whole right after its key (СК5, СК7)', from === 0 && inTurn && steps.every((step) => step.lit && step.whole), JSON.stringify(steps.filter((step, press) => !step.whole || !step.lit || step.index !== Math.min(from + press + 1, ROW_COUNT - 1)).slice(0, 3)));
  check(label, '↓ held stops on the last row (СК5, СК6)', last.index === ROW_COUNT - 1, JSON.stringify(last));
  await page.keyboard.press('ArrowDown');
  check(label, '↓ on the last row does nothing', (await state(page)).index === ROW_COUNT - 1, JSON.stringify(await state(page)));

  // ↑ held stops on the first row and never leaves the list; a new ↑ goes up
  // to the button the keyboard came down from.
  await hold(page, 'ArrowUp', ROW_COUNT + 4);
  const top = await state(page);
  check(label, '↑ held stops on the first row and does not leave the list (СК6)', top.index === 0 && top.whole, JSON.stringify(top));
  await page.keyboard.press('ArrowUp');
  check(label, '↑ pressed anew on the first row goes up to Source, the button it came down from (СК10)', (await state(page)).at === 'button Source', JSON.stringify(await state(page)));
  if (surface.place === 'beside') {
    await page.keyboard.press('ArrowUp');
    check(label, '↑ on a button beside the text does nothing (СК10)', (await state(page)).at === 'button Source', JSON.stringify(await state(page)));
    await page.keyboard.press('ArrowDown');
    await hold(page, 'ArrowDown', 3);
    await page.keyboard.press('ArrowLeft');
    const firstLeft = await state(page);
    check(label, '← from any row beside the text goes back to the text\'s end (СК5)', firstLeft.at === 'text' && (await caret(page)).head === end, JSON.stringify(firstLeft));
  } else {
    await page.keyboard.press('ArrowUp');
    check(label, '↑ on the buttons under the text goes back to the text\'s end (СК10)', (await state(page)).at === 'text' && (await caret(page)).head === end, JSON.stringify(await state(page)));
  }

  // СК4: from the element's root. The editor shows its caret in its next
  // frame (CodeMirror scrolls in its measure): the element stands still first.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check(label, 'Escape leaves the text for the element\'s root (Л16)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  if (surface.place === 'beside') {
    // The panel's column scrolled to its end, the buttons out of view: →
    // takes the left button and shows it.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-metadata-scroll]');
      scroller.scrollTop = scroller.scrollHeight;
    });
    await page.keyboard.press('ArrowRight');
    const fromRoot = await state(page);
    check(label, '→ on the element\'s root puts the focus on Source and shows it, the column scrolled away from it (СК4, СК10)', fromRoot.at === 'button Source' && fromRoot.whole, JSON.stringify(fromRoot));
    await page.keyboard.press('ArrowLeft');
    check(label, '← from Source reached from the root goes back to the root (СК5, СК10)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  } else {
    await page.keyboard.press('ArrowDown');
    const fromRoot = await state(page);
    check(label, 'a single ↓ on the element\'s root puts the focus on Source (СК4, СК10)', fromRoot.at === 'button Source' && fromRoot.whole, JSON.stringify(fromRoot));
    await page.keyboard.press('ArrowUp');
    check(label, '↑ on Source reached from the root goes back to the root (СК5, СК10)', (await state(page)).at === 'root', JSON.stringify(await state(page)));
  }

  // СК5: Enter opens the row's element once, held or not.
  await page.keyboard.press(into);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const target = await state(page);
  await hold(page, 'Enter', 3);
  const opened = await page.evaluate(() => window.__editing.record.opened);
  check(label, 'Enter opens the row\'s element as a click does, once however long it is held (СК5, СК6)', opened.length === 1 && opened[0] === target.slug, JSON.stringify({ opened, target: target.slug }));

  // СК5: ⌘K opens the row's menu, not the element's; Escape and ⌘K close it back onto the row.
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

  // СК5, Л16: Escape on a row goes to the root, the next closes the element.
  const closes = await page.evaluate(() => window.__editing.record.closes);
  await page.keyboard.press('Escape');
  const escaped = await state(page);
  check(label, 'Escape on a row puts the focus on the element\'s root and keeps it open (СК5)', escaped.at === 'root' && (await page.evaluate(() => window.__editing.record.closes)) === closes, JSON.stringify(escaped));
  await page.keyboard.press('Escape');
  check(label, 'the next Escape closes the element (Л16)', (await page.evaluate(() => window.__editing.record.closes)) === closes + 1);

  check(label, 'no page errors', errors.length === 0, errors.join(' | '));
  await page.close();
}

/** The root's scroll, the first row against it, where the focus is. */
function rootState() {
  const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
  const row = document.querySelector('[data-panel-row-key]').getBoundingClientRect();
  const view = root.getBoundingClientRect();
  const content = document.querySelector('.mine-note-editor .cm-content');
  const active = document.activeElement;
  const items = [...document.querySelectorAll('[data-panel-row-key] > button')];
  return {
    scrollTop: Math.round(root.scrollTop),
    max: Math.round(root.scrollHeight - root.clientHeight),
    rowWhole: row.top >= view.top - 1 && row.bottom <= view.bottom + 1,
    focus: active === root ? 'root' : active === content ? 'text' : items.includes(active) ? `row ${items.indexOf(active)}`
      : active?.matches('[data-detail-action-row] button') ? `button ${active.textContent.trim()}` : 'other',
  };
}

/** Hold `key` at the system's repeat, about 30 ms a press, until the element's
 *  scroll stands still; what the root says then, the key let go. */
async function holdUntilStill(page, key) {
  const read = () => page.evaluate(rootState);
  await page.keyboard.down(key);
  let last = await read();
  for (let press = 0, still = 0; press < MAX_HELD_PRESSES && still < STILL_PRESSES; press += 1) {
    await page.waitForTimeout(30);
    await page.keyboard.down(key);
    await page.waitForTimeout(60);
    const now = await read();
    still = now.scrollTop === last.scrollTop ? still + 1 : 0;
    last = now;
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(500);
  return read();
}

/** СК4, СК6 under a long text: a held ↓ scrolls the page to its very bottom
 *  through the lists and keeps the root, a held ↑ to its very top; a single
 *  ↓ puts the focus on the first row wherever the page stands; from the
 *  text's end the same, and a held ↓ there scrolls to the bottom with the
 *  caret kept at the end. Beside the text a held ↓ scrolls the text to its
 *  bottom. */
async function holdsAndPresses(browser, origin, surface, check) {
  const label = `related lists, ${surface.name}, a long text`;
  const { page, errors } = await open(browser, origin, surface, null);
  const read = () => page.evaluate(rootState);
  const toRoot = async (scrollTop) => {
    await page.evaluate((top) => {
      const root = document.querySelector('[data-detail-root] [data-detail-scroll]');
      root.focus({ preventScroll: true });
      root.scrollTop = top === 'max' ? root.scrollHeight : top;
    }, scrollTop);
    await page.waitForTimeout(150);
  };

  await toRoot(0);
  const down = await holdUntilStill(page, 'ArrowDown');
  check(label, '↓ held on the root scrolls the page to its very bottom and the focus stays on the root (СК6)', down.scrollTop >= down.max - 1 && down.focus === 'root', JSON.stringify(down));
  const up = await holdUntilStill(page, 'ArrowUp');
  check(label, '↑ held on the root scrolls the page to its very top and the focus stays on the root (СК6)', up.scrollTop === 0 && up.focus === 'root', JSON.stringify(up));
  if (surface.place === 'below') {
    for (const [where, top] of [['the top', 0], ['the middle', 'middle'], ['the bottom, the first row scrolled past', 'max']]) {
      const at = top === 'middle' ? Math.round((await read()).max / 2) : top;
      await toRoot(at);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(100);
      const pressed = await read();
      check(label, `a single ↓ on the root at ${where} of the page puts the focus on Source (СК4, СК10)`, pressed.focus === 'button Source', JSON.stringify(pressed));
    }
    const end = await textLength(page);
    await page.evaluate((at) => window.__editing.editor.select(at), end);
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    const fromEnd = await read();
    check(label, 'a single ↓ at the text\'s very end of a long text puts the focus on Source (СК3, СК10)', fromEnd.focus === 'button Source', JSON.stringify(fromEnd));
    await page.evaluate((at) => window.__editing.editor.select(at), end);
    await page.waitForTimeout(150);
    await page.evaluate(() => { document.querySelector('[data-detail-root] [data-detail-scroll]').scrollTop -= 600; });
    await page.waitForTimeout(150);
    const heldEnd = await holdUntilStill(page, 'ArrowDown');
    const heldCaret = await caret(page);
    check(label, '↓ held at the text\'s end scrolls the page to its very bottom, the caret kept at the end (СК6)', heldEnd.scrollTop >= heldEnd.max - 1 && heldEnd.focus === 'text' && heldCaret.head === end && heldCaret.anchor === end, JSON.stringify({ heldEnd, heldCaret }));
  }
  // СК6: a hold begun inside the text goes on past its end to the page's very
  // bottom, and past its start to the page's very top, the caret kept there.
  const length = await textLength(page);
  for (const [key, at, edge, reached] of [['ArrowDown', length - 40, length, 'bottom'], ['ArrowUp', 40, 0, 'top']]) {
    await page.evaluate((position) => window.__editing.editor.select(position), at);
    await page.waitForTimeout(150);
    const stood = await holdUntilStill(page, key);
    const kept = await caret(page);
    const there = reached === 'bottom' ? stood.scrollTop >= stood.max - 1 : stood.scrollTop === 0;
    check(label, `${key === 'ArrowDown' ? '↓' : '↑'} held from inside the text goes on past its ${reached === 'bottom' ? 'end' : 'start'} to the page's very ${reached}, the caret kept there (СК6)`, there && stood.focus === 'text' && kept.head === edge && kept.anchor === edge, JSON.stringify({ stood, kept }));
  }
  // Л16, СК4: Escape leaves the text whole, the caret too. WebKit sends typing
  // and the arrows to a caret left in an editable text, whatever holds the
  // focus: the next letter would be typed into the note and the next arrow
  // would move the caret, the focus back in the editor. From plain text and
  // from inside a link, its markup shown.
  for (const [what, fragment] of [['plain text', 'Очень длинный абзац'], ['a link with its markup shown', 'внешней ссыл']]) {
    const at = await page.evaluate((text) => window.__editing.editor.after(text), fragment);
    await page.evaluate((position) => window.__editing.editor.select(position), at);
    await page.waitForTimeout(150);
    const before = await textLength(page);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const left = await page.evaluate(() => {
      const anchor = document.getSelection()?.anchorNode ?? null;
      return anchor !== null && document.querySelector('.mine-note-editor .cm-content').contains(anchor);
    });
    await page.evaluate(() => { document.querySelector('[data-detail-root] [data-detail-scroll]').scrollTop = 400; });
    await page.keyboard.type('я');
    await page.waitForTimeout(150);
    const typed = { ...(await read()), added: (await textLength(page)) - before };
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(400);
    const arrowed = { ...(await read()), caret: (await caret(page)).head };
    check(label, `Escape from ${what} leaves no caret in the text: a letter is not typed into the note, ↑ scrolls the page, the focus stays on the root (Л16, СК4)`,
      !left && typed.focus === 'root' && typed.added === 0 && arrowed.focus === 'root' && arrowed.scrollTop < 400 && arrowed.caret === at,
      JSON.stringify({ left, typed, arrowed }));
  }
  check(label, 'no page errors', errors.length === 0, errors.join(' | '));
  await page.close();
}

/** Every check of the related lists. `check(label, name, ok, detail)`
 *  records one result, as the editing check's own. */
export async function checkElementLists(browser, origin, check) {
  for (const surface of SURFACES) await onSurface(browser, origin, surface, check);
  for (const surface of SURFACES) await holdsAndPresses(browser, origin, surface, check);
}
