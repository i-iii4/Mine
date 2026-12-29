// `mine clip` from end to end (SPEC_AGENT_CLIP.md, «Проверки»): the built
// extension in a disposable headless Chromium, the real helper, the real
// command. The pages are served here; the helper has no network at all. The
// helper and the command live in a home of their own, and the `open` that
// would bring the browser forward is a stand-in that only writes down what it
// was asked. `bun run test:agent-clip` builds the parts first.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { disposableAppHome } from './disposable-app-home.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const extension = join(root, 'build/clipper-extension');
const builtHelper = join(root, 'target/debug/native-host');
const mine = join(root, 'target/debug/mine-cli');
for (const part of [join(extension, 'manifest.json'), builtHelper, mine]) assert.ok(existsSync(part), `Not built: ${part}`);
const EXTENSION_ID = 'eioalidaccoahofcggkbinalibpajokh';
const HOST_NAME = 'com.mine.clipper.v1';
const TIMEOUT = 20_000;

// ── The disposable Mine ───────────────────────────────────────────────────

const run = mkdtempSync(join(tmpdir(), 'mine-agent-clip-'));
const helperHome = disposableAppHome(run);
const helper = join(run, 'native-host');
const pidFile = join(run, 'helper.pids');
const openLog = join(run, 'open.log');
const spaces = { hand: join(run, 'by-hand/Space'), agent: join(run, 'by-agent/Space') };
const COLLECTION = 'Kept by agents';
copyFileSync(builtHelper, helper);
mkdirSync(helperHome.appState, { recursive: true });
for (const space of Object.values(spaces)) {
  mkdirSync(join(space, '.mine'), { recursive: true });
  writeFileSync(join(space, '.mine/vault-id'), `agent-clip-${randomUUID()}\n`);
}
writeFileSync(join(helperHome.appState, 'config.json'),
  JSON.stringify({ vault_path: spaces.agent, known_vaults: [spaces.agent, spaces.hand] }));
mkdirSync(join(run, 'bin'));
writeFileSync(join(run, 'bin/open'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${openLog}'\n`);
chmodSync(join(run, 'bin/open'), 0o700);

/** The answer of `mine …`: its code, its output, and how long it took. */
function mineRun(...args) {
  const began = Date.now();
  return new Promise((resolve) => execFile(mine, args, {
    env: { HOME: helperHome.home, TMPDIR: run, PATH: `${join(run, 'bin')}:/usr/bin:/bin` }, timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
  }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr, ms: Date.now() - began })));
}
async function clip(...args) {
  const result = await mineRun('clip', ...args, '--json');
  assert.equal(result.code, 0, `mine clip ${args.join(' ')}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}
/** The command refuses with `code` and a reason, and writes nothing. */
async function refuses(code, reason, ...args) {
  const before = written();
  const result = await mineRun('clip', ...args);
  assert.equal(result.code, code, `mine clip ${args.join(' ')}: ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, reason);
  assert.deepEqual(written(), before, `mine clip ${args.join(' ')} wrote files`);
  return result;
}

/** Every file under `folder` with its bytes, the time of the save blanked. */
function files(folder) {
  const found = {};
  if (!existsSync(folder)) return found;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'vault-id') continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = readFileSync(path);
    found[relative(folder, path)] = path.endsWith('.md')
      ? bytes.toString().replace(/^saved_at: .*$/m, 'saved_at: *') : bytes.toString('base64');
  }
  return found;
}
/** What a save leaves: the files of both spaces and the save journals. */
function written() {
  return { hand: files(spaces.hand), agent: files(spaces.agent), journal: Object.keys(files(join(helperHome.appState, 'vaults/operations'))) };
}
function added(before, after) {
  return Object.fromEntries(Object.entries(after).filter(([path]) => before[path] === undefined));
}
const opened = () => (existsSync(openLog) ? readFileSync(openLog, 'utf8').trim().split('\n').filter(Boolean) : []);
const sockets = () => {
  const folder = join(helperHome.appState, 'agent');
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.sock')) : [];
};
const helpers = () => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8').trim().split('\n').map(Number) : []);
async function until(check, label, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// ── The pages ─────────────────────────────────────────────────────────────

const picture = (width, height, colour) => {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) png.data.set([...colour, 255], index);
  return PNG.sync.write(png);
};
const PICTURE = picture(640, 400, [30, 120, 200]);
const SENTENCES = Array.from({ length: 12 }, (_, index) => `Sentence ${index + 1} of the article says something of its own about boats.`);
const document = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
const article = (title, more = '') => document(title,
  `<article><h1>${title}</h1><p>${SENTENCES.slice(0, 6).join(' ')}</p><img src="https://site.test/boat.png" width="640" height="400"><p>${SENTENCES.slice(6).join(' ')}</p></article>${more}`,
  '<meta property="og:type" content="article"><meta name="author" content="Ann Boater">');
