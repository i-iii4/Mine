# Одно имя сущности: элемент

**Состояние:** в коде и тестах сделано всё: Ч1 сделана 24.11.2026, Ч2–Ч4 и Ч6 сделаны 26.11.2026, Ч5 (переезд папки) сделана 26.11.2026, Ч7 (русский текст документов) и Ч8 (конец переходного срока) сделаны 27.11.2026 («Реализация», Ч5 и Ч8); `baseline.json` удалён. Открыта проверка частей с окнами и браузерами (`verify:part`, `verify:built-app`). Источник: решение пользователя 24.11.2026. **Сверка с кодом:** 27.11.2026 для Ч8, рабочая копия `youtube-referer`: `mine-core/src/legacy_names.rs`, `src-tauri/src/bin/native_host.rs`, `src-tauri/src/runtime_protocol.rs`, `src-tauri/src/storage/element_folder.rs`, `extension/popup/lib/legacyNames.ts`, `extension/popup/lib/protocol.ts`; 26.11.2026 для Ч5; для остального 24.11.2026, подсчёт `git ls-files` и чтение названных файлов.

Related documents: [PRINCIPLES.md](</Users/i_iii/Проекты/Личные проекты/local-arena/PRINCIPLES.md>) | [DESIGN_SYSTEM.md](</Users/i_iii/Проекты/Личные проекты/local-arena/DESIGN_SYSTEM.md>), «Словарь сущностей» | [SPEC_VAULT_LIFECYCLE.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_VAULT_LIFECYCLE.md>) | [SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_COLLECTION_ORDER.md>) | [SPEC_AI_ACCESS.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_AI_ACCESS.md>) | [SPEC_CLIPPER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_CLIPPER.md>) | [SPEC_STORAGE.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_STORAGE.md>) | [SPEC_IDENTITY_ROBUSTNESS.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_IDENTITY_ROBUSTNESS.md>) | [SPEC_ICLOUD_CONFLICTS.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_ICLOUD_CONFLICTS.md>) | [SPEC_CLOUD_STORAGE.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_CLOUD_STORAGE.md>) | [SPEC_SYSTEM_RELIABILITY.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_SYSTEM_RELIABILITY.md>)

В этом документе старые имена `card`, `block` и русское «карточка» стоят
только там, где речь о переименовании. Это единственный документ проекта, где
они остаются после работы (ЭН9, исключения).

## Назначение

У одной сущности сейчас четыре имени: «Element» в интерфейсе, «элемент» и
«карточка» в документах, `card` и `block` в коде. Решение пользователя
24.11.2026: имя одно на всех слоях.

1. Русский термин в документах и объяснениях «элемент», английский в
   интерфейсе `Element` (словарь в DESIGN_SYSTEM.md). Исключение словаря
   «внутренние имена кода не переименовываются» для этой сущности отменено.
2. В коде `card` и `block` оба становятся `element`.
3. Слова других продуктов и форматов остаются: `block` в API Are.na,
   `code block` и `HTML block` в Markdown, `block id` (`^id`) Obsidian,
   `display: block` и `blockquote` в CSS и HTML, `YouTube channel` и подобные.
   Сообщения прошлых коммитов не меняются.
4. Папка `Cards/` в пространствах становится `Elements/`: новые пространства
   получают `Elements/`, существующие переезжают один раз.
5. Команды утилиты `mine` (CLI и MCP) переименовываются, вместе с ними
   правится скилл `~/.claude/skills/manim-composer/SKILL.md`.
6. Работа идёт частями по очереди, каждая часть закрывается полной проверкой
   проекта.
7. Не входят: другие внутренние имена словаря (`channel` и `tag` для
   коллекции, `vault` для пространства).

## Что сейчас

Подсчёт 24.11.2026 по отслеживаемым файлам.

- `card` около 19 тысяч раз в 649 файлах кода и сценариев, `block` около
  19,5 тысяч раз в 499 файлах. 113 отслеживаемых файлов со словом в имени,
  из них 7 документов (`SPEC_BLOCK.md` и шесть `SPEC_CARD_*.md`).
- «карточк» 4941 раз в 75 документах, из них 898 в `DEVLOG.md`. Русское
  «блок» 998 раз в 55 документах; в `SPEC_READING_MODE.md` и
  `SPEC_EDITING.md` почти всегда в смысле блока Markdown.
- Часть кода уже называет сущность `element`: `src/lib/createElements.ts`,
  `subject.kind === "element"` в `DeleteWindowParts.tsx`,
  `read_indexed_element_count` в Rust. Видимые строки уже говорят `Element`
  (`src/styles/uiVocabulary.test.ts`).
- В TypeScript слово `element` уже занято DOM: 1782 переменных `element` и
  1048 составных имён (`scrollElement`, `rowElementRef`, `contentElement`),
  почти все означают узел DOM. В 168 файлах рядом стоят DOM-`element` и
  сущность `card` или `block`.
- У сущности два разных перечисления: `BlockType` (значение поля `type` во
  frontmatter: image, article, link, video, file, channel) и `CardKind`
  (выведенная категория показа: article, media, link, channel). Сейчас их
  различает только слово `block` или `card`.
- Слово `block` в коде значит ещё блок Markdown (`src/lib/editing/blocks.ts`:
  `BlockKind`, `BlockContainer`; `AtomicBlock` в `markdown_selection.rs`),
  блок Obsidian (`BlockId` в `note_links.rs`), блок Are.na (`ArenaBlock`),
  раздел интерфейса (`data-card-association-block`) и участок кода в
  комментариях («This block replaces…»).
- Слово `card` значит ещё токен темы shadcn (`--card`, `--card-foreground`,
  `bg-card`, `text-card-foreground`) и вид уведомления (`NotificationCard`,
  `data-notification-card`).
- Пространства пользователя: в `Mine. Очень дляинноеназвание`, `NSFV` и
  `Материлы` есть `Cards/` (834, 97 и 5 записей) и `.mine/layout.json` с
  `"cards": "Cards"`; у двух последних содержимое `layout.json` сейчас в
  iCloud. Хранилище Obsidian `i_iii` плоское (`"cards": ""`), папки `Cards/`
  в нём нет. Ссылок вида `[[Cards/…]]` в прочитанных заметках нет.

## Решение

### ЭН1. Правило

**ЭН1.1.** Сущность в коде называется `element` во всех формах регистра
(`element`, `elements`, `Element`, `ELEMENT`, `element-`, `element_`): в
идентификаторах, именах файлов и папок, строковых ключах, событиях, командах
IPC, таблицах SQLite, атрибутах `data-*`, классах и переменных CSS, ключах
хранения, именах тестов и проверок, командах CLI и инструментах MCP. Каждое
прежнее `card` и `block`, которое называет сущность, заменяется на `element`.

**ЭН1.2. Тип и компонент не называются одним словом `Element`.** В TypeScript
`Element` это глобальный тип DOM, и объявление с этим именем закрывает его в
модуле. Поэтому тип, интерфейс, структура, перечисление, класс и компонент
React называются двумя словами: второе называет форму элемента
(`ElementFile`, `LightElement`, `FeedElement`, `ElementRow`). Правило одно для
Rust и TypeScript: типы Rust уходят в TypeScript через Specta под тем же
именем.

**ЭН1.3. Имя не совпадает с глобальным именем платформы.** Новое имя не
совпадает с глобальным именем `lib.dom.d.ts` и `lib.es*.d.ts` (`Element`,
`ElementInternals`, `ElementCreationOptions`, `ElementTagNameMap` и другие) и
с именем, которое экспортирует React или пространство `JSX` (`ElementType`,
`ElementRef`, `ReactElement`, `JSX.Element`). Отсюда `FrontmatterType` вместо
`ElementType` и `ElementFileRef` вместо `ElementRef` (ЭН4). Проверяет ЭН9.

**ЭН1.4. Переменная `element` значит элемент Mine.** Значение сущности в
переменной, параметре и поле называется `element` или `elements` без
приставки, как сейчас `block` и `card`. Это возможно, потому что ЭН2 убирает
слово `element` из своих имён DOM.

**ЭН1.5. Свои значения, которые не сущность, получают точное слово.** Раздел
интерфейса называется `section`, группа `group`, участок кода в комментарии
по своей роли («this rule», «this config object»), вид уведомления `Notice`.
Примеры в ЭН4.

### ЭН2. DOM, HTML, React и синтаксические деревья

**ЭН2.1.** В своих именах проекта слово `element` не означает узел DOM,
элемент HTML или SVG, элемент React и узел дерева hast или mdast. Эти значения
называются так:

| Значение | Имя в своём коде | Пример |
|---|---|---|
| Значение узла DOM | `node` или роль со словом `Node` | `scrollElement` → `scrollNode` |
| Ссылка React на узел | роль со словом `NodeRef` | `rowElementRef` → `rowNodeRef` |
| Функция о типе DOM | `DomElement` одним блоком | `isElement` → `isDomElement` |
| Свойства тега HTML | `Tag` | `ElementProps` → `TagProps` |
| Элемент React | `jsx` или роль | `const element = <X />` → `const content = …` |
| Узел hast | `hastNode` или роль | `hastElementsNamed` → `hastNodesNamed` |

Где `node` в той же области уже значит узел графа или hast, узел DOM
называется своей ролью (`canvas`, `container`, `button`) или `domNode`.

**ЭН2.2. Имена платформы и библиотек не меняются.** `HTMLElement`,
`document.activeElement`, `createElement`, `parentElement`,
`elementFromPoint`, `scrollIntoView({ block })`, `ResizeObserverSize.blockSize`,
`toBeEmptyDOMElement`, `React.ReactElement`, `JSX.Element`, тип hast
`Element` и `ElementContent`. Их узнают по месту объявления: оно вне проекта
(`node_modules`, `lib.*.d.ts`). Проверка ЭН9 смотрит именно на это, а не на
написание.

**ЭН2.3. Комментарии и тексты.** В английских комментариях кода узел DOM
называется «DOM node», «node» или своей ролью, элемент HTML с уточнением
(«HTML element»). Так же в `swipe_gesture.rs` и `frame_context_menu.rs`:
«a page node that scrolls sideways». Автоматическая проверка смысла в
комментариях невозможна, правило держит чтение при ревью.

**Почему так, а не приставка у сущности.** Приставка (`MineElement`,
`mineElement`) удлиняет около 38 тысяч имён и расходится с уже принятыми
`createElements`, `kind: "element"` и строками интерфейса. Переименование
DOM-значений меньше (около 2800 имён), механическое и проверяется
компилятором: тип узла DOM и тип элемента Mine несовместимы, поэтому
перепутанная переменная не собирается. После этого в коде Mine слово
`element` значит одно.

### ЭН3. Слова других продуктов и форматов

Остаются как есть. Каждое стоит в списке ЭН9 с образцом и причиной.

| Слово | Где | Как отличить |
|---|---|---|
| блок Markdown | редактор, чтение, Obsidian | уточнение перед словом |
| `block` Are.na | `src-tauri/src/import/` | уточнение `arena` |
| `block` CSS и DOM | стили, классы, `scrollIntoView` | образец CSS или DOM |
| `blockquote` | HTML и Markdown | одно слово, не делится |
| токен shadcn `card` | `global.css`, классы | точный список токенов |
| `block_on` | Rust, `futures` | объявлено вне проекта |

