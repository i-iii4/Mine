# Obsidian Wikilinks Specification

**Состояние:** реализовано; правило о главном медиафайле меняет решение 30.11.2026 (раздел «Главный медиафайл в тексте заметки»): чтение в ядре реализовано 01.12.2026, писатели пока пишут свойство `file`. Источник: PLAN.md, Phase 18.H и строка 51.82. **Сверка с кодом:** 01.12.2026, `mine-core/src/domain/element.rs`, `note_format.rs`; остальное 15.11.2026, существование названных файлов.

Related documents: [PRINCIPLES.md](PRINCIPLES.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_ELEMENT.md](SPEC_ELEMENT.md) | [SPEC_STORAGE.md](SPEC_STORAGE.md) | [SPEC_CLIPPER.md](SPEC_CLIPPER.md) | [SPEC_FRONTEND.md](SPEC_FRONTEND.md) | [SPEC_TEXT_SELECTION_EXTRACTION.md](SPEC_TEXT_SELECTION_EXTRACTION.md) | [SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md)

## Goal

Зафиксировать контракт использования Obsidian-style wikilink syntax
`![[name]]` / `![[name|alt]]` в теле markdown-файлов vault'а для
локально-сохранённых медиа, and `file: "[[name]]"` in frontmatter for primary
media files. Canonical форма на write path, backward compatible на read path,
опциональная migration для legacy блоков.

## Motivation

Markdown spec `![alt](url)` использует круглые скобки как URL
delimiters. Имена файлов с пробелами и круглыми скобками
(`Title (image 1).jpg`) ломают эту форму: парсер CommonMark
обрывает URL на первом `)` внутри имени, остаток текста утекает в
rendered контент.

Phase 18.F.1 ввёл percent-encoding (`Title%20%28image%201%29.jpg`)
как обходное решение. Но encoding создаёт архитектурный разрыв:

```
URL_in_markdown_body ≠ filename_on_disk
```

Каждый consumer body markdown должен был декодировать URL перед
использованием его как filesystem path. Этот invariant
неформализован — легко пропустить при любом изменении body-parsing
кода. Подтвердили на практике: 18.F.2 и 18.F.3 — две hotfix cascade
для одной и той же проблемы.

Obsidian wikilink `![[name]]` использует `]]` как closing delimiter,
который не встречается в filenames на supported platforms. Внутри
`[[...]]` разрешены пробелы, круглые скобки, Unicode, все `[` и `|`
(с conventional значением). Parser однозначно находит `]]`, URL
извлекается как есть, совпадает с filename. Invariant `URL ≡ filename`
восстановлен.

Плюс Obsidian использует этот же syntax как canonical, поэтому raw
markdown source идеально читается в Obsidian preview и Obsidian
source view.

## Syntax

### Embed (inline media)

```
![[name]]
![[name|alt text]]
```

- `name` — relative filesystem path от vault root. Для flat Mine
  vault это просто имя файла, без ведущего слэша. Путь, начинающийся с
  `../`, читается от папки заметки и не выходит за корень пространства.
- `alt` опциональный alt/caption, separator `|`.

### Plain link (non-embed text link)

```
[[name]]
[[name|display]]
[[name#^block-id]]
[[name#^block-id|display]]
```

- Рендерится как ссылка (не embed) на другой блок.
- Mine в текущей версии не создаёт plain wikilinks сам; они
  распознаются для совместимости с user-authored markdown и Obsidian.
- `#^block-id` is an Obsidian block-reference fragment. It identifies a
  Markdown block inside the target note and must be preserved by parsing,
  rendering, related-note metadata, and rename rewrites.

### Frontmatter primary media

```yaml
file: "[[name.ext]]"
```

- Canonical write form for new primary media references.
- The value is a quoted Obsidian wikilink string.
- Legacy raw form remains valid on read:

```yaml
file: name.ext
```

Parser normalizes both forms to the same resolved media reference in the
indexed read model.

С решения 30.11.2026 это прежний вид заметки: он читается навсегда, а новые
заметки его не получают (раздел «Главный медиафайл в тексте заметки»).

### Главный медиафайл в тексте заметки

Решение пользователя 30.11.2026,
[SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md), МТ1 и МТ2; решение 079
в [ARCHITECTURE.md](ARCHITECTURE.md).

```markdown
---
url: https://example.com/page
saved_at: 2026-10-13T06:24:26
---
# Заголовок страницы

![[name.ext]]
```

- Файл элемента стоит в тексте вставкой `![[name.ext]]` без подписи. Цель та
  же строка, которая стояла бы в `file`: кратчайшая ссылка, с папкой, когда
  имя не уникально.
