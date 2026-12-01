# SPEC: domain/element

**Состояние:** реализовано, включая уборку `frontmatter_type` из типов IPC (29.11.2026) и правила ядра о содержимом в тексте заметки (01.12.2026, раздел «Содержимое в тексте заметки»). Источник: PLAN.md, Phase 1 и строка 51.82; абзацы «Статус реализации (27.08.2026)» и «Типы обмена (29.11.2026)» ниже. **Сверка с кодом:** 01.12.2026, `mine-core/src/domain/element.rs`, `note_format.rs`, `video_source.rs`.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md) | [SPEC_PRD.md](SPEC_PRD.md) | [SPEC_OBSIDIAN_MARKDOWN_COMPAT.md](SPEC_OBSIDIAN_MARKDOWN_COMPAT.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md) | [SPEC_DISPLAY_TITLE.md](SPEC_DISPLAY_TITLE.md) | [SPEC_TEXT_SELECTION_EXTRACTION.md](SPEC_TEXT_SELECTION_EXTRACTION.md) | [SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md)

Эталонный модуль. Все последующие модули следуют его паттернам качества, тестирования и документирования.

---

## Содержимое в тексте заметки (01.12.2026)

Правила задаёт [SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md); решение
079 в [ARCHITECTURE.md](ARCHITECTURE.md). Здесь записано, что из них держит
ядро после части Ч1. Писатели заметок и читатели бэкенда и интерфейса
переходят на эти правила в частях Ч2–Ч7.

### Вставки текста и строка видео YouTube

Вставки текста перебирает одна функция:

```rust
enum BodyEmbed {
    Media(InlineMediaReference),  // картинка, видео, файл, вставка заметки
    YoutubeVideo(YoutubeSource),  // строка видео YouTube
}
struct BodyEmbedSpan { range: Range<usize>, embed: BodyEmbed }

fn body_embeds(body: &str) -> Vec<BodyEmbedSpan>
fn body_embeds_outside_code(body: &str) -> Vec<BodyEmbedSpan>
fn body_media_references(body: &str) -> Vec<InlineMediaReference>
fn youtube_video_of_embed(reference: &InlineMediaReference) -> Option<YoutubeSource>
```

- Строка видео YouTube это вставка в синтаксисе картинки Markdown, адрес
  которой читает грамматика `video_source::parse_youtube_source`:
  `![](https://www.youtube.com/watch?v=ID)`, а также `youtu.be/ID`,
  `/shorts/ID`, `/embed/ID`. Подпись и заголовок картинки строке не мешают.
- Вставка `![[адрес]]`, ссылка `[текст](адрес)` и голый адрес строкой видео
  не являются.
- `body_media_references` отдаёт вставки без строк YouTube: строка не плитка,
  не первая картинка и не источник миниатюры (МТ11.4).
- `body_embeds` читает и код, как `inline_media_spans`. Для правки текста
  служит `body_embeds_outside_code`.
- Пишется только каноническая строка: `video_source::youtube_video_line(id)`.

### Вид элемента при строке видео

Строка YouTube не свой текст элемента и не медиа пространства (МТ11.2).
Правило вида с ней:

| Заметка                                | Вид                 |
|----------------------------------------|---------------------|
| заголовок, строка YouTube, расшифровка | статья              |
| `url` YouTube, только строка YouTube   | ссылка              |
| только строка YouTube, `url` нет       | статья              |
| статья с роликами в тексте             | статья              |
| строка YouTube и одна картинка         | медиа, вид картинки |

```rust
enum YoutubeLineReading { Video, Picture }

fn element_kind_reading(element: &ElementFile, reading: YoutubeLineReading) -> ElementKind
fn frontmatter_type_reading(frontmatter: &Frontmatter, body: &str, reading: YoutubeLineReading) -> FrontmatterType

const APPLIED_YOUTUBE_LINE_READING: YoutubeLineReading = YoutubeLineReading::Picture;
```