- **Блок Markdown, Obsidian и редактора.** В своих именах проекта слово
  `block` в этом смысле стоит только с уточнением прямо перед ним: `code`,
  `markdown`, `html`, `math`, `quote`, `mermaid`, `editor`, `obsidian`
  (`CodeBlock`, `data-code-block`, `data-editor-block`). Имена без уточнения
  получают его: `BlockKind` и `BlockContainer` в `src/lib/editing/blocks.ts`
  становятся `EditorBlockKind` и `EditorBlockContainer`, сам файл
  `editorBlocks.ts`; `AtomicBlock` → `AtomicMarkdownBlock`; `BlockId` в
  `note_links.rs` → `ObsidianBlockId`. Тогда сущность и блок Markdown больше
  не путаются, как сейчас путаются `BlockKind` редактора и `BlockType`
  сущности.
- **Are.na.** `ArenaBlock`, адреса API Are.na и поля его ответа остаются.
  Переменная со значением `ArenaBlock` называется `arena_block`, а не `block`.
- **CSS и DOM.** `display: block`, `inline-block`, логические свойства
  (`margin-block`, `padding-block-start`, `block-size`), класс Tailwind
  `block` в списке классов, ключ `block` в `ScrollIntoViewOptions`.
- **Данные других сайтов в образцах тестов.** Поле `card` в данных X (так X
  называет превью ссылки в посте) в `extension/lib/x*.live.test.json` и
  `x*.fixtures.json`, адреса `pbs.twimg.com/card_img/`, `shopify-block`
  разметки Shopify.
- **shadcn.** Токены темы `--card`, `--card-foreground`, их отображения
  `--color-card`, `--color-card-foreground` и утилиты от них (`bg-card`,
  `text-card-foreground`, `border-card`) это имена shadcn: компоненты,
  которые ставит `bunx shadcn add`, ссылаются на них. Свои токены Mine со
  словом (`--radius-card`, `--card-lift`, `--card-frame-*`) переименовываются
  (ЭН4).

### ЭН4. Карта имён

Правило подстановки: в составном имени `card`, `cards`, `block`, `blocks` в
смысле сущности заменяются на `element`, `elements` с тем же регистром и
разделителем. Таблицы ниже называют случаи, где подстановка даёт столкновение
или неточное имя; остальное следует правилу без перечисления.

**Типы Rust и TypeScript.**

| Было | Стало | Основание |
|---|---|---|
| `Block` | `ElementFile` | ЭН1.2: разобранный `.md` |
| `ParsedMarkdownBlock` | `ParsedElementFile` | это сущность, не Markdown |
| `BlockError` | `ElementFileError` | ошибка разбора файла |
| `BlockType`, `block_type` | `FrontmatterType`, `frontmatter_type` | ЭН1.3 |
| `CardKind`, `card_kind` | `ElementKind`, `element_kind` | подстановка |
| `derive_card_kind` | `derive_element_kind` | подстановка |
| `CardFileRole` | `ElementPictureRole` | роль файла картинки |
| `CardKey` | `ElementFileKey` | устройство и inode файла |
| `CardRef` | `ElementFileRef` | ЭН1.3: `ElementRef` React |
| `CardTarget` | `ElementDropTarget` | куда ложится перенос |
| `Card` в `card_associations.rs` | `AssociationCandidate` | ЭН1.2 |
| `CardView` | `ElementView` | `full` или `peek` |
| `PreviewCard` | `PreviewElement` | подстановка |

Про `FrontmatterType`: его значения это значение поля `type` во frontmatter,
которое комментарий в `mine-core/src/domain/block.rs` называет «legacy source
metadata». Имя `ElementType` занято React, а пара `ElementType` и
`ElementKind` различалась бы только синонимом.

**Компоненты и модули интерфейса.**

| Было | Стало |
|---|---|
| `Card` (`Card.tsx`) | `FeedElement` (`FeedElement.tsx`) |
| `MeasureCard` | `MeasureFeedElement` |
| `CardPeek`, `CardRow`, `CardHoverMenu` | `ElementPeek`, `ElementRow`, `ElementHoverMenu` |
| `CardViewMenu`, `CardMenuPanel`, `CardPointMenu` | `ElementViewMenu`, `ElementMenuPanel`, `ElementPointMenu` |
| `DeleteBlockDialog`, `RenameBlockDialog` | `DeleteElementDialog`, `RenameElementDialog` |
| `NotificationCard` | `NoticePanel` |
| `src/lib/card*.ts`, `blockDrag.ts`, `blockIdentity.ts` | `src/lib/element*.ts`, `elementDrag.ts`, `elementIdentity.ts` |
| `src/lib/editing/blocks.ts` | `src/lib/editing/editorBlocks.ts` (ЭН3) |
| `src/test/blocks.ts` | `src/test/elements.ts` |

`NoticePanel` по образцу `IndexErrorsNotice` и `VaultConflictsNotice`: это
общий вид уведомления, а не элемент. `FeedElement`: компонент рисует элемент
в ленте (`Grid.tsx`, `EdgeStatesSection.tsx`, страницы `src/dev/`), имя
`ElementTile` спорило бы с плитками медиа (`NormalizedFeedPreviewTile`).

**Файлы Rust.** `mine-core/src/domain/block.rs` → `element.rs`,
`card_association.rs` → `element_association.rs`,
`src-tauri/src/commands/blocks.rs` → `elements.rs`,
`storage/block_queries.rs` → `element_queries.rs`,
`storage/card_associations.rs` → `element_associations.rs`,
`src-tauri/src/domain/block.rs` → `element.rs`.

**Команды IPC** (21, все в `src-tauri/src/commands/`, вызовы в
`src/lib/commands.ts`): `create_block` → `create_element`, `get_block` →
`get_element`, `delete_block`, `delete_blocks` → `delete_element`,
`delete_elements`, `prepare_delete_block`, `prepare_delete_blocks` →
`prepare_delete_element`, `prepare_delete_elements`, `list_grid_blocks` →
`list_grid_elements`, `search_grid_blocks` → `search_grid_elements`,
`merge_blocks` → `merge_elements`, `rename_block_file` →
`rename_element_file`, `check_block_rename` → `check_element_rename`,
`set_blocks_membership` → `set_elements_membership`,
`create_media_asset_card` → `create_media_asset_element`,
`remove_media_asset_from_card` → `remove_media_asset_from_element`,
`list_card_associations` → `list_element_associations`, `answer_card_tabs` →
`answer_element_tabs`, `begin_card_drag`, `update_card_drag`,
`end_card_drag` → `begin_element_drag`, `update_element_drag`,
`end_element_drag`, `first_card_marker_pending` →
`first_element_marker_pending`, `complete_first_card_marker` →
`complete_first_element_marker`.

**События.** `block:added`, `block:renamed`, `block:removed` →
`element:added`, `element:renamed`, `element:removed`; `block-deleted` →
`element-deleted`; `card-drag-over`, `card-drag-drop`, `card-drag-view` →
`element-drag-*`; `card-tabs-confirm` → `element-tabs-confirm`; `card-open`
→ `element-open`; отметка запуска `first_cards_painted` →
`first_elements_painted`. Идентификаторы узлов графа `card:<slug>` →
`element:<slug>`.

**Индекс SQLite.** Таблицы `blocks` → `elements`, `block_tags` →
`element_tags` (`tags` остаётся по п. 7), `blocks_fts` → `elements_fts`;
столбцы `block_id` → `element_id`, `block_type` → `frontmatter_type`,
`card_kind` → `element_kind`, `block_count` → `element_count`; индексы
`idx_blocks_*`, `idx_block_tags_*`, `idx_search_chunks_block` →
`idx_elements_*`, `idx_element_tags_*`, `idx_search_chunks_element`;
триггеры `blocks_ai`, `blocks_ad`, `blocks_au`, `projection_blocks_*`,
`projection_block_tags_*` по тому же правилу. Это новая схема 12 и новое
поколение `schema-12-semantics-1` ([SPEC_STORAGE.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_STORAGE.md>),
«Поколения и восстановление индекса»; SPEC_SYSTEM_RELIABILITY.md, IDX-01 и
IDX-06): база строится заново из исходников, прежнее поколение уходит по
общему правилу уборки. Превью медиафайла в `cache/thumbs/` названо по
медиафайлу и не перестраивается. Превью элемента названо по его пути
(`cache/thumbs/<путь элемента>.jpg`, уровни и плитки рядом), и строка индекса
называет эти файлы в `preview_manifest`: при переезде папки они едут вместе с
элементом (ЭН7.4, шаг 5).

**Атрибуты, CSS, хранение.** `data-block-slug` → `data-element-slug`,
`data-card-*` → `data-element-*`, `data-test-card` → `data-test-element`,
`data-card-association-block` → `data-element-association-section`
(ЭН1.5), `data-notification-card` → `data-notice-panel`. Переменные CSS
`--radius-card`, `--card-lift*`, `--card-frame-*`, `--card-hover-overlay`,
`--card-wash-fade`, `--card-content-pad`, `--spacing-card-row`,
`--spacing-card-thumb*`, `--graphic-card-focus-*` → `--radius-element`,
`--element-lift*` и так далее; утилиты Tailwind от них (`rounded-card`,
`h-card-row`, `pl-card-thumb-inset`) меняются вместе с токенами. Ключи
хранения и файлы на диске в ЭН5.

**Сценарии и проверки.** `scripts/card-drag-scroll-audit.mjs`,
`card-open-audit.mjs`, `card-peek-motion-audit.mjs`,
`clipper-card-render.mjs`, `editing-card-lists.mjs` → те же имена с
`element`; команды `test:card-drag-scroll`, `test:card-peek-motion`,
`test:card-open` → `test:element-drag-scroll`, `test:element-peek-motion`,
`test:element-open`; строки в `scripts/browser-audits.mjs`,
`scripts/verify-commands.mjs` и `scripts/fixtures/reliability/registry.json`
меняются вместе с ними. Данные тестов (`alpha-card`, `Cards/Note.md`) тоже
код и меняются по правилу; прежнее имя папки остаётся только в тестах
модулей прежних имён (ЭН6).

**Документы.** `SPEC_BLOCK.md` → `SPEC_ELEMENT.md`, `SPEC_CARD_ASSOCIATIONS.md`,
`SPEC_CARD_MEDIA_GEOMETRY.md`, `SPEC_CARD_MERGE.md`, `SPEC_CARD_PEEK.md`,
`SPEC_CARD_STATES.md`, `SPEC_CARD_UNIFIED.md` → `SPEC_ELEMENT_*.md` с тем же
окончанием. Все ссылки на них в документах и комментариях кода меняются в той
же правке.

### ЭН5. Данные на диске, в настройках и в протоколах

Правило: **новое имя пишется, прежнее читается.** Чтение прежнего имени живёт
в модуле прежних имён (ЭН6) и не удаляется: данные, записанные прежней
версией, могут лежать годами. Запись прежнего имени рядом с новым была нужна,
пока прежнюю версию мог читать другой процесс. Она жила до конца переходного
срока и ушла с частью Ч8 27.11.2026 (ЭН6.3).

