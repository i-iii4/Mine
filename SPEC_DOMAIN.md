# SPEC: domain layer (collection, tag, channel, vault, search)

**Состояние:** реализовано. Источник: PLAN.md, Phase 2. **Сверка с кодом:** 15.11.2026, раздел `domain/vault` и существование названных файлов.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md) | [SPEC_ELEMENT.md](SPEC_ELEMENT.md) | [SPEC_SEARCH.md](SPEC_SEARCH.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md)

Чистые `element/collection/channel/markdown/search/tag/article_audio` находятся
в `mine-core/src/domain`; прежние native-модули их переэкспортируют.
Чистая часть `vault` принимает факты о каталогах, а не читает диск.
Native `VaultLayout` и сканирование остаются в `src-tauri`.
У переносимого ядра нет Tauri, SQLite, файлового или сетевого доступа.

---

## domain/collection

`domain/collection` is the current Mine collection identity module.

Collection membership is stored in `Mine Collections` as quoted Obsidian
wikilinks. Runtime identity is the wikilink target (`CollectionRef`), not a
normalized tag.

### Constants and functions

```rust
const MINE_COLLECTIONS_FIELD: &str = "Mine Collections";

normalize_collection_ref(raw: &str) -> String
collection_ref_from_canonical_value(raw: &str) -> Option<String>
collection_wikilink_value(collection_ref: &str) -> String
render_collections(collections: &[String]) -> String
patch_collections_frontmatter(content: &str, collections: &[String]) -> Result<String, String>
list_collections(pages: &[CollectionPage], memberships: &[Vec<String>]) -> Vec<CollectionCount>
```

### Behavior

- `normalize_collection_ref` trims whitespace, unwraps `[[target]]`, and drops
  an optional wikilink alias after `|`.
- It must not lowercase, kebab-case, collapse spaces, or treat
  `Красивый веб` and `красивый-веб` as the same identity.
- `collection_ref_from_canonical_value` accepts only canonical wikilink string
  values such as `[[Красивый веб]]` or `[[Research|Board]]`.
- `render_collections` writes quoted wikilinks:

```yaml
Mine Collections:
  - "[[Красивый веб]]"
```

- `patch_collections_frontmatter` preserves user-owned `tags` and unknown YAML
  fields while surgically replacing only `Mine Collections`.
- Коллекция существует только как страница с `type: channel` (решение
  пользователя 10.10.2026, [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md),
  К1 и К9). `list_collections(pages, memberships, order)` отдаёт только
  страницы: в порядке коллекций по `collection_order::arrange` и файлу
  `order`, у каждой счётчик элементов, пустая страница со счётчиком 0. Значение `Mine Collections`, цель которого не совпадает ни с
  одной страницей, в список не входит и ни в одном счётчике не считается.
  Части `named_only` (коллекции, которые называют только элементы) больше
  нет (реализовано 10.10.2026, PLAN.md, Phase 44).
- Решение пользователя 24.11.2026, реализовано: ручной порядок берётся из
  `.mine/collection-order.json` правилом `collection_order::arrange`;
  `new_collection_position` и `Channel::update_position` удалены;
  `Channel.position` это место в вычисленном порядке, `Channel.legacy_position`
  и `Channel.page_saved_at` это поля страницы как записаны ([SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_COLLECTION_ORDER.md>), КП4 и КП17; PLAN.md, 51.52).