`derive_element_kind` и `derive_frontmatter_type` применяют
`APPLIED_YOUTUBE_LINE_READING`. После Ч1 значение равно `Picture`: строка
считается картинкой по адресу, как до МТ11. Причина: план превью бэкенда и
открытый элемент ещё читают строку как картинку. Заметка из одних строк
YouTube без своего текста получила бы другой вид (ссылка или статья вместо
медиа), а остальные читатели продолжили бы считать её строку картинкой
текста.
Часть Ч2 ставит `Video` вместе с читателями бэкенда; после этого
перечисление и функции `*_reading` сворачиваются в две функции вывода. Тест
`the_application_reads_a_video_line_as_a_picture_until_its_readers_change`
держит это место на виду.

### Главный медиафайл

```rust
enum PrimaryMediaOrigin { Property, Body }   // в индексе: "property", "body"

struct PrimaryMedia {
    reference: String,               // значение `file` или цель вставки, как записано
    origin: PrimaryMediaOrigin,
    embed: Option<InlineMediaSpan>,  // вставка текста, которая называет этот файл
}

fn primary_media(element: &ElementFile) -> Option<PrimaryMedia>
```

Порядок (МТ2.1):

1. свойство `file`, если оно есть: происхождение `Property`;
2. иначе единственная вставка текста, если она называет файл пространства, а
   своего текста у элемента нет (`body_without_media_embeds` пуст):
   происхождение `Body`;
3. иначе главного медиафайла нет.

Уточнения:

- Строка YouTube в счёт вставок не идёт и главным медиафайлом не бывает
  (МТ2.9). Заметка из такой строки и одной картинки имеет главным медиафайлом
  картинку.
- Любая другая вторая вставка лишает элемент главного медиафайла (МТ2.8), в
  том числе картинка по веб-адресу и вставка заметки.
- Файл пространства отличает `names_space_file`: у цели есть расширение, оно
  не `md`, и в ней нет схемы адреса. Вставка без расширения это вставка
  заметки.
- У происхождения `Property` поле `embed` называет первую вставку вне кода,
  которая повторяет файл свойства. Такая заметка имеет один главный медиафайл
  и показывает его один раз (МТ6.3).
- Один ли файл называют две ссылки, решает `names_same_media_file` по тексту
  ссылок: пути равны, или одна ссылка это последние части пути другой
  (`Media/a.jpg` и `a.jpg`). Регистр букв различается. Ядро файлов не читает;
  привести ссылку к файлу пространства должен вызывающий.
- У страницы коллекции главного медиафайла нет.

### Свойство `Mine Video Covers`

Список ссылок на файлы обложек роликов, встроенных в текст (МТ11.5):

```yaml
Mine Video Covers:
  - "[[Статья (poster dQw4w9WgXcQ).jpg]]"
  - "[[Статья (poster 9KDDhAOyv9k).jpg]]"
```

- В модели это `Frontmatter.video_covers: Vec<String>`: цели ссылок без
  скобок, каждая один раз, в порядке записи. Запись без скобок читается как
  имя файла. Значение не списком и запись не строкой файла не называют.
- Пишется обычными ссылками в кавычках, без подписей, после `thumbnail`.
  Пустой список свойства не пишет.
- Ключ входит в `MINE_FRONTMATTER_KEYS`: точечная правка
  `source_patch::apply_element_changes` добавляет, меняет и убирает его, не
  трогая остальные байты, и свойством пользователя он не считается.
- Ролик обложки читается из имени файла: `video_source::video_cover_id`
  берёт номер из последнего `(poster <номер>)`, которым имя кончается перед
  расширением. После него допустим один хвост ` (N)`. Номер отдаётся как
  записан, с регистром. Имя без такого конца не обложка ни одного ролика.
- Имя новой обложки строит `video_source::video_cover_stem(заметка, номер)`.
- Свойство не делает элемент медиа и не даёт ему главного медиафайла.

### Место вставки и преобразование заметки

Модуль `mine-core/src/domain/note_format.rs`.