| Что | Где | Новое имя | Как читается прежнее |
|---|---|---|---|
| Папка элементов | пространство | `Elements/` | переезд, ЭН7 |
| Ключ раскладки | `.mine/layout.json` | `elements` | `cards`, ЭН5.1 |
| Копия раскладки | `vaults/<id>/space-layout.json` | `elements` | `cards` |
| Открытый элемент вкладки | `windows.json` | `open_element` | `open_card` |
| Пометка онбординга | `space-onboarding.json` | `had_elements` | `had_cards` |
| Пометка первого элемента | `vaults/<id>/` | `first-element.json` | `first-card.json` |
| Скругление элементов | `localStorage` | `mine.elementRadius` | `mine.cardRadius`, ЭН5.2 |
| Вид открытого элемента | `localStorage` | `mine.detail.elementView` | `mine.detail.cardView` |
| Запрос сохранения | протокол клиппера | протокол 2, ЭН5.3 | отказ с Ч8 |
| Журнал операции Save | `chrome.storage.local` | поля протокола 2 | поля протокола 1 |
| Журнал записи помощника | `vaults/operations/v1/` | пути с `Elements/` | ЭН5.4 |
| Вывод CLI | `--json` | `contract: 2`, ЭН8 | не читается |
| Отметки запуска | `startup-trace.log` | новые имена | не читается |

- `config.json` 24.11.2026 не содержит ни одного ключа или значения со
  словом (проверено по файлу пользователя и `app_config.rs`). Новые ключи
  получают новое имя сразу.
- Слаги в `cloud-waits.json` и в резервных копиях CLI это запись прошлого:
  журнал ожиданий их считает, а не открывает. Они не переписываются;
  восстановление из резервной копии идёт через ЭН5.4.
- Устаревший `.mine/file-identity.json` в пространствах (не читается с
  13.10.2026, SPEC_VAULT_LIFECYCLE.md, П10) не трогается.

**ЭН5.1. Ключ `layout.json`.** `VaultWriteLayout` получает поле `elements`.
Чтение: `elements`, без него `cards` (`legacy_names::StoredLayout` в модуле
прежних имён ядра, общий код для приложения, помощника, CLI и папки браузера
через WASM). Запись в переходный срок шла с обоими ключами и одним значением,
`{"elements": "Elements", "cards": "Elements", …}`: прежний Mine на другом
Маке и прежнее расширение в режиме папки браузера читают только `cards`, и
без него прежний Mine стал бы писать новые элементы в корень пространства.
С части Ч8 запись идёт с одним ключом `elements`. Раскладка с одним `cards`
(прежний Mine) и раскладка с обоими ключами (переходный срок) читаются
навсегда (ЭН6.2). Оба ключа есть, но расходятся, только после правки руками;
тогда действует `elements`.

**ЭН5.2. Ключи `localStorage`.** При первом чтении настройки в окне: нового
ключа нет, прежний есть — значение пишется под новым ключом, прежний ключ
удаляется. Два окна, сделавшие это одновременно, пишут одно значение.

**ЭН5.3. Протокол клиппера.** Протокол 2 отличается от 1 только именами:
действие `save_element` вместо `save_block`, поле `frontmatter_type` вместо
`block_type`, поле `element_count` вместо `block_count`. В переходный срок
помощник объявлял `save_protocols: [1, 2]` и принимал оба, а расширение
выбирало 1 у помощника без протокола 2 (согласование `negotiateSaveProtocol`,
[SPEC_CLIPPER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_CLIPPER.md>),
«Журнал операции Save и базовый протокол»).

С части Ч8 протокол один, 2, и он же базовый протокол установки и обновлений
(`BASE_SAVE_PROTOCOL`). Помощник объявляет `save_protocols: [2]`, расширение
и фон расширения тоже. Запрос протокола 1 получает отказ с причиной, и ничего
из него не выполняется:

- *Помощник.* Save протокола 1 (`save_block`) и любой запрос с
  `save_protocol: 1`: `ok: false`, `code: "incompatible_protocol"` и текст
  «This Mine extension is from an earlier build and speaks a save protocol
  Mine no longer accepts. Nothing was saved. Close the clipper: the extension
  reloads by itself, then save again.» У Save ещё `outcome: "not_committed"`
  и `terminal_rejected`: клип остаётся у клиппера. Запрос без протокола и без
  Save протокола 1 читается как протокол 2. Поэтому прежнее расширение
  получает ответ на свой запрос состояния, узнаёт из него установленную
  сборку расширения и перезагружается само, когда клиппер закрыт
  (SPEC_CLIPPER.md, К4).
- *Прежнее расширение до части Ч4* не находит в `[2]` своего протокола и
  показывает свой прежний текст «This clipper needs a newer Mine. Open the
  updated Mine and the clipper connects on its own.»: текст прежней сборки
  уже не изменить. Перезагрузка по К4 приводит его к текущей сборке.
- *Новое расширение у помощника без протокола 2* не находит общего протокола
  и называет Mine устаревшим: «This clipper needs a newer Mine…».
- *Виджет протокола 1*, открытый во вкладке до обновления, получает от фона
  «This Mine widget uses an unsupported protocol. Reload the page to open the
  current widget.» Папка браузера (`MineSaveProtocol.validate`) отклоняет
  Save протокола 1 так же, как неизвестный протокол.

Остаются читатели ЭН6.2. Запись журнала Save, которую сделало прежнее
расширение в именах протокола 1, читается в именах протокола 2, и её
проверка или повтор уходит протоколом 2 (`findPendingSave`). Квитанция в
журнале помощника, записанная до части Ч4, отвечает в именах протокола 2.
Отпечаток, который прежняя версия сделала над именами протокола 1, узнаётся
как отпечаток того же запроса, у помощника и у папки браузера.

**ЭН5.4. Путь с прежней папкой.** Одна функция модуля прежних имён ядра,
`moved_element_path(path, layout, exists)`: путь начинается с `Cards/`, папка
элементов пространства `Elements`, файла по пути нет, а файл
`Elements/<остаток>` есть — ответ `Elements/<остаток>`, иначе `None`. Функция
только ищет и ничего не пишет. Ей пользуются все места, которые открывают
сохранённый путь: восстановление вкладки (`open_element`, `scroll_anchor`),
поиск исхода операции Save по журналу помощника и журналу расширения (общее
решение восстановления в `mine-core/src/save.rs`), `mine restore`, слаг в
аргументе CLI и MCP. Без неё операция Save, потерявшая ответ до переезда,
после переезда сочла бы себя незаписанной и создала бы дубль.

### ЭН6. Модули прежних имён и переходный срок

**ЭН6.1.** Прежние имена `card`, `cards`, `block`, `blocks`, `Cards` в коде
стоят только в модулях прежних имён и их тестах:

| Модуль | Кто пользуется |
|---|---|
| `mine-core/src/legacy_names.rs` | ядро, приложение, помощник, CLI, WASM |
| `src/lib/legacyNames.ts` | страница и окно настроек |
| `extension/popup/lib/legacyNames.ts` | клиппер |

В каждом модуле у каждого прежнего имени комментарий: какие данные его
содержат и какой пункт этой спецификации его требует. Код вне модулей
пользуется константами модуля (`LEGACY_ELEMENTS_DIR` для прежней папки
элементов, `LEGACY_LAYOUT_ELEMENTS_KEY` для прежнего ключа раскладки), а не
литералами. Имена констант не содержат прежнего слова: проверка ЭН9 считала
бы его в каждом месте, где константа нужна.

**ЭН6.2. Постоянные читатели.** Чтение прежних имён ЭН5 и переезд папки ЭН7
(случаи А и Г) остаются навсегда: пространство, которое не открывали
несколько лет, переезжает при первом открытии. Это ключи `windows.json`,
`space-onboarding.json`, `first-card.json`, `kept.json` и `localStorage`,
ключ `cards` раскладки, имена протокола 1 в записях журналов Save и в их
отпечатках (ЭН5.3) и `moved_element_path` (ЭН5.4).

**ЭН6.3. Переходный срок.** Начинается с выпуска части Ч5 (ЭН10). Пока он
длится, действуют три вещи, которые нужны только прежним версиям:

1. запись ключа `cards` рядом с `elements` (ЭН5.1);
2. приём протокола 1 помощником и выбор протокола 1 расширением при старом
   помощнике (ЭН5.3);
3. повторный переезд папки `Cards/`, которую создал прежний Mine (ЭН7,
   случай В).

Срок кончается решением пользователя: на всех Маках, где открываются его
пространства, стоит Mine с частью Ч5, и браузеры перезагрузили расширение.
Тогда часть Ч8 убирает эти три вещи. Признаком срока в коде был
`legacy_names::TRANSITION_OPEN` в ядре и его отражение в TypeScript.

**Срок закончен 27.11.2026** решением пользователя довести работу до конца.
Основание: на этом Маке установлен Mine с частью Ч5 и позже; расширение
клиппера в ego lite перезагружено 26.11.2026 до сборки 2026.1126, и журнал
связи показал протокол 2. О других Маках пользователь ответил 25.11.2026, что
их нет («Открытые вопросы»). Если такой Мак найдётся, решение в «Пересмотре».
Часть Ч8 убрала все три вещи и признак `TRANSITION_OPEN`.

### ЭН7. Переезд папки `Cards/` в `Elements/`

**ЭН7.1. Новые пространства.** `DEFAULT_ELEMENTS_DIR = "Elements"` вместо
`DEFAULT_CARDS_DIR` (`mine-core/src/domain/vault.rs`).
`VaultWriteLayout::standard()` создаёт `Collections`, `Elements`, `Media`.
Поле `Elements` раздела `New files` показывает `Elements`.

**ЭН7.2. Кто и когда.** Переезд делает только приложение Mac, как переход
порядка коллекций ([SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_COLLECTION_ORDER.md>),
КП12): после сверки открытия пространства (`index_build_state.ready`) в
потоке открытия, до проходов миниатюр и сверки превью, чтобы они взяли
элементы уже по новым путям, и по событию наблюдателя, когда приходит содержимое `.mine/layout.json` или
в корне появляется папка `Cards/`. Помощник клиппера, CLI и папка браузера
не переезжают: до переезда они пишут туда, куда указывает раскладка, и это
верно. Человек ничего не видит: окна, уведомления и вопроса нет
(SPEC_VAULT_LIFECYCLE.md, сквозной принцип). Причины отказа и пропуска идут в
журнал.

Переезд никогда не задерживает индекс и ленту. Сверка открытия строит индекс
по файлам, как они лежат, в том числе в прежней папке `Cards/`, и не ждёт ни
`layout.json`, ни переезда. Переезд в потоке открытия идёт после этой сверки и
не ждёт iCloud: раскладка в iCloud это случай Е, переезд просит файл и
выходит, а приходом файла его запускает событие наблюдателя, в фоне.
История файлов в той же сверке не читает заметку, содержимое которой в iCloud:
заметка остаётся у неё в списке к чтению, проход индекса скачивает такие
заметки все сразу, а следующий проход истории читает их уже с этого Мака
(SPEC_CLOUD_STORAGE.md, Х24, «Отказ чтения», О3). Разбор случая 27.11.2026 —
в разделе «Проверка на реальных пространствах».

**ЭН7.3. Случаи.** «Цель» это значение `elements` раскладки (или `cards` по
ЭН5.1).