- Место вставки: под заголовком H1, которым начинается текст, через пустую
  строку; иначе первой строкой текста. За вставкой пустая строка и остальной
  текст (`note_format::body_with_leading_embed`).
- Свойство `file` дублем не остаётся: источник правды один, текст.
- Главный медиафайл заметки определяет `element::primary_media`: свойство
  `file`, иначе единственная вставка файла пространства в тексте без своих
  слов. Заметка с `file` и вставкой того же файла имеет один главный
  медиафайл.
- Имя с `]]` вставкой не записать. Заметка с таким `file` остаётся в прежнем
  виде (`NoteFormatRefusal::UnwritableName`).

Состояние на 01.12.2026: правило чтения, место вставки и преобразование
текста существующей заметки (`note_format::convert_note_format`) есть в ядре.
Писатели по-прежнему пишут `file: "[[name.ext]]"`; на вставку они переходят
в части Ч4, после читателей бэкенда и интерфейса. Существующие заметки
переводит приложение в части Ч7.

### Строка видео YouTube

```markdown
![](https://www.youtube.com/watch?v=E_Mqf-Guuik)
```

- Вставка в синтаксисе картинки Markdown, адрес которой читается как видео
  YouTube (`video_source::parse_youtube_source`), это видео, а не картинка и
  не файл пространства (SPEC_NOTE_BODY_CONTENT.md, МТ11.1). Так же эту строку
  читает Obsidian.
- Читаются все формы адреса грамматики (`youtu.be/ID`, `/shorts/ID`,
  `/embed/ID`), пишется только форма выше (`video_source::youtube_video_line`).
- Вставка `![[адрес]]`, ссылка `[текст](адрес)` и голый адрес видео не
  являются.
- Строку от остальных вставок отличает `element::body_embeds`. Читатели
  медиа текста берут `element::body_media_references`, где строк YouTube нет.
  Читатели бэкенда перешли на них в части Ч2 (01.12.2026), интерфейс
  переходит в части Ч3.

### Ссылки на обложки в `Mine Video Covers`

```yaml
Mine Video Covers:
  - "[[Статья (poster dQw4w9WgXcQ).jpg]]"
```

Обычные ссылки в кавычках, без подписи: справка Obsidian описывает в
свойствах только ссылку `[[Link]]` (SPEC_NOTE_BODY_CONTENT.md, МТ11.5). Ролик
обложки стоит в имени файла (`video_source::video_cover_id`).

### Reserved characters

- `]]` — forbidden внутри `name` или `alt`. Writer делает fallback
  на percent-encoded markdown form при появлении `]]` в имени.
- `|` в `alt` экранируется как `&#124;` чтобы не split wikilink.
- `\n` в `alt` collapse'ится в пробел.

## Contract

### Write path (backend canonical)

**`src-tauri/src/bin/native_host.rs :: build_inline_wikilink`** —
единственная функция, которая генерирует wikilink syntax при
сохранении блока. Используется в `localize_body_images` при записи
downloaded inline media в body.

Правила:

1. Новые элементы всегда используют wikilink для local downloaded media.
2. Internal URLs (http://, https://), которые не download'ятся (fail
   или skipped), остаются в `![alt](url)` форме.
3. Alt text preserved через pipe separator; пустой alt даёт `![[name]]`.
4. Pathological filenames с `]]` внутри — fallback на
   `![alt](encoded-url)` через `encode_markdown_url_component`.

Primary media writes use the same Obsidian filename identity in frontmatter:

- native host and app write paths serialize `frontmatter.file` as
  `file: "[[name.ext]]"`;
- `thumbnail` remains a normal derived/metadata filename field unless a
  specific thumbnail wikilink migration is introduced later;
- строка «writer must not mirror a primary media file into body just to make
  a media element render» отменена решением 30.11.2026: она написана до
  решения 044, когда текст из одной вставки делал элемент статьёй. Писатели
  ставят файл вставкой в тексте с части Ч4 (раздел «Главный медиафайл в
  тексте заметки»); до неё они пишут `file`, как описано выше.

### Read path (oba syntax)

Любая функция, извлекающая media references из body, обязана
поддерживать оба syntax:

1. `![[name]]` / `![[name|alt]]` — canonical wikilink
2. `![alt](url)` — legacy markdown (и для remote URLs)

Поддержка реализована через:

- `storage::index::iter_inline_media_sources(body)` — основной
  iterator, возвращает sources в document order в filesystem form
  (decoded).
- `storage::index::parse_inline_media_src(line)` — line-level parse
  для `extract_social_preview_tiles`.
- `storage::media_dimensions::collect_body_media(body)` — собирает
  имена для чтения размеров файлов.