const POST = 'https://x.com/author/status/10';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const pages = {
  'https://site.test/article': article('A page about boats'),
  'https://site.test/other': article('Another page'),
  'https://site.test/twice': document('Twice', '<p>The same words.</p><p>The same words.</p>'),
  'https://site.test/bare': document('Bare', ''),
  'https://site.test/colours': document('Colours', '<div style="position:fixed;left:100px;top:50px;width:200px;height:100px;background:rgb(255,0,0)"></div>', '<style>body{margin:0;background:rgb(0,0,255)}</style>'),
  // X shows its posts after the page has loaded.
  [POST]: document('Author on X', `<div id="feed"><div role="progressbar" style="width:20px;height:20px"></div></div><script>setTimeout(() => {
    document.getElementById('feed').innerHTML = '<article data-testid="tweet"><div data-testid="User-Name"><a href="/author/status/10"><time>now</time></a></div><div data-testid="tweetText">The whole post about boats</div></article>';
  }, 3000)</script>`),
  [VIDEO]: document('Boats at sea - YouTube', '<div id="movie_player"><video></video></div>',
    '<meta property="og:title" content="Boats at sea"><meta property="og:site_name" content="YouTube"><meta property="og:image" content="https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg">'),
};
const LOGIN = document('Log in', '<form><input name="username"><input type="password" name="password"><button>Log in</button></form>');

/** Every address of the web, answered here: the browser maps all hosts to
 *  this server, the tabs the extension opens and its worker included, which a
 *  route of the page's context does not reach. */
function answer(request, response) {
  const url = new URL(request.url, `https://${request.headers.host}`);
  const send = (type, body, headers = {}) => response.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', ...headers }).end(body);
  const html = (body) => send('text/html; charset=utf-8', body);
  if (url.href === 'https://site.test/members') {
    if (request.headers.cookie?.includes('session=1')) return html(article('For members'));
    return response.writeHead(302, { location: 'https://site.test/login?next=/members' }).end();
  }
  if (url.pathname === '/login') return html(LOGIN);
  if (pages[url.href]) return html(pages[url.href]);
  if (/\.(png|jpg)$/.test(url.pathname)) return send('image/png', PICTURE);
  if (url.pathname === '/youtubei/v1/player') {
    return send('application/json', JSON.stringify({ captions: { playerCaptionsTracklistRenderer: {
      captionTracks: [{ languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ' }] } } }));
  }
  if (url.pathname === '/api/timedtext') {
    const lines = SENTENCES.map((sentence, index) => `<p t="${index * 4_000}" d="4000">${sentence}</p>`).join('');
    return send('text/xml', `<timedtext format="3"><body>${lines}</body></timedtext>`);
  }
  if (url.pathname === '/oembed') return send('application/json', JSON.stringify({ author_name: 'Boat Channel', author_url: 'https://www.youtube.com/@boats' }));
  return response.writeHead(404).end();
}
const [key, certificate] = [join(run, 'key.pem'), join(run, 'certificate.pem')];
execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', certificate, '-days', '2', '-subj', '/CN=site.test'], { stdio: 'ignore' });
const web = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, answer);
await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));

// ── The browser ───────────────────────────────────────────────────────────

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const OFFLINE = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))';
async function launch(profile) {
  mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
  const launcher = join(profile, 'native-launcher');
  writeFileSync(launcher, `#!/bin/sh\necho $$ >> ${quote(pidFile)}\nexport HOME=${quote(helperHome.home)}\nexec sandbox-exec -p ${quote(OFFLINE)} ${quote(helper)} "$@"\n`);
  chmodSync(launcher, 0o700);
  writeFileSync(join(profile, `NativeMessagingHosts/${HOST_NAME}.json`), JSON.stringify({
    name: HOST_NAME, description: 'Disposable Mine', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  }));
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--ignore-certificate-errors',
      // Nothing leaves this Mac: every host is the server above, so the
      // system's proxy has no part in it.
      '--no-proxy-server',
      `--host-resolver-rules=MAP gone.test ~NOTFOUND, MAP * 127.0.0.1:${web.address().port}, EXCLUDE 127.0.0.1`],
  });
}
const workerOf = async (context) => context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker', { timeout: TIMEOUT });
const tabs = async (worker) => (await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.url))).sort();
const remembered = (worker) => worker.evaluate(async () => (await chrome.storage.local.get('mineSaveDestination')).mineSaveDestination);