| Случай | Раскладка | На диске | Что делает переезд |
|---|---|---|---|
| А | цель `Cards` | `Cards/`, нет `Elements/` | переименование папки |
| А′ | цель `Cards` | `Cards/`, пустая `Elements/` | то же поверх пустой |
| Б | цель `Cards` | `Cards/` и непустая `Elements/` | ничего, строка в журнал |
| В | цель `Elements` | `Cards/` появилась снова | с Ч8 ничего |
| Г | цель `Cards` | нет `Cards/` | только раскладка |
| Д | другая цель или нет файла | любое | ничего |
| Е | содержимое в iCloud | любое | ждёт файл |
| Ж | `Cards` ссылка или файл | любое | ничего, строка в журнал |

- **А.** Одно `rename(2)` папки `Cards` в `Elements`: атомарно, без чтения
  содержимого, поэтому файлы, выгруженные в iCloud, не скачиваются; iCloud
  получает одно переименование папки, Obsidian одно событие. Вложенные папки
  едут вместе с ней. Пустую `Elements/` заменяет то же `rename(2)`; папка, в
  которой только `.DS_Store`, считается пустой, `.DS_Store` уходит в
  Корзину.
- **Б.** Непустая `Elements/` при цели `Cards` это папка пользователя: Mine
  не кладёт свои файлы в чужую папку и не выбирает имя вроде `Elements 2`.
  Пространство остаётся с `Cards/`; пользователь может указать другую папку в
  `New files`.
- **В.** Был только в переходный срок и ушёл с частью Ч8. Прежний Mine
  другого Мака мог записать новый элемент в `Cards/`, пока iCloud не принёс
  переименование, и переезд переносил такие файлы в `Elements/` по одному.
  С части Ч8 папка `Cards/` в переехавшем пространстве остаётся как есть:
  это папка человека или прежнего Mine, её элементы читаются там, где лежат
  (П3). Доводка переехавшего пространства (ЭН7.5, `settle_moved`) при такой
  папке не идёт: превью её элементов лежат под её именем.
  Рекурсивного удаления в переезде нет нигде.
- **Г.** Пространство с целью `Cards`, но без папки (её не создавали или
  удалили): пишется раскладка с `Elements`, папка появится при первой записи
  (SPEC_VAULT_LIFECYCLE.md, П4).
- **Д.** Цель, выбранная пользователем (`Notes/Clips`, корень, `Cards/Sub`),
  и пространство без `layout.json` не трогаются: имя выбрал человек, а наличие
  папки `Cards/` без раскладки не делает её целью (SPEC_VAULT_LIFECYCLE.md,
  П1). Хранилище Obsidian `i_iii` попадает сюда.
- **Е.** Для записи нужен сам файл, копии этого Мака недостаточно: переезд
  просит iCloud скачать `layout.json` и ждёт его прихода или следующего
  открытия. Так сейчас у `NSFV` и `Материлы`.
- Цель `Cards` записана пользователем руками или осталась от раскладки по
  умолчанию — различить нельзя; обе считаются раскладкой по умолчанию.

**ЭН7.4. Порядок шагов.**

1. Условия: случай А, А′ или Г; корень на месте (`root_guard`,
   SPEC_VAULT_LIFECYCLE.md, П29); в пространстве нет открытого на правку
   элемента с несохранённой правкой; в журнале операций помощника для этого
   пространства нет незавершённых записей (у записи есть `relative_path` с
   прежней папкой). Условие не выполнено — переезд ждёт следующего повода.
2. Межпроцессная блокировка `vaults/<vault-id>/element-folder.lock`
   исключительно (ЭН7.5), затем ворота записи процесса
   (`source_mutation::begin_write`). Условия шага 1 проверяются заново под
   блокировкой.
3. Переименование папки (А, А′).
4. Запись `.mine/layout.json` с новой целью по ЭН5.1 через
   `files::write_atomically_if_unchanged`; сохранённая копия этого Мака
   обновляется (`layout_copy.rs`).
5. Индекс: строки перенесённых файлов получают новый слаг одной транзакцией
   (`UPDATE elements SET slug`, как у переименования, `id` сохраняется);
   лента не перестраивает плитки, потому что `Grid.tsx` ключует их по `id`.
   В той же транзакции пути прежней папки в JSON строк получают новое
   начало: картинки превью и источники плиток в `preview_manifest`, постер
   видео ленты в `feed_playback`, файлы,
   от которых зависит заметка, в `preview_source_stamp` и
   `source_index_state.source_stamp`. Превью этого Мака
   (`cache/thumbs/<прежняя папка>`) едут одним `rename`, а если
   `cache/thumbs/Elements/` уже есть, файл за файлом; файл, место которого
   занято файлом того же имени, удаляется. Ничего не строится заново.
6. Событие вкладкам пространства `element-folder-moved` с прежним и новым
   началом пути. Вкладки переводят открытый элемент, якорь прокрутки и
   выделение; окно сохраняет `windows.json`.
7. Снятие блокировки.
8. Сверка истории файлов (`file_identity::reconcile`): `rename(2)` сохраняет
   физический ключ, поэтому история узнаёт перенос каждого файла
   (SPEC_VAULT_LIFECYCLE.md, П10 и П11) и обычным путём обновляет ссылки с
   полным путём (`[[Cards/x]]` → `[[Elements/x]]`). Нового кода переписывания
   ссылок нет.
9. Строка в журнал: случай, сколько файлов, сколько осталось из-за занятых
   имён.

Сбой на любом шаге оставляет состояние, которое следующий проход доводит:
после шага 3 без шага 4 на диске `Elements/` при цели `Cards` и нет `Cards/`,
это случай Г, он пишет раскладку; после шага 4 без шага 5 индекс находит
переносы обычной сверкой. Если до следующего прохода запись создаст `Cards/`
заново, пространство попадает в случай Б и остаётся с целью `Cards`, а все
элементы читаются из обеих папок. Повтор переезда над переехавшим
пространством ничего не делает.

**ЭН7.5. Запись во время переезда.** Каждый процесс Mac на Rust (приложение,
помощник клиппера, CLI, импорт Are.na) берёт `element-folder.lock`
разделяемо на всё время операции, которая создаёт, правит, переименовывает
или удаляет `.md` элемента: от чтения раскладки до публикации файла. Это
первая блокировка операции, до `build.lock`, `file-identity.lock` и
`collection-order.lock`, поэтому порядок блокировок без циклов. Переезд
держит её исключительно только на шагах 2–7: одно `rename(2)`, одна запись
`layout.json`, одна транзакция индекса и одно событие, без обхода файлов в
случае А. Запись в это время ждёт, а не падает. Без
блокировки запись, которая выбрала путь `Cards/x.md` до переименования,
публиковала бы временный файл в папку, которой уже нет, и сохранение из
клиппера закончилось бы ошибкой.

Внутри приложения команда, которая держит сессию пространства
(`vault_state`) от чтения раскладки до публикации, от переезда уже отделена:
переезд берёт сессию после блокировки. Такая команда блокировку не берёт,
иначе она ждала бы переезд, который ждёт её сессию. Блокировку берут
записи приложения без сессии: правка заметки, задача в тексте, извлечение и
удаление выделенного текста, элемент из медиа, импорт Are.na. Производное
хранилище, в котором нельзя открыть файл блокировки, не держит и переезд:
запись идёт без блокировки, как сохранение идёт без индекса (SPEC_SAVE_CORE.md,
SC2), и журнал это говорит.

Превью элементов строят фоновые проходы приложения со своими списками
элементов: проход миниатюр (`thumb_sweep` при открытии и возврате окна) и
сверка превью. Каждый держит блокировку разделяемо на время одного элемента
и под ней проверяет, что элемент с этим слагом ещё есть в индексе. Переезд
ждёт картинку, которую строят сейчас, и она едет вместе с папкой; элемент,
переехавший после того, как проход взял список, проход пропускает, а не
строит заново по прежнему пути. Картинка из браузера (`save_thumb`) для
слага, которого нет в индексе, не пишется.

Пространство, которое уже переехало (раскладка, в том числе копия этого
Мака, пока содержимое `layout.json` в iCloud, называет `Elements`, прежней
папки нет), но в производном хранилище этого Мака
осталась `cache/thumbs/<прежняя папка>` или в индексе есть пути прежней папки,
при открытии и по событию наблюдателя доводится тем же порядком:
блокировка исключительно, сессия, перенос файлов превью в
`cache/thumbs/Elements/` с удалением дублей, перезапись путей индекса, событие
`vault-changed` (`settle_moved`). Повтор ничего не делает.

Папка браузера (WASM в браузере) и Obsidian блокировку взять не могут. Их
запись в `Cards/x.md` после переименования создаёт `Cards/` заново; файл не
теряется (чтение рекурсивно, SPEC_VAULT_LIFECYCLE.md, П3) и с части Ч8
остаётся в `Cards/`. Поиск исхода их операции идёт через ЭН5.4.

**ЭН7.6. Другой Мак.** Чтение пространства от папок не зависит (П3), поэтому
любой Mine на другом Маке показывает все элементы и после прихода
переименования.

- *Mine с частью Ч5:* приход переименования это внешний перенос папки
  (П11): история этого Мака узнаёт переносы по физическому ключу, индекс
  переводит слаги, восстановление вкладки идёт через ЭН5.4. Сам он переезда
  не делает: раскладка уже говорит `Elements`.
- *Прежний Mine:* в переходный срок читал `cards` = `Elements` (ЭН5.1) и
  писал новые элементы в `Elements/`, а запись до прихода переименования
  попадала в `Cards/` и переезжала по случаю В. С части Ч8 раскладка без
  `cards`: прежний Mine прочёл бы пустую цель и писал бы новые элементы в
  корень пространства. Поэтому Ч8 идёт только после решения ЭН6.3, а Мак со
  старым Mine по «Пересмотру» обновляется до открытия пространств.
- *Два Мака переезжают одновременно:* оба переименовывают одну папку в одно
  имя и пишут одинаковую раскладку. Версии `layout.json` с одинаковыми
  байтами снимаются при проверке конфликтов (`settle`,
  [SPEC_ICLOUD_CONFLICTS.md](</Users/i_iii/Проекты/Личные проекты/local-arena/SPEC_ICLOUD_CONFLICTS.md>),
  ВК5); разных версий быть не может, раскладка зависит только от цели.
- Заметка со ссылкой по полному пути, которую обновили оба Мака, может дать
  конфликт iCloud с одинаковым содержимым; его разбирает ВК8. В пространствах
  пользователя таких ссылок 24.11.2026 нет.

**ЭН7.7. Чего переезд не делает.** Не трогает `Media/`, `Collections/`,
`.obsidian/`, frontmatter и тела заметок (кроме ссылок с полным путём в шаге
8), не переименует файлы, не удаляет ничего рекурсивно и не спрашивает
человека.

### ЭН8. Утилита `mine` и MCP

**ЭН8.1. Новые имена.**

