// One name for the entity (SPEC_ELEMENT_NAMING.md, ЭН9): the old names of an
// element, `card` and `block` in the code and «карточка» in the documents,
// do not come back. The check reads every path and every text file of the
// repository, tracked or new, and counts the old words file by file.
//
// A word is allowed when it is a word of another product or format
// (`fixtures/element-naming/foreign.json`, ЭН3), when it stands in one of the
// files that must name the old words (OWN_FILES, ЭН6.1 and ЭН9.3), or when an
// entry of `fixtures/element-naming/exceptions.json` names its place (ЭН9.4).
// The parts of the work kept a baseline of the counts while they went on;
// since part Ч7 there is none, and any old word fails the check (ЭН9.5).
//
// The same module holds the check of the DOM sense of `element` in
// TypeScript (ЭН9.6) and the search for gender agreement errors in the
// documents (ЭН11.3), whose read places are in
// `fixtures/element-naming/agreement.json`.
//
// `node scripts/element-naming.mjs` prints every old word, every DOM sense
// and every unread agreement finding, and fails on any.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = fileURLToPath(new URL('.', import.meta.url));
export const repositoryRoot = join(here, '..');
const FIXTURES = join(here, 'fixtures', 'element-naming');
export const foreignPath = join(FIXTURES, 'foreign.json');
export const exceptionsPath = join(FIXTURES, 'exceptions.json');
export const agreementPath = join(FIXTURES, 'agreement.json');

/** The old English names, as parts of an identifier or words of a text. */
const OLD_PARTS = new Set(['card', 'cards', 'block', 'blocks']);

/** Files that name the old words by their purpose: the specification of the
 *  renaming, this check with its data, and the modules of the old names with
 *  their tests (ЭН6.1). Nothing else is exempt as a whole. */
export const OWN_FILES = new Set([
  'SPEC_ELEMENT_NAMING.md',
  'scripts/element-naming.mjs',
  'scripts/element-naming.test.mjs',
  'scripts/fixtures/element-naming/foreign.json',
  'scripts/fixtures/element-naming/exceptions.json',
  'scripts/fixtures/element-naming/agreement.json',
  'mine-core/src/legacy_names.rs',
  'mine-core/src/legacy_names/tests.rs',
  'src/lib/legacyNames.ts',
  'src/lib/legacyNames.test.ts',
  'extension/popup/lib/legacyNames.ts',
  'extension/popup/lib/legacyNames.test.ts',
]);

/** Text files whose words are read (ЭН9.2). Any other file is read by its
 *  path only. */
const TEXT_EXTENSIONS = new Set([
  '.rs', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.css', '.html', '.json',
  '.toml', '.swift', '.sh', '.yml', '.yaml', '.md',
]);

/** Files whose contents are not Mine's words: lock files and vendored code.
 *  Their paths are still read. */
const NOT_OURS = [
  /^bun\.lock$/,
  /^Cargo\.lock$/,
  /(?:^|\/)defuddle\.js$/,
  /^safari-extension\/.*\/Resources\/lib\/(?:readability|readerable)\.js$/,
];

/** The documents about the markup of a note, where «блок» is a Markdown
 *  block (ЭН9.3). */
const MARKDOWN_DOCUMENTS = new Set([
  'SPEC_READING_MODE.md',
  'SPEC_EDITING.md',
  'SPEC_OBSIDIAN_MARKDOWN_COMPAT.md',
  'SPEC_OBSIDIAN_WIKILINKS.md',
]);

/** The areas where the DOM sense check runs over the repository (ЭН9.6):
 *  part Ч3 adds `src/`, part Ч4 adds `extension/` (ЭН10). */
export const DOM_CHECK_ROOTS = ['src/', 'extension/'];

/** The program `bunx tsc --noEmit` checks (tsconfig.json), and the findings
 *  of the DOM sense check in the areas of DOM_CHECK_ROOTS. */
export function repositoryDomFindings(root = repositoryRoot) {
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const own = (file) => !file.includes('/node_modules/') && DOM_CHECK_ROOTS.some((area) => file.startsWith(join(root, area)));
  return domSenseFindings(program, own).map((finding) => ({ ...finding, file: finding.file.slice(root.length + 1) }));
}