Каждая из них обрабатывает оба syntax независимо, возвращает
filesystem-form строку (wikilink name as-is, markdown URL percent-decoded
если local, remote URL как есть).

Frontmatter `file` read path must likewise support both canonical
`[[name.ext]]` and legacy `name.ext` through the shared media resolver.

### Render path (frontend)

**`src/lib/markdownWikilinks.ts :: preprocessWikilinks(body)`** —
единственная функция, преобразующая wikilinks в стандартный markdown
для конвейера чтения (`src/lib/reading/pipeline.ts`, SPEC_READING_MODE.md,
Ч0). С 18.10.2026 (Ч0.2) вики-ссылка внутри кода (блок, отступ, код в
строке), формулы (`$…$`, `$$…$$`) и блока HTML не меняется: места кода,
формул и HTML находит один разбор `parseReadingSyntax` с теми же
расширениями, что у конвейера, и вики-ссылка, которая с ними
пересекается, остаётся как написана (`A[[Sub]]` в Mermaid, матрица
`$[[1,2],[3,4]]$`, пример `[[x]]` в коде). `preprocessWikilinksWithMap`
отдаёт вместе с текстом список замен (начало и конец в исходнике и в
выводе); пересчёт позиций `markdownSourceOffset`, `markdownSourceByteOffset`
и `inlineMediaOccurrenceIndex` идёт по этому списку, а не повторяет замену
по строкам. Последнее тело и его замены хранятся одной записью, поэтому
повторные вопросы о позициях одного тела разбора не повторяют.

Правила:

1. `![[name]]` → `![](encoded-name)` — embed без alt
2. `![[name|alt]]` → `![alt](encoded-name)` — embed с alt
3. `[[name]]` → `[name](encoded-name)` — text link без display
4. `[[name|display]]` → `[display](encoded-name)` — text link с display
5. Пустые wikilinks (`![[]]`, `[[]]`) отбрасываются silent
6. Обычный markdown проходит без изменений
7. Fragments of block references preserve the target string before render
   encoding: `[[note#^id]]` becomes a normal link whose href still carries
   `#^id`.

Percent-encoding применяется **только** на render boundary, не в
source файле. Пользователь, смотрящий raw `.md` в Obsidian или Finder,
всегда видит read-friendly wikilink форму.

Вызывается в `ArticleMarkdown` (`src/components/reading/`) перед
`<ReactMarkdown>`, memoized per body. `decodeLocalMarkdownUrl` живёт в
`src/lib/markdownUrl.ts` (модуль реэкспортирует её): лента декодирует
локальные адреса без разборщика чтения в первой части сборки.
Element preview (`stripMarkdown` в `elementLayout.ts`) отдельно
обрабатывает wikilinks — embed strip'ается полностью (не prose),
text link collapse'ится в display text.

### Migration path

**`src-tauri/src/tooling/migrate_body_to_wikilinks.rs`** — opt-in CLI tool.

```
migrate-body-to-wikilinks --dry-run <vault-path>
migrate-body-to-wikilinks --apply   <vault-path>
```

Rewrites legacy `![alt](percent-encoded-local-url)` в `![[decoded-name|alt]]`
для каждого `.md` файла в vault root.