| CLI было | CLI стало | MCP было | MCP стало |
|---|---|---|---|
| `mine card <slug>` | `mine element <slug>` | `card` | `element` |
| `mine cards --collection C` | `mine elements --collection C` | `cards` | `elements` |
| `mine card body` | `mine element body` | `card_body` | `element_body` |
| `mine card set-body` | `mine element set-body` | `card_set_body` | `element_set_body` |
| `mine card set`, `unset` | `mine element set`, `unset` | `card_set`, `card_unset` | `element_set`, `element_unset` |
| `mine card create` | `mine element create` | `card_create` | `element_create` |
| `mine card rename` | `mine element rename` | `card_rename` | `element_rename` |
| `mine card delete` | `mine element delete` | `card_delete` | `element_delete` |

Остальные 10 инструментов (`spaces`, `search`, `collections`,
`collection_create`, `collection_delete`, `collection_rename`, `connect`,
`disconnect`, `merge`, `restore`) имён не меняют; описания всех 19
инструментов и справка CLI говорят «element».

**ЭН8.2. Вывод.** `contract: 2`: поле `cards` списка → `elements`,
`card_kind` → `element_kind`, текст ошибок и справки без прежних слов.
Остальные поля и коды возврата контракта 1 не меняются. Контракт 1 больше не
выдаётся: его читатели это агенты, которые читают вывод заново при каждом
вызове, и скилл, который правится в той же части.

**ЭН8.3. Синонимов нет.** Прежние имена команд и инструментов не остаются ни
на какой срок. Причины:

1. Клиент MCP получает имена из `tools/list` при запуске сервера. Сессия,
   начатая до обновления, держит свой процесс `mine mcp` с прежним
   бинарником и прежними именами до конца; новая сессия видит только новые.
   Сессии, которая видела бы прежние имена у нового сервера, нет.
2. Единственный вызов по имени вне проекта, `mcp__mine__card_create` и
   `mcp__mine__card` в скилле `manim-composer`, меняется в той же части. В
   памяти, `CLAUDE.md`, настройках разрешений Claude Code и конфигурации
   Codex прежних имён нет (проверено 24.11.2026).
3. Синонимы удвоили бы 9 инструментов из 19. Агент видел бы два имени одного
   действия и мог бы выбрать прежнее, и слово вернулось бы в его тексты.
4. Синоним это код с прежним словом и условием удаления, то есть ещё одна
   вещь переходного срока без читателя.

Прежняя команда CLI отвечает как любая неизвестная: код 2 и список команд.

**ЭН8.4. Скилл.** В `~/.claude/skills/manim-composer/SKILL.md`, шаг 2 и шаг 5
раздела «Уборка после завершения»: `mcp__mine__card_create` →
`mcp__mine__element_create`, `mcp__mine__card` → `mcp__mine__element`,
`derive_card_kind` → `derive_element_kind`, «карточка» во всех формах →
«элемент» по ЭН11. Правка скилла идёт по скиллу `skill-creator-helper`
пользователя. Установка нового CLI (`bun run cli:install`) и правка скилла
идут вместе.

### ЭН9. Проверка, которая не даёт слову вернуться

**ЭН9.1. Где.** `scripts/element-naming.mjs` (правило) и
`scripts/element-naming.test.mjs` в `test:scripts`, поэтому проверка входит
в `bun run test` и `verify:core`. Данные проверки в
`scripts/fixtures/element-naming/`: `foreign.json` (ЭН3), `exceptions.json`
(ЭН9.4) и `agreement.json` (прочитанные места проверки согласования, ЭН11.3).
`baseline.json` был там, пока шли части (ЭН9.5).

**ЭН9.2. Что читает.**

- Пути всех отслеживаемых файлов (`git ls-files`): каждый сегмент имени файла
  и папки.
- Содержимое отслеживаемых текстовых файлов: код (`.rs`, `.ts`, `.tsx`, `.js`,
  `.mjs`, `.css`, `.html`, `.json`, `.toml`, `.swift`, `.sh`, `.yml`) и
  документы `*.md`, включая `DEVLOG.md`, `AUDIT_*.md` и `docs/`.
- Не читает: `bun.lock`, `Cargo.lock`, вендорный код (`extension/lib/defuddle.js`
  и вендорные библиотеки в `safari-extension/…/Resources/lib/`: `defuddle.js`,
  `readability.js`, `readerable.js`), двоичные файлы, сборки вне Git.

**ЭН9.3. Правило слова.**

- *Код и английский текст.* Идентификатор и слово делятся на части по
  `camelCase`, `PascalCase`, `snake_case`, `kebab-case`, точкам и слэшам.
  Нарушение: часть `card`, `cards`, `block`, `blocks` в любом регистре.
  `blocking`, `blocked`, `blockquote`, `cardinal` это другие части и
  нарушением не считаются.
- *Русский текст документов.* Нарушение: любая форма слова, включая
  «карточек» и «карточный». Любая форма
  «блок», кроме документов о разметке заметки (`SPEC_READING_MODE.md`,
  `SPEC_EDITING.md`, `SPEC_OBSIDIAN_MARKDOWN_COMPAT.md`,
  `SPEC_OBSIDIAN_WIKILINKS.md`) и сочетаний с уточнением («блок кода»,
  «блок формулы», «блок Markdown», «блок HTML», «блок Mermaid»,
  «блок цитаты»).
- *Разрешено:* образец из `foreign.json`; модули прежних имён и их тесты
  (ЭН6.1); эта спецификация; сама проверка, её тест и её данные
  (`scripts/element-naming.mjs`, `scripts/element-naming.test.mjs`,
  `scripts/fixtures/element-naming/`), которые называют прежние слова по
  назначению; запись `exceptions.json`.

**ЭН9.4. Записи.** Каждая запись `foreign.json` это образец (регулярное
выражение по тексту), при необходимости область путей `files` и причина. Каждая запись `exceptions.json` это файл,
точный фрагмент текста и причина; запись описывает одно место, а не правило.
Целиком исключены только файлы ЭН9.3: эта спецификация, проверка с её
данными и модули прежних имён. Ожидаемые записи
`exceptions.json`: решение в `ARCHITECTURE.md` и запись `DEVLOG.md` о
переименовании, где прежние имена названы как прежние.

**ЭН9.5. Пока идут части.** `baseline.json` хранит число нарушений по файлам
на начало каждой части. Проверка падает, если в файле нарушений больше, чем в
`baseline.json`, если нарушение появилось в файле, которого там нет, и если
нарушений стало меньше, а `baseline.json` не обновлён. Так список только
сокращается. Часть закрывается, когда из `baseline.json` ушли все файлы её
слоя. После части Ч7 файла нет: он удалён 27.11.2026, и с ним ушли сравнение
со счётом и ключ `--update-baseline`. Теперь любое прежнее слово вне ЭН9.3 и
ЭН9.4 даёт отказ (ЭН-Т28).

**ЭН9.6. Смысл DOM в TypeScript.** Та же проверка строит программу
TypeScript по `tsconfig.json` (та, что проверяет `bunx tsc --noEmit`) и для
каждого своего объявления со словом `element` в имени (переменная, параметр,
свойство, функция, тип, интерфейс, класс) смотрит тип через `TypeChecker`:

- тип совместим с DOM `Node`, React `ReactElement` или hast `Element` —
  нарушение ЭН2.1;
- имя объявления совпадает с глобальным именем `lib.*.d.ts` или с
  экспортом `react` и `JSX` — нарушение ЭН1.3;
- объявление вне проекта (ЭН2.2) не проверяется.

**ЭН9.7. Проверка проверки.** Тест первым делом доказывает, что видит то,
что обещает: в заготовленных образцах каждой формы (`FirstCard`, `card_kind`,
`data-card-x`, `--radius-card`, `cards.json`, «открытая карточка»,
`const element: HTMLElement`, `type ElementType`) находит нарушение, а в
образцах ЭН3 (`CodeBlock`, `display: block`, `bg-card`, `ArenaBlock`,
`blockquote`, `scrollIntoView({ block: "nearest" })`) не находит. Каждая
запись `foreign.json` и `exceptions.json` должна совпадать хотя бы с одним
местом, иначе тест называет её устаревшей.

**ЭН9.8. Проверка видимых строк.** `src/styles/uiVocabulary.test.ts`
остаётся: она ловит в видимых строках ещё `channel` и `vault`. Меняется её
вводный комментарий («The old words … stay the names of the code» больше не
верно для `card` и `block`) и примеры в `OLD_WORD` (`data-block-slug` →
`data-element-slug`).

### ЭН10. Части работы

Каждая часть начиналась с обновления `baseline.json` (до конца Ч7) и кончается проверкой
части: `bun run verify:part` и `cargo +1.88.0 check --workspace --all-targets --locked`,
плюс проверки из таблицы. `verify:part` это `verify` без проверок скорости
(`test:rust-speed` и браузерных проверок, отмеченных `speed`): нагрузка
машины двигает их, а смена имён нет. Полный `bun run verify` с проверками
скорости проходит один раз, перед пушем (решение пользователя 26.11.2026).
Между частями зелёно всё, включая `bun run bindings:check` и браузерные
проверки поведения.

Сквозное правило частей: **имя, которое связывает слои одной сборки,
меняется в части своего владельца вместе со всеми читателями.** Команда IPC
меняется в Rust и в `src/lib/commands.ts` сразу; атрибут `data-*` меняется в
компоненте и в браузерных проверках сразу; имя функции WASM меняется в ядре и
в вызовах расширения сразу. Имя, которое связывает разные сборки или лежит на
диске (протокол клиппера, `layout.json`, `localStorage`, CLI), меняется в
своей части по ЭН5. Имена файлов, команд и идентификаторов в документах
меняются в той же части, что код; русский текст документов в Ч7.

| Часть | Объём | Сверх полной проверки |
|---|---|---|
| Ч1 | правило, проверка, имена документов | `bun run test:scripts` |
| Ч2 | ядро и бэкенд | `bun run test:clipper-worker` |
| Ч3 | интерфейс `src/` | — |
| Ч4 | клиппер и сценарии | `bun run verify:built-app` |
| Ч5 | переезд папки | `bun run test:clipper-worker` |
| Ч6 | утилита `mine`, MCP, скилл | вызов `tools/list` установленного `mine mcp` |
| Ч7 | русский текст документов | проверка согласования ЭН11.3 |
| Ч8 | конец переходного срока | `bun run verify:built-app` |

**Ч1. Правило и документы.** Эта спецификация; правило словаря в
`DESIGN_SYSTEM.md`; решение в `ARCHITECTURE.md`; строка в `PLAN.md`; строка
в `CLAUDE.md`; `scripts/element-naming.mjs` с тестами и `baseline.json` всех
текущих нарушений; переименование `SPEC_BLOCK.md` и `SPEC_CARD_*.md` (ЭН4) со
всеми ссылками в документах и комментариях кода. Текст документов не
меняется.

**Ч2. Ядро и бэкенд.** `mine-core/`, `src-tauri/src/`: типы, модули, файлы,
функции, тесты, команды IPC, события, схема 12 и поколение индекса,
`windows.json`, `space-onboarding.json`, `first-element.json` (ЭН5) с
читателями в `mine-core/src/legacy_names.rs`. Затем `bun run bindings:generate`.
В TypeScript только то, чего требует компилятор после новых привязок: имена
сгенерированных типов и полей DTO (`frontmatter_type`, `element_kind`),
строки команд в `commands.ts`, имена событий в подписках, вызовы функций
WASM в расширении. Вместе с командами меняется список команд
`SPEC_INTEGRATION.md`: его читает `src/lib/commandArguments.test.ts`. Не
меняются: протокол клиппера, ключ `layout.json` и папка, CLI и MCP снаружи.