```rust
fn body_with_leading_embed(body: &str, embed: &str, newline: &str) -> String
fn body_with_file_embed(body: &str, target: &str, newline: &str) -> String
fn body_with_youtube_line(body: &str, video: &YoutubeSource, newline: &str) -> String
```

Место вставки (МТ1.2): если текст начинается заголовком H1, вставка стоит
после него через пустую строку; иначе она первая строка текста. За вставкой
пустая строка и остальной текст. Пустые строки перед текстом и вокруг вставки
не сохраняются. Текст, который кончается вставкой, кончается одним переводом
строки. Так же с 27.09.2026 стоит скачанное видео YouTube
(`insert_video_embed` в `commands/elements.rs`); тест сверяет оба правила на
одних примерах. Перевод строки заметки передаёт вызывающий: `\n` или `\r\n`.

```rust
fn missing_youtube_line(element: &ElementFile) -> Option<YoutubeSource>
fn pending_note_format(element: &ElementFile) -> PendingNoteFormat  // { file, youtube_video }
fn is_legacy_note_format(element: &ElementFile) -> bool
fn convert_note_format(slug: &str, source: &str) -> Result<Option<String>, NoteFormatRefusal>
```

- `missing_youtube_line`: `url` заметки это видео YouTube, в тексте вне кода
  нет строки этого ролика, и у заметки нет своего видео ни в `file`, ни
  вставкой (МТ11.6, МТ11.9). По этому условию строку получают и новая
  заметка, и переведённая.
- `pending_note_format` называет, что отделяет заметку от нового вида:
  значение `file` и ролик без строки. `is_legacy_note_format` это признак
  очереди перевода (МТ9.3). Страница коллекции и заметка, имя файла которой
  нельзя записать вставкой, в очередь не попадают.
- `convert_note_format` переводит текст одной заметки (МТ9.2). `Ok(None)`:
  заметка уже нового вида. `Ok(Some(текст))`: новый текст. Свойство `file`
  уходит, вставка встаёт по МТ1.2; если текст вне кода уже вставляет этот
  файл, уходит только свойство. Строка ролика встаёт тем же правилом, выше
  вставки файла, когда нужны обе. Разницу переносит
  `source_patch::apply_element_changes`, он же перечитывает результат.
  Сверх этого функция сверяет, что вид и производный тип заметки не
  изменились и что повторный перевод ничего не найдёт.
- Целью вставки служит значение `file`, как его читает разбор. Кратчайшую
  ссылку в свойство уже записал писатель; ядро перевода её не пересчитывает.

Отказы `NoteFormatRefusal`, запись ни в одном случае не делается:

| Отказ                 | Когда                                                                   |
|-----------------------|-------------------------------------------------------------------------|
| `NotAnElement`        | нет свойств, нет годного `saved_at`, страница коллекции (МТ9.4)         |
| `MalformedProperties` | свойства между `---` не читаются как YAML                               |
| `UnwritableName`      | в имени файла стоит `]]` (МТ1.5)                                        |
| `Patch`               | точечная правка не берёт раскладку свойств или результат читается иначе |
| `ReadsDifferently`    | после перевода заметка читалась бы элементом другого вида               |

Существует ли файл, который называет `file`, ядро не знает: это условие
МТ9.4 проверяет приложение до вызова.

---

## Кавычки во фронтматтере (27.08.2026)

`yaml_quote` берёт значение в кавычки, если оно **заканчивается двоеточием**.
Без этого `title: … garden:` читается как ключ без значения, и стандартный
разбор YAML отказывается от всего документа — сохранённый элемент поста,
чей текст вводит следующий («turning my notes into a garden:»), оказывался
нечитаемым. Двоеточие внутри слова по-прежнему кавычек не требует: YAML ломается
только на разделительных формах — `": "` и двоеточии в конце.

## Отмена поля `type` и классификации элементов — принято 27.08.2026, реализовано 27.08.2026

