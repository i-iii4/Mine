// The clipper on the X web app of 19.11.2026 (SPEC_X_THREADS.md, «Новая
// версия веб-приложения X»; SPEC_CLIPPER.md, «Кнопка Mine в ленте X»), the
// way a person meets it: the packaged extension in a disposable headless
// Chromium, the pages of X served from the samples of that day as
// https://x.com/…, every request answered here. No personal profile, no live X.
// Runs the payload `bun run build:extension` writes; `bun run test:x-thread`
// builds it first.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const extension = join(root, 'build/clipper-extension');
assert.ok(existsSync(join(extension, 'manifest.json')), `No extension payload at ${extension}: run bun run build:extension`);
const fixture = (name) => readFileSync(join(root, 'extension/lib', name), 'utf8');
const data = JSON.parse(fixture('xWebData.fixtures.json'));

// ── The pages of X ────────────────────────────────────────────────────────

/** A JavaScript string literal the way the stream of the page writes one. */
const jsString = (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\x3C')
  .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}"`;
/** One inline script of the stream, which removes itself when it runs, as X's do. */
let streamIndex = 40;
/** `blank`: the script also empties its text as it runs, so an observer of the document keeps nothing of it. */
function streamScript({ queryId, variables, response }, blank = false) {
  const index = (streamIndex += 4);
  return `<script data-tsr-stream-part>$R[1].next($R[${index}]={kind:1,requestId:${index},key:${jsString(`${queryId}${JSON.stringify(variables)}`)},`
    + `result:$R[${index + 1}]={kind:"Result.Ok",value:${jsString(JSON.stringify(response))}}});`
    + `${blank ? 'document.currentScript.textContent="";' : ''}document.currentScript.remove()</script>`;
}
/** A document of the web app: the mark on <html>, the stream's start, the posts' markup, the stream. */
function webDocument(markup, answers, extra = '', { blank = false } = {}) {
  return `<!doctype html><html lang="ru" data-app-env="prod" data-app-version="smoke" data-theme="light"><head><meta charset="utf-8">`
    + `<title>X</title><script>self.$R=self.$R||[];$R[1]={next(){self.__streamParts=(self.__streamParts||0)+1}}</script></head>`
    + `<body><main>${markup}</main>${answers.map((answer) => streamScript(answer, blank)).join('')}${extra}</body></html>`;
}
const stripComments = (markup) => markup.replace(/<!--[\s\S]*?-->/g, '');

const PHOTO = { id: '2122728469675299093', path: '/Orthodox_angels/status/2122728469675299093', picture: 'HB77mRXWwAkVgLX' };
const VIDEO = { id: '2103621844733714547', path: '/GasprArt/status/2103621844733714547', text: '😏🪄✨🍆🍾💦⛓️‍💥😵‍💫🥵',
  mp4: 'https://video.twimg.com/amplify_video/2103618771441360896/vid/avc1/1280x720/SRz40Vsis3bFBscQ.mp4?tag=14' };
const THREAD = { path: '/i/status/2099106114575143209',
  parts: ['I have this one bad r/lostmedia case', 'I watched this movie when I was maybe', "I remember there's a sad love drama", "I've searched and scrapped around the internet"],
  reply: 'very close but it\'s not exactly a Hongko' };
const REPOST = { id: '1976263214338883873', text: 'DOM3 22A /144 BPM', syndicated: 'DOM3 22A /144 BPM, the whole post from syndication' };
const LONG = { id: '2123453758394818911', end: 'and that is the end of this long post, which the feed cuts off.' };
// The article of x.com/DaveShapi/status/2123194511329304615 as X served it on
// 19.11.2026, its text replaced by placeholders of the same length
// (xWebArticle.fixtures.html): bold as <b><strong>, bold italics as
// <i><b><strong>, italics as <i><em>, a quote of inline marks, a list of
// bold labels, three figures.
const ARTICLE = { path: '/DaveShapi/status/2123194511329304615', title: 'Xxxx Xxxx Xxx Xxxxx Xxxx',
  heading: 'Xxx Xxxxxxxxx Xxxxxx Xxxxxxx Xxxxxxxxxx', phrase: 'Xxxx-Xxxxx Xxxxxxxxx',
  element: ['Xxxx X xxxx xxxxx ***Xxxx-Xxxxx Xxxxxxxxx***, xxxxxx', 'Xxxx xxxx? *Xxx*. Xxx xx xxxx? *Xx.*', 'xxx ***Xxxxxx Xxxxx Xxxxxx**.*',
    '> ***"Xx x xxxxxxx', '- **Xxxxxxxx:** Xxx xxxx xxxxx x', '\n\n### Xxx Xxxxxxxxx Xxxxxx Xxxxxxx Xxxxxxxxxx\n\n'] };