**Ч3. Интерфейс.** `src/`: компоненты, хуки, модули, файлы, атрибуты
`data-*`, переменные CSS и утилиты, ключи `localStorage` (ЭН5.2,
`src/lib/legacyNames.ts`), переименование DOM-значений по ЭН2 и включение
проверки ЭН9.6 для `src/`. Селекторы браузерных проверок в `scripts/`
меняются здесь же.

**Ч4. Клиппер и сценарии.** `extension/`, `safari-extension/` (копия через
`scripts/verify-extension-mirrors.mjs`), протокол 2 (ЭН5.3) в помощнике и
расширении, `extension/popup/lib/legacyNames.ts`, ЭН2 и ЭН9.6 для
расширения; имена файлов сценариев и команд `package.json` (ЭН4) вместе с
`scripts/verify-commands.mjs`, `browser-audits.mjs`, реестром надёжности и
списком команд `CLAUDE.md`.

**Ч5. Переезд папки.** ЭН5.1, ЭН5.4, ЭН7: `DEFAULT_ELEMENTS_DIR`, ключ
`elements`, блокировка `element-folder.lock` во всех процессах записи,
переезд в приложении, событие вкладкам, отказы и строки журнала. Начало
переходного срока.

**Ч6. Утилита `mine`, MCP и скилл.** ЭН8. После слияния части:
`bun run cli:install`, правка скилла, вызов `tools/list` через установленный
`~/.local/bin/mine mcp` по stdio без окна, сверка списка с ЭН8.1.

**Ч7. Русский текст документов.** Все `*.md` проекта по ЭН11; после неё
`baseline.json` пуст и удаляется.

**Ч8. Конец переходного срока.** После решения пользователя (ЭН6.3): запись
ключа `cards`, протокол 1, случай В переезда и `TRANSITION_OPEN` уходят;
читатели ЭН6.2 остаются. Сделана 27.11.2026 («Реализация», Ч8).

### ЭН11. Русский текст документов

**ЭН11.1. Формы.** «Карточка» женского рода, «элемент» мужского
неодушевлённого. Меняется не только существительное, но и всё, что с ним
согласовано: прилагательные, причастия, местоимения, глаголы прошедшего
времени, краткие формы.

| Падеж | Было | Стало |
|---|---|---|
| И. ед. | открытая карточка | открытый элемент |
| Р. ед. | у открытой карточки | у открытого элемента |
| Д. ед. | к открытой карточке | к открытому элементу |
| В. ед. | открыть карточку | открыть элемент |
| Т. ед. | карточкой | элементом |
| П. ед. | в карточке | в элементе |
| И. мн. | карточки автора | элементы автора |
| Р. мн. | пять карточек | пять элементов |
| Д., Т., П. мн. | карточкам, карточками, карточках | элементам, элементами, элементах |

- «карточке» бывает дательным и предложным; падеж решает предлог и глагол
  («к карточке» → «к элементу», «в карточке» → «в элементе»);
- «карточки» бывает родительным единственного и именительным
  множественного («у карточки» → «у элемента», «карточки видны» →
  «элементы видны»);
- местоимения: «она, её, ей, ею» → «он, его, ему, им»; «которая, которую,
  которой» → «который, который, которого или которому или котором»;
- глаголы и краткие формы: «карточка открылась» → «элемент открылся»,
  «карточка видна» → «элемент виден»;
- сочетания через дефис: «карточка-статья» → «элемент-статья»;
- русское «блок» в смысле сущности → «элемент»; род тот же, меняется только
  слово. «Блок кода» и другие блоки Markdown остаются;
- «карточка уведомления», «всплывающая карточка» (вид уведомления, ЭН1.5) →
  «уведомление».

**ЭН11.2. Как делать.** Документ за документом, чтением каждого предложения,
а не одной заменой по всем файлам: падеж «карточке» и «карточки» и
согласованные слова механическая замена не определяет. Имена кода в обратных
кавычках к этой части уже новые (ЭН10).

**ЭН11.3. Проверка согласования.** Поиск типичных ошибок рода рядом со
словом. «Элемент» мужского рода, поэтому правило смотрит на форму слова:

- окончание `-ая`, `-яя`, `-ую`, `-юю` прямо перед любой формой «элемент» —
  ошибка («открытая элемент», «открытую элемента»);
- `-ей` прямо перед «элемент» без окончания — ошибка: мужская форма там
  `-ий` («синей элемент» вместо «синий элемент»);
- `-ой` прямо перед «элемент» без окончания — верный мужской именительный или
  винительный падеж («другой элемент») и не находка;
- `-ой` или `-ей` прямо перед косвенной формой («элемента», «элементу»,
  «элементом», «элементе») или формой множественного числа («элементы»,
  «элементов», «элементам», «элементами», «элементах») — ошибка («другой
  элемента»);
- женский глагол прошедшего времени прямо после («элемент \S+ла»);
- «которая» и «которую» в предложении после «элемент».

Слова с этими окончаниями, которые с «элемент» не согласуются, правило знает
по списку: существительные, которые управляют его родительным падежом
(«слой элемента», «края элемента», «высотой элементов»), местоимение «ней»
(«в ней элемент»), мужское «чей», наречие «сначала», деепричастие «включая».
Остальную находку человек читает: ошибку исправляет, а верное место (обычно
«которая», относящееся к другому существительному) заносит в `agreement.json`
с файлом, точным фрагментом и причиной, как в `exceptions.json` (ЭН9.4).
Проверка идёт по всем `*.md`, кроме файлов ЭН9.3: эта спецификация называет
ошибки как образцы. Она входит в `scripts/element-naming.mjs` отдельной
функцией (`repositoryAgreementFindings`) и в общий отказ проверки. Тест
называет непрочитанную находку и запись `agreement.json`, которая больше ни
с чем не совпадает.

**ЭН11.4. Цитаты решений пользователя.** 91 цитата в кавычках «…» содержит
«карточк». Они меняются так же, как остальной текст. Цитата в документах
Mine записывает решение о продукте, а не формулировку; решение 24.11.2026
прямо требует, чтобы слова не было ни в каких документах. Дословный текст
остаётся в истории Git. Исключение для цитат держало бы слово в 91 месте и
делало бы проверку ЭН9 бесполезной для документов.

**ЭН11.5. `DEVLOG.md` и датированные аудиты.** Меняются, как остальные
документы, вместе с именами кода в них. Читатель ищет по ним код, и прежнее
имя файла или функции ведёт в никуда, а хэш коммита в записи ведёт к
исходному виду. Предложение, которое сообщает только прежнее название
(«раньше `Card …`»), удаляется: это знание есть в Git. Остаётся только
предложение, без прежнего имени которого нельзя прочитать данные (ключ
`cards` в `layout.json`), и оно получает запись `exceptions.json`.

## Проверка по PRINCIPLES.md

- *Контракт первичен:* части Ч2–Ч8 идут по этой спецификации, тесты ниже
  пишутся до кода своей части.
- *Нулевой долг:* прежние имена стоят только в модулях прежних имён с
  названной причиной (ЭН6.1). Временное в них было одно, переходный срок,
  с условием конца; часть Ч8 убрала его 27.11.2026. Остались только
  постоянные читатели ЭН6.2.
- *Типобезопасность:* имена идут из Rust в TypeScript через Specta,
  `bindings:check` между частями; переименование DOM-значений проверяет
  компилятор (ЭН2).
- *Ошибки типизированы:* `ElementFolderMoveError` с вариантами `InCloud` и
  `Io { path, source }`; пространство, которое переезд оставляет как есть
  (случаи Б, Д, Ж), не ошибка, его называет `MoveCase`; ожидание условия
  шага 1 называет `MoveWait`. Всё пишется в журнал, человеку не
  показывается (ЭН7.2).
- *Markdown File First:* переезд переносит файлы, не меняя их, кроме ссылок с
  полным путём по существующему правилу (ЭН7.4, шаг 8).
- *Идемпотентность:* повтор переезда и миграции ключей ничего не меняет
  (ЭН7.4, ЭН5.2).

## Ограничения

- Переезд не различает цель `Cards`, введённую руками, и цель по умолчанию
  (ЭН7.3).
- Папка `Cards/`, которая появится в переехавшем пространстве после части
  Ч8, остаётся на месте: переезд её не трогает (случай В ушёл), элементы
  читаются из неё.
- Пространство с непустой папкой пользователя `Elements/` остаётся с
  `Cards/` (случай Б).
- Смысл слова `element` в комментариях проверяется только чтением (ЭН2.3).
- Сам переезд содержимое не читает, но следующий проход истории файлов
  (шаг 8 и сверка открытия) хочет прочитать каждую перенесённую заметку,
  содержимое которой в iCloud: для истории перенос это смена пути, а
  заметку после смены пути она читает заново (SPEC_VAULT_LIFECYCLE.md, П10,
  П11). В приложении такие заметки скачиваются. С 27.11.2026 их скачивает
  проход индекса, все сразу и не держа индекс, а история читает их со
  следующего прохода; сама история заметку в iCloud не читает. Проверено 26.11.2026 в
  тестовой папке iCloud: 6 выгруженных заметок из 6 запрошены следующим
  проходом, без переезда тот же проход не читает ни одной. У пользователя
  26.11.2026 это 96 заметок `NSFV` и 3 заметки `Материлы`; у
  `Mine. Очень дляинноеназвание` выгруженных заметок нет.
- Ссылка с полным путём на заметку, имя которой единственное в пространстве,
  после шага 8 становится короткой (`[[x]]`): так история пишет ссылку после
  любого переноса. Полный путь `[[Elements/x]]` остаётся у имени, которое
  есть ещё где-то (ЭН-Т23).

## Пересмотр

- Случай Б встретился у пользователя — решить, куда переезжает такое
  пространство.
- Нашёлся Мак, где открываются пространства пользователя и стоит Mine без
  части Ч5. После Ч8 раскладка не несёт `cards`, и такой Mine писал бы новые
  элементы в корень пространства, а его расширение не сохраняло бы ничего.
  Этот Мак нужно обновить до открытия на нём пространств.

## Тесты

Каждый тест падает на коде до своей части.

**Правило (Ч1).**

- ЭН-Т1. Заготовленные образцы каждой формы находятся, образцы ЭН3 не
  находятся (ЭН9.7).
- ЭН-Т2. Устаревшая запись `foreign.json` или `exceptions.json` называется
  (ЭН9.7).
- ЭН-Т3. Новое нарушение в файле вне `baseline.json`, рост числа и
  необновлённое уменьшение дают отказ (ЭН9.5). Действовал до конца Ч7; его
  место занял ЭН-Т28.
- ЭН-Т4. Слово «блок» в `SPEC_EDITING.md` и «блок кода» в любом документе
  не нарушение, «блок» в смысле сущности в `SPEC_CLIPPER.md` нарушение
  (ЭН9.3).

**Ядро и бэкенд (Ч2).**