Итог обсуждения 27.08.2026: уходят и поле `type`, и сами понятия «статья» /
«картинка» как классы записей. Никаких порогов длины. Остаётся одно решение —
**про отображение**, и один параметр, который его принимает.

**Принцип.** Элемент в ленте показывает только изображение или изображение с
дополнительной информацией. Решает содержимое тела за вычетом медиа-вставок:

- **тело за вычетом вставок `![[…]]` пусто** → в ленте только изображение;
  вставки — это само содержимое, а не информация о нём;
- **в теле есть что-то ещё** (текст, ссылки, цитаты) → элемент выводит
  дополнительную информацию;
- **медиа нет вовсе** → элемент показывает текст; голая ссылка без тела —
  информацию из фронтматтера, больше показывать нечего.

Проверочные случаи: пост с четырьмя картинками без текста — только
изображения; пост с видео и текстом треда — изображение плюс информация;
заметка без медиа — текст.

**Поле `type`:**

- не пишется при создании элементов (клипер, native host, DropZone, вставка,
  `create_element`);
- игнорируется при чтении элементов — мёртвый текст;
- вычищается из существующих файлов хранилища одной перезаписью в рамках
  реализации (контекст: личное хранилище, один пользователь);
- `type: channel` — единственное живое значение, маркер страницы коллекции:
  пустая коллекция в плоском хранилище не распознаётся ничем другим.

**Следствия:** `FrontmatterType` в коде сжимается до маркера коллекции; `frontmatter_type`
уходит из `CreateElementParams` и IPC-типов; внутренний `ElementKind`
перестаёт быть классификацией записи и сводится к решению отображения по
принципу выше; картинка/видео/файл для проигрывания различаются расширением.

**Статус реализации (27.08.2026).** Разбор читает только маркер `channel`;
сериализация пишет `type:` только для коллекций; `derive_frontmatter_type` и
`derive_element_kind` следуют принципу; пути превью гейтятся формой содержимого
(`has_body_media`), манифест галереи строится из тела и для медиа-элементов;
native host выводит тип из содержимого. Хранилища Mine и NSFV вычищены
(27.08.2026): 644 элемента переписаны без `type`, 38 страниц коллекций не тронуты,
один битый заголовок с двоеточием закавычен.

**Типы обмена (29.11.2026).** Интерфейс получает и отправляет элемент без
`frontmatter_type`: его нет в `IndexedElement`, `LightElement`, `GraphNode`,
`CreateElementParams` и в ошибках `element_not_mergeable` и
`source_not_article`. Что показывать, интерфейс решает по `element_kind`,
`media_file` и расширению. Вызов `create_element` со старым полем не
отклоняется: значение игнорируется. Старая страница, которая присылает его в
`LightElement`, передаёт тот же элемент.

Внутри бэкенда производный тип остаётся. Он хранит маркер `channel` и
различает картинку, видео и файл по расширению для превью. Его держат
`Frontmatter.frontmatter_type` и столбец индекса `frontmatter_type`, схема
индекса не менялась. `IndexedElement::to_domain_element` выводит его заново
из содержимого строки (`derive_frontmatter_type`), маркер коллекции берёт из
`element_kind`.

В протоколе клиппера поле остаётся и означает режим сохранения, а не тип из
файла: `CaptureRequest.frontmatter_type` и `element_picture_role`. По режиму
ядро требует текст у статьи и медиа у картинки, отказывает коллекции, решает,
писать ли заголовок, и делает картинку видео постером. Переименовать поле
можно только новой версией протокола клиппера с приёмом старого имени у
помощника и в общих примерах ядра. Для одного имени это слишком дорого
(решение 29.11.2026), поэтому имя остаётся, а смысл записан здесь и в
[SPEC_CLIPPER.md](SPEC_CLIPPER.md). Разделы ниже приведены к реализованному контракту.

## Назначение

`domain/element` — чистая бизнес-логика работы с элементами. Элемент — центральная единица данных Mine: `.md` файл с YAML frontmatter + опциональный медиафайл.