// A long chain opened at its first part: the stream holds the focal post and
// the author's module up to a ShowMore cursor, the rest comes by TweetDetail.
const CHAIN = { id: '3100000000000000010', author: '3100000000000000001', handle: 'chainauthor', queryId: 'ChainQ1',
  session: 'smoke-session', parts: ['10', '11', '12', '13', '14'].map((n) => `Chain part ${n} of a long thread`) };
const chainPost = (n, parent) => ({ __typename: 'Tweet', rest_id: `31000000000000000${n}`,
  core: { user_results: { result: { __typename: 'User', rest_id: CHAIN.author, core: { name: 'Chain Author', screen_name: CHAIN.handle } } } },
  details: { full_text: `Chain part ${n} of a long thread`, display_text_range: [0, `Chain part ${n} of a long thread`.length] },
  legacy: { conversation_id_str: CHAIN.id }, media_entities2: [], url_entities: [],
  ...(parent ? { reply_to_results: { rest_id: `31000000000000000${parent}` } } : {}) });
const timelineItem = (entryId, content) => ({ entry_id: entryId, item: { __typename: 'TimelineTimelineItem', content } });
const tweetContent = (result) => ({ __typename: 'TimelineTweet', tweet_results: { result } });
const CHAIN_MODULE = 'conversationthread-3100000000000000011';
const chainStream = { queryId: CHAIN.queryId,
  variables: { cursor: null, focalTweetId: CHAIN.id, rankingMode: null, referrer: null, withFocalTweet: true },
  response: { data: { threaded_conversation_with_injections_v2: { instructions: [{ __typename: 'TimelineAddEntries', entries: [
    { entry_id: `tweet-${CHAIN.id}`, content: { __typename: 'TimelineTimelineItem', content: tweetContent(chainPost('10', null)) } },
    { entry_id: CHAIN_MODULE, content: { __typename: 'TimelineTimelineModule', items: [
      timelineItem(`${CHAIN_MODULE}-tweet-11`, tweetContent(chainPost('11', '10'))),
      timelineItem(`${CHAIN_MODULE}-tweet-12`, tweetContent(chainPost('12', '11'))),
      timelineItem(`${CHAIN_MODULE}-cursor-showmore`, { __typename: 'TimelineTimelineCursor', cursor_type: 'ShowMore', value: 'CHAIN-SHOW-MORE' }),
    ] } },
  ] }] } } } };
// What X answered the continuation with on x.com 19.11.2026: one TimelineAddToModule.
const chainContinuation = { data: { threaded_conversation_with_injections_v2: { instructions: [{ __typename: 'TimelineAddToModule',
  module_entry_id: CHAIN_MODULE, module_items: [
    timelineItem(`${CHAIN_MODULE}-tweet-13`, tweetContent(chainPost('13', '12'))),
    timelineItem(`${CHAIN_MODULE}-tweet-14`, tweetContent(chainPost('14', '13'))),
  ] }] } } };