- Remote URLs (http://, https://) не трогаются.
- Already-wikilink entries не трогаются (idempotent).
- Frontmatter не трогается.
- Pathological filenames с `]]` — fallback, оставляют markdown form.
- `--dry-run` показывает changes без записи; `--apply` commits.
- Backup responsibility — на пользователе (git, iCloud, Time Machine).

Transformation — pure function `domain::markdown::convert_markdown_images_to_wikilinks`.
Stable: applying дважды даёт тот же результат (idempotent).

### Frontmatter `file` migration

The media-contract migration for existing content rewrites only the
frontmatter `file` field:

```diff
- file: image.png
+ file: "[[image.png]]"
```

It must not rewrite body bytes. Текст из одной вставки `![[image.png]]`
остаётся текстом; с решения 044 (27.08.2026) такая заметка выводится
медиа-элементом, а не статьёй. Извлечение картинки из статьи пока создаёт
медиа-элемент с `file: "[[image.png]]"` и пустым текстом; на вставку оно
переходит в части Ч4 (SPEC_NOTE_BODY_CONTENT.md, МТ7.2).

Перевод свойства `file` во вставку текста это другое преобразование:
`note_format::convert_note_format` (SPEC_NOTE_BODY_CONTENT.md, МТ9.2).

## Invariants

1. **URL ≡ filename**: в body файл ссылается внутри `[[...]]`
   по своему on-disk имени, без encoding. Consumer может делать
   `vault_root.join(name)` напрямую.
2. **Obsidian compat**: raw `.md` читается в Obsidian source view
   без артефактов encoding.
3. **Render invariance**: после `preprocessWikilinks` вики-ссылки текста
   стали стандартным Markdown. Свои расширения в конвейере чтения есть с
   18.10.2026 (маркер, формула в строке, выноски, вставки заметок,
   SPEC_READING_MODE.md, Ч0.1), и ни одно из них вики-ссылок не читает;
   вики-ссылка в коде, формуле и HTML не меняется (Ч0.2).
4. **Backward compat**: existing блоки с `![alt](url)` читаются без
   миграции. Mix двух форм в одном vault — supported forever.
5. **Idempotent migration**: `migrate-body-to-wikilinks --apply`
   дважды подряд — второй раз no-op.
6. **Preservation of block references**: `#^block-id` fragments are part of the
   human-readable link target and must survive parse/render/rename. In-app
   rename rewrites only the note target: `[[Old#^id]]` → `[[New#^id]]`.
7. **Primary media canonicalization**: new `file` writes use quoted Obsidian
   wikilinks; legacy raw `file` values continue to read without migration.
   С части Ч4 новые заметки свойства `file` не получают; оба вида записи
   `file` читаются навсегда (SPEC_NOTE_BODY_CONTENT.md, МТ6.1).

## Testing plan

### Backend unit tests

- `native_host::tests::wikilink_*` (7 tests) — build_inline_wikilink
- `storage::index::tests::extract_*_wikilink*` (7 tests) — dual-syntax
  extraction, mixed bodies, malformed input
- `domain::markdown::tests` (15 tests) — migration transformation,
  idempotency, remote preservation, pathological fallback

### Backend integration

- `migrate_body_to_wikilinks::tests` (3 tests) — frontmatter split
- End-to-end `cargo test --bin native-host` — 29/29 including H.1
- End-to-end `cargo test --lib` — 372/372

### Frontend

- `markdownWikilinks.test.ts`: preprocessWikilinks
  covers all syntax variants, encoding, Unicode, multi-link body,
  ordinary markdown passthrough; с 18.10.2026 вики-ссылка в блоке кода, в
  отступе, в коде в строке, в `$…$`, в `$$…$$`, в Mermaid и в HTML не
  меняется, рядом с ними меняется, пересчёт позиций по списку замен

### Manual QA

1. Новый twitter-элемент с видео — `.md` содержит `![[name (video 1).mp4]]`,
   видео рендерится в Detail.
2. Новая статья с embedded images — wikilinks для всех embed'ов.
3. Existing element (pre-18.H.1) — продолжает рендериться корректно.
4. `migrate-body-to-wikilinks --dry-run` на realistic Mine vault —
   показывает список ожидаемых изменений.
5. `migrate-body-to-wikilinks --apply` + reload — блоки отображаются
   идентично до migration, raw source в Obsidian выглядит чисто.

## Acceptance criteria

- [x] Backend writer на wikilink syntax (18.H.1)
- [x] Backend extractors dual-syntax (18.H.1)
- [x] Frontend preprocessor (18.H.2)
- [x] Detail integration (18.H.2)
- [x] Migration CLI (18.H.3)
- [x] SPEC document (18.H.4)
- [ ] Manual QA на realistic Mine vault (user action после deploy)

## Решётка в имени файла (29.09.2026)

`#` в цели ссылки отделяет раздел заметки (`[[Заметка#Раздел]]`). Клиппер
раньше брал имена файлов из текста постов с хэштегами, и у таких файлов `#`
стоит в самом имени (`Graph #touchdesigner (video 1).mp4`). Правило
`mine_core::links::split_link_fragment`: если после последней решётки цель
заканчивается расширением файла (изображение, видео, `md`, `pdf`, звук), это
имя целиком и раздела нет. Им пользуются поиск файла по ссылке, тип медиа и
переименование ссылок. Новые имена файлов не содержат `#`, `^`, `[`, `]`:
их запрещает Obsidian.

## Known residuals

- Mine CLI не делает автоматическую миграцию при open vault.
  Пользователь запускает `migrate-body-to-wikilinks` explicit когда
  хочет унифицировать vault.
- Pathological filenames с `]]` (практически невозможно на APFS/HFS+)
  остаются в markdown form — edge case принят.

## Assumptions

- `.md` файлы имеют frontmatter `---\n...\n---\n` fence пос всем
  pre-existing convention.
- Vault flat — inline media лежат в vault root, без вложенных папок.
- wikilink parser в Mine совпадает с subset Obsidian parser:
  double brackets для wikilink, pipe separator для alt/display,
  leading `!` для embed.