**Зависимости:** нет. Модуль не знает о Tauri, SQLite, файловой системе.
**Зависят от него:** storage/index, storage/files, commands/elements, watcher/handler.

---

## Типы

### Source type and runtime element kind

Persisted `type` remains in Mine-authored Markdown for compatibility and import
provenance, but it is not the source of truth for feed/detail/search element
selection. The only runtime-special `type` value is `channel`, used as a
temporary explicit marker for collection documents.

Persisted/source type:

```rust
enum FrontmatterType {
    Image,    // Изображение (PNG, JPG, WEBP, GIF, SVG)
    Article,  // Статья или фрагмент текста
    Link,     // Ссылка (URL без текстового контента)
    Video,    // Видео (MP4, MOV)
    File,     // Произвольный файл (PDF, ZIP, etc.)
    Channel,  // Collection page marker
}
```

**Маппинг строк:**
- `"image"` → `Image`
- `"article"` → `Article`
- `"link"` → `Link`
- `"video"` → `Video`
- `"file"` → `File`
- `"channel"` → `Channel`

Любое другое значение — ошибка `InvalidFrontmatterType`.

Runtime/element kind:

```rust
enum ElementKind {
    Article, // body после frontmatter непустой
    Media,   // owned visual/file media
    Link,    // metadata-only URL/link without owned media
    Channel, // collection document (`type: channel`)
}
```

Derivation:

1. `frontmatter.type == channel` → `ElementKind::Channel`.
2. Otherwise body **minus media embeds** non-empty → `ElementKind::Article` —
   the element has its own text and shows information (decision 044). Its
   preview comes from the media in its text; when the text holds none, from
   its own `file:` (a saved link keeps the page's picture there, 30.09.2026).
3. Otherwise `file:` or a body embed → `ElementKind::Media`; image/video/file
   разделяются расширением. Строка видео YouTube вставкой здесь не считается,
   когда читается как видео (раздел «Вид элемента при строке видео»).
4. Otherwise URL → `ElementKind::Link`.
5. Otherwise → `ElementKind::Article`; an empty ordinary note is not media.

Легаси-значения `type:` элементов не читаются вовсе — единственное живое
значение поля — `channel`.

### Frontmatter

Структура YAML frontmatter из `.md` файла.

```rust
struct Frontmatter {
    frontmatter_type: FrontmatterType,       // ПРОИЗВОДНОЕ: выводится из содержимого
                                 // (derive_frontmatter_type); из файла читается
                                 // только маркер `channel`
    title: Option<String>,       // legacy read fallback; new write paths do not synthesize it
    description: Option<String>,
    url: Option<String>,
    file: Option<String>,        // canonical write: Obsidian wikilink string
    thumbnail: Option<String>,   // имя файла-миниатюры
    video_covers: Vec<String>,   // Mine Video Covers: цели ссылок на обложки роликов текста
    tags: Vec<String>,           // legacy physical field; semantic value is CollectionRef
    saved_at: DateTime,          // обязательное
    source: Option<String>,      // "browser-extension", "drag-drop", "manual", etc.
    width: Option<u32>,
    height: Option<u32>,
    author: Option<String>,
    related_notes: Vec<String>,  // Mine Related Notes wikilink targets
    source_media: Option<String>, // Mine Source Media provenance string
}
```

**Обязательные поля:** `saved_at`.
**Поведение при отсутствии обязательного поля:** ошибка `MissingRequiredField`.
Поле `type` не обязательно и для элементов не читается; `type: channel` —
маркер страницы коллекции.

Status: this is the strict Mine-authored frontmatter model. Obsidian
compatibility layers add optional implicit articles, collection membership is
stored in `Mine Collections` wikilinks, visible titles live in body H1, and
runtime element kind is derived from content (body minus media embeds) except
for `type: channel`.
The in-memory field remains `tags` as a legacy physical/API name, but its
semantic value is `CollectionRef`. See `SPEC_OBSIDIAN_MARKDOWN_COMPAT.md`,
`SPEC_COLLECTIONS_OBSIDIAN_LINKS.md`, and `SPEC_DISPLAY_TITLE.md`.

### ElementFile

Полная модель элемента: frontmatter + тело + метаданные файла.

```rust
struct ElementFile {
    /// Имя .md файла без расширения (slug).
    /// Используется как идентификатор: "sunset-tokyo" для "sunset-tokyo.md".
    slug: String,

    /// Разобранный frontmatter.
    frontmatter: Frontmatter,

    /// Тело .md файла (после frontmatter). Может быть пустым.
    /// Non-empty body derives article runtime kind; empty body derives media.
    body: String,
}
```

### DateTime

Обёртка над строкой ISO 8601. Валидируется при парсинге.

```rust
struct DateTime(String);
```

**Допустимые форматы:**
- `2026-02-26T14:30:00Z`
- `2026-02-26T14:30:00+03:00`
- `2026-02-26` (только дата, без времени)

Невалидная строка — ошибка `InvalidDateTime`.

---

## Функции

### parse_frontmatter

Парсит строку YAML frontmatter в структуру `Frontmatter`.

```rust
fn parse_frontmatter(yaml: &str) -> Result<Frontmatter, ElementFileError>
```

**Поведение:**
- Пустая строка → `ElementFileError::EmptyFrontmatter`
- Невалидный YAML → `ElementFileError::YamlParse { source }`
- Отсутствует `type` → `ElementFileError::MissingRequiredField { field: "type" }`
- Неизвестный `type` → `ElementFileError::InvalidFrontmatterType { value }`
- Отсутствует `saved_at` → `ElementFileError::MissingRequiredField { field: "saved_at" }`
- Невалидный `saved_at` → `ElementFileError::InvalidDateTime { value }`
- `file` accepts canonical `[[name.ext]]` and legacy raw `name.ext`; parser
  normalizes the in-memory value to the referenced filename/path
- `Mine Collections` отсутствует → `tags = vec![]` (не ошибка)
- `Mine Collections` содержит не-строки → `ElementFileError::InvalidTagValue`
- `Mine Related Notes` accepts string list values, normalizes Obsidian
  wikilinks to targets, and preserves fragments of block references such as
  `Source#^block-id`
- `Mine Source Media` is optional provenance metadata
- `Mine Video Covers` принимает список строк, приводит ссылки Obsidian к
  целям и убирает повторы; значение не списком даёт пустой список
- `tags` in YAML is user-owned Obsidian metadata and is ignored by the strict
  Mine collection parser
- Неизвестные поля в YAML → игнорируются (forward compatibility)

### parse_element

Парсит полное содержимое `.md` файла в `ElementFile`.

```rust
fn parse_element(slug: &str, content: &str) -> Result<ElementFile, ElementFileError>
```

**Поведение:**
- Разделяет content на frontmatter и body по `---` маркерам
- Формат: `---\n<yaml>\n---\n<body>`
- Нет `---` маркеров → `ElementFileError::NoFrontmatter`
- Один `---` (нет закрывающего) → `ElementFileError::UnclosedFrontmatter`
- Frontmatter парсится через `parse_frontmatter`
- Body: всё после второго `---`, с удалением одного ведущего `\n`
- Body может быть пустым; empty body derives `media`, non-empty body derives
  `article`
- Пустой slug → `ElementFileError::EmptySlug`

### serialize_frontmatter

Сериализует `Frontmatter` обратно в YAML-строку.

```rust
fn serialize_frontmatter(frontmatter: &Frontmatter) -> String
```

**Поведение:**
- Всегда включает `type` и `saved_at`
- `None` поля не включаются в вывод
- `file` writes canonical Obsidian wikilink syntax, for example
  `file: "[[image.png]]"`; legacy raw filename input is not re-emitted on new
  writes
- Пустой `tags` vec — поле `Mine Collections` не включается
- Непустой `tags` vec serializes as quoted wikilinks under `Mine Collections`
- Непустой `related_notes` serializes as quoted wikilinks under
  `Mine Related Notes`
- `source_media` serializes as `Mine Source Media`
- Непустой `video_covers` пишется ссылками в кавычках под `Mine Video Covers`
- Legacy `title` serializes only when already present in `Frontmatter`; new
  write paths must not synthesize it from filename, selected text, tweet text,
  alt text, or URL metadata
- Порядок полей: type, legacy title (only when present), description, url, file, thumbnail, Mine Video Covers, Mine Collections, Mine Related Notes, Mine Source Media, saved_at, source, width, height, author

### derive_element_kind

Derives the read-model element kind used by feed/detail/search.

```rust
fn derive_element_kind(element: &ElementFile) -> ElementKind
```

Rules:

- `type: channel` always derives `channel`.
- Any non-empty body derives `article`, even if legacy/source `type` says
  `image`, `video`, `file`, or `link`.
- Empty body with owned file/media evidence derives `media`.
- Empty body with URL/link metadata and no owned media derives `link`.
- Any remaining empty ordinary note derives `article`.
- The function does not rewrite frontmatter.

### Display title

`frontmatter.title` is not the canonical display-title source for new data.
Mine derives visible title from content:

1. First H1 in body.
2. Existing `frontmatter.title` as legacy fallback.
3. Filename stem as final fallback label.

New Mine-authored elements write real page/article titles as body H1, not as
`title:`. Social clips, text-selection quote elements, image/video/file imports,
and inline-media extraction media-elements must not generate artificial titles.
See
`SPEC_DISPLAY_TITLE.md`.

### serialize_element

Сериализует `ElementFile` в полное содержимое `.md` файла.

```rust
fn serialize_element(element: &ElementFile) -> String
```

**Поведение:**
- Формат: `---\n<yaml>\n---\n<body>` (если body непустое) или `---\n<yaml>\n---\n` (если пустое)
- Гарантия: `parse_element(slug, &serialize_element(element)) == Ok(element)` (roundtrip)

### extract_note_wikilinks

Извлекает только plain note links `[[note]]` из тела элемента. Media embeds
`![[file]]` принадлежат отдельному inline-media parser и не являются
element-to-element graph relations.

```rust
fn extract_note_wikilinks(body: &str) -> Vec<String>
```

**Поведение:**
- `"text [[foo]] more [[bar]]"` → `["foo", "bar"]`
- `"![[image.png]]"` → `[]`
- `"[[note#^block-id|Label]]"` → `["note#^block-id|Label"]`
- `"[[note]] ![[image #1.jpg|Caption]]"` → `["note"]`
- `"[[]]"` → пустой vec (пустой wikilink игнорируется)
- `"[[ spaces ]]"` → `["spaces"]` (пробелы по краям обрезаются)
- `"no links here"` → `[]`
- Дубликаты удаляются: `"[[a]] [[a]]"` → `["a"]`
- Вложенные `[[foo [[bar]]]]` — парсится первый закрывающий: `["foo [[bar"]` — нет, такие конструкции невалидны. Берём первое `]]` после `[[`: результат `["bar"]`

### suggest_slug

Генерирует slug из человекочитаемого seed или URL.

```rust
fn suggest_slug(seed: Option<&str>, url: Option<&str>) -> String
```

**Поведение:**
- Из content heading / explicit seed: `"Как устроен CRDT"` → `"Как устроен CRDT"`
- Из URL (если seed нет): `"https://stripe.com/blog/api"` → `"stripe.com blog api"`
- Нет ни seed, ни URL → `"Untitled"`
- Seed может приходить из H1, page title, selected text, media filename, or
  another filename source. Passing a seed to `suggest_slug` must not imply that
  the same value is persisted as `frontmatter.title`.
- Unicode сохраняется; NFC-normalization применяется на boundary.
- Filesystem-hostile символы (`/`, `:`, `*`, `?`, `"`, `<`, `>`, `|`, `\`, NUL) заменяются пробелом, whitespace runs схлопываются.
- Максимальная длина filename stem: `100` Unicode scalar chars и `220` bytes в NFD-представлении. Byte budget важнее char budget для macOS/iCloud: длинные CJK/Japanese имена должны обрезаться до безопасного файлового компонента, чтобы `.md` и `frontmatter.file` не расходились с фактически созданным media-файлом.

---

## Ошибки

```rust
enum ElementFileError {
    /// Frontmatter пуст (только пробелы или ничего между ---)
    EmptyFrontmatter,

    /// Невалидный YAML
    YamlParse { source: serde_yaml::Error },

    /// Обязательное поле отсутствует
    MissingRequiredField { field: &'static str },

    /// Неизвестное значение поля type
    InvalidFrontmatterType { value: String },

    /// Невалидный формат даты
    InvalidDateTime { value: String },

    /// Невалидное значение тега (не строка)
    InvalidTagValue,

    /// Нет маркеров --- в файле
    NoFrontmatter,

    /// Один маркер --- без закрывающего
    UnclosedFrontmatter,

    /// Пустой slug
    EmptySlug,
}
```

Все ошибки реализуют `std::error::Error` через `thiserror`.
Все ошибки содержат достаточно контекста для диагностики (какое поле, какое значение).

---

## Инварианты

1. `ElementFile.slug` — непустая строка, содержит только `[a-z0-9-]`
2. `ElementFile.frontmatter.frontmatter_type` — всегда производное значение
   (`derive_frontmatter_type`); в файле элемента поля `type` нет
3. `ElementFile.frontmatter.saved_at` — всегда валидная дата ISO 8601
4. `ElementFile.frontmatter.tags` — может быть пустым, но каждый элемент — непустой `CollectionRef`
5. `serialize_element(parse_element(slug, content).unwrap())` воспроизводит семантически эквивалентный content (roundtrip)

---

## Edge cases (должны быть покрыты тестами)

| # | Случай | Ожидаемое поведение |
|---|---|---|
| E1 | Файл без frontmatter (`no dashes here`) | `ElementFileError::NoFrontmatter` |
| E2 | Файл с одним `---` (`---\nyaml without closing`) | `ElementFileError::UnclosedFrontmatter` |
| E3 | Пустой frontmatter (`---\n---`) | `ElementFileError::EmptyFrontmatter` |
| E4 | Frontmatter без `type` | `ElementFileError::MissingRequiredField { field: "type" }` |
| E5 | Frontmatter с `type: unknown` | `ElementFileError::InvalidFrontmatterType { value: "unknown" }` |
| E6 | Frontmatter без `saved_at` | `ElementFileError::MissingRequiredField { field: "saved_at" }` |
| E7 | Frontmatter с `saved_at: "not a date"` | `ElementFileError::InvalidDateTime` |
| E8 | Frontmatter без `Mine Collections` | `tags = vec![]`, не ошибка |
| E9 | `Mine Collections` с не-строковым элементом | `ElementFileError::InvalidTagValue` |
| E10 | Frontmatter с неизвестными полями (`custom_field: value`) | Игнорируются, без ошибки |
| E11 | Body с `---` внутри текста (после frontmatter) | `---` внутри body — обычный текст, не маркер |
| E12 | Unicode в seed и body | Корректная обработка, readable slug сохраняет Unicode |
| E13 | Очень длинный seed (>200 символов) | Slug обрезается до лимитов filename contract |
| E14 | Wikilinks: `[[]]`, `[[ ]]` | Игнорируются (пустые) |
| E15 | Wikilinks: дубликаты `[[a]] text [[a]]` | Один элемент `["a"]` |
| E16 | Roundtrip: parse → serialize → parse | Результат идентичен |
| E17 | Файл только из frontmatter (нет body) | `body = ""`, не ошибка |
| E18 | Пустой slug | `ElementFileError::EmptySlug` |
| E19 | YAML с табами вместо пробелов | `ElementFileError::YamlParse` (YAML не допускает табы) |
| E20 | `saved_at` только дата без времени: `2026-02-26` | Валидно |