// ─── Words ──────────────────────────────────────────────────────────────────

/** The parts of an identifier or a word: `FirstCard` gives `First` and
 *  `Card`, `card_kind` gives `card` and `kind`, `HTMLElement` gives `HTML`
 *  and `Element`. Each part keeps its place in the text. */
export function wordParts(text) {
  const parts = [];
  for (const token of text.matchAll(/[A-Za-z0-9]+/g)) {
    const word = token[0];
    const split = word.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[A-Za-z])(?=[0-9])|(?<=[0-9])(?=[A-Za-z])/);
    let offset = 0;
    for (const part of split) {
      parts.push({ part, index: token.index + word.indexOf(part, offset) });
      offset = word.indexOf(part, offset) + part.length;
    }
  }
  return parts;
}

/** The old English words of a text, at their places. */
function englishWords(text) {
  return wordParts(text)
    .filter(({ part }) => OLD_PARTS.has(part.toLowerCase()))
    .map(({ part, index }) => ({ word: part, index }));
}

/** Every form of the word, «карточек» and «карточный» too. */
const CARD_RU = /карточ\p{L}*/giu;
const BLOCK_RU = /(?<!\p{L})блок(?:а|у|ом|е|и|ов|ам|ами|ах)?(?!\p{L})/giu;
/** «блок кода», «блоки формул», «блок Markdown», «блок-схема»: words that
 *  name what follows «блок», so it is not the entity. */
const BLOCK_RU_QUALIFIED = /^(?:\s+(?:кода|формул\p{L}*|Markdown|HTML|Mermaid|цитат\p{L}*|KaTeX|LaTeX)|-схем)/u;

/** The Russian old words of a text, at their places. */
function russianWords(text, file) {
  const found = [];
  for (const match of text.matchAll(CARD_RU)) found.push({ word: match[0], index: match.index });
  if (!MARKDOWN_DOCUMENTS.has(file)) {
    for (const match of text.matchAll(BLOCK_RU)) {
      if (!BLOCK_RU_QUALIFIED.test(text.slice(match.index + match[0].length))) {
        found.push({ word: match[0], index: match.index });
      }
    }
  }
  return found;
}

// ─── Masks: places that keep an old word ───────────────────────────────────

function blank(text, start, end) {
  return text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
}

/** A list of classes, as `block min-w-0 text-sm` is and a sentence is not:
 *  at least half of its words carry `-`, `:`, `/` or `[`. The same rule as
 *  the check of visible strings (src/styles/uiVocabulary.test.ts). */
function classList(value) {
  const words = value.trim().split(/\s+/).filter(Boolean);
  return words.length > 1 && words.filter((word) => /[-:[/]/.test(word)).length * 2 >= words.length;
}

const CODE_WITH_CLASSES = new Set(['.ts', '.tsx', '.js', '.mjs', '.jsx', '.html']);
const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/g;
const CLASS_BLOCK = /(?<![-\w])(?:[\w-]+:)*block(?![-\w])/g;

/** Tailwind's `block` inside a list of classes is the CSS display. */
function maskClassLists(text, file) {
  if (!CODE_WITH_CLASSES.has(extname(file))) return text;
  let masked = text;
  for (const literal of text.matchAll(STRING_LITERAL)) {
    const value = literal[0].slice(1, -1);
    if (!classList(value)) continue;
    for (const word of value.matchAll(CLASS_BLOCK)) {
      const start = literal.index + 1 + word.index;
      masked = blank(masked, start, start + word[0].length);
    }
  }
  return masked;
}

/** Load the words of other products: `{ pattern, flags, files, reason }`;
 *  `files`, when given, limits the entry to the paths it matches. */
export function loadForeign(path = foreignPath) {
  return JSON.parse(readFileSync(path, 'utf8')).map((entry) => ({
    ...entry,
    expression: new RegExp(entry.pattern, `${entry.flags ?? ''}g`),
    scope: entry.files ? new RegExp(entry.files) : null,
  }));
}

/** Load the named places: `{ file, text, reason }`. */
export function loadExceptions(path = exceptionsPath) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** The old words of one file: its path and, for a text file, its contents.
 *  `used` counts the matches of each foreign entry and exception. */
export function fileWords(file, text, { foreign, exceptions }, used = { foreign: new Map(), exceptions: new Map() }) {
  const found = [];
  for (const segment of file.split('/')) {
    // A path names a word of another product as a text does: `CodeBlock.tsx`.
    let name = segment;
    for (const entry of foreign) {
      if (entry.scope) continue;
      name = name.replace(entry.expression, (match) => ' '.repeat(match.length));
    }
    for (const word of englishWords(name)) found.push({ ...word, line: 0, place: 'path' });
  }
  if (OWN_FILES.has(file) || text === null) return found;

  let masked = text;
  for (const exception of exceptions) {
    if (exception.file !== file) continue;
    let from = 0;
    let at = masked.indexOf(exception.text, from);
    while (at !== -1) {
      used.exceptions.set(exception, (used.exceptions.get(exception) ?? 0) + 1);
      masked = blank(masked, at, at + exception.text.length);
      from = at + exception.text.length;
      at = masked.indexOf(exception.text, from);
    }
  }
  for (const entry of foreign) {
    if (entry.scope && !entry.scope.test(file)) continue;
    for (const match of masked.matchAll(entry.expression)) {
      if (!match[0]) continue;
      used.foreign.set(entry, (used.foreign.get(entry) ?? 0) + 1);
      masked = blank(masked, match.index, match.index + match[0].length);
    }
  }
  masked = maskClassLists(masked, file);

  const lineStarts = [0];
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) lineStarts.push(index + 1);
  const lineOf = (index) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  for (const word of [...englishWords(masked), ...russianWords(masked, file)]) {
    found.push({ ...word, line: lineOf(word.index), place: 'text' });
  }
  return found;
}