const pages = {
  [PHOTO.path]: webDocument(stripComments(fixture('xWebPhotoPost.fixtures.html')),
    [data.photo_ssrTweetResultByRestId, data.photo_ssrConversation]),
  [VIDEO.path]: webDocument(stripComments(fixture('xWebVideoPost.fixtures.html')), [data.video_ssrConversation]),
  [THREAD.path]: webDocument('<article class="flex flex-col gap-1"><a href="/michaelmicasso/status/2099106114575143209">13:28</a></article>',
    [data.thread_ssrConversation_lastPart]),
  // The post page without the stream: only the post's markup is there to read.
  [`${PHOTO.path}?markup`]: webDocument(stripComments(fixture('xWebPhotoPost.fixtures.html')), []),
  // The chain's page whose stream no observer of the document could keep:
  // the page's document asked once more gives it.
  [`${THREAD.path}?late`]: webDocument('<article class="flex flex-col gap-1"><a href="/michaelmicasso/status/2099106114575143209">13:28</a></article>',
    [data.thread_ssrConversation_lastPart], '', { blank: true }),
  [ARTICLE.path]: webDocument(stripComments(fixture('xWebArticle.fixtures.html')), []),
  // The page asks X's API for something of its own only later, as x.com
  // polls its badge counts 7 s after the start (19.11.2026): `__poll` is that
  // request, a POST with its body type and its transaction ID, which belong
  // to it alone.
  [`/${CHAIN.handle}/status/${CHAIN.id}`]: webDocument(`<article class="flex flex-col gap-1"><a href="/${CHAIN.handle}/status/${CHAIN.id}">13:28</a></article>`,
    [chainStream], `<script>self.__poll = () => fetch('https://api.x.com/graphql/Nb1/fetchNotificationBadgeCountsQuery', `
      + `{ method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'x-client-transaction-id': 'for-the-poll', `
      + `'x-csrf-token': '${CHAIN.session}' }, credentials: 'include' }).then(() => { self.__polled = true; });</script>`),
  // A post page whose post no path reads: no stream, an empty post markup, no syndication answer.
  '/nobody/status/1999999999999999999': webDocument('<article class="flex flex-col gap-1"><a href="/nobody/status/1999999999999999999">13:28</a></article>', []),
  // The posts of the «Подписки» feed; the page asks X's API for its feed,
  // and a press on a post opens it (X's navigation, recorded here).
  '/home': webDocument(stripComments(fixture('xWebFeedRepostQuote.fixtures.html')) + stripComments(fixture('xWebFeedLongPost.fixtures.html')), [],
    `<script>for (const post of document.querySelectorAll('[role="link"][data-href]')) post.addEventListener('click', () => { self.__navigatedTo = post.dataset.href; });
fetch('https://api.x.com/graphql/Hq1/HomeLatestTimelineQuery', { method: 'POST', body: '{"queryId":"Hq1","variables":{"count":20}}' })
  .then((response) => response.json()).then(() => { self.__feedRead = true; });</script>`),
};

// The feed answer of the web app, the long post in it with its
// whole text (its note), the way X gives it (shape of feed_homeLatestTimeline).
function homeFeed() {
  const answer = JSON.parse(JSON.stringify(data.feed_homeLatestTimeline.response));
  const entries = answer.data.home.home_timeline_urt.instructions[0].entries;
  const long = entries.find((entry) => entry.content.content?.tweet_results?.result?.note_tweet);
  const result = long.content.content.tweet_results.result;
  result.rest_id = LONG.id;
  long.entry_id = `tweet-${LONG.id}`;
  result.core.user_results.result.core = { name: 'Thorsten Ball', screen_name: 'thorstenball' };
  result.note_tweet.note_tweet_results.result.text = `A lot of you immediately said: this is great.\n\n${LONG.end}`;
  return answer;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// A file that starts as an MP4 does: its type box.
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42', 'latin1'), Buffer.alloc(12), Buffer.alloc(2048, 7)]);
const requests = [];
/** How many times the page's document at `path` was asked for. */
const documentRequests = (path) => requests.filter((request) => request === `GET https://x.com${path}`).length;
// The names of the headers of each request to X's API, and the hosts of the
// requests that carried the session of the page in any header. Values are
// compared here and never printed.
const apiHeaders = [];
const sessionHosts = new Set();

async function serve(context) {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    requests.push(`${route.request().method()} ${url.href}`);
    const sent = await route.request().allHeaders();
    if (Object.values(sent).some((value) => value.includes(CHAIN.session))) sessionHosts.add(url.host);
    if (url.origin === 'https://api.x.com') apiHeaders.push({ path: url.pathname, method: route.request().method(), names: Object.keys(sent).sort() });
    if (url.origin === 'https://x.com' && pages[url.pathname + url.search]) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: pages[url.pathname + url.search] });
    }
    const fromPage = { 'access-control-allow-origin': 'https://x.com', 'access-control-allow-credentials': 'true' };
    if (url.origin === 'https://api.x.com' && url.pathname.endsWith('/fetchNotificationBadgeCountsQuery')) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: fromPage, body: '{"data":{}}' });
    }
    if (url.origin === 'https://api.x.com' && url.pathname === `/graphql/${CHAIN.queryId}/TweetDetail`) {
      const variables = JSON.parse(url.searchParams.get('variables') || '{}');
      // X answers a request without the page's session with an error.
      if (route.request().headers()['x-csrf-token'] !== CHAIN.session) return route.fulfill({ status: 403, headers: fromPage, body: '{}' });
      if (variables.cursor !== 'CHAIN-SHOW-MORE' || variables.focalTweetId !== CHAIN.id) return route.fulfill({ status: 400, headers: fromPage, body: '{}' });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: fromPage, body: JSON.stringify(chainContinuation) });
    }
    if (url.origin === 'https://api.x.com' && url.pathname.endsWith('/HomeLatestTimelineQuery')) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': 'https://x.com' }, body: JSON.stringify(homeFeed()) });
    }
    if (url.origin === 'https://cdn.syndication.twimg.com') {
      const headers = { 'access-control-allow-origin': 'https://platform.twitter.com' };
      const id = url.searchParams.get('id');
      // The service gives an age-restricted post as a tombstone (19.11.2026).
      if (id === VIDEO.id) return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ __typename: 'TweetTombstone' }) });
      if (id === REPOST.id) {
        return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ __typename: 'Tweet', id_str: id,
          text: REPOST.syndicated, user: { screen_name: 'lennyjpg', name: 'Leander Herzog' }, mediaDetails: [] }) });
      }
      return route.fulfill({ status: 404, headers, body: '' });
    }
    if (url.hostname === 'pbs.twimg.com') return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG });
    if (url.hostname === 'video.twimg.com') return route.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'access-control-allow-origin': '*' }, body: MP4 });
    if (url.hostname === 'abs.twimg.com') return route.fulfill({ status: 404, body: '' });
    if (url.protocol === 'chrome-extension:') return route.continue();
    return route.fulfill({ status: 404, body: '' });
  });
}