- ЭН-Т5. Индекс схемы 12 строится в `schema-12-semantics-1` из исходников;
  прежнее поколение не трогается, пока его держит другой процесс. С
  01.12.2026 текущая схема 13, и то же правило держит её тест
  `schema_13_starts_from_the_index_of_schema_12_without_reading_a_note`
  (`storage/db.rs`): поколение своё, поколение схемы 12 не пишется и
  остаётся, пока его держит другой процесс; база схемы 13 начинается с его
  копии (SPEC_STORAGE.md, «Поколения и восстановление индекса»).
- ЭН-Т6. `windows.json` с `open_card` читается, запись идёт с
  `open_element`; `space-onboarding.json` с `had_cards` и `first-card.json`
  читаются.
- ЭН-Т7. Каждая команда `src/lib/commands.ts` зарегистрирована в Rust и
  названа в `SPEC_INTEGRATION.md` (существующий `commandArguments.test.ts`).

**Интерфейс и клиппер (Ч3, Ч4).**

- ЭН-Т8. `mine.cardRadius` = `4` без `mine.elementRadius`: после чтения
  значение 4 под новым ключом, прежнего ключа нет; то же для вида открытого
  элемента (ЭН5.2).
- ЭН-Т9. Ни одного своего объявления со словом `element` типа DOM `Node`,
  `ReactElement` или hast `Element` (ЭН9.6); объявление `type ElementType`
  в проекте даёт отказ.
- ЭН-Т10. С части Ч8 помощник объявляет `[2]`; Save протокола 1 и
  список коллекций протокола 1 получают отказ с причиной и ничего не пишут;
  тот же Save протокола 2 записывается (ЭН5.3, ЭН6.3).
- ЭН-Т11. Новое расширение выбирает протокол 2 у помощника с `[1, 2]` и
  `[2]`, а у помощника с `[1]` и без списка общего протокола нет (ЭН5.3,
  ЭН6.3).
- ЭН-Т12. Запись журнала Save прежнего расширения с полями протокола 1
  находится, читается в именах протокола 2 и повторяется протоколом 2;
  помощник узнаёт её отпечаток (ЭН5.3, ЭН6.2).

**Переезд (Ч5).**

- ЭН-Т13. Случай А: после переезда `Elements/` с теми же файлами и
  вложенными папками, `Cards/` нет, `layout.json` с одним `elements` =
  `Elements` (с Ч8), строки индекса с прежними `id` и новыми слагами, одно
  событие `element-folder-moved`.
- ЭН-Т14. Случай А′ и папка только с `.DS_Store` считаются пустыми.
- ЭН-Т15. Случай Б: ничего не меняется, строка в журнал.
- ЭН-Т16. После конца переходного срока случая В нет: папка `Cards/` в
  переехавшем пространстве остаётся со всеми файлами, их строки индекса на
  месте, повтор ничего не меняет, доводка `settle_moved` не идёт.
- ЭН-Т17. Случаи Г, Д, Ж: Г пишет только раскладку, Д и Ж ничего не меняют.
- ЭН-Т18. Случай Е: `layout.json` без содержимого откладывает переезд, приход
  файла запускает его.
- ЭН-Т19. Сбой после каждого шага ЭН7.4 (внедрённая ошибка) и следующий
  проход дают то же итоговое состояние, что переезд без сбоя.
- ЭН-Т20. Второй процесс держит `element-folder.lock` разделяемо и пишет
  `Cards/x.md`: переезд ждёт; запись, начатая во время переезда, ждёт его
  конца и попадает в `Elements/`. Оба процесса настоящие (помощник и
  приложение в тестовом окружении `scripts/run-with-disposable-home.mjs`).
- ЭН-Т21. Незавершённая запись журнала помощника откладывает переезд.
- ЭН-Т22. `moved_element_path`: восстановление вкладки, исход операции Save,
  `mine restore` и слаг `Cards/x` в CLI находят `Elements/x`; при цели
  `Cards` и при существующем `Cards/x` ответ `None` (ЭН5.4).
- ЭН-Т23. Заметка со ссылкой `[[Cards/x]]` после переезда и сверки истории
  ссылается на `[[Elements/x]]`, остальной текст байт в байт тот же.
- ЭН-Т24. Прежняя раскладка с одним `cards` и раскладка переходного срока с
  обоими ключами читаются ядром нативно и в WASM одинаково и пишутся с одним
  `elements` (общие примеры `save-fixtures.json`).
- ЭН-Т25. Новое пространство получает `Collections`, `Elements`, `Media`.
- ЭН-Т30. После переезда каждый путь превью в индексе называет существующий
  файл в новой папке, `cache/thumbs/<прежняя папка>` нет, сверка превью
  после переезда строит заново 0 превью.
- ЭН-Т31. Проход миниатюр, взявший список до переезда и строящий после него,
  ничего не строит и не создаёт `cache/thumbs/<прежняя папка>`; картинка,
  которую строят во время переезда, задерживает его и едет с папкой.
- ЭН-Т32. Пространство, переехавшее сборкой до исправления (дубли превью в
  прежней папке, пути индекса в ней), при следующем открытии доводится:
  прежней папки превью нет, пути на месте, сверка строит заново 0 превью,
  повтор ничего не меняет.
- ЭН-Т33. Страница просит декодирование элемента, который после записи
  снова ждёт браузера, один раз за сеанс, сколько бы раз ни пришёл
  `derived-preview-pending`; изменённое медиа просится снова. После события
  `element-folder-moved` лента читает строки заново с новыми путями.

**Утилита и MCP (Ч6).**

- ЭН-Т26. `tools/list` отдаёт ровно 19 инструментов с именами ЭН8.1; вызов
  `card` даёт ошибку JSON-RPC `-32602`.
- ЭН-Т27. `mine elements --json` и `mine element --json` отдают
  `contract: 2` с `elements` и `element_kind`; `mine card` отвечает кодом 2.

**Документы (Ч7).**

- ЭН-Т28. `baseline.json` нет, проверка ЭН9 проходит по всему проекту.
- ЭН-Т29. Проверка согласования ЭН11.3 находит заготовленные ошибочные пары
  («открытая элемент», «элемент открылась», «другой элемента», «синей
  элемент») и не находит верные («другой элемент», «слой элемента», «в ней
  элемент»). В документах проекта нет непрочитанной находки, и каждая запись
  `agreement.json` совпадает с находкой и называет причину.

## Реализация

### Ч5. Переезд папки (26.11.2026)

- Ядро: `DEFAULT_ELEMENTS_DIR = "Elements"`; `VaultWriteLayout` читается и
  пишется через `legacy_names::StoredLayout` (ключ `elements`, без него
  прежний; запись обоих ключей, пока `TRANSITION_OPEN`, до части Ч8); функции
  `moved_element_path` и `moved_element_slug`; команда WASM
  `moved_element_path` для папки браузера. Поле `elements` у
  `VaultWriteLayoutDto` и у `detect_layout`.
- Переезд: `src-tauri/src/storage/element_folder.rs` (случаи ЭН7.3, условия
  шага 1, шаги 3–5, блокировка, точки сбоя для тестов) и
  `src-tauri/src/commands/element_folder.rs` (когда: после сверки открытия и
  по событию наблюдателя на `layout.json` и прежнюю папку в корне; шаги 2, 6–9;
  событие `element-folder-moved` с `from` и `to`; строки журнала). Индекс:
  `index::rename_slug` для каждой строки и тот же слаг в
  `source_dependency_names`, `source_index_state`, `search_document_state`,
  `search_chunks`, `wikilinks`, `related_note_links`, `vault_conflicts`, одной
  транзакцией: следующая сверка не читает ни одной заметки заново. В той же
  транзакции пути превью и зависимостей в JSON строк (`rewrite_index_paths`).
  Превью едут папкой `cache/thumbs/<прежняя папка>` одним `rename` или файл за
  файлом (`merge_derived_folder`), в случае В поэлементно с плитками. Проход
  миниатюр (`watcher::handler`) и сверка превью (`commands::preview_reconcile`)
  держат блокировку на элемент и пропускают слаг, которого нет в индексе;
  `save_thumb` не пишет картинку такого слага. Доводка переехавшего
  пространства: `settle_moved` и `needs_settling`, вызов при открытии и по
  событию (`commands::element_folder::settle_space`).
- Открытие не ждёт iCloud (27.11.2026): история файлов
  (`file_identity::reconcile_locked`) пропускает заметку, содержимое которой в
  iCloud, оставляет её в `pending_source_ids` и одним вызовом просит iCloud
  скачать все такие заметки. Тесты
  `file_identity::tests::a_note_in_icloud_stays_pending_and_is_read_once_it_is_here`
  и `element_folder::tests::an_opening_with_notes_and_layout_in_icloud_builds_the_index_then_moves`
  падают на коде до исправления.
- Вкладки: сохранённые вкладки пространства переводят открытый элемент и
  якорь прокрутки (`SavedWindows::follow_element_folder`, `windows.json`);
  страница переводит открытый элемент, сессию редактора, якорь, выделение и
  фокус ленты (`src/lib/elementFolderMove.ts`). Слаг из прежней папки
  находит элемент через `get_element` (открытый элемент и якорь
  восстановленной вкладки), CLI и MCP (`element_slug_now`, в том числе
  `mine restore`), журнал помощника (`save_operations::follow_moved_folder`)
  и журнал папки браузера.
- Блокировка `element-folder.lock`: помощник (весь Save, раскладка
  перечитывается под ней), утилита `mine` (каждая команда записи,
  `resolve_space_for_write`), приложение (ЭН7.5), импорт Are.na.
- Тесты: `storage::element_folder::tests` (ЭН-Т13–Т19, Т21, Т23, Т25 и
  гонка двух описателей блокировки), `legacy_names::tests` (ЭН5.1, Т22),
  `save_operations::tests` (Т22 для журнала помощника), `cli::mutation_tests`
  (Т22 для CLI и `mine restore`, гонка записи CLI во время переезда),
  `tests/native_host_requests.rs` (Т20 с настоящим помощником: Save во время
  переезда ждёт и пишет в новую папку; Save, начатый до переезда, держит его),
  `storage::element_folder::tests` также ЭН-Т30–Т32 (превью следуют, проход
  миниатюр со списком до переезда, картинка во время переезда, слияние в уже
  созданную папку, доводка переехавшего пространства, случай В до части Ч8),
  `windows.rs` (вкладки), `standaloneVault.recovery.test.ts` (Т22 для папки
  браузера), общие примеры `save-fixtures.json` (Т24). Обвязка проверки на
  копии: `src-tauri/tests/element_folder_on_a_copy.rs` (пропускается в
  обычных прогонах).

### Ч8. Конец переходного срока (27.11.2026)

Основание — ЭН6.3, «Срок закончен».

- Ядро: `TRANSITION_OPEN` нет. `StoredLayout` пишет один ключ `elements` и
  читает `cards` навсегда; функция `speaks_save_protocol_1` узнаёт запрос
  протокола 1. Ушла `save_action_of_protocol_2`. Остались таблицы имён
  протокола 1 и перевод `save_protocol_1_to_2` и `save_protocol_2_to_1` для
  журналов и отпечатков (ЭН6.2).
- Помощник (`src-tauri/src/bin/native_host.rs`): запрос протокола 1 получает
  отказ `earlier_extension_refusal` до любого действия; ответы всегда в
  именах протокола 2; `save_protocols: [2]`. `runtime_protocol.rs`:
  `BASE_SAVE_PROTOCOL` = протокол 2. Проверки кандидата установки и
  обновления (`runtime_installation.rs`, `update_activation.rs`,
  `scripts/build-clipper-runtime-manifest.mjs`) требуют протокол 2.