// ─── The repository ────────────────────────────────────────────────────────

/** Tracked files and new files Git does not ignore, without deleted ones. */
export function repositoryFiles(root = repositoryRoot) {
  const list = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(list.split('\0').filter(Boolean))]
    .filter((file) => {
      try { return statSync(join(root, file)).isFile(); } catch { return false; }
    })
    .sort();
}

function contentsOf(root, file) {
  if (!TEXT_EXTENSIONS.has(extname(file)) || NOT_OURS.some((pattern) => pattern.test(file))) return null;
  return readFileSync(join(root, file), 'utf8');
}

/** Every old word of the repository by file, and the foreign entries and
 *  exceptions that matched nothing. */
export function scanRepository(root = repositoryRoot, rules = { foreign: loadForeign(), exceptions: loadExceptions() }) {
  const used = { foreign: new Map(), exceptions: new Map() };
  const byFile = new Map();
  for (const file of repositoryFiles(root)) {
    const words = fileWords(file, contentsOf(root, file), rules, used);
    if (words.length) byFile.set(file, words);
  }
  return {
    byFile,
    staleForeign: rules.foreign.filter((entry) => !used.foreign.has(entry)),
    staleExceptions: rules.exceptions.filter((entry) => !used.exceptions.has(entry)),
  };
}