/** Save `page` with the button, the way a person does. */
async function saveByHand(worker, page, { before, contextMenu } = {}) {
  await before?.();
  await worker.evaluate(async ({ url, menu }) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
    await chrome.tabs.update(tab.id, { active: true });
    await openClipperUi(tab, menu ? { contextMenu: menu } : {});
  }, { url: page.url(), menu: contextMenu });
  const panel = page.locator('[data-mine-clipper-panel]');
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await save.waitFor({ timeout: TIMEOUT });
  return { panel, save };
}

const passed = [];
const step = async (name, work) => {
  const began = Date.now();
  await work();
  passed.push(name);
  console.log(`  ${name} (${Date.now() - began} ms)`);
};

const profiles = [mkdtempSync(join(run, 'profile-a-')), mkdtempSync(join(run, 'profile-b-'))];
const contexts = [];
try {
  let context = await launch(profiles[0]);
  contexts.push(context);
  let worker = await workerOf(context);
  const page = await context.newPage();
  await page.goto('https://site.test/article');

  await step('after the install the link opens by itself, and a command works with no act of the person', async () => {
    await until(() => sockets().length === 1, 'the socket of the profile');
    assert.equal((await clip('--dry-run')).title, 'A page about boats');
  });

  await step('the command saves what the button saves, byte for byte', async () => {
    assert.equal((await mineRun('collection', 'create', COLLECTION)).code, 0);
    // The person's own destination, chosen once in the clipper.
    await worker.evaluate((space) => chrome.storage.local.set({ mineSaveDestination: { executor: 'native', vaultPath: space, bindingId: null } }), spaces.hand);
    const select = (target) => () => target.locator('p').first().evaluate((node) => getSelection().selectAllChildren(node));
    const cases = [
      { url: 'https://site.test/article', open: true, args: [] },
      { url: VIDEO, args: [VIDEO] },
      { url: POST, args: [POST], ready: (target) => target.getByText('The whole post about boats').waitFor() },
      { url: 'https://site.test/article', args: ['--image', 'https://site.test/boat.png'], menu: { menuItemId: 'save-image', srcUrl: 'https://site.test/boat.png', pageUrl: 'https://site.test/article' } },
      { url: 'https://site.test/article', args: ['--select', SENTENCES.slice(0, 6).join('\n')], select: true },
      { url: 'https://site.test/article', args: ['https://site.test/article', '--type', 'link'], type: 'Link' },
    ];
    let expectedDestination;
    for (const { url, args, ready, menu, select: selects, type } of cases) {
      const label = `${url} ${args.join(' ').slice(0, 60)}`;
      const own = url === page.url() ? page : await context.newPage();
      if (own !== page) await own.goto(url);
      else await own.evaluate(() => getSelection().removeAllRanges());
      await ready?.(own);
      const byHand = files(spaces.hand);
      const { panel, save } = await saveByHand(worker, own, { before: selects ? select(own) : undefined, contextMenu: menu });
      if (type) await panel.getByRole('tab', { name: type, exact: true }).click();
      await save.click();
      await panel.locator('[data-clipper-saved]').waitFor({ timeout: TIMEOUT })
        .catch(async () => assert.fail(`${label}: the button did not save: ${await panel.innerText()}`));
      await panel.waitFor({ state: 'detached', timeout: TIMEOUT });
      if (own !== page) await own.close();
      else await own.evaluate(() => getSelection().removeAllRanges());
      expectedDestination = await remembered(worker);
      const hand = added(byHand, files(spaces.hand));
      assert.ok(Object.keys(hand).length > 0, `${label}: the button saved nothing`);

      await page.bringToFront();
      const open = await tabs(worker);
      const byAgent = files(spaces.agent);
      const shown = await clip(...args, '--dry-run');
      assert.deepEqual(added(byAgent, files(spaces.agent)), {}, `${label}: a preview wrote files`);
      const answer = await clip(...args);
      const agent = added(byAgent, files(spaces.agent));
      assert.deepEqual(agent, hand, label);
      assert.ok(agent[`${answer.slug}.md`], `${label}: ${answer.slug} is not the element`);
      assert.deepEqual([answer.type, answer.title, answer.space], [shown.type, shown.title, spaces.agent]);
      assert.ok(answer.type !== 'content' || shown.text.length > 0, `${label}: the preview has no text`);
      assert.deepEqual(await tabs(worker), open, `${label}: the person's tabs changed`);
      assert.deepEqual(await remembered(worker), expectedDestination, `${label}: the person's space changed`);
    }
  });

  await step('a preview shows the text, the author and the pictures the next save keeps', async () => {
    const journal = written();
    const shown = await clip('https://site.test/other', '--dry-run');
    assert.deepEqual(written(), journal);
    assert.deepEqual([shown.dry_run, shown.author, shown.pictures], [true, 'Ann Boater', ['https://site.test/boat.png']]);
    const saved = await clip('https://site.test/other', '--collection', COLLECTION);
    const element = files(spaces.agent)[`${saved.slug}.md`];
    for (const sentence of SENTENCES) assert.ok(shown.text.includes(sentence) && element.includes(sentence), sentence);
    assert.ok(element.includes(`[[${COLLECTION}]]`), element);
    assert.deepEqual(saved.collections, [COLLECTION]);
  });

  await step('the area is the part of the visible page it names, and MCP gives it as an image', async () => {
    const shown = await clip('https://site.test/colours', '--area', '100,50,200,100', '--dry-run');
    const seen = await page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      canvas.drawImage(bitmap, 0, 0);
      const corner = (x, y) => [...canvas.getImageData(x, y, 1, 1).data.subarray(0, 3)];
      return { shape: bitmap.width / bitmap.height,
        // JPEG mixes the colours along an edge.
        corners: [corner(10, 10), corner(bitmap.width - 11, bitmap.height - 11)] };
    }, `data:image/jpeg;base64,${readFileSync(shown.screenshot, 'base64')}`);
    assert.equal(seen.shape, 2);
    for (const [red, green, blue] of seen.corners) assert.ok(red > 200 && green < 60 && blue < 60, JSON.stringify(seen));
    await refuses(2, /does not fit the visible part/, 'https://site.test/colours', '--area', '1200,700,200,200');
    const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'clip', arguments: { url: 'https://site.test/colours', type: 'screenshot', area: '100,50,200,100', dry_run: true } } });
    const answer = await new Promise((resolve, reject) => {
      const server = execFile(mine, ['mcp'], { env: { HOME: helperHome.home, TMPDIR: run, PATH: `${join(run, 'bin')}:/usr/bin:/bin` }, maxBuffer: 64 * 1024 * 1024 },
        (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))));
      server.stdin.end(`${call}\n`);
    });
    const image = answer.result.content.find((part) => part.type === 'image');
    assert.equal(image.mimeType, 'image/jpeg');
    assert.ok(Buffer.from(image.data, 'base64').equals(readFileSync(shown.screenshot)));
  });

  await step('a page that is not on screen comes forward, a page that is does not', async () => {
    await page.bringToFront();
    writeFileSync(openLog, '');
    await clip('--dry-run');
    assert.deepEqual(opened(), [], 'the browser came forward for a page on screen');
    await worker.evaluate(async () => {
      const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      await chrome.windows.update(window.id, { state: 'minimized' });
    });
    await clip('--dry-run');
    assert.equal(opened().length, 1);
    assert.match(opened()[0], /^-a \/.*\.app$/);
    assert.notEqual(await worker.evaluate(async () => (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).state), 'minimized');
    await clip('https://site.test/article', '--dry-run');
    assert.equal(opened().length, 2, 'a page given by its address comes forward');
  });

  await step('a login in place of the page is refused and left open; with the login the page is saved', async () => {
    await refuses(5, /site asks to log in/, 'https://site.test/members');
    const login = 'https://site.test/login?next=/members';
    assert.ok((await tabs(worker)).includes(login));
    await context.pages().find((candidate) => candidate.url() === login).close();
    await context.addCookies([{ name: 'session', value: '1', url: 'https://site.test' }]);
    const saved = await clip('https://site.test/members');
    assert.ok(files(spaces.agent)[`${saved.slug}.md`].includes(SENTENCES[0]));
  });

  await step('each refusal has its code and reason and writes nothing', async () => {
    await page.bringToFront();
    await refuses(2, /--type is/, '--type', 'video');
    await refuses(3, /not a known space/, '--space', '/nowhere');
    await refuses(4, /Absent/, '--collection', 'Absent');
    await refuses(4, /not on the page/, '--select', 'Words the page does not have');
    await refuses(4, /several times/, 'https://site.test/twice', '--select', 'The same words.');
    await refuses(5, /did not open/, 'https://gone.test/');
    await refuses(5, /./, 'https://site.test/bare', '--type', 'content');
    const closed = await context.newPage();
    await closed.goto('chrome://version');
    await closed.bringToFront();
    await refuses(5, /does not let extensions read/);
    await closed.close();
    await page.bringToFront();
    const key = 'minePendingSaveOperation:unconfirmed';
    await worker.evaluate(({ name, space, url }) => chrome.storage.local.set({ [name]: {
      schemaVersion: 1, id: 'unconfirmed', executor: 'native', bindingId: 'x', vaultPath: space, sourceUrl: url, payload: null, attempted: true } }),
    { name: key, space: spaces.agent, url: page.url() });
    await refuses(5, /unresolved save/);
    await worker.evaluate((name) => chrome.storage.local.remove(name), key);
  });

  await step('the next command passes after the helper stopped, was replaced, and the extension was reloaded', async () => {
    const works = async () => (await mineRun('clip', '--dry-run')).code === 0;
    process.kill(helpers().at(-1));
    await until(works, 'a command after the helper stopped');
    const before = helpers().length;
    // The installer puts a new file in the place of the old one (К4). The
    // command meets the old helper and goes on with the new one itself.
    copyFileSync(builtHelper, `${helper}.new`);
    renameSync(`${helper}.new`, helper);
    assert.ok(await works(), 'the command that met the replaced helper');
    assert.equal(helpers().length, before + 1);
    // The browser turns an unpacked extension on again after its reload only
    // in developer mode.
    const settings = await context.newPage();
    await settings.goto('chrome://extensions');
    await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await settings.close();
    const reloaded = context.waitForEvent('serviceworker', { timeout: TIMEOUT });
    await worker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 50); });
    worker = await reloaded;
    await until(works, 'a command after the extension was reloaded');
  });

  await step('at rest the helper takes no processor time', async () => {
    const time = () => execFileSync('ps', ['-o', 'cputime=', '-p', String(helpers().at(-1))]).toString().trim();
    await page.waitForTimeout(1_000);
    const before = time();
    await page.waitForTimeout(5_000);
    assert.equal(time(), before);
  });

  await step('a closed browser is refused at once and not started; started again, it takes commands by itself', async () => {
    await context.close();
    writeFileSync(openLog, '');
    const refused = await refuses(5, /no open browser/);
    assert.ok(refused.ms < 2_000, `the refusal took ${refused.ms} ms`);
    assert.deepEqual(opened(), []);
    context = await launch(profiles[0]);
    contexts[0] = context;
    await until(() => sockets().length === 1, 'the socket after the browser started');
    await until(async () => (await mineRun('clip', 'https://site.test/article', '--dry-run')).code === 0, 'a command after the browser started');
    worker = await workerOf(context);
  });

  await step('of two profiles the command names both and takes the one named', async () => {
    const second = await launch(profiles[1]);
    contexts.push(second);
    const other = await workerOf(second);
    await until(() => sockets().length === 2, 'the socket of the second profile');
    const number = await other.evaluate(async () => MineAgentAccess.profile(chrome.storage.local));
    const own = await second.newPage();
    await own.goto('https://site.test/other');
    const refused = await refuses(5, /several browsers/);
    assert.ok(refused.stderr.includes(number));
    assert.equal(refused.stderr.trim().split('\n').length, 3, refused.stderr);
    assert.equal((await clip('--browser', number, '--dry-run')).title, 'Another page');
  });

  console.log(`PASS: mine clip, ${passed.length} steps`);
} finally {
  for (const context of contexts) await context.close().catch(() => undefined);
  web.close();
  if (process.env.MINE_AGENT_CLIP_KEEP) console.log(`Kept: ${run}`);
  else rmSync(run, { recursive: true, force: true });
}