- Расширение: `TRANSITION_OPEN`, `inSaveProtocol` и `hasSaveProtocol1Names`
  ушли из `extension/popup/lib/legacyNames.ts`. `protocol.ts` говорит только
  протоколом 2, у помощника без протокола 2 общего протокола нет.
  `saveProtocol.js` принимает только протокол 2 в папке браузера и в
  рукопожатии виджета. `findPendingSave` читает запись прежней сборки в
  именах протокола 2, и её повтор уходит протоколом 2; `sendToNative` больше
  не переводит ответы.
- Переезд (`src-tauri/src/storage/element_folder.rs`): случая В нет, вместе
  с ним ушли перенос по одному файлу, поле `left` отчёта и поэлементный
  перенос превью.
- Тесты: `legacy_names::tests` (раскладка с одним и с обоими ключами пишется
  с одним `elements`; узнавание запроса протокола 1),
  `runtime_protocol::tests` (протокол 1 отклоняется),
  `native_host` `protocol_tests` (отказ с причиной; квитанция и отпечаток
  прежней сборки), `tests/native_host_requests.rs`
  (`only_protocol_2_saves_and_protocol_1_is_refused_with_its_reason`, ЭН-Т10),
  `element_folder::tests::an_old_folder_that_came_back_after_the_move_stays_where_it_is`
  (ЭН-Т16), `protocol.test.ts` (ЭН-Т11), `saveOperation.test.ts` (ЭН-Т12),
  `legacyNames.test.ts`, `background.messaging.test.ts` (виджет протокола 1),
  общие примеры `save-fixtures.json` (ЭН-Т24: раскладка переходного срока).
- Проверка части в таблице ЭН10 — `bun run verify:built-app`.
- Последний шаг Ч7 (27.11.2026): `baseline.json` удалён, проверка имён идёт по
  всему проекту без него (ЭН9.5, ЭН-Т28). Правило согласования уточнено по
  форме слова (ЭН11.3); из 87 находок прежнего правила осталось 19, все они
  верные и записаны в `agreement.json` с причиной (ЭН-Т29). Тесты: установка
  и обновление отвергают кандидата без протокола 2
  (`runtime_installation::tests` и `update_activation::tests`,
  `a_candidate_without_the_baseline_protocol_2_is_refused`).

## Проверка на реальных пространствах

До выпуска Ч5 переезд проверяется на копиях пространств пользователя вне
iCloud (`Mine. Очень дляинноеназвание`: 834 записи и `.obsidian/`): число
файлов и их байты до и после, раскладка, индекс, вкладка с открытым
элементом. Для поведения iCloud (переименование папки с выгруженными файлами,
приход переименования на другой Мак) нужно отдельное тестовое пространство в
iCloud Drive; создать его в `~/Library/Mobile Documents` решает пользователь.

**26.11.2026, копия `Mine. Очень дляинноеназвание` вне iCloud** (клон APFS,
обвязка `element_folder_on_a_copy.rs`, своё производное хранилище): случай А,
под блокировкой 0,21 с (сборка для отладки). Файлов 2487 до и после, байтов
2 786 116 152 до и 2 786 116 182 после: разница 30 байт это второй ключ
`layout.json`. `diff -r` прежней папки оригинала с `Elements/` копии,
`Media/`, `Collections/` и `.obsidian/` расхождений не находит. Строк индекса
839 до и после, все сохранили `id` под новым слагом. `layout.json`:
`{"elements": "Elements", "cards": "Elements", …}`. Вкладка с открытым
элементом и якорем прокрутки переводится, оба элемента открываются из
индекса и читаются; слаг прежней папки находит элемент. Следующая сверка:
870 заметок без изменений, 0 чтений, 0 записей в индекс.

**26.11.2026, тестовая папка iCloud `Mine — проверка переезда`** (решение
пользователя 25.11.2026; 10 заметок, одна из них во вложенной папке,
страница коллекции, 10 картинок). После выгрузки в iCloud 6 заметок и 3
картинки выгружены с диска (`brctl evict`). Переезд: случай А, 23 файла до и
после, 9 в iCloud до, после переезда и после истории файлов: ни один не
скачан, все на новых путях с теми же inode и размером. Строк индекса 10 до и
после с прежними `id`. iCloud принял переименование: все 23 файла выгружены
после переезда. Открытие пространства находит все элементы; выгруженные
заметки следующий проход истории запрашивает на чтение («Ограничения»).
Папка перенесена в Корзину iCloud Drive.

**26.11.2026, дефект на настоящих данных и его исправление.** Установленная
сборка `5793b4c7` перенесла `Mine. Очень дляинноеназвание` в 20:50:39 UTC
(случай А, 839 элементов), и около 30 секунд лента показывала пустые рамки.
Причина, по журналу `Mine.log`, производному хранилищу и индексу пространства:

1. Папка превью переехала: у `cache/thumbs/Elements/` дата создания 5 августа,
   это прежняя папка. Но строки индекса называли картинки по прежнему пути
   (`"primary_preview_path": "Cards/…jpg"`, 827 строк и после): лента просила
   файлы, которых там уже нет («asset path missing …/thumbs/Cards/…» в
   20:50:39), а сверка превью сочла их пропавшими и в 20:51:06–20:51:33
   построила 708 заново.
2. Проход миниатюр открытия взял список 839 элементов до переезда и шёл
   параллельно с ним. После переименования он не нашёл картинок по прежним
   путям и построил 801 картинку в новой `cache/thumbs/Cards/` (создана в
   20:50:39 UTC): «thumb-gen(sweep): regenerating Cards/…», «801 generated».
   Догадка, что `cache/thumbs/Elements/` появилась раньше переноса превью и
   поэлементный перенос молча ничего не сделал, не подтвердилась: перенос
   прошёл одним `rename`.
3. Уведомление `Preparing previews` пришло поздно: его показывает только
   полная сверка превью, а она ждала в очереди за 80 проходами по одному–
   девяти элементам, которые вызвали события лишних картинок прохода
   миниатюр. Отдельного дефекта в уведомлении нет: без перестроения превью
   этих проходов нет.

4. Сборка с первым исправлением (22:13 UTC) довела пространство:
   «settled (event): … 1321 files moved, 2400 already in place; 851 index
   paths», после чего запросов «asset path missing» в журнале нет. Остались
   46 путей прежней папки в `feed_playback` (постеры видео ленты), которые
   первое исправление не переводило, и петля проходов по одному элементу:
   40–50 в минуту, `list_pending_thumb_upgrades` около 20 в минуту. Петля не
   связана с переездом, переезд её только разогнал: проход, который не смог
   построить превью видео, шлёт `derived-preview-pending`, страница снова
   берёт весь список ожидающих, декодирует те же 35 элементов и пишет их,
   каждая запись ставит проход по своему элементу, он снова не справляется.
   Исправление: страница просит одно декодирование один раз за сеанс на
   каждое состояние медиа (`decodeSignature` в
   `src/lib/thumbUpgradePlan.ts`, SPEC_THUMBNAILS.md, «Нет файла
   миниатюры»); новое или изменённое медиа просится снова. Доводка
   уже переехавшего пространства читает раскладку из копии этого Мака и не
   ждёт содержимое `layout.json` из iCloud; переезд при открытии идёт до
   проходов картинок.

Исправление — шаг 5 и правила прохода превью ЭН7.5 выше. Тесты ЭН-Т30–Т32
падают на коде до исправления. Проверка на копии (клон пространства с прежней
раскладкой, превью построены сборкой с оптимизациями: 792 превью за 63 с):
переезд под блокировкой 0,15 с, папка превью целиком, путей превью в
прежней папке 0, отсутствующих файлов 38 до и 38 после (37 превью, которые не
удалось построить), сверка после переезда построила заново 0. Проверка
доводки на копии пространства и его производного хранилища в нынешнем
состоянии: было 3721 файл в `cache/thumbs/Cards/` и 2867 в
`cache/thumbs/Elements/`, 2148 путей превью в прежней папке; после доводки
прежней папки нет, в новой 4188 файлов, отсутствующих путей 0, 853 значения
индекса переписаны, сверка построила заново 0.

**27.11.2026, пустая лента при открытии `NSFV`.** Сборка `49569c68`, время
UTC. В 16:54:46 пользователь переключился на `NSFV` с прежней папкой
`Cards/` (96 заметок). Лента стояла пустой до 16:56:22, уведомление о ходе
не получило ни одного числа. Догадка, что открытие ждало `layout.json` ради
переезда, не подтвердилась:

1. `startup-trace.log`: `list_grid_elements` и `list_taxonomy_snapshot`
   начались в 16:54:50 и закончились в 16:56:22. Индекс схемы 12 был пустым,
   поэтому обе команды ждали первую сверку (`ensure_vault_fresh`,
   `AwaitFirstGeneration`). `start_vault_sync` и с ним переезд в потоке
   открытия начались только в 16:56:22, после этой сверки. Задержать сверку
   переезд не мог.
2. Время изменения атрибутов (`ctime`) заметок `NSFV` показывает, когда их
   содержимое пришло из iCloud. Время изменения содержимого (`mtime`) у них
   прежнее, то есть заметки никто не переписывал. 92 заметки пришли по одной,
   примерно раз в секунду, с 16:54:51 до 16:56:18, в порядке путей. Так
   перебирает заметки история файлов (`file_identity::reconcile_locked`).
   Она идёт в сверке до прохода индекса и читала каждую заметку из своего
   списка к чтению, а такое чтение скачивает файл и ждёт его. Остальные
   заметки и 3 страницы коллекций проход индекса запросил одним вызовом в
   16:56:19 («requested 6 of 6 new notes») и прочитал за 3 секунды.
3. Раскладка в это время сверку не держала: `.mine/layout.json` читался из
   копии этого Мака (`space-layout.json`), а сам переезд при раскладке в
   iCloud ждёт события и ничего не блокирует (случай Е). Переезд прошёл в
   16:56:22 после первой сверки: «case А, opening», превью папкой целиком,
   сверка превью «checked=96 ready=96 regenerated=0».
4. 3,5 секунды до начала открытия (16:54:46–16:54:50) это чтение выгруженного
   `.mine/vault-id` с ожиданием (`existing_vault_id`, `CloudRead::Wait`):
   `ctime` у `vault-id` 16:54:50. Это правило открытия пространства
   (SPEC_AUDIT_FIXES.md, Д2.1), с переездом оно не связано и этим
   исправлением не меняется.

Почему история держала к чтению 92 заметки, по оставшимся файлам не
установить: в 16:56 она перезаписана. Исправление закрывает любой такой
случай: история не читает заметку в iCloud (ЭН7.2), и при открытии
заметки скачивает проход индекса, все сразу и с числами в уведомлении о ходе.

## Открытые вопросы

- **Есть ли второй Мак, на котором открываются те же пространства?** Ответ
  пользователя 25.11.2026: нет. Срок закрыт 27.11.2026 (ЭН6.3), после того
  как браузер перезагрузил расширение. Если второй Мак со старым Mine всё же
  найдётся, его нужно обновить до открытия пространств («Пересмотр»).