/** The count of old words of each file, keys in order. */
export function counts(byFile) {
  return Object.fromEntries([...byFile.entries()].map(([file, words]) => [file, words.length]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ─── The DOM sense of `element` in TypeScript (ЭН9.6) ──────────────────────

/** Parts that mark the DOM sense as a whole name, `isDomElement` (ЭН2.1). */
const DOM_QUALIFIERS = new Set(['dom', 'html', 'svg', 'jsx', 'react', 'hast']);

function hasEntityWord(name) {
  const parts = wordParts(name).map(({ part }) => part.toLowerCase());
  return parts.some((part, index) => (part === 'element' || part === 'elements') && !DOM_QUALIFIERS.has(parts[index - 1]));
}

function declarationName(node) {
  return node.name && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)) ? node.name.text : null;
}

/** The names the platform and React declare with the word `Element`:
 *  `Element`, `ElementInternals`, `ElementType`, `ElementRef`… */
function platformElementNames(program) {
  const names = new Set();
  for (const source of program.getSourceFiles()) {
    const library = program.isSourceFileDefaultLibrary(source);
    const react = /\/node_modules\/@types\/react\//.test(source.fileName);
    if (!library && !react) continue;
    const visit = (node) => {
      const name = declarationName(node);
      if (name && /Element/.test(name)) names.add(name);
      if (ts.isModuleDeclaration(node) || ts.isModuleBlock(node) || ts.isSourceFile(node)) ts.forEachChild(node, visit);
      else if (ts.isVariableStatement(node)) node.declarationList.declarations.forEach(visit);
    };
    visit(source);
  }
  return names;
}

/** Whether `type` is a DOM node, a React element or a node of hast.
 *  `react: false` leaves React elements out. */
function domSenseType(type, checker, nodeType, { react = true } = {}) {
  const NOT_A_TYPE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  const parts = type.isUnion() ? type.types : [type];
  return parts.some((part) => {
    if (part.flags & (NOT_A_TYPE | ts.TypeFlags.Null | ts.TypeFlags.Undefined)) return false;
    if (nodeType && checker.isTypeAssignableTo(part, nodeType)) return true;
    const symbol = part.aliasSymbol ?? part.getSymbol();
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return false;
    const where = declaration.getSourceFile().fileName;
    if (/\/node_modules\/@types\/react\//.test(where)) return react && ['ReactElement', 'ReactNode', 'ReactPortal', 'Element'].includes(symbol.name);
    if (/\/node_modules\/@types\/hast\//.test(where)) return true;
    return false;
  });
}

/** Declarations of the project's own files whose name says `element` in a
 *  DOM, React or hast sense, or repeats a name of the platform. */
export function domSenseFindings(program, isOwnFile) {
  const checker = program.getTypeChecker();
  const platform = platformElementNames(program);
  let nodeType = null;
  for (const source of program.getSourceFiles()) {
    if (!program.isSourceFileDefaultLibrary(source)) continue;
    for (const statement of source.statements) {
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === 'Node') {
        nodeType = checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(statement.name));
      }
    }
  }
  const findings = [];
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !isOwnFile(source.fileName)) continue;
    const visit = (node) => {
      const name = declarationName(node);
      if (name && hasEntityWord(name)) {
        const at = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const kind = ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node);
        if (kind && platform.has(name)) {
          findings.push({ file: source.fileName, line: at, name, reason: 'repeats a name of the platform or React (ЭН1.3)' });
        } else if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isBindingElement(node)) {
          const symbol = checker.getSymbolAtLocation(node.name);
          const type = symbol ? checker.getTypeOfSymbolAtLocation(symbol, node) : null;
          if (type && domSenseType(type, checker, nodeType)) {
            findings.push({ file: source.fileName, line: at, name, reason: `holds ${checker.typeToString(type)}: a DOM node is \`node\` (ЭН2.1)` });
          }
        } else if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
          // A function that gives a React element is a component or draws
          // one: its name says what it draws, `FeedElement` (ЭН4). A function
          // that gives a DOM node or a node of hast says `node`.
          const signature = checker.getSignatureFromDeclaration(node);
          const predicate = signature && checker.getTypePredicateOfSignature(signature);
          const returned = predicate?.type ?? (signature && checker.getReturnTypeOfSignature(signature));
          if (returned && domSenseType(returned, checker, nodeType, { react: false })) {
            findings.push({ file: source.fileName, line: at, name, reason: `gives ${checker.typeToString(returned)}: a DOM node is \`node\` (ЭН2.1)` });
          }
        } else if (kind && domSenseType(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(node.name)), checker, nodeType)) {
          findings.push({ file: source.fileName, line: at, name, reason: 'names a DOM type: say `DomElement` or `Node` (ЭН2.1)' });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

// ─── Gender agreement after the Russian text changed (ЭН11.3) ──────────────

// «Элемент» is masculine. A word on «-ой» before the bare form «элемент» is
// a masculine nominative or accusative («другой элемент») and right; the
// same word before an oblique or a plural form is an error («другой
// элемента»), and so is «-ей» before the bare form, where the masculine is
// «-ий». The feminine endings «-ая», «-яя», «-ую», «-юю» are an error before
// any form.
const OBLIQUE_OR_PLURAL = 'элемент(?:а|у|ом|е|ы|ов|ам|ами|ах)';
const AGREEMENT = [
  { pattern: /(?<!\p{L})(\p{L}+(?:ая|яя|ую|юю))\s+элемент\p{L}*/giu, reason: 'a feminine word before «элемент»' },
  { pattern: /(?<!\p{L})(\p{L}+ей)\s+элемент(?!\p{L})/giu, reason: '«-ей» before «элемент»: the masculine is «-ий»' },
  { pattern: new RegExp(`(?<!\\p{L})(\\p{L}+(?:ой|ей))\\s+${OBLIQUE_OR_PLURAL}(?!\\p{L})`, 'giu'), reason: '«-ой» or «-ей» before an oblique or a plural form of «элемент»' },
  { pattern: /(?<!\p{L})элемент\s+(\p{L}+ла(?:сь)?)(?!\p{L})/giu, reason: 'a feminine past verb after «элемент»' },
  { pattern: /(?<!\p{L})элемент[^.!?\n]*?,\s*(котор(?:ая|ую))(?!\p{L})/giu, reason: '«которая» or «которую» after «элемент»' },
];

/** Words with those endings that do not agree with «элемент»: nouns that
 *  govern its genitive («слой элемента», «края элемента», «высотой
 *  элементов»), the pronoun «ней» («в ней элемент»), the masculine «чей», the
 *  adverb «сначала», the gerund «включая». */
const NOT_AGREEING = new Set([
  'слой', 'края', 'связей', 'частей', 'полей', 'подписей', 'высотой', 'рамкой', 'папкой', 'линией',
  'отметкой', 'геометрией', 'числа', 'ней', 'чей', 'сначала', 'включая',
]);

/** Places of a text where a word after the change may keep the feminine
 *  gender. Each one left is read by a person: «картинка, которая» after
 *  «элемент» may belong to another noun. */
export function agreementFindings(text) {
  const found = [];
  for (const { pattern, reason } of AGREEMENT) {
    for (const match of text.matchAll(pattern)) {
      if (NOT_AGREEING.has(match[1].toLowerCase())) continue;
      found.push({ text: match[0], index: match.index, reason });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

/** The read places: `{ file, text, reason }`. A finding whose span meets an
 *  occurrence of `text` in `file` is read and right. */
export function loadAgreementPlaces(path = agreementPath) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** The unread agreement findings of the documents (every `*.md` but the
 *  files of OWN_FILES), and the read places that meet no finding. */
export function repositoryAgreementFindings(root = repositoryRoot, places = loadAgreementPlaces()) {
  const used = new Set();
  const findings = [];
  for (const file of repositoryFiles(root)) {
    if (extname(file) !== '.md' || OWN_FILES.has(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    const own = places.filter((place) => place.file === file);
    for (const finding of agreementFindings(text)) {
      const end = finding.index + finding.text.length;
      const place = own.find((entry) => {
        for (let at = text.indexOf(entry.text); at !== -1; at = text.indexOf(entry.text, at + 1)) {
          if (at < end && at + entry.text.length > finding.index) return true;
        }
        return false;
      });
      if (place) { used.add(place); continue; }
      const line = text.slice(0, finding.index).split('\n').length;
      findings.push({ file, line, text: finding.text.replace(/\s+/g, ' '), reason: finding.reason });
    }
  }
  return { findings, stale: places.filter((place) => !used.has(place)) };
}

// ─── Command line ───────────────────────────────────────────────────────────

function main() {
  const scan = scanRepository();
  let failed = false;
  for (const [file, words] of scan.byFile) {
    failed = true;
    for (const word of words) console.error(`${file}:${word.line} ${word.word}`);
  }
  for (const entry of scan.staleForeign) { failed = true; console.error(`foreign.json: ${entry.pattern} matches nothing`); }
  for (const entry of scan.staleExceptions) { failed = true; console.error(`exceptions.json: ${entry.file}: "${entry.text}" is not there`); }
  for (const finding of repositoryDomFindings()) { failed = true; console.error(`${finding.file}:${finding.line} ${finding.name}: ${finding.reason}`); }
  const agreement = repositoryAgreementFindings();
  for (const finding of agreement.findings) { failed = true; console.error(`${finding.file}:${finding.line} «${finding.text}»: ${finding.reason}`); }
  for (const place of agreement.stale) { failed = true; console.error(`agreement.json: ${place.file}: "${place.text}" meets no finding`); }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