// ── The clipper as a person uses it ───────────────────────────────────────

const COLLECTION = 'X web';
const UNREAD = "Mine couldn't read this post. Save it as Screenshot or Link.";

/** Open the clipper on `page` the way the icon of the extension does. */
async function openClipper(worker, page) {
  await worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
    if (!tab) throw new Error(`No tab shows ${url}`);
    await chrome.tabs.update(tab.id, { active: true });
    await openClipperUi(tab);
  }, page.url());
  const panel = page.locator('[data-mine-clipper-panel]');
  await panel.waitFor({ state: 'visible', timeout: 15_000 });
  return panel;
}

/** What the panel shows once its preview settles: the text it shows, or why it shows none. */
async function settledText(panel, expected) {
  const deadline = Date.now() + 20_000;
  let shown = '';
  while (Date.now() < deadline) {
    shown = await panel.innerText();
    if (expected.every((text) => shown.includes(text)) || shown.includes(UNREAD) || shown.includes('No article text was extracted')) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return shown;
}

/** Save into the collection with the panel's own buttons; the element the space got. */
async function saveElement(worker, page, panel) {
  const before = await elementNames(worker);
  await page.getByRole('button', { name: `Connect ${COLLECTION}`, exact: true }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Save to 1 collection', exact: true }).click({ timeout: 15_000 });
  await panel.locator('[data-clipper-saved]').waitFor({ state: 'visible', timeout: 20_000 });
  const added = (await elementNames(worker)).filter((name) => !before.includes(name));
  assert.equal(added.length, 1, `one element was to be saved: ${JSON.stringify(added)}`);
  return worker.evaluate(async (name) => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const markdown = await (await (await (await folder.getDirectoryHandle('Elements')).getFileHandle(name)).getFile()).text();
    /** @type {Record<string, number[]>} */
    const media = {};
    try {
      const directory = await folder.getDirectoryHandle('Media');
      for await (const [file, handle] of directory.entries()) {
        const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
        media[file] = [...bytes.slice(0, 12)];
      }
    } catch { /* No media folder: no file was kept. */ }
    return { markdown, media };
  }, added[0]);
}

function elementNames(worker) {
  return worker.evaluate(async () => {
    const folder = await globalThis.MineStandaloneVault.loadDirectoryHandle();
    const names = [];
    try { for await (const name of (await folder.getDirectoryHandle('Elements')).keys()) names.push(name); } catch { /* No elements yet. */ }
    return names;
  });
}

async function closeClipper(page, panel) {
  if (!(await panel.isVisible())) return;
  await panel.getByRole('button', { name: 'Close', exact: true }).first().click({ timeout: 5_000 });
  await panel.waitFor({ state: 'detached', timeout: 5_000 });
}

/** A local file of the element's body, its first bytes. */
function localFile(saved, extension, label) {
  const name = Object.keys(saved.media).find((file) => file.endsWith(extension) && saved.markdown.includes(file));
  assert.ok(name, `${label}: no local ${extension} file in the element: ${saved.markdown}\nMedia: ${Object.keys(saved.media).join(', ')}`);
  return saved.media[name];
}

const profile = mkdtempSync(join(tmpdir(), 'mine-x-web-'));
let context;
const passed = [];
const failed = [];
/// One scenario on a page of its own; a failure is kept and the next one runs.
async function scenario(name, run) {
  const page = await context.newPage();
  try {
    await run(page);
    passed.push(name);
  } catch (error) {
    failed.push(`${name}: ${error.message}`);
  } finally {
    await page.close();
  }
}
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.MINE_TEST_CHROMIUM ? { executablePath: process.env.MINE_TEST_CHROMIUM } : { channel: 'chromium' }),
    headless: true, viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await serve(context);
  // A space of the browser (OPFS of this disposable profile) with one collection.
  await worker.evaluate(async (collection) => {
    const adapter = globalThis.MineStandaloneVault;
    await adapter.storeDirectoryHandle(await navigator.storage.getDirectory());
    const created = await adapter.createStandaloneChannel(collection);
    if (!created.ok) throw new Error(JSON.stringify(created));
    const status = await adapter.getStandaloneStatus();
    await chrome.storage.local.set({ mineSaveDestination: { executor: 'browser', bindingId: status.bindingId } });
  }, COLLECTION);

  // (а) A post page opened directly: the post comes from the stream of its
  // document, whose scripts removed themselves; the preview shows its
  // picture and the element keeps it as a file.
  await scenario('(а) post page of the web app: picture from the stream shown and saved as a file', async (page) => {
    await page.goto(`https://x.com${PHOTO.path}`);
    assert.equal(await page.evaluate(() => [globalThis.__streamParts, document.querySelectorAll('script[data-tsr-stream-part]').length]).then(JSON.stringify),
      JSON.stringify([2, 0]), 'the stream scripts did not run and remove themselves as on X');
    const panel = await openClipper(worker, page);
    const picture = panel.locator(`img[src*="${PHOTO.picture}"]`);
    try {
      await picture.first().waitFor({ state: 'visible', timeout: 20_000 });
    } catch (error) {
      throw new Error(`(а) the preview of the photo post shows no picture: ${await panel.innerText()}`, { cause: error });
    }
    const saved = await saveElement(worker, page, panel);
    assert.ok(saved.markdown.includes(`https://x.com${PHOTO.path}`), saved.markdown);
    // The observer from document_start read the stream: the document was not asked for again.
    assert.equal(documentRequests(PHOTO.path), 1, '(а) the document was asked for again: the stream observer read nothing');
    assert.deepEqual(localFile(saved, '.png', '(а)').slice(0, 4), [...PNG.subarray(0, 4)]);
  });

  // (б) The age-restricted post: syndication gives a tombstone, the stream
  // its MP4. The preview shows its text and the element keeps the MP4.
  await scenario('(б) age-restricted post: text shown, MP4 from the stream saved as a file over a syndication tombstone', async (page) => {
    await page.goto(`https://x.com${VIDEO.path}`);
    const panel = await openClipper(worker, page);
    const shown = await settledText(panel, [VIDEO.text]);
    assert.ok(shown.includes(VIDEO.text), `(б) the preview lacks the post's text: ${shown}`);
    const saved = await saveElement(worker, page, panel);
    assert.ok(saved.markdown.includes(VIDEO.text), saved.markdown);
    assert.deepEqual(localFile(saved, '.mp4', '(б)').slice(4, 8), [...Buffer.from('ftyp', 'latin1')]);
    assert.ok(requests.some((request) => request.includes(VIDEO.mp4.split('?')[0])), '(б) the MP4 of the stream was not fetched');
  });

  // (в) The author's chain on the page of its last part: the four parts, no reply.
  await scenario('(в) author chain of the web app: four parts from the stream, replies left out', async (page) => {
    await page.goto(`https://x.com${THREAD.path}`);
    const panel = await openClipper(worker, page);
    const shown = await settledText(panel, THREAD.parts);
    for (const part of THREAD.parts) assert.ok(shown.includes(part), `(в) the preview lacks the part «${part}»: ${shown}`);
    assert.ok(!shown.includes(THREAD.reply), `(в) the preview holds a reply of someone else: ${shown}`);
    assert.equal(documentRequests(THREAD.path), 1, '(в) the document was asked for again: the stream observer read nothing');
    await closeClipper(page, panel);
  });

  // (з) The stream ran out of the observer's sight: the page's document asked
  // once more gives the chain.
  await scenario('(з) stream the observer could not keep: the document asked once more, the chain shown', async (page) => {
    await page.goto(`https://x.com${THREAD.path}?late`);
    const panel = await openClipper(worker, page);
    const shown = await settledText(panel, THREAD.parts);
    for (const part of THREAD.parts) assert.ok(shown.includes(part), `(з) the preview lacks the part «${part}»: ${shown}`);
    assert.equal(documentRequests(`${THREAD.path}?late`), 2, '(з) the document was not asked for once more');
    await closeClipper(page, panel);
  });

  // (и) The sample of a real article: the preview shows X's marks as marks,
  // its headings, quote and list; the element keeps one mark of each kind.
  await scenario('(и) article of the web app from the sample of a real one: marks, headings, quote and list in the preview and the element', async (page) => {
    await page.goto(`https://x.com${ARTICLE.path}`);
    const panel = await openClipper(worker, page);
    const shown = await settledText(panel, [ARTICLE.phrase, ARTICLE.heading]);
    assert.ok(shown.includes(ARTICLE.phrase) && !/\*/.test(shown), `(и) the preview shows marks as asterisks: ${shown}`);
    assert.equal(await panel.locator('h3').count(), 6, '(и) the preview lacks headings of the article');
    assert.equal(await panel.locator('h3 strong').count(), 0, '(и) a heading of the preview is set in bold twice');
    assert.equal(await panel.locator('blockquote strong em, blockquote em strong').count(), 1, '(и) the quote of the preview lost its bold italics');
    assert.equal(await panel.locator('li').count(), 4, '(и) the list of the preview lacks items');
    assert.equal(await panel.locator('li strong').count(), 4, '(и) the labels of the list lost their bold');
    const saved = await saveElement(worker, page, panel);
    for (const piece of ARTICLE.element) assert.ok(saved.markdown.includes(piece), `(и) the element lacks «${piece}»: ${saved.markdown}`);
    assert.ok(!saved.markdown.includes('****'), `(и) the element holds doubled marks: ${saved.markdown}`);
  });

  // (к) A long chain opened at its first part, the clipper opened before the
  // page's first request to X's API: the page made no TweetDetail of its own;
  // the collection waits for that request, then the rest of the author's
  // module comes by the stream's query with the page's session, every part
  // in the preview and the element, in order. The session goes to api.x.com
  // alone, without the headers of the request it came with.
  await scenario('(к) long chain opened directly, clipper before the page asked X: the ShowMore continuation loaded, every part shown and saved in order', async (page) => {
    await page.goto(`https://x.com/${CHAIN.handle}/status/${CHAIN.id}`);
    assert.equal(await page.evaluate(() => globalThis.__polled ?? false), false, '(к) the page asked X before the clipper opened');
    const panel = await openClipper(worker, page);
    // The page asks X later than the clipper's first wait for the page's answers.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await page.evaluate(() => globalThis.__poll());
    const shown = await settledText(panel, CHAIN.parts);
    for (const part of CHAIN.parts) assert.ok(shown.includes(part), `(к) the preview lacks «${part}»: ${shown}`);
    const order = CHAIN.parts.map((part) => shown.indexOf(part));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), '(к) the preview shows the parts out of order');
    const saved = await saveElement(worker, page, panel);
    for (const part of CHAIN.parts) assert.ok(saved.markdown.includes(part), `(к) the element lacks «${part}»: ${saved.markdown}`);
    const saving = CHAIN.parts.map((part) => saved.markdown.indexOf(part));
    assert.deepEqual(saving, [...saving].sort((a, b) => a - b), '(к) the element holds the parts out of order');
    const continuations = apiHeaders.filter((request) => request.path === `/graphql/${CHAIN.queryId}/TweetDetail` && request.method === 'GET');
    assert.equal(continuations.length, 1, '(к) the continuation was not asked for once');
    const names = continuations[0].names;
    assert.ok(names.includes('x-csrf-token'), `(к) the continuation went without the session: ${names.join(', ')}`);
    assert.ok(!names.includes('x-client-transaction-id') && !names.includes('content-type'),
      `(к) the continuation carried the headers of the page's own request: ${names.join(', ')}`);
    assert.deepEqual([...sessionHosts], ['api.x.com'], `(к) the session went to hosts other than api.x.com: ${[...sessionHosts].join(', ')}`);
  });

  // (г) The Mine button in a post of the feed: in the header beside "…", a
  // press opens the clipper with that post and does not open it on X.
  await scenario('(г) Mine button in posts of the web app: beside "…", opens the clipper with the post, X does not navigate', async (page) => {
    await page.goto('https://x.com/home');
    await page.waitForFunction(() => globalThis.__feedRead === true);
    const buttons = page.locator('[data-mine-x-post]');
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && await buttons.count() < 2) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await buttons.count(), 2, '(г) the posts of the web app got no Mine buttons');
    const press = async (id) => {
      const button = page.locator(`[role="link"][data-href$="/status/${id}"]:not([data-slot]) [data-mine-x-post]`);
      assert.equal(await button.evaluate((element) => element.nextElementSibling?.nextElementSibling?.querySelector('use')?.getAttribute('href')),
        '#icon-more-dots-hor', `(г) the button of ${id} is not beside "…"`);
      // The person scrolls the feed to the post first.
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, `(г) the button of ${id} is not shown`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
      await page.mouse.down();
      await page.mouse.up();
      return page.locator('[data-mine-clipper-panel]');
    };
    // The long post from the feed the page read: its whole text, past the feed's cut.
    let panel = await press(LONG.id);
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    let shown = await settledText(panel, [LONG.end]);
    assert.ok(shown.includes(LONG.end), `(г) the clipper did not open with the long post's whole text: ${shown}`);
    assert.equal(await page.evaluate(() => globalThis.__navigatedTo ?? null), null, '(г) the press opened the post on X');
    await closeClipper(page, panel);
    // The reposted post no feed of the page delivered: syndication by its ID.
    panel = await press(REPOST.id);
    await panel.waitFor({ state: 'visible', timeout: 15_000 });
    shown = await settledText(panel, [REPOST.syndicated]);
    assert.ok(shown.includes(REPOST.syndicated), `(г) the clipper did not open with the reposted post: ${shown}`);
    assert.equal(await page.evaluate(() => globalThis.__navigatedTo ?? null), null, '(г) the press opened the post on X');
    await closeClipper(page, panel);
  });
  // (е) The data of X gives nothing for the post: the markup of the post on the
  // page gives its picture, at the large size of a post picture.
  await scenario('(е) post page without data: the picture from the markup of the post', async (page) => {
    await page.goto(`https://x.com${PHOTO.path}?markup`);
    const panel = await openClipper(worker, page);
    const picture = panel.locator(`img[src*="${PHOTO.picture}?format=jpg&name=large"]`);
    try {
      await picture.first().waitFor({ state: 'visible', timeout: 20_000 });
    } catch (error) {
      throw new Error(`(е) the preview shows no picture of the post's markup: ${await panel.innerText()}`, { cause: error });
    }
    await closeClipper(page, panel);
  });

  // (ж) A post page of X no path read: Content says so and offers Screenshot and Link.
  await scenario('(ж) post page read by no path: Content names the refusal', async (page) => {
    await page.goto('https://x.com/nobody/status/1999999999999999999');
    const panel = await openClipper(worker, page);
    const shown = await settledText(panel, [UNREAD]);
    assert.ok(shown.includes(UNREAD), `(ж) Content does not name the refusal: ${shown}`);
    await closeClipper(page, panel);
  });
  for (const name of passed) console.log(`PASS ${name}`);
  for (const failure of failed) console.error(`FAIL ${failure}`);
  assert.equal(failed.length, 0, `${failed.length} of the web app's scenarios failed`);
} finally {
  await context?.close();
  // Allocated above for this run only, never a user profile.
  rmSync(profile, { recursive: true, force: true });
}