- `require_collection_pages(selected, with_pages)` в `mine_core::save`: правило
  обоих исполнителей клиппера. Каждая коллекция сохранения должна иметь
  страницу; первая без страницы отказывает с `SaveErrorCode::CollectionNotFound`
  и именем в `SaveError.collection`
  ([SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К7).

## domain/tag

Legacy tag helper retained for one-time migration from old normalized Mine
collection values. Normal runtime collection identity must not use
`normalize_tag`.

Тег — old normalized string wrapper. It is no longer the canonical collection
model.

### Тип

```rust
struct Tag(String);
```

Обёртка над нормализованной строкой. Гарантирует: непустая, нормализованная, <= 60 символов.

### Нормализация

```
normalize_tag(raw: &str) -> String
```

1. Обрезать пробелы по краям (trim)
2. Перевести в нижний регистр (Unicode-aware)
3. Заменить пробелы и `_` на `-`
4. Заменить последовательные `-` на один
5. Убрать `-` с краёв

Примеры:
- `"Web Design"` -> `"web-design"`
- `"  ВЕРСТКА "` -> `"верстка"`
- `"distributed_systems"` -> `"distributed-systems"`
- `"---foo---"` -> `"foo"`
- `"already-valid"` -> `"already-valid"`

### Функции

```rust
Tag::new(raw: &str) -> Result<Tag, TagError>  // normalize + validate
Tag::as_str(&self) -> &str
normalize_tag(raw: &str) -> String
```

### Ошибки

```rust
enum TagError {
    Empty,                    // пустая строка после нормализации
    TooLong { len: usize },  // больше 60 символов после нормализации
}
```

### Edge cases

| # | Случай | Ожидание |
|---|---|---|
| T1 | `""` | TagError::Empty |
| T2 | `"   "` | TagError::Empty |
| T3 | `"---"` | TagError::Empty (после нормализации — пусто) |
| T4 | `"Web Design"` | `"web-design"` |
| T5 | `"ВЕРСТКА"` | `"верстка"` |
| T6 | Строка 100 символов | TagError::TooLong |
| T7 | `"already-valid"` | `"already-valid"` |
| T8 | `"  multiple   spaces  "` | `"multiple-spaces"` |

---

## domain/channel

Канал это страница коллекции (файл `.md` с `type: channel`) и строка
бокового меню. Коллекция существует только как такая страница: название в
`Mine Collections` без страницы каналом не становится и коллекцией не
считается (решение пользователя 10.10.2026,
[SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К1 и
К2).

### Типы

```rust
struct Channel {
    tag: String,               // CollectionRef; physical name kept for API/DB compatibility
    description: Option<String>,
    color: Option<String>,     // hex-цвет, например "#FF5733"
    icon: Option<String>,      // имя иконки
    position: i64,             // ручной порядок в sidebar: меньше значит выше; может быть меньше нуля
    created_at: DateTime,      // из domain::element::DateTime
}
```

### Функции

```rust
Channel::new(tag: &str, created_at: DateTime) -> Result<Channel, ChannelError>
    // место новой коллекции даёт правило порядка collection_order::arrange:
    // страница без записи в файле порядка стоит первой (SPEC_COLLECTION_ORDER.md, КП5)
validate_color(color: &str) -> bool   // hex: #RGB или #RRGGBB
```

### Ошибки

```rust
enum ChannelError {
    EmptyTag,
    InvalidColor { value: String },
}
```

### Поведение

- `Channel::new` derives `tag` via `normalize_collection_ref`, not `normalize_tag`.
- Channel has no separate display title. UI display text is derived from the
  Markdown collection ref / filename target.
- `color` валидируется: `#RGB` или `#RRGGBB` (hex)
- Human filenames such as `Красивый веб.md` remain valid collection pages.
- Collection refs may be URL-encoded for routes, but must not be lowercased or
  kebab-cased as domain identity.

### Edge cases

| # | Случай | Ожидание |
|---|---|---|
| C1 | Пустой тег | ChannelError::EmptyTag |
| C2 | Title не указан | title = collection ref label with first character uppercased |
| C3 | `color: "#FF5733"` | Валидно |
| C4 | `color: "#FFF"` | Валидно (shorthand) |
| C5 | `color: "red"` | ChannelError::InvalidColor |
| C6 | `color: "#GGGGGG"` | ChannelError::InvalidColor |

---

## domain/vault

Чистая логика путей vault. Вычисление путей к файлам, директориям, разрешение конфликтов slug. Без доступа к файловой системе.

### Типы

```rust
struct VaultLayout {
    root: PathBuf,          // папка пространства
    derived_root: PathBuf,  // производный каталог этого Мака, вне пространства
    write_layout: VaultWriteLayout,
    index_path: Option<PathBuf>,
}
```

Производный каталог (индекс, миниатюры, звук статей) лежит вне пространства:
приложение открывает пространство через `with_derived_root` с каталогом
`~/Library/Application Support/com.mine.app/vaults/<vault-id>/`. В самом
пространстве остаётся только синхронизируемая папка `.mine/` (`vault-id`,
`layout.json`, с решения 24.11.2026 и `collection-order.json`, [SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_COLLECTION_ORDER.md>)). `VaultLayout::new(root)` без производного каталога кладёт его
в `root/.mine`. Папка `.arena/` прежних версий читается только для переноса
(`legacy_arena_dir`, `legacy_index_db_path`, `legacy_thumbs_dir`).

### Функции

```rust
VaultLayout::new(root: PathBuf) -> Self
VaultLayout::with_derived_root(root: PathBuf, derived_root: PathBuf) -> Self
VaultLayout::root(&self) -> &Path
VaultLayout::element_path(&self, slug: &str) -> PathBuf       // root/slug.md
VaultLayout::media_path(&self, slug: &str, ext: &str) -> PathBuf  // <папка медиа>/<имя элемента>.ext; в плоском пространстве root/slug.ext
VaultLayout::mine_dir(&self) -> PathBuf                      // root/.mine/
VaultLayout::derived_root(&self) -> &Path                    // производный каталог
VaultLayout::index_db_path(&self) -> PathBuf                 // <derived_root>/indexes/<поколение>/index.db
VaultLayout::thumbs_dir(&self) -> PathBuf                    // <derived_root>/cache/thumbs/
VaultLayout::thumb_path(&self, slug: &str) -> PathBuf        // <derived_root>/cache/thumbs/slug.jpg

// Валидация slug для безопасного использования в путях
validate_slug(slug: &str) -> Result<(), VaultError>

// Чистое разрешение конфликтов slug (без FS)
resolve_slug_conflict(slug: &str, existing: &HashSet<String>) -> Result<String, VaultError>
```

### Поведение resolve_slug_conflict

- Если `slug` нет в `existing` -> `slug`
- Если есть -> `slug (2)`, если и он есть -> `slug (3)`, и так далее
- После `slug (1000)` возвращается `VaultError::SlugConflictExhausted`

### Имя нового элемента: resolve_element_name_conflict

Отдельная функция, и разделение принципиальное. Имя элемента голое
(`Inspora`), а занятые места хранятся как пути относительно корня хранилища и
несут настроенную папку (`Elements/Inspora`). Сравнение голого имени с набором
таких путей не находит ничего никогда.

Именно это ломало веб-клипер: повторный клип уже сохранённой страницы получал
занятое имя и падал на `failed to create element file`. В хранилище пользователя
549 записей из 572 лежали в папке элементов, то есть проверка не срабатывала почти
никогда.

Проверять нужно **оба** места, куда ляжет имя:

- путь элемента — `new_element_slug(name)`, с папкой элементов;
- путь медиафайла — `new_media_stem(name)`, с папкой медиа и голым именем,
  потому что медиа не наследует папку элемента.

Свободным считается только имя, свободное в обоих. `resolve_slug_conflict`
остаётся для сравнения уже готовых slug друг с другом.

### Edge cases

| # | Случай | Ожидание |
|---|---|---|
| V1 | `element_path("sunset-tokyo")` | `root/sunset-tokyo.md` |
| V2 | `media_path("sunset-tokyo", "jpg")` в плоском пространстве | `root/sunset-tokyo.jpg` |
| V3 | `mine_dir()` | `root/.mine/` |
| V4 | `thumb_path("sunset-tokyo")` | `<derived_root>/cache/thumbs/sunset-tokyo.jpg` |
| V5 | `resolve_slug_conflict("slug", {})` | `"slug"` |
| V6 | `resolve_slug_conflict("slug", {"slug"})` | `"slug (2)"` |
| V7 | `resolve_slug_conflict("slug", {"slug", "slug (2)"})` | `"slug (3)"` |
| V8 | `resolve_slug_conflict("slug", {"slug", "slug (3)"})` | `"slug (2)"` (пропуск дыр) |

---

## domain/search

Парсинг поисковых запросов в структурированную форму для route filtering,
lexical search, alias/transliteration expansion и semantic retrieval.

### Типы

```rust
struct SearchQuery {
    text: String,                    // исходный пользовательский текст
    literal_terms: Vec<String>,      // токены для lexical/prefix search
    normalized_terms: Vec<String>,   // lowercase/diacritic-normalized terms
    alias_terms: Vec<String>,        // aliases/transliteration/localized terms
    semantic_text: Option<String>,   // полный запрос для embedding search
    language_hint: Option<String>,   // best-effort script/language hint
    filters: Vec<SearchFilter>,
}

enum SearchMatchKind {
    Exact,
    Prefix,
    Fuzzy,
    Alias,
    Semantic,
}

enum SearchFilter {
    Type(ElementKind),                  // type:media / type:article / type:link / type:channel
    Tag(String),                     // tag:design
}
```

### Функции

```rust
parse_search_query(input: &str) -> SearchQuery
SearchQuery::is_empty(&self) -> bool
SearchQuery::has_filters(&self) -> bool
```

### Синтаксис запроса

```
type:image tag:design sunset tokyo
```

- `type:X` — фильтр по derived element kind. X = media, article, channel; legacy
  aliases image/link/video/file map to media
- `tag:X`: фильтр по коллекции; учитывается только членство в коллекции со
  страницей ([SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К9)
- Всё остальное — свободный текст для lexical + semantic search
- Несколько фильтров одного типа: AND (все должны совпасть)
- Неизвестные фильтры (например `foo:bar`) — трактуются как текст
- Пустой запрос — `SearchQuery { text: "", filters: [] }`
- `language_hint` и alias expansion не являются фильтрами: они влияют на recall
  и ranking, но не должны исключать результаты.
- Semantic query сохраняет исходную фразу целиком, чтобы русский запрос мог
  найти английский контент по смыслу.

### Edge cases

| # | Случай | Ожидание |
|---|---|---|
| S1 | `""` | text="", filters=[] |
| S2 | `"sunset tokyo"` | text="sunset tokyo", filters=[] |
| S3 | `"type:image"` | text="", filters=[Type(Image)] |
| S4 | `"type:image sunset"` | text="sunset", filters=[Type(Image)] |
| S5 | `"tag:design tag:web"` | text="", filters=[Tag("design"), Tag("web")] |
| S6 | `"type:image tag:design sunset tokyo"` | text="sunset tokyo", filters=[Type(Image), Tag("design")] |
| S7 | `"type:unknown"` | text="type:unknown", filters=[] (неизвестный тип — текст) |
| S8 | `"foo:bar"` | text="foo:bar", filters=[] (неизвестный фильтр — текст) |
| S9 | `"  type:image  sunset  "` | text="sunset", filters=[Type(Image)] (пробелы нормализованы) |
