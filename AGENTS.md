# Mine — локальная альтернатива Are.na для визуального букмаркинга

> Канонический источник инструкций для агентов — `CLAUDE.md`. Этот файл
> (`AGENTS.md`) — его копия для агентов, читающих `AGENTS.md`; при
> расхождении полагайтесь на `CLAUDE.md`.

Десктопное приложение для визуального букмаркинга. Файлы хранятся локально (плоская структура, Markdown + frontmatter), коллекции — это Obsidian-страницы, а membership хранится в `Mine Collections` как wikilinks. Интерфейс — окно в файловую систему. Никакого облака, никакого Electron.

## Required reading

### Всегда

- `PRINCIPLES.md` — **читать первым.** Инженерные принципы, антипаттерны, чеклист
- `ARCHITECTURE.md` — архитектура, компоненты, ключевые решения
- `PLAN.md` — план реализации по фазам
- `DEVLOG.md` — история изменений и принятые решения

### По теме работы

Читать документы, к теме которых относится задача. Первая строка под заголовком каждой `SPEC_*.md` называет её состояние (реализовано, частично, не реализовано, отменено, отложено) и дату последней сверки с кодом. `SPEC_DISPLAY_MODES.md` в список не входит: она не реализована, `GridSwitch`, `useLayoutMode` и `DisplayModeProps` в коде нет.

- [SPEC_SYSTEM_RELIABILITY.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_SYSTEM_RELIABILITY.md>): требования к индексам, проверкам принципов и доставке обновлений; локальная реализация подготовлена, публичная приёмка открыта.
- [Извлечение товарных страниц](/Users/i_iii/Проекты/Личные%20проекты/Mine/SPEC_PRODUCT_EXTRACTION.md): обработчик подтверждённых товаров Shopify, галереи изображений, ограничения и проверки.
- `SPEC_PRD.md` — PRD: модель данных, типы элементов, интерфейс
- `SPEC_USECASES.md` — юзкейсы и сценарии использования
- `SPEC_ELEMENT.md` — спецификация domain/element (эталонный модуль)
- `SPEC_DISPLAY_TITLE.md` — видимый заголовок элемента: body H1 как контент, `frontmatter.title` только как legacy fallback
- `SPEC_DOMAIN.md` — спецификации domain/tag, channel, vault, search
- `SPEC_STORAGE.md` — спецификации storage/db, index, files, thumbnails
- `SPEC_INTEGRATION.md` — спецификации watcher/events, handler, commands
- `SPEC_FRONTEND.md` — спецификация фронтенда: компоненты, типы, IPC, роутинг
- `SPEC_CLIPPER.md` — спецификация расширения браузера: типы сохранений, popup, native messaging
- `SPEC_X_THREADS.md` — реализованный сбор авторской цепочки X, границы полноты и проверки; Save сохраняет превью без дополнительных подтверждений
- `SPEC_SAVE_CORE.md` — общее Rust/WASM-ядро реализовано; контракт операций и открытая реальная приёмка в docs/save-core-acceptance.md, статусы SC0–SC7 в PLAN.md
- `SPEC_GRID.md` — спецификация zero-jank masonry grid: Canvas measureText precomputation, dual-path (native grid-lanes + virtualized JS), детерминистические высоты
- `SPEC_THUMBNAILS.md` — спецификация thumbnail pipeline: two-phase (Rust instant placeholder + WebView async upgrade), event-driven sidebar, виртуализация, поддержка всех форматов расширения через native decoder
- [SPEC_SIDEBAR_STRIP.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_SIDEBAR_STRIP.md>): лента миниатюр строки бокового меню по ширине: полный список элементов коллекции без предела 20, число плиток по ширине ленты плюс одна обрезанная, дорисовка из известного списка без чтения, уровень `micro` 64 px; требования 24.10.2026, реализация в PLAN 50.41
- [SPEC_FEED_DISPLAY.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_FEED_DISPLAY.md>): настройки отображения ленты: кнопка Display, когда виден текст под медиа (`Text Under Media`: `Always`, `On Hover`), части текста (`Text Includes`: `Name`, `Excerpt`, `Author`), порядок (`Sort`), свои у каждого пространства с 29.12.2026 (Д18); реализовано 30.09.2026
- `SPEC_FEED_SCROLL_PERFORMANCE.md` — контракт canvas-feel бесконечной ленты: velocity-aware render runway, окно приоритета, подготовка картинки элемента сразу после монтирования (15.11.2026, предзагрузчик снят), диагностика, проверка `test:feed-images`
- `SPEC_GRID_LAYOUT_READINESS.md` — deterministic live geometry: render-ready gate, committed prefix, skeleton envelope, deep fast-scroll acceptance
- `SPEC_ELEMENT_MEDIA_GEOMETRY.md` — геометрия медиа-элемента: размеры артефакта пишет генератор превью, размеры источника остаются у autoplay/Resolution, кламп пропорции как единственная точка обрезки; видеоэлемент с 30.09.2026 тоже берёт форму постера
- `SPEC_FEED_VIDEO.md` — desktop feed video contract: четыре surfaces, `feed_playback` descriptor, autoplay gating standard/heavy
- `SPEC_GRAPH_VIEW.md` — спецификация Graph View: Canvas force-directed graph на базе решения Longevity Landscape, graph snapshot read model, коллекции/wikilinks/related notes, физика, UX и проверки; панель графа на кнопке Display включает и выключает дополнительные связи, коллекции видны всегда (11.10.2026)
- `SPEC_GROUP_SELECTION.md` — групповое выделение в Grid: marquee/keyboard selection, batch element actions, selection-scoped меню; полное групповое удаление (одно окно, медиа как у удаления одного элемента) решено и реализовано 11.10.2026 (Phase 45, этапы 45.7 и 45.8), живая приёмка за пользователем
- [SPEC_AUDIT_FIXES.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_AUDIT_FIXES.md>): исправления по повторному аудиту 29.09.2026: контракты сохранения исходного текста, записи со сверкой, привязки операций клиппера, каталог находок А2 по А10 и то, что не делаем; этапы 1 по 12 реализованы 30.09.2026 и 01.10.2026 (этап 9: третий аудит по 836a00c, этапы 10, 11, 12: приёмки по 1f2766e, 792e3de, 8cfb1f34), живая приёмка за пользователем
- [SPEC_ELEMENT_UNIFIED.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_UNIFIED.md>): один элемент: вид задаёт только содержимое, два способа отображения (с содержимым и без), положения ленты (`Always`, `On Hover`), своих форматов у ссылки, файла и соцпоста нет; реализовано 06.10.2026; имя файла первой строкой текста элемента без повтора в тексте под ним 05.12.2026 (Е17)
- [SPEC_OPEN_ELEMENT_UNIFIED.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_OPEN_ELEMENT_UNIFIED.md>): открытый элемент это текст заметки в редакторе, медиа стоит на месте своей вставки, вид не зависит от типа; реализовано 13.12.2026
- `SPEC_ELEMENT_STATES.md`: единые состояния элемента (наведение, фокус, выделение) и связи элемента с коллекциями в боковом меню; реализовано 28.09.2026
- [SPEC_ELEMENT_ASSOCIATIONS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_ASSOCIATIONS.md>): вычисляемые связи элементов (тот же автор, тот же сайт, тот же адрес) без записи в файлы, разделы под Related notes в открытом элементе, лента автора, канал YouTube в `author`; правила утверждены 07.10.2026, реализация в Phase 41
- `SPEC_ARTICLE_AUDIO.md` — manual article audio renditions: speech prep, derived audio state, controls. **Функция выключена** (Cargo feature `article-audio` вне `default`, `ARTICLE_AUDIO_ENABLED = false`); процедура включения — в самой спецификации
- `SPEC_TEXT_SELECTION_EXTRACTION.md` — извлечение выделенного текста статьи в отдельный article-элемент и удаление фрагмента из source `.md`
- `SPEC_MEDIA_ASSET_ACTIONS.md` — media-level hover/drag/actions для конкретного local media asset, независимо от frontmatter/body source
- `SPEC_INLINE_MEDIA_EXTRACTION.md` — спецификация перетаскивания inline-изображений из статьи в отдельный элемент с односторонней связью на исходную заметку
- `SPEC_ELEMENT_MERGE.md` — batch Merge для выбранных элементов: reorder dialog, Markdown composition, media reuse, relationship preservation
- `SPEC_IDENTITY_ROBUSTNESS.md` — спецификация укрепления filename-based identity: внешнее переименование, в том числе при закрытом Mine, узнаётся по физическому файлу (устройство, inode, время создания) из истории этого Мака, и Mine исправляет ссылки в заметках; iCloud conflict UX (заменён SPEC_ICLOUD_CONFLICTS.md 11.10.2026), NFC normalization, semantic filename collision suffix — без служебных id во frontmatter
- `SPEC_OBSIDIAN_WIKILINKS.md` — inline media в body как Obsidian wikilink `![[name|alt]]`; один canonical syntax на write, оба syntax на read, render preprocessor в frontend, опциональная migration CLI для legacy элементов
- `SPEC_OBSIDIAN_MARKDOWN_COMPAT.md` — совместимость с обычными Obsidian `.md` без Mine frontmatter: implicit article read-model, optional metadata overlay, no rewrite on read
- [SPEC_NOTE_BODY_CONTENT.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_NOTE_BODY_CONTENT.md>): главный медиафайл элемента в тексте заметки вставкой `![[имя]]` вместо свойства `file`, видео YouTube строкой `![](адрес)` в тексте с проигрывателем на её месте и обложками роликов в `Mine Video Covers`, чтобы заметка читалась в Obsidian; правило главного медиафайла, чтение прежнего вида навсегда, перевод существующих заметок в фоне без пересборки превью, части Ч1–Ч9; решения пользователя 30.11.2026, команда на разработку 01.12.2026; части Ч1 (правила ядра: `primary_media`, `body_embeds`, `note_format.rs`), Ч2 (чтение в бэкенде: `storage/primary_media.rs`, схема индекса 13 в поколении `schema-13-semantics-1`, проверка `scripts/primary-media-readers.mjs`) и Ч3 (интерфейс открытого элемента) реализованы 01.12.2026: читатели бэкенда и интерфейса новые; Ч4 (запись: `build_capture` и остальные писатели ставят файл элемента вставкой через `note_format::in_current_form`) и Ч5 (клиппер: строка ролика у заметки со страницы YouTube, обложки роликов текста в `Mine Video Covers`, запасная обложка `hqdefault.jpg`) реализованы 01.12.2026, существующие заметки остаются в прежнем виде до включения перевода; Ч6 (действия проигрывателя YouTube по ролику строки: `Download Media` ставит файл на место строки, `Delete Embed` убирает строки и обложку, загрузки различаются элементом и номером видео) реализована 01.12.2026; Ч7 (перевод существующих заметок приложением в фоне: `storage/note_format.rs`, `commands/note_format.rs`) реализована 01.12.2026, Ч8 (проверка на копии основного пространства: 374 заметки, шесть условий МТ9.12) прогнана 01.12.2026, Ч9: перевод включён в коде 01.12.2026 (`NOTE_FORMAT_CONVERSION_ENABLED = true`), сборка и установка ждут команды пользователя, копии прежних байт удаляются после приёмки
- [SPEC_READING_MODE.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_READING_MODE.md>): полноценный режим чтения статьи открытого элемента: перенос длинных слов, код в строке, маркер `==…==`, HTML с очисткой, таблицы по правилам Local MD, блоки кода с подсветкой и копированием, Mermaid, выноски Obsidian, формулы KaTeX, сноски, вставки заметок элементом, флажки задач с записью одного знака в `.md`, общие части для будущего редактора; реализован 18.10.2026 (Phase 49), решения В1 по В3 приняты 18.10.2026
- [SPEC_EDITING.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_EDITING.md>): редактирование заметки в открытом элементе в духе Obsidian Live Preview по контрактам редактора Local MD: CodeMirror 6, тело как документ, свойства вне редактора, запись тела со сверкой `body_hash` сразу после правки, внешние изменения и конфликты, таблицы с правкой ячеек, строк и столбцов, меню `[[`, общие элементы с режимом чтения; спецификация и план 18.10.2026 (Phase 50), открытые вопросы ЛВ1 по ЛВ8 за пользователем
- [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_COLLECTIONS_OBSIDIAN_LINKS.md>): коллекции как страницы Obsidian, членство в `Mine Collections` ссылками в кавычках, старые форматы переводит CLI миграции (реализовано); решение 10.10.2026: коллекция существует только как страница с `type: channel`, ссылку на имя без страницы Mine не показывает и не трогает, страницу побочным действием не создаёт, `connect` без страницы отказывает; реализовано 10.10.2026 (Phase 44), живая приёмка за пользователем
- [SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_COLLECTION_ORDER.md>): ручной порядок коллекций в `.mine/collection-order.json` вместо `position` страниц: формат, правило порядка ядра для всех путей (новая и неизвестная коллекция первой), перестановка только файлом, переименование по `saved_at` и истории, разовый переход со старых `position`, слияние версий iCloud; решение пользователя 24.11.2026, реализовано (PLAN 51.52)
- [SPEC_ELEMENT_NAMING.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_NAMING.md>): одно имя сущности `element` на всех слоях вместо `card` и `block`: карта имён, DOM-значения через `node`, слова других продуктов, данные на диске и протокол клиппера 2, переезд `Cards/` в `Elements/`, команды `mine` без синонимов, проверка `scripts/element-naming.mjs`, части Ч1–Ч8; решение пользователя 24.11.2026, реализовано 27.11.2026, переходный срок закончен
- `SPEC_SEARCH.md` — Hybrid Search: FTS5 lexical/alias retrieval, searchable metadata chunks, chunk fuzzy matching, локальные multilingual semantic embeddings (fastembed), deterministic fusion/rerank
- `SPEC_SEARCH_OVERLAY.md` — поиск по элементам: модальный overlay (`Cmd+F`), список результатов с подсветкой первого совпадения, превью-элемент справа; заменяет невидимый грид-фильтр main search
- `SPEC_SETTINGS_WINDOW.md` — окно настроек: боковое меню с поиском по настройкам и клавишам, страницы `General`, `Shortcuts` и по одной на пространство (папки новых файлов, сироты-медиа), выбор компонента по тому, что задаётся, межоконная синхронизация; новое окно 29.12.2026
- [SPEC_COLOR_RULES.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_COLOR_RULES.md>): закон цвета, три роли (зона, высота, сигнал), постоянные и вывод каждого токена единственной палитры; принят пользователем 05.10.2026, проверяется `src/styles/colorLaw.test.ts`
- `SPEC_DISTRIBUTION.md` — production-контракт подписи, доставки, обновлений, диагностики; статус DEFERRED по явному продуктовому решению
- `SPEC_STARTUP_PERFORMANCE.md` — принятый контракт мгновенного запуска: окно и local snapshot образуют отдельный critical path, а клиппер/freshness/preview maintenance выполняются после первого интерактивного кадра
- `SPEC_AI_ACCESS.md` — доступ AI-агентов к материалам: ядро → CLI `mine` → MCP, read-only контракт, JSON-вывод как будущие схемы MCP
- [SPEC_AGENT_CLIP.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_AGENT_CLIP.md>): агент сохраняет страницы расширением: команда `mine clip` со всеми возможностями окна расширения (виды, пространство, коллекции, область снимка, выделенный текст, картинка, предпросмотр), путь команды через помощник в любом браузере на Chromium; реализовано в коде 27.12.2026 (PLAN 51.145)
- `SPEC_ONBOARDING.md` — онбординг: расширение как самостоятельная точка входа, установка расширения без терминала, первый запуск, пустая лента, импорт Are.na
- `SPEC_VAULT_LIFECYCLE.md` — жизненный цикл пространства: раскладка трёх папок и настраиваемые целевые папки, детерминированное правило дублей, перемещения, недоступное пространство, удаление и уборка
- [SPEC_NARROW_WINDOW.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_NARROW_WINDOW.md>): узкое окно и выдвижное боковое меню: лента сужается первой, потом меню, потом меню ложится поверх ленты с полосой 40 px, наименьшая ширина окна равна наименьшей ширине меню плюс 40 px, возврат к ширине последнего перетаскивания; требования 15.10.2026, реализация в Phase 47
- [SPEC_GLASS_ROW.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_GLASS_ROW.md>): стеклянный ряд страницы; отменён решением пользователя 26.12.2026, ряд сплошной всегда.
- [SPEC_GLASS_MENUS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_GLASS_MENUS.md>): стеклянные меню: меню и подменю Mine на странице и в отдельном окне и меню `[[` стеклянные всегда, своё число прозрачности `--glass-menu-seen`, одно с боковым меню окна настроек, оттенки текста с контрастом 4.5:1.
- [SPEC_ELEMENT_PEEK.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_PEEK.md>): окно открытого элемента над правой частью (вид «Peek», строка `Open elements in` окна настроек): размытие ленты под окном, поля 40 px, плашка по наведению, рост окна из элемента и сжатие обратно на пружине стопки, содержимое как в полном виде; требования 23.10.2026, функция продукта по решению пользователя 15.11.2026
- [SPEC_KEYBOARD.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_KEYBOARD.md>): полная карта клавиатурных команд Mine.
- [SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>): уровни движения Full, Minimal и Off: строка `Motion` в `Appearance`, ключ `mine.motion`, системная настройка выбирает Minimal, с клавиатуры всё сразу на всех уровнях, поведение каждой анимации по уровням, окно элемента и просмотр в Minimal, граф и клиппер вне настройки; роли движения (Отклик, Поверхность, Перемещение, Пружина) и их токены, единственный источник времени и кривой; мигание выбранного пункта меню; требования 11.11.2026, решения 12.11.2026 и 13.11.2026, реализация в PLAN 50.86 и 50.88
- [SPEC_TABS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_TABS.md>): вкладки пространств: своя полоса и отдельная страница на вкладку, несколько открытых пространств в одном процессе, сессия между запусками, перестановка и отрыв в новое окно; реализовано 03.10.2026 (этапы Э0 по Э4), живая приёмка за пользователем
- [SPEC_CLIPPER_DRAFTS_REMOVAL.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_CLIPPER_DRAFTS_REMOVAL.md>): удаление черновиков клиппера: клип живёт только в открытом клиппере, журнал операции Save остаётся, уборка старых данных; анализ случая 04.10.2026, контракт и план; реализовано и установлено 04.10.2026, живая проверка пройдена
- `SPEC_CLOUD_STORAGE.md` — хранилище в iCloud: неблокирующий интерфейс, честный прогресс, индикаторы загрузки и индексации, встроенная рекомендация вместо форума
- [SPEC_ICLOUD_CONFLICTS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ICLOUD_CONFLICTS.md>): конфликты синхронизации iCloud по версиям файла (`NSFileVersion`), а не по имени: Swift-помощник, таблица по пути, проигравшая версия в Корзину, уведомление и окно; решено 11.10.2026, живая проверка и реализация 11.10.2026 (Phase 45, этапы от 45.2 до 45.6), живая приёмка за пользователем
- [SPEC_DEEP_AUDIT.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_DEEP_AUDIT.md>): исправления по глубокому аудиту 12.10.2026: почему ошибки повторяются, контракты Н1 по Н14, каталог 130 находок Е1 по Е8, порядок работ, что не делаем; Phase 46, клиппер на X исправлен 13.10.2026, остальное по порядку
- `AUDIT_ACTIVATION.md` — аудит активации: юзер-джорни первой сессии до первой ценности, работы пользователя, вердикты и рекомендации (12.08.2026)
- `AUDIT_VAULT_RESILIENCE.md` — аудит устойчивости хранилищ: полный перебор сценариев структуры/конфликтов/потерь, «сейчас/проблема/целевое» (12.08.2026)
- `AUDIT_PERFORMANCE.md` — аудит производительности всего приложения: 27 проблем в восьми областях, решение по каждой, план исправлений из 13 пунктов и решения пользователя по плану; заменяет аудит 16.04.2026 (15.11.2026)
- `AUDIT_FEED_IMAGES.md` — аудит картинок ленты, которые не успевают появиться при прокрутке: замеры в WebKit, причины, варианты исправления, проверка `test:feed-images` (15.11.2026)
- `AUDIT_CODE_QUALITY.md` — аудит техлида по архитектуре и коду: 28 находок (архитектура, код, минимализм, костыли, обман, документы и проверки), план из 20 пунктов и решения пользователя по плану (15.11.2026)
- [SPEC_MENU_WINDOW.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MENU_WINDOW.md>): все меню в отдельном окне с правилами расположения macOS: перечень 22 меню, правила расположения по решениям пользователя 15.11.2026, общий механизм (описание меню данными, действия и ответы через бэкенд), порядок сообщений по номеру меню вместо таймеров, владелец меню, клавиатура и фокус, закрытые методы, отказ на страницу, приёмка и план по этапам; требования 15.11.2026, этапы 1–4 (дефекты пробы и правила расположения, общий механизм и меню элемента, меню выделения, меню содержимого открытого элемента) и часть этапа 5 (`Display`) реализованы 15.11.2026, этапы 6 и 7 (окно настроек, полоса вкладок) 16.11.2026; стекло меню в окне системным материалом (4.9) 13.12.2026
- [SPEC_OUTSIDE_WINDOW.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_OUTSIDE_WINDOW.md>): наружное окно поверх всего, без клавиатуры и прозрачное для указателя, одно на два случая: окно превью, которому сбоку нет места внутри окна приложения, встаёт снаружи; вид перетаскиваемого элемента виден над полосой вкладок и за окном, элемент принимают полоса и боковое меню любого окна Mine; с 02.12.2026 элемент, брошенный вне окон Mine, открывается в новом окне (ПК4), а брошенный в окно другого пространства копируется туда (ПК9); перечень мест, правила, механизм, отказ, скорость, план по этапам; требования и реализация 16.11.2026, живая приёмка за пользователем
- [SPEC_DRAG_ACTIONS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_DRAG_ACTIONS.md>): что сделает бросок элемента: подпись под видом элемента словами команд (`Connect`, `Open in New Tab`, `Open in New Window`), первый кадр как в ленте, рост до 125 % перед открытием окна и уменьшение до 80 % над целью на пружине, бросок на свободном месте окна Mine открывает новое окно, элемент растёт в новое окно 390 × 640; требования и реализация 26.12.2026
- `AUDIT_MENU_PLACEMENT.md` — исследование правил расположения меню на macOS и рекомендации для Mine, решения за пользователем (15.11.2026)
- `AUDIT_MOTION_LEVELS.md` — аудит анимации для уровней движения Full, Minimal и Off: опись 55 анимаций, набор Minimal, устройство настройки, решения за пользователем (11.11.2026)
- `AUDIT.md` — результаты аудитов кодовой базы (01.03.2026 — первый, 03.03.2026 — повторный), план доработки — Phase 9 в PLAN.md
- `DESIGN_SYSTEM.md` — дизайн-система: токены скруглений, отступов, типографики, правила поведения

## Stack

| Technology | Purpose |
|---|---|
| Tauri v2 | Десктопная оболочка, системные API, файловый доступ; флаг `unstable` для окна без собственной страницы и дочерних страниц окна (полоса вкладок и вкладки, `Window::add_child`) |
| Rust | Бэкенд: файловые операции, индексирование, thumbnails |
| rusqlite | SQLite + FTS5 — поисковый индекс и связи между элементами |
| notify | File watcher — отслеживание изменений в vault |
| image + ab_glyph + imageproc + zune-jpeg | Генерация thumbnails (изображения — resize, статьи — text-to-image); `zune-jpeg` читает размеры JPEG из заголовка до декодирования (SPEC_THUMBNAILS.md, П11) |
| AVFoundation (objc2) + mp4 | Кадр видео для thumbnails через системный декодер в процессе приложения (`storage/system_video.rs`, SPEC_THUMBNAILS.md П12); `mp4` читает размеры видео из заголовка |
| fastembed | Локальные multilingual semantic embeddings для Hybrid Search |
| whatlang | Определение языка текста (article speech prep) |
| ureq | Синхронный HTTP-клиент (импорт Are.na) |
| tiny_http + http-range + url + getrandom + httpdate | Native host: локальный upload-сервер для бинарных файлов, валидация URL, upload-токены, `Retry-After` отказа сайта |
| pulldown-cmark | Ядро сохранения: разбор CommonMark, чтобы примеры в коде не превращались во вставки медиа |
| psl | Ядро сохранения: список публичных суффиксов, сайт файла для cookie и имена без публичного суффикса (SPEC_CLIPPER.md, «Один путь файла со страницы») |
| React 19 | UI-фреймворк |
| react-router | Роутинг страницы вкладки |
| Vite | Сборка фронтенда, HMR |
| react-force-graph-2d + d3-force | Canvas Graph View: force-directed layout, zoom/pan, custom node paint |
| TypeScript | Язык фронтенда |
| TailwindCSS v4 | Стилизация (CSS-first конфигурация) |
| shadcn/ui CLI 4.x | Source-owned дизайн-система: OKLCH-токены, Radix-base компоненты, glass-вариант, `cn()` |
| radix-ui | Текущая headless-основа компонентов Mine (`shadcn info`: `base = radix`) |
| get-nonce | Nonce страницы для стилей, которые библиотеки вставляют под CSP (ARCHITECTURE.md, 078) |
| tauri-plugin-clipboard-manager | Системный буфер обмена (веб-API отказывает при потере фокуса) |
| lucide-react | Иконки (замена ручных SVG) |
| class-variance-authority | Варианты компонентов (CVA) |
| tw-animate-css | CSS-анимации для Tailwind v4 (Dialog, DropdownMenu) |
| @dnd-kit | Drag-and-drop: сортировка каналов, перетаскивание элементов на теги |
| react-markdown + remark-gfm | Рендеринг markdown статьи (конвейер чтения, SPEC_READING_MODE.md) и popup расширения |
| rehype-raw + rehype-sanitize | HTML заметок в статье после очистки по своей схеме (SPEC_READING_MODE.md, Ч4) |
| remark-math + katex | Формулы статьи: `$$` разбирает remark-math, `$…$` своё расширение по правилу Obsidian, рисует KaTeX по требованию (Ч9) |
| lowlight (highlight.js) | Подсветка блоков кода статьи по требованию, классы `hljs-*` (Ч6) |
| pele | Диаграммы Mermaid в статье по требованию: свой рендерер SVG без зависимостей, цвета переменными CSS из токенов темы (Ч7) |
| CodeMirror 6 (`@codemirror/state`, `view`, `commands`, `language`, `lang-markdown`, `autocomplete`) + `@lezer/markdown` | Правка заметки в открытом элементе: Live Preview поверх исходника, грузится через `import()` только при правке (SPEC_EDITING.md) |
| @tailwindcss/typography | Стилизация prose-контента (статьи) |
| Defuddle | Извлечение статей + Markdown-конвертация + YouTube-транскрипты (content script) |
| src/lib/masonryLayout.ts | Кастомный virtualized masonry layout engine |
| src/lib/elementAspect.ts | Политика кадрирования: кламп пропорции элемента `1:2 … 2:1` |
| src/lib/motion.ts | Единственный читатель уровня движения `Full`/`Minimal`/`Off` (`mine.motion`) и системной настройки «Уменьшить движение»: уровень на корне страницы (`data-motion`), время и кривая ролей движения (`roleMs`, `roleEasing`, `springMotion`) и прокрутка для кода (SPEC_MOTION_LEVELS.md, «Роли движения») |
| src/lib/poseMotion.ts + src/lib/cubicBezier.ts | Подъём и уход окна элемента и просмотра изображения в `Minimal` анимациями WAAPI с текущего места; кривая CSS в коде (`cubicBezierCurve`: кривая перемещения пружин в `Minimal`) |
| src/lib/motionInput.ts + motionClasses.ts + sortableMotion.ts | Клавиша или указатель начали движение (`data-motion-key`, пункт нативного меню как клавиша); классы ролей для переходов по состоянию; перестановка списков dnd-kit как Перемещение |
| src/lib/windowLiveResize.ts + src-tauri/src/tabs/live_resize.rs | Край окна в руке: живое изменение размера AppKit событием `window-live-resize` страницам вкладок окна; переход бокового меню через порог идёт тогда на пружине на всех уровнях (SPEC_MOTION_LEVELS.md, С3) |
| src/lib/menuBlink.ts | Мигание каждого выбранного пункта меню 150 мс на всех уровнях перед командой, ровно один раз; меню закрывается, если выбор его не оставляет (решения 13.11.2026 и 21.11.2026; `DropdownMenuItem`); строки меню пространств с полем поиска через `useMenuRowBlink` (решение 15.11.2026); один выбор в меню: пока пункт мигает, другие пункты меню и подменю не выбираются, закрывающееся меню не выбирает ничего (`MenuBlinkScopeContext` из корня `DropdownMenu`, 21.11.2026) |
| src/lib/focusRingLog.ts | Строка `Browser focus ring:` в `Mine.log`, когда у узла в фокусе вычисленный `outline-style: auto`: при приходе фокуса и при отпускании клавиши; тег, роль, `tabindex`, имена data-атрибутов и классы без текста страницы (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента», 21.11.2026) |
| src/lib/pointerLeftPage.ts | Указатель покинул страницу: подсказка, открытая указателем, уходит, как бы быстро он ни ушёл (SPEC_MOTION_LEVELS.md, «Подсказка уходит, когда курсор покинул окно») |
| src/components/CollectionHoverPreview.tsx | Второй вид содержимого окна превью: над названием коллекции в боковом меню сетка до девяти миниатюр, название целиком и число элементов (SPEC_ELEMENT_STATES.md, С7.12) |
| src/hooks/useImagePreviewCommands.ts | Команды при открытом просмотре изображения: какая команда закрывает картинку и в каком порядке идёт движение, передача подложки поиску (SPEC_MEDIA_ASSET_ACTIONS.md, «Команды при открытом просмотре») |
| src/lib/elementTabDrop.ts + src/hooks/useElementDragAcrossWindows.ts + src/components/OpenElementTabsDialog.tsx | Бросок элемента в полосу вкладок создаёт вкладку с этим элементом; группа элементов, подтверждение от 15 вкладок (SPEC_TABS.md, В86, В87) |
| src/lib/dragAction.ts + src/lib/pageDrag.ts + src/lib/dragCaption.ts + src/lib/dragPose.ts + src/lib/dragCaptionPlate.ts + src/lib/elementReports.ts + src/lib/cancelledDragClick.ts + src/lib/dragLanding.ts + src/hooks/useLandingTarget.ts + src/components/DragView.tsx + src/styles/dragView.css + src-tauri/src/domain/drag_action.rs | Что сделает бросок: одно значение `DragAction` для подписи, размера под указателем и самого броска; размер и место вида на одной пружине, подпись от той же позы (`dragPose.ts`), смена слов в одной плашке (`dragCaptionPlate.ts`); место подписи по одной таблице случаев с Rust (`src/lib/dragCaptionPlaces.json`); отпущенный элемент уходит в цель или гаснет на месте (`dragLanding.ts`), строка и поле яркие до конца его движения (`useLandingTarget.ts`) (SPEC_DRAG_ACTIONS.md; ARCHITECTURE.md, 086) |
| src/lib/mergeTiming.ts + src-tauri/src/commands/merge_timing.rs | Замер слияния элементов: одна строка журнала с длительностью каждого шага (SPEC_ELEMENT_MERGE.md, «Замер слияния») |
| src/lib/menuPanel*.ts + src/lib/menuSpec.ts + src/components/MenuSpecView.tsx + src/hooks/usePanelMenu.ts + src/menuPanel/ + src-tauri/src/menu_panel/ | Меню в отдельном прозрачном окне, которое выходит за край окна приложения; режим по умолчанию с 24.11.2026, выбор места меню ключом `mine.menus` без строки в настройках (`src/lib/menuMode.ts`; SPEC_MENU_WINDOW.md, МО33); расположение по правилам macOS, порядок сообщений по номеру меню, меню как данные (`MenuSpec` из Rust) и один компонент отрисовки для окна и страницы; в окне меню элемента, меню выделения, меню содержимого открытого элемента, `Display`, меню пространства, строки коллекции и вкладки (SPEC_MENU_WINDOW.md, этапы 1–7; DESIGN_SYSTEM.md, «Меню в отдельном окне»; ARCHITECTURE.md, 072) |
| src/lib/dragGrowth.ts + src/components/PeekFrame.tsx + src/outsideWindow/DragGrowthPicture.tsx + src-tauri/src/tabs/element_window.rs | Брошенный элемент растёт в новое окно: рисунок окна на странице наружного окна анимациями WAAPI по пружине окна элемента, настоящее окно создаётся невидимым и проступает на рисунке; порядок держит автомат `element_window.rs` (SPEC_DRAG_ACTIONS.md, ДП17–ДП21; ARCHITECTURE.md, 087) |
| src/lib/hoverPreviewPresenter.ts + src/lib/outsidePreviewSource.ts + src/hooks/useElementDragAcrossWindows.ts + src/outsideWindow/ + outside-window.html + src-tauri/src/outside_window/ | Наружное окно поверх всего, без клавиатуры и прозрачное для указателя: окно превью, которому сбоку нет места внутри окна приложения, и вид перетаскиваемого элемента за окном; показ окна превью отделён от намерения и работает одинаково внутри и снаружи; полоса и боковое меню любого окна Mine принимают элемент (SPEC_OUTSIDE_WINDOW.md; ARCHITECTURE.md, 074) |
| src/styles/motionRoles.test.ts | Проверка ролей движения (SPEC_MOTION_LEVELS.md, РД8): ни одного числа времени и кривой вне токенов ролей и исключений, правила уровня только в разделе токенов и местах РД6, токены CSS равны постоянным `motion.ts` |
| src/styles/motionSystem.test.ts | Отношения между значениями движения (SPEC_MOTION_LEVELS.md, «Отношения системы»): по кривой и времени считает долю пути за первый кадр и время основной части пути, сверяет порядок времён, читаемость и `Minimal` не медленнее `Full` |
| src/lib/feedDisplay.ts | Параметры ленты пространства: порядок, когда виден текст под медиа (`elements`, `media`) и части текста элемента (SPEC_FEED_DISPLAY.md, Д32), хранение по `vault_id` (Д18) |
| src/lib/repeatedName.ts | Текст без повтора имени файла: одно правило для строки поиска и плитки ленты (SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»; SPEC_ELEMENT_UNIFIED.md, Е17) |
| ESLint 10 + typescript-eslint | Линтинг фронтенда, клиппера и сценариев `scripts/` |
| Vitest + Testing Library | Frontend-тесты (`bun run test:frontend`) |
| Playwright + pngjs | Browser acceptance gates: Feed, Graph, cold-space, sidebar reorder |
| AVFoundation + native Swift helper | Desktop article audio: генерация через `AVSpeechSynthesizer.write`. Не собирается: feature `article-audio` выключена |

## Structure

```
Mine/
├── src-tauri/                  # Rust-бэкенд (Tauri)
│   ├── src/
│   │   ├── bin/
│   │   │   └── native_host.rs  # Native messaging host для расширения (stdin/stdout JSON)
│   │   ├── native_host_tests/  # Тестовые модули помощника: cloud_tests.rs, e4_tests.rs, picture_file_tests.rs (файл картинки, отказ сайта), page_files_tests.rs (один путь файла со страницы), note_body_tests.rs (файл элемента и ролики YouTube в тексте заметки, обложки роликов), fake_web.rs (поддельный веб-сервер)
│   │   ├── tooling/            # Остальные исполняемые файлы ([[bin]] в Cargo.toml)
│   │   │   ├── mine_cli.rs     # CLI `mine` и MCP
│   │   │   ├── clipper_runtime_install.rs, cli_runtime_install.rs # Установка помощника клиппера и CLI
│   │   │   ├── cold_space_audit.rs # Read-only source + disposable derived acceptance CLI
│   │   │   ├── export_bindings.rs # Rust/Specta → committed TypeScript bindings
│   │   │   ├── localize_remote_media.rs # CLI: найти медиа, оставшееся удалённой ссылкой
│   │   │   ├── migrate_body_to_wikilinks.rs      # Legacy-миграция inline media → wikilinks
│   │   │   ├── migrate_collections_to_wikilinks.rs # Legacy-миграция membership → quoted wikilinks
│   │   │   └── migrate_primary_file_to_wikilinks.rs # Legacy-миграция frontmatter file → wikilink
│   │   ├── main.rs             # Только инициализация Tauri
│   │   ├── lib.rs              # Crate root: модули, feature gate `desktop`
│   │   ├── asset_protocol.rs   # Custom asset:// protocol: async body, respond на main thread, basename fallback
│   │   ├── bindings.rs         # Rust-owned IPC DTO contract для Specta-экспорта
│   │   ├── net.rs              # validate_fetch_url и сетевые утилиты (native host, импорт)
│   │   ├── markdown_selection.rs # Выделение в отрисованном тексте статьи: байты исходника, диапазоны Delete Text
│   │   ├── util.rs             # Общие утилиты приложения и native host
│   │   ├── check_screen.rs     # Экран для окон проверок: встроенный, иначе основной
│   │   ├── test_log.rs         # Только для тестов: перехват журнала
│   │   ├── app_config.rs       # Единственный владелец config.json: блокировка, сохранение чужих ключей, поколение
│   │   ├── space_registry.rs   # Реестр пространств по vault_id, восстановление, поиск переехавшей папки
│   │   ├── clipper_registration.rs # Регистрация помощника в браузерах: список браузеров, замена помощника
│   │   ├── agent_clip.rs       # Связь команды `mine clip` с расширением: сокет помощника в папке данных и сторона команды (SPEC_AGENT_CLIP.md, АК5)
│   │   ├── cli_clip.rs         # Команда `mine clip`: параметры, выбор браузера, вывод его вперёд, ответ и отказы
│   │   ├── youtube_embed.rs    # Локальная страница-обёртка проигрывателя YouTube (Referer, ошибка 153)
│   │   ├── tool_process.rs     # Внешние утилиты: раскладка распакованного yt-dlp, запуск со сроком в своей группе процессов, построчный запуск со сроком молчания, тип отказа
│   │   ├── ytdlp_update.rs     # Самообновление yt-dlp: выпуск GitHub, сверка SHA2-256SUMS, подпись ad-hoc, копия в данных приложения, выбор новее встроенной
│   │   ├── shutdown.rs         # Выход завершает начатое: окна сохраняются, загрузки останавливаются с готовыми видео в kept.json, начатые записи дописываются
│   │   ├── frame_context_menu.rs # Системное меню WebKit: только текстовые команды по белому списку; правый клик по проигрывателю (страница сообщает, что указатель над рамкой) открывает меню Mine во вкладке, где щёлкнули
│   │   ├── right_press.rs      # Правый щелчок или щелчок с Control выводит вперёд Mine и окно, по которому щёлкнули (SPEC_TABS.md, В85)
│   │   ├── tabs/               # Окна вкладок (SPEC_TABS.md): TabShell, восстановление из windows.json, полоса и страницы вкладок
│   │   │   ├── mod.rs          # Создание окон и страниц, переключение, выгрузка, ведущая вкладка, vault_path, Finder и настройки
│   │   │   ├── native.rs       # objc2: порядок слоёв страниц, фон окна, страница без своего фона, сигнал нехватки памяти, наведение в окне без фокуса, перетаскивание окна без фокуса за места страницы
│   │   │   ├── keyboard.rs     # Клавиатура окна вкладок: скрытая страница её не получает (SPEC_TABS.md, В84)
│   │   │   ├── drag.rs         # Отрыв вкладки в новое окно и присоединение к другому: слежение за указателем, Escape; элементы между окнами и вне окон Mine (новое окно)
│   │   │   ├── element_window.rs # Брошенный элемент становится новым окном: автомат роста, сроки, проступание (SPEC_DRAG_ACTIONS.md, ДП21)
│   │   │   └── file_drag.rs    # Медиа открытого элемента за краем окна уходит файлом: системный сеанс перетаскивания AppKit (SPEC_MEDIA_ASSET_ACTIONS.md, «Медиа наружу»)
│   │   ├── source_video_download.rs # Download Media: yt-dlp, склейка, прогресс, отмена
│   │   ├── domain/             # Чистая бизнес-логика (без Tauri, без SQLite)
│   │   │   ├── mod.rs
│   │   │   ├── element.rs      # ElementFile, FrontmatterType, frontmatter parsing
│   │   │   ├── canvas.rs       # Какие файлы пространства называет холст Obsidian (.canvas): медиа, которым пользуется холст
│   │   │   ├── element_association.rs # Правила связей элементов: автор, сайт, адрес (путь к mine-core)
│   │   │   ├── channel.rs      # Channel: страница коллекции (type: channel); коллекция существует только как страница
│   │   │   ├── collection.rs   # Collection helpers
│   │   │   ├── markdown.rs     # Чистые Markdown-трансформации body
│   │   │   ├── article_audio.rs # PreparedArticleSpeech: speakable text, text_hash
│   │   │   ├── tag.rs          # Tag operations
│   │   │   ├── vault.rs        # Vault path resolution, derived store layout, file naming
│   │   │   ├── drag_action.rs  # DragAction: что сделает бросок перетаскиваемых элементов (SPEC_DRAG_ACTIONS.md)
│   │   │   ├── windows.rs      # SavedWindows: схема windows.json, правила чтения, операции над окнами и вкладками
│   │   │   └── search.rs       # Search query parsing
│   │   ├── storage/            # Персистентность (SQLite, FS)
│   │   │   ├── mod.rs
│   │   │   ├── db.rs           # Connection pragmas/opening
│   │   │   ├── migrations.rs   # Versioned PRAGMA user_version migrations + validation (канонический DDL)
│   │   │   ├── cold_space_audit.rs # Cold/reopen/cache-reset projection acceptance
│   │   │   ├── index.rs        # Frontmatter → SQLite indexing
│   │   │   ├── reconcile.rs    # Filesystem-first реконсиляция source vault ↔ индекс
│   │   │   ├── root_guard.rs   # Страж корня: массовые удаления только при живом корне с тем же vault_id
│   │   │   ├── source_mutation.rs # Атомарные multi-file мутации source с rollback
│   │   │   ├── task_toggle.rs  # Флажок задачи из режима чтения: один знак исходника, типизированные отказы (SPEC_READING_MODE.md, Ч12.3)
│   │   │   ├── note_write.rs   # Общие проверки записи исходника: iCloud, только чтение, сверка тела (SPEC_EDITING.md, Л3)
│   │   │   ├── note_format.rs  # Перевод существующих заметок в новый вид: очередь, условия, шаги одной заметки с сохранением времени и превью, копии прежних байт и откат; включён постоянной NOTE_FORMAT_CONVERSION_ENABLED с 01.12.2026 (SPEC_NOTE_BODY_CONTENT.md, МТ9)
│   │   │   ├── note_edit.rs    # Правка тела: begin_note_edit, save_note_body, note_body_state, отложенное превью (Л2, Л3, Л4)
│   │   │   ├── note_links.rs   # Подсказки меню `[[`: заметки, заголовки, блоки Markdown; вставленная ссылка ведёт на выбранное (Л10)
│   │   │   ├── element_queries.rs # Element read models + row hydration
│   │   │   ├── element_associations.rs # Столбцы связей, унаследованный автор, группы открытого элемента
│   │   │   ├── channel_index.rs # Collection persistence owner
│   │   │   ├── vault_conflicts.rs # Таблица vault_conflicts: пути заметок с конфликтом iCloud и время находки, уборка conflicts-archive
│   │   │   ├── icloud_conflicts.rs # Конфликты iCloud (SPEC_ICLOUD_CONFLICTS.md): какие пространства, помощник, проход проверки, список окна, решение
│   │   │   ├── projection.rs   # ProjectionRevision + atomic route snapshots
│   │   │   ├── search_projection.rs # SearchRevision + revision-safe cursor
│   │   │   ├── search_engine.rs # Hybrid Search: FTS5 + chunks + fastembed + fusion
│   │   │   ├── derived_preview.rs # Existence-backed preview reconciliation
│   │   │   ├── preview_plan.rs # Общий contract preview_manifest + thumbnail pipeline
│   │   │   ├── primary_media.rs # Главный медиафайл элемента как файл пространства и обложки роликов: единственный модуль приложения, который трогает свойство `file` (SPEC_NOTE_BODY_CONTENT.md, МТ2.2)
│   │   │   ├── media_refs.rs   # Резолв media-ссылок (wikilinks, basename lookup)
│   │   │   ├── media_dimensions.rs # Извлечение размеров медиа
│   │   │   ├── clipper_uploads.rs # Pending uploads расширения
│   │   │   ├── article_audio.rs # Article audio sidecar persistence
│   │   │   ├── cloud_waits.rs  # Журнал ожиданий iCloud по сессиям (рекомендация Keep Downloaded)
│   │   │   ├── vault_stats.rs  # Число элементов места ленты: Everything или коллекция
│   │   │   ├── files.rs        # File operations (copy, move, delete)
│   │   │   ├── element_copy.rs # Копия элемента в другое пространство: заметка и все её файлы, свободные имена, правка ссылок, без повторной копии (SPEC_OUTSIDE_WINDOW.md, ПК9; ARCHITECTURE.md, 081)
│   │   │   ├── cloud_files.rs  # Одно правило iCloud: выгрузка по флагу SF_DATALESS, принадлежность по isUbiquitousItem
│   │   │   ├── system_picture.rs # Уменьшенная копия картинки сверх предела через ImageIO (macOS)
│   │   │   ├── system_video.rs # Кадр видео для превью через AVFoundation (macOS)
│   │   │   ├── edit_recovery.rs # Копия текста редактора, который не удалось записать
│   │   │   ├── layout_copy.rs  # Копия раскладки .mine/layout.json на этом Маке: действия не ждут iCloud
│   │   │   ├── mine_file_copy.rs # Общая копия служебного файла .mine/ на этом Маке: отпечаток, чтение, запись
│   │   │   ├── collection_order.rs # Порядок коллекций .mine/collection-order.json: чтение, копия, блокировка, запись, переход, слияние
│   │   │   ├── graph.rs        # GraphSnapshot projection for Graph View
│   │   │   ├── window_store.rs # windows.json: атомарная запись с задержкой, файлы corrupt и новее, состояние выхода
│   │   │   └── thumbnails.rs   # Thumbnail generation + cache
│   │   ├── watcher/            # File system watcher
│   │   │   ├── mod.rs
│   │   │   ├── events.rs       # Event types, debouncing
│   │   │   ├── handler.rs      # React to FS changes: пачка событий, точное перечитывание заметок по имени файла медиа
│   │   │   └── watch.rs        # notify watcher в фоновом потоке, очередь пачек событий и поток их обработки
│   │   ├── import/             # Импорт из внешних сервисов
│   │   │   ├── mod.rs
│   │   │   ├── arena_api.rs    # Are.na HTTP-клиент (ureq)
│   │   │   └── importer.rs     # Маппинг Are.na → local elements
│   │   └── commands/           # Tauri commands (тонкий слой, без логики)
│   │       ├── mod.rs
│   │       ├── state.rs        # AppState, VaultState, CommandError (composition root)
│   │       ├── display_options.rs # «Уменьшить прозрачность» системы для страниц: чтение NSWorkspace, событие display-options-changed (SPEC_GLASS_MENUS.md, ГМ6)
│   │       ├── spaces.rs       # SpaceHost, OpenSpace, аренды пространств, привязка вкладок к пространствам
│   │       ├── space_events.rs # Адресация событий: вкладки пространства, ведущая вкладка, окно настроек
│   │       ├── effects.rs      # Перечень команд по действию на пространство, vault-changed другим вкладкам
│   │       ├── tabs.rs         # Команды вкладок и окон: bootstrap, переключение, закрытие, перенос
│   │       ├── app_open.rs     # Папка пространства из Finder или расширения: показ во вкладке
│   │       ├── freshness.rs     # Reconciliation coordinator
│   │       ├── preview_reconcile.rs # Derived preview queue
│   │       ├── thumbnail_sweeps.rs # Thumbnail sweep coordinator
│   │       ├── thumbnails.rs   # Thumbnail commands (Phase 2 upgrades)
│   │       ├── native_shell_smoke.rs # Packaged WKWebView IPC smoke report
│   │       ├── window_chrome.rs # Заголовок пункта View по боковому меню последнего окна
│   │       ├── elements.rs     # → вызывает domain + storage
│   │       ├── element_copy.rs # Бросок в окно другого пространства и `Copy to Space`: оба пространства по очереди под своим замком, вкладки узнают о копии (тонкий слой над storage/element_copy.rs)
│   │       ├── element_associations.rs # list_element_associations: связи открытого элемента
│   │       ├── channels.rs     # list/create/rename/delete channels
│   │       ├── collection_order.rs # move_collection, порядок после открытия, событие файла, слияние версий
│   │       ├── conflicts.rs    # Конфликты iCloud: list_vault_conflict_paths, list_vault_conflicts, resolve_vault_conflict, проверки в фоне, событие vault-conflicts-changed
│   │       ├── clipper_setup.rs # Установка помощника клиппера и его самопочинка во время работы
│   │       ├── icloud_progress.rs # Процент загрузки файла из iCloud (Swift-помощник)
│   │       ├── cloud_recommendation.rs # Состояние и закрытие рекомендации Keep Downloaded
│   │       ├── article_audio.rs # Article audio state/generate/delete
│   │       ├── article_audio_desktop.rs # Desktop synthesis через Swift helper
│   │       ├── graph.rs        # list_graph_snapshot command
│   │       ├── note_edit.rs    # Команды правки заметки (тонкий слой над storage/note_edit.rs)
│   │       ├── note_format.rs  # Когда идёт фоновый проход перевода заметок и что слышат вкладки (тонкий слой над storage/note_format.rs)
│   │       ├── edit_sessions.rs # Сеансы правки вкладок, flush-edits перед выходом и перед переписывающими командами (Л3.9)
│   │       ├── edit_menu.rs    # Пункты Undo, Redo, Select All меню Edit для редактора в фокусе (Л12)
│   │       ├── tags.rs
│   │       ├── search.rs
│   │       ├── vault.rs        # select_vault, open_vault, get_vault_path, раскладка записи, недоступное пространство
│   │       ├── settings.rs     # Окно настроек: spaces list, orphan media (scan/promote/delete)
│   │       └── import.rs       # list_arena_channels, import_arena_channels
│   ├── native/                 # Нативные помощники, собираются build.rs
│   │   ├── icloud_progress_helper.swift # Честные сигналы iCloud: dataless-флаг + Progress
│   │   ├── icloud_conflicts_helper.swift # Версии конфликта iCloud (NSFileVersion): scan, read, settle через NSFileCoordinator
│   │   ├── video_mux_helper.swift # Склейка видео и звука YouTube без перекодирования (AVFoundation)
│   │   └── article_audio_helper.swift   # AVSpeechSynthesizer (feature article-audio)
│   ├── build.rs                # Сборка Swift-помощников, ресурсы бандла
│   ├── Cargo.toml
│   └── tauri.conf.json
├── src/                        # React-фронтенд
│   ├── main.tsx                # Точка входа страницы вкладки (index.html)
│   ├── App.tsx                 # Корневой компонент + роутинг, запуск вкладки по TabBootstrap, ведущая вкладка
│   ├── tabbar/                 # Полоса вкладок (третий Vite-entry: tabbar.html), одна на окно
│   │   ├── main.tsx            # Bootstrap: вид до первого рендера, защита от управляющих символов
│   │   ├── TabBarApp.tsx, TabBar.tsx # Ряд полосы: резерв светофоров, кнопка бокового меню, вкладки, +
│   │   ├── useTabBarState.ts   # tabbar-state, window-sidebar-changed, tabbar-drop-hover
│   │   ├── tabLayout.ts, tabLabel.ts, tabKeyboard.ts, tabMenu.ts, tabDrag.ts # Ширины и растворение краёв, подпись, клавиатура, нативное меню, перетаскивание
│   │   ├── constants.ts        # Геометрия и время полосы (сверяется с domain/windows.rs)
│   │   └── appearance.ts, tabbar.css # Тема и шрифт по настройкам, поверхность хрома
│   ├── settings/               # Окно настроек (второй Vite-entry: settings.html)
│   │   ├── main.tsx            # Bootstrap: тема до первого рендера
│   │   ├── SettingsApp.tsx, pageHistory.ts # Выбранная страница, история для стрелок «назад» и «вперёд»
│   │   ├── SettingsNav.tsx, NavSearch.tsx, settingsIndex.ts, foundSetting.ts # Боковое меню, поиск по настройкам и клавишам, найденная настройка на странице
│   │   ├── SettingsPage.tsx, ValueControls.tsx # Ряд названия, группы, их панели и строки; переключатель, выключатель, кнопка с папкой
│   │   ├── GeneralPage.tsx, ShortcutsPage.tsx, SpacePage.tsx # Страницы; useSpaces.ts читает список пространств
│   │   └── NewFilesGroup.tsx, UnusedMediaGroup.tsx, UpdatesGroup.tsx # Папки новых файлов, сироты-медиа, версия и обновления
│   ├── components/
│   │   ├── Grid.tsx            # Virtualized masonry grid — scroll-based windowing, direction-aware overscan, priority loading
│   │   ├── GraphView.tsx       # Graph M1: Canvas nodes/edges, route-derived scope, selection/a11y
│   │   ├── graph/              # Canvas paint, physics, contracts, interactions
│   │   ├── grid/               # Grid interaction geometry/controllers
│   │   ├── MainSecondaryChrome.tsx # Main route secondary chrome
│   │   ├── DisplayMenu.tsx     # Кнопка Display и её панель, общие для Grid и Graph
│   │   ├── FeedDisplayMenu.tsx # Панель ленты: Text Under Media, Text Includes, Sort (SPEC_FEED_DISPLAY)
│   │   ├── GraphDisplayMenu.tsx # Панель графа: Wikilinks, Related notes; коллекции всегда (SPEC_GRAPH_VIEW, «Панель графа»)
│   │   ├── FeedElement.tsx            # Один элемент для всех видов записей: слот медиа и текстовая часть (SPEC_ELEMENT_UNIFIED.md)
│   │   ├── ElementRow.tsx         # Элемент одной строкой списка: строки поиска и Related notes; команды строки в ElementRowActions.tsx
│   │   ├── Sidebar.tsx         # Каналы, счётчики, навигация
│   │   ├── Detail.tsx          # Lightbox: просмотр, коллекции, навигация стрелками
│   │   ├── DetailView.tsx      # Открытый элемент отдельной частью сборки: она и часть редактора грузятся после первых элементов ленты при любом виде элемента (SPEC_READING_MODE.md, Ч0.6)
│   │   ├── ElementPeek.tsx        # Вид «Peek» (`Open elements in`): окно открытого элемента над правой частью, размытие вокруг, рост из элемента на пружине (SPEC_ELEMENT_PEEK.md); рамка роста в PeekFrame.tsx; правила движения в src/lib/elementPeek.ts, места элементов в src/lib/elementPeekSource.ts
│   │   ├── detailFrame.ts, detailMotionGate.ts # Окно элемента для Detail: раскладка по месту окна (О3, О8) и отложенная работа элемента на время движения окна (О12)
│   │   ├── VaultPicker.tsx     # Выбор vault через нативный диалог
│   │   ├── DropZone.tsx        # Drag-and-drop файлов для создания элементов
│   │   ├── DeleteElementDialog.tsx, DeleteSelectedElementsDialog.tsx # Окна Delete element? и Delete selected elements? (одно у Grid)
│   │   ├── DeleteWindowParts.tsx # Общее у окон удаления: описание, превью медиа, уведомление Media kept
│   │   ├── SidebarResizeHandle.tsx # Линия между меню и лентой как ручка ширины (вид рельса shadcn SidebarRail)
│   │   ├── SidebarOverlay.tsx  # Меню поверх ленты в узком окне: подложка с полосой 40 px, панель-диалог, Escape, фокус, движение (SPEC_NARROW_WINDOW.md, У4 по У7)
│   │   ├── FadeScrollRow.tsx   # Ряд с горизонтальной прокруткой и растворением скрытых краёв маской полосы вкладок: нижняя панель узкого окна (SPEC_NARROW_WINDOW.md, У13)
│   │   ├── NoticePanel.tsx # Единый вид уведомления: правый нижний угол, bg-popover
│   │   ├── FirstElementMarker.tsx # Одноразовая пометка первого элемента (О19)
│   │   ├── CloudRecommendation.tsx # Рекомендация Keep Downloaded по журналу ожиданий
│   │   ├── VaultConflictsNotice.tsx # Уведомление ведущей вкладки о конфликтах iCloud и окно Resolve iCloud sync conflicts
│   │   ├── ActionFailureNotices.tsx, IndexErrorsNotice.tsx # Уведомления сбоев действий вкладки; заметки, которые проход пространства не прочитал
│   │   ├── CreateCollectionDialog.tsx, RemoveSpaceDialog.tsx # Окно New collection для всех путей; вопрос Remove … from the list? для переключателя и настроек
│   │   ├── MissingAwareImage.tsx # Картинка файла, которого может не быть: заливка вместо значка битой картинки
│   │   ├── CloudBadge.tsx      # Метка «содержимое в iCloud» в левом верхнем углу элемента
│   │   ├── IndexingProgress.tsx # Уведомление о ходе индексации в правом нижнем углу
│   │   ├── SpaceUnavailable.tsx # Экран недоступной папки: missing и access_denied
│   │   ├── ScreenState.tsx     # Общая раскладка полноэкранных состояний: колонка, заголовок, текст, кнопки
│   │   ├── EmptySpaceOnboarding.tsx # Два пути наполнения пустого пространства
│   │   └── EdgeStatesSection.tsx # Витрина краевых состояний (гейт test:edge-states)
│   ├── hooks/                  # useSidebarKeyboardFocus (где клавиатурный фокус: строка бокового меню или страница, SPEC_KEYBOARD.md, «Sidebar»), useSidebarResize (ширина последнего перетаскивания, сжатие окном в CSS), useHiddenEdges (какие края прокручиваемого ряда скрывают содержимое: нижняя панель узкого окна и таблицы статьи, DESIGN_SYSTEM.md, «Растворение кромок»), useSidebarOverlay (открытость меню поверх ленты у страницы, команды бэкенда, зеркало для полосы и View, SPEC_NARROW_WINDOW.md, У4 по У8), useTopRowWrap (действия выделения во втором ряду, когда верхний ряд их не вмещает, SPEC_NARROW_WINDOW.md, У10), useImagePreviewCommands (команды страницы при открытом просмотре изображения: картинка уходит до команды, положение бокового меню ждёт её растворения, SPEC_MEDIA_ASSET_ACTIONS.md, «Команды при открытом просмотре»), useMediaFilesCopy (копирование медиафайлов в буфер, одно для `Copy Media` меню элемента и меню медиафайла, строка ожидания iCloud, SPEC_MENU_WINDOW.md, группа А), useGridScroll, useChannelPreviewsEvents, useProjectionRevisionOwner, useThumbnailUpgrade, usePreviewFileRetry (нет файла превью: заливка вместо битой картинки, повтор по thumb:updated) и др.
│   ├── types/                  # generated.ts from Rust/Specta + frontend-owned index.ts
│   ├── lib/                    # commands.ts (IPC), masonryLayout.ts, elementLayout.ts, elementHeight.ts, elementAspect.ts (политика обрезки), assets.ts, clipboard.ts, utils.ts (cn()), pageEvents.ts (события своей страницы), tabPage.ts (память вкладки), tabVisibility.ts (показ и пауза медиа), spring.ts (пружина интерфейса 0,3 с: поворот знака строки List, переход List и таблицы, окно превью; компактная таблица бокового меню со стопкой мини-элементов удалена по решению пользователя 15.11.2026, код в истории Git), storedChoice.ts (выбор из названных значений в своём ключе localStorage, им хранится вид открытого элемента), sidebarWidth.ts (ширина меню ненаследуемой переменной на корне и на элементах, которые по ней раскладываются), sidebarStripWidth.ts и stripPictures.ts (число плиток ленты миниатюр по её ширине в том же кадре, кэш её картинок, SPEC_SIDEBAR_STRIP.md), elementView.ts (выбор вида открытого элемента: полный вид или окно, SPEC_ELEMENT_PEEK.md), textClip.ts (растворение края только у не помещающегося текста), controlCharGuard.ts, floatingLayer.ts (ширина меню, зазор от плашки кнопки), deleteFailure.ts (уведомления о сбое удаления), actionFailures.ts (уведомления о сбоях действий вкладки), createElements.ts (очередь новых элементов из броска и ⌘V), systemActions.ts (ссылка в браузер, файл в Finder), tabBarFailure.ts (сбой полосы вкладок видимой вкладке), errorMessage.ts (слова ошибки), sidebarPlacement.ts (меню рядом с лентой, сжатое или поверх неё по ширине окна, пределы перетаскивания), sidebarKeyboardFocus.ts (ходьба по строкам меню и действия над строкой под клавиатурным фокусом), barCommands.ts (записи нижней панели: одна функция доступности на команду для клавиши и для панели, регистрация, которая снимает записи вместе с владельцем, место клавиатуры; SPEC_KEYBOARD.md, «Доступность команд»), topRowFit.ts (обрезает ли верхний ряд действия выделения), topRowPath.ts (одно название в верхнем ряду: место или открытый элемент по положению меню и виду элемента), detailLayout.ts (раскладка открытого элемента и рамка его медиа, один предел высоты), imagePreviewMotion.ts (путь картинки просмотра из рамки медиа и обратно, SPEC_MEDIA_ASSET_ACTIONS.md), openPlace.ts (место щелчка по модификаторам: здесь, новая вкладка по ⌘, новое окно по ⇧⌘, SPEC_TABS.md, В82), spaceCopy.ts (копия элементов в другое пространство: бросок и `Copy to Space`, список других пространств для меню, SPEC_OUTSIDE_WINDOW.md, ПК9) и др.
│   ├── workers/                # fontMetrics.worker.ts (Canvas measureText), thumbWorker.ts
│   ├── dev/                    # Dev-only Feed, Graph, ColdSpace and SidebarReorder acceptance routes; страницы сравнения на dev-сервере: /__buttons (кнопки shadcn), /__cloud-open (первое открытие пространства из облака), /__onboarding (онбординг по экранам), /__popups (модальные окна приложения по кнопкам)
│   ├── components/reading/     # Элементы статьи (SPEC_READING_MODE.md, Ч13): ArticleMarkdown, CodeBlock, MermaidDiagram, MathView, Callout, Disclosure, NoteEmbed, TaskCheckbox, ArticleTable
│   ├── lib/reading/            # Конвейер чтения без React и Tauri (правило ESLint): pipeline.ts, syntax.ts, remarkMark.ts, remarkObsidianInlineMath.ts, remarkObsidianCallouts.ts, remarkNoteEmbeds.ts, callouts.ts, tableLayout.ts, highlight.ts, math.ts, mermaid.ts, hast.ts, anchors.ts (место после `#` ссылки по правилам Obsidian), tree.ts (хранимое дерево чтения: одно дерево тела для конвейера и для открытого элемента), parts.ts (статья частями: начало в первом кадре, остальное дорисовывается) и renderedTree.ts (дерево переписанного текста из разбора исходного тела, SPEC_READING_MODE.md, Ч0.5)
│   ├── components/editing/     # Редактор заметки (SPEC_EDITING.md): NoteEditor, EditorWidgets (блоки Markdown через элементы чтения), TableEditor, сообщения правки
│   ├── lib/editing/            # Модули редактора без React: переводы строк и BOM, синтаксис Obsidian на Lezer, блоки Markdown, показ разметки, живой просмотр, списки, очередь записи, внешние изменения, ссылки и меню `[[`, модель и редактор таблиц, правило «в правке или в чтении» (noteSurface)
│   ├── test/                   # Vitest setup, readingPipeline.ts (деревья конвейера чтения для тестов), sidebarStrip.ts (ширина лент миниатюр в JSDOM), namedElements.ts (элементы с именем файла из решения 05.12.2026), textParts.ts и wordWidths.ts (части текста и ширины слов без строки имени для тестов прежних строк, SPEC_FEED_DISPLAY.md, Д32)
│   └── styles/                 # global.css (токены единственной палитры, SPEC_COLOR_RULES.md), buttons.css (лицо кнопки и три стиля краёв: macOS, Retro, Linear), glassMenu.css (стеклянные меню, подключают три страницы Mine, SPEC_GLASS_MENUS.md) и article.css (стили статьи по классу mine-article, SPEC_READING_MODE.md)
├── scripts/
│   ├── browser-audits.mjs      # Оркестратор test:browser: фикстура холодного пространства, свой Vite, браузерные проверки по списку, teardown
│   ├── verify-commands.mjs     # Какие проверки запускает verify и verify:built-app; список проверок вне сводных команд с причиной (NOT_RUN)
│   ├── verify-changed.mjs      # verify:changed: отбор сценариев test:browser по изменённым файлам через охват сценария (его импорты, открываемые страницы и модули, Rust бинарника холодного пространства) и реестр надёжности; файл без связи запускает все сценарии, кроме проверок скорости
│   ├── browser-audit-areas.mjs # Карта для verify:changed: страницы, которые сценарий открывает по адресу; документы и тесты; области файлов вне охвата сценариев с причиной
│   ├── script-imports.mjs      # Импорты сценариев scripts/: каждый называет существующий файл или объявленный пакет
│   ├── primary-media-readers.mjs # Свойство `file` заметки трогают только модули из списка: проверка кода Rust без тестов, комментариев и строк (SPEC_NOTE_BODY_CONTENT.md, МТ-Т3)
│   ├── audit-production-page.mjs # Страница браузерной проверки, собранная для продакшена и розданная самой проверкой
│   ├── feed-scroll-audit.mjs   # Playwright Grid scroll/source-request acceptance
│   ├── feed-images-audit.mjs   # WebKit: картинки ленты при прокрутке по записи экрана страницы, повторные запросы картинок
│   ├── sidebar-reorder-audit.mjs # Playwright sidebar collection reorder gesture acceptance
│   ├── graph-view-audit.mjs    # Dark/light Canvas pixel/interaction/performance acceptance
│   ├── cold-space-browser-audit.mjs # First/settled/deep cold Grid acceptance
│   ├── edge-states-audit.mjs   # Витрина краевых состояний: варианты, контексты, обрезка, невидимый текст
│   ├── audit-vite.mjs          # Свой Vite браузерной проверки: свободный порт, кэш зависимостей во временной папке
│   ├── selection-menu-audit.mjs, sidebar-action-audit.mjs, detail-image-geometry-audit.mjs, top-row-wrap-audit.mjs, glass-menu-audit.mjs, narrow-window-audit.mjs, reading-mode-audit.mjs, paste-feed-audit.mjs, feed-arrow-hold-audit.mjs, feed-edge-jump-audit.mjs, element-drag-scroll-audit.mjs, drag-actions-audit.mjs # Самостоятельные браузерные проверки на audit-vite.mjs
│   ├── sidebar-strip-audit.mjs # Лента миниатюр меню: своя сборка для продакшена, перетаскивание края, полное чтение (SPEC_SIDEBAR_STRIP.md)
│   ├── element-open-audit.mjs     # Открытие элемента со статьёй 100 КБ в WebKit: страница src/dev/ElementOpenAuditRoute.tsx, собранная для продакшена, время от щелчка до кадра с целой статьёй (SPEC_READING_MODE.md, Ч14)
│   ├── fixtures/reading-mode.md # Заметка проверки режима чтения: код, Mermaid, таблицы, выноски, формулы, HTML, сноски, вставки, задачи
│   ├── fixtures/list-of-images.md, fixtures/media-shapes.md, picture-rows.mjs # Заметки картинок (тело элемента клиппера байт в байт; картинки в списках, абзацах, цитатах) и их замеры для test:reading-mode и test:editing (SPEC_READING_MODE.md, Ч15)
│   ├── fixtures/sound-clip.mp4 # Видео проверки проигрывателя в тексте (test:editing): тестовая картинка и почти неслышный тон, 20 с, сделано ffmpeg
│   ├── agent-clip-smoke.mjs    # `mine clip` от команды до файлов: равенство с кнопкой Save, вход, отказы, обрывы связи, два профиля
│   ├── x-thread-smoke.mjs      # Собранное расширение: цепочка автора X во временном Chromium, сеть перехвачена
│   ├── fetch-ytdlp.mjs         # Загрузка распакованной сборки yt-dlp (onedir, сумма SHA-256) в ресурсы бандла
│   ├── disposable-app-home.mjs # Свой HOME в папке прогона для скриптов, которые запускают помощника
│   ├── ytdlp-layout.mjs        # Имена каталога yt-dlp и его запускающего файла (общие со сборкой и тестами)
│   ├── verify-bundle-binaries.mjs # Гейт сборки: каждый Mach-O подписан, нет самораспаковывающихся PyInstaller onefile
│   ├── native-shell-smoke.mjs  # Packaged macOS WKWebView + Tauri IPC smoke
│   └── seed-vault.ts, import-arena.ts, fetch-link-thumbs.ts # Утилиты наполнения vault
├── extension/                  # Chrome/Safari расширение
│   ├── background.js           # Service worker: контекстное меню, native messaging
│   ├── content.js              # Content script: метаданные, Defuddle, Twitter/Instagram парсеры
│   ├── popup/                  # React popup (исходники, собирается Vite)
│   │   ├── index.html          # HTML entry point
│   │   ├── main.tsx            # React entry
│   │   ├── overlay-entry.tsx / OverlayShell.tsx # Overlay-вариант расширения
│   │   ├── popup-layout.css    # Импорт global.css + popup-размеры
│   │   ├── PopupApp.tsx        # Корневой компонент
│   │   ├── components/         # VaultSelect, TypeSwitcher, ChannelList, SaveButton, ScreenshotPreview
│   │   ├── hooks/              # useClipperState.ts, useAgentClip.ts (команда `mine clip` в окне клиппера)
│   │   └── lib/                # messaging.ts (типизированный native messaging), openClip.ts (открытый клип вкладки между загрузками страниц), overlayBounds.ts (место и размер оверлея)
│   ├── dist/                   # Собранный попап (output Vite)
│   ├── lib/                    # Вендорные библиотеки (Defuddle UMD), ядро сохранения (mineCore.js), extensionBuild.js (сборка работающего фона против сборки на диске), browserFile.js (файл страницы из её кэша и её запросом, SPEC_CLIPPER.md Б5), pageFiles.js (порядок сбора файлов клипа и запрос фона, Б4, Б6, Б11), agentAccess.js и agentClip.js (разрешение агентам и работа команды `mine clip`: связь с помощником, вкладка, ожидание страницы, вход, SPEC_AGENT_CLIP.md), topLayer.js (слой окна клиппера и слоёв обрезки: над модальным окном страницы свой `<dialog>` через `showModal()`, SPEC_CLIPPER.md, «Клиппер поверх модального окна страницы») и др.
│   ├── icons/                  # Иконки расширения
│   └── manifest.json           # Manifest V3
├── vite.extension.config.ts    # Vite-конфигурация для сборки расширения
├── vite.overlay.config.ts      # Vite-конфигурация overlay-варианта расширения
├── public/                     # Статические ассеты; tab-first-frame.js показывает новую вкладку, если скрипт страницы не загрузился (SPEC_TABS.md, В26)
├── index.html                  # Vite-entry страницы вкладки
├── tabbar.html                 # Vite-entry полосы вкладок
├── components.json             # Конфигурация shadcn/ui
├── vite.config.ts
├── settings.html               # Второй Vite-entry: окно настроек
├── tsconfig.base.json          # Опции, общие для трёх программ ниже
├── tsconfig.json               # Всё одной программой (`bunx tsc --noEmit`): приложение, клиппер с JavaScript (checkJs), тесты
├── tsconfig.app.json           # Страницы приложения по своей среде: без Node и chrome.*
├── tsconfig.extension.json     # Клиппер по своей среде: попап и скрипты с JSDoc, без вендорного defuddle.js
├── package.json
├── CLAUDE.md
├── PRINCIPLES.md
├── ARCHITECTURE.md
├── PLAN.md
├── DEVLOG.md
├── SPEC_PRD.md
└── SPEC_USECASES.md
```

## Vault structure (пользовательские данные)

```
~/Mine/                             # Пространство — выбирается пользователем
├── .mine/
│   ├── vault-id                    # Sync'ed идентификатор пространства
│   ├── layout.json                 # Целевые папки записи (читают и приложение, и расширение)
│   └── collection-order.json       # Ручной порядок коллекций (SPEC_COLLECTION_ORDER.md, PLAN 51.52)
├── Collections/
│   └── Красивый веб.md             # Коллекция (frontmatter type: channel)
├── Elements/
│   ├── sunset-tokyo.md             # Метаданные (frontmatter + wikilinks)
│   ├── stripe-homepage.md          # Ссылка (frontmatter, тело пустое)
│   └── crdt-article.md             # Статья (frontmatter + текст)
└── Media/
    ├── sunset-tokyo.jpg            # Медиафайл
    └── stripe-og.png               # Миниатюра ссылки
```

Раскладка трёх папок: стандарт для новых пространств. Существующее плоское
хранилище остаётся плоским и не переписывается (`SPEC_VAULT_LIFECYCLE.md`).

```
~/Library/Application Support/com.mine.app/windows.json        # Сохранённые окна и вкладки (SPEC_TABS.md)
~/Library/Application Support/com.mine.app/vaults/<vault-id>/  # Local derived store
├── index.db
├── cloud-waits.json                # Журнал ожиданий iCloud по сессиям
├── first-element.json                 # Пометка первого элемента показана
├── space-onboarding.json           # В пространстве был элемент: онбординг ленты не возвращается
├── owner-path.json                 # Владелец папки: копия пространства vs переезд
├── collection-order-copy.json      # Копия порядка коллекций этого Мака (SPEC_COLLECTION_ORDER.md)
├── collection-order.lock           # Межпроцессная запись порядка коллекций
├── collection-order-migration.json # Пометка: `position` убран из страниц коллекций
├── note-format/                    # Копии прежних байт переведённых заметок и journal.jsonl (SPEC_NOTE_BODY_CONTENT.md, МТ9.10)
└── cache/
    ├── thumbs/
    └── audio/
```

Коллекции = `.md` файлы с `type: channel` (метаданные в frontmatter: color, icon; ручной порядок в `.mine/collection-order.json` по решению 24.11.2026, `SPEC_COLLECTION_ORDER.md`, PLAN 51.52; старый `position` страницы читается только для разового перехода). Элемент = `.md` файл + опциональный медиафайл. Collection membership — через `Mine Collections` с quoted Obsidian wikilinks, например `- "[[Красивый веб]]"`; `tags` остаётся пользовательским Obsidian-полем.

## Git

- `origin` — https://github.com/i-iii4/Mine.git (private)
- Main branch: `main`
- Аккаунт репозитория — `i-iii4`, привязан локально:
  `git config credential.username i-iii4` в `.git/config`. Он покрывает и все
  worktree, потому что конфиг общий. Привязка нужна, когда в связке ключей
  живёт несколько GitHub-аккаунтов: helper `gh` игнорирует запрошенное имя и
  отдаёт токен активного аккаунта, поэтому push падает с
  `Permission to i-iii4/Mine.git denied to <другой аккаунт>`. Имя выбирает
  нужную запись из osxkeychain, который стоит в глобальной цепочке следом за
  `gh`. Не переключайте активный аккаунт `gh` ради пуша и не изобретайте
  локальные credential-helper'ы: при этой ошибке проверьте
  `git config --local --get-regexp credential`.

## Environment

- Rust toolchain: stable (rustup)
- Node.js: >= 22 (сборка WASM, упаковка и проверки)
- wasm32-unknown-unknown: `rustup target add wasm32-unknown-unknown`
- wasm-bindgen-cli: `cargo install wasm-bindgen-cli --version 0.2.120 --locked`
- Bun: >= 1.2
- Tauri CLI: `cargo install tauri-cli`
- Наименьшая macOS всего Mine: 26.2 (решение пользователя 01.11.2026), первая
  версия, чей WebKit умеет `field-sizing` (поле переименования в верхнем
  ряду, DESIGN_SYSTEM.md, «Верхние ряды»). Единственный источник:
  `bundle.macOS.minimumSystemVersion` в `src-tauri/tauri.conf.json`. Из него
  Tauri пишет `LSMinimumSystemVersion` в Info.plist, а `src-tauri/build.rs`
  передаёт то же значение rustc (`MACOSX_DEPLOYMENT_TARGET` для приложения,
  native-host, CLI и служебных программ в любой сборке) и каждому вызову
  `swiftc` (`-target <arch>-apple-macosx26.2`). Второго литерала нет;
  `vtool -show-build <файл>` показывает `minos 26.2` (ARCHITECTURE.md, 065)
- Xcode Command Line Tools (`swiftc`): обязательны — сборка компилирует
  iCloud-progress helper (`src-tauri/native/icloud_progress_helper.swift`) и
  помощник конфликтов iCloud (`src-tauri/native/icloud_conflicts_helper.swift`)
  безусловно; без них не пройдёт даже `cargo check`
- yt-dlp: ставить не нужно, приложение везёт распакованную сборку с собой
  (`bun run fetch:ytdlp` кладёт её в `src-tauri/binaries/yt-dlp-onedir/`,
  SPEC_ONBOARDING.md, О8.1). Нужна расширению для видео из постов X с
  возрастным ограничением и Download Media. Её сбой не держит клиппер: пост
  сохраняется без видео со строкой о причине (SPEC_CLIPPER.md, 3d)

## Test data

Тестовый vault: `~/Desktop/Тест/` — сохранённые элементы из расширения (статьи, Twitter, Instagram, YouTube).

## Development

```bash
bun install                    # Установка JS-зависимостей
cargo tauri dev                # Запуск в режиме разработки (Rust + Vite)
bun run dev:side               # Режим разработки рядом с установленным Mine: идентификатор com.mine.app.dev, своя папка данных, без обслуживания клиппера и обновлений
cargo tauri build              # Сборка .dmg/.app
bun run build:local-app        # Локальная сборка .app с проверкой клиппера и подписью ad-hoc
bun run install:local-app      # Установить собранный .app: прежняя копия в Корзину, сборка снята с регистрации macOS; затем cli:install из той же рабочей копии
bun run verify:bundle-binaries # Проверить собранный .app: подписи Mach-O и отсутствие сборок, распаковывающих код при запуске
cargo tauri build --features article-audio # Сборка с включённым article audio (по умолчанию выключен)
bun run build:extension        # Обязательная отдельная сборка расширения → extension/dist
bun run pack:extension         # Упаковка расширения в архив
bun run clipper:install-host   # Установка/обновление native host бинарника
bun run cli:install            # Сборка release и установка CLI как ~/.local/bin/mine
bun run lint                   # Линтинг фронтенда, клиппера, тестов и сценариев scripts/
bunx tsc --noEmit              # Типы: приложение, клиппер с его JavaScript и тесты одной программой
bun run typecheck              # То же, плюс приложение и клиппер каждый по глобалам своей среды (CI, build)
bun run test                   # Полная проверка: Vitest + Rust workspace tests
bun run test:frontend          # Сборка actual WASM + Vitest
bun run test:save-core         # Native/WASM byte/error/recovery parity
bun run test:rust              # Только Rust workspace tests; тесты скорости пропущены (ignored)
bun run test:article-audio     # Тесты библиотеки с выключенной функцией article-audio: она собирается и её файлы проверяются; в verify не входит, запускается при включении функции
bun run test:rust-speed        # Тесты скорости Rust (`…_within_its_limit`) в сборке с opt-level 3, каталог target/sidebar-strip: по одному, предел времени утверждается всегда (ARCHITECTURE.md, 073)
bun run test:scripts           # Тесты сценариев Node: свой HOME для прогонов помощника; каждая проверка package.json входит в verify или verify:built-app либо названа с причиной в scripts/verify-commands.mjs; каждый импорт в scripts/ разрешается; кадры сообщений помощника; payload расширения
bun run test:feed-scroll       # Browser Grid acceptance (своя сборка для продакшена; MINE_FEED_SCROLL_AUDIT_URL — чужая страница)
bun run test:feed-images       # WebKit без окна: доля картинок ленты, которые при прокрутке стояли в видимой области тёмными (6 px/мс, броски, с места), и адреса картинок, запрошенные дважды (своя сборка для продакшена, запись экрана страницы)
bun run test:graph             # Browser Graph Canvas acceptance (своя сборка для продакшена; MINE_GRAPH_AUDIT_URL — чужая страница)
bun run test:cold-space        # Browser cold first/settled/deep Grid acceptance (своя сборка для продакшена; снимок и превью передаёт test:browser в MINE_COLD_SPACE_SNAPSHOT_PATH и MINE_COLD_SPACE_ASSET_ROOT; MINE_COLD_SPACE_AUDIT_URL — чужая страница)
bun run test:edge-states       # Browser edge-states showcase acceptance (requires running dev server)
bun run test:sidebar-reorder   # Browser sidebar collection reorder gesture acceptance (requires running dev server)
bun run test:selection-menu    # Меню Connect поиска и меню выделения Detail в Chromium без окна (свой Vite)
bun run test:sidebar-actions   # Кнопка Connect строки бокового меню: поля 8px и ширина во всех состояниях (свой Vite)
bun run test:top-row           # Действия выделения во втором ряду только при нехватке места, элемент, лента и граф всегда в одном ряду, сжатие меню (свой Vite)
bun run test:glass-menu        # Стеклянные меню: сквозь меню видна доля `--glass-menu-seen`, под сплошным рядом страницы не видно ничего (свой Vite и собранная вкладка)
bun run test:narrow-window     # Узкое окно: меню рядом с лентой и поверх неё на ширинах 1200, 750, 749, 740, 739, 700, 670 рядом с лентой и 669, 400, 390 поверх неё, низ панели у низа окна, закрытие, движение, переходы через порог (свой Vite)
bun run test:sidebar-strip     # Лента миниатюр меню: край от 280 до 2170 px в окне 2560 px, плитки по ширине в каждом кадре, ноль чтений превью и повторных картинок, кадры до 16,7 мс; полное чтение 10 000 элементов (страница для продакшена, Rust-тест оптимизированный); переход List и таблицы под перетаскиванием края на пружине в Full, Minimal и Off
bun run test:detail-image-geometry # Рамка изображения Detail: подмена превью оригиналом, contain, resize; раскладка открытого элемента: содержимое по центру между меню и панелью, переход в мобильный вид, панель в нём не шире колонки чтения по центру, медиа в теле по центру, коробка видео равна рамке, своя прокрутка панели до последнего элемента (свой Vite)
bun run test:x-thread          # Сборка расширения, цепочка автора X и сценарии новой версии веб-приложения X (x-web-smoke) во временном Chromium, сеть перехвачена
bun run test:agent-clip        # `mine clip` целиком: собранное расширение, настоящие помощник и команда во временном Chromium без окна, страницы отвечает сервер проверки, свой HOME, `open` подменён (SPEC_AGENT_CLIP.md)
bun run test:reading-mode      # Режим чтения статьи: фикстура scripts/fixtures/reading-mode.md в Detail, обе темы, 1600 и 900 в ширину, перенос, код, маркер, HTML, таблицы, Mermaid, выноски, KaTeX, сноски, вставки, флажки, без сетевых запросов (свой Vite)
bun run test:browser           # Сам собирает фикстуру холодного пространства, поднимает Vite и запускает браузерные проверки по списку scripts/browser-audits.mjs: все test:* с браузером
bun run test:focus-ring        # WebKit: ни одной рамки фокуса браузера в главном окне (свой Vite)
bun run test:paste-feed        # WebKit: настоящий ⌘V над лентой вставляет один раз в каждом её состоянии, в поле, меню, оверлее и при открытом элементе не вставляет (свой Vite)
bun run test:feed-arrow-hold   # WebKit: удерживаемая стрелка на ленте из 855 элементов, повтор раз в 30 мс: фокус идёт по колонке без шагов назад, лента за ним, подъём только после отпускания (свой Vite)
bun run test:feed-edge-jump    # WebKit: ⌘↓, ⌘↑, Home и End в ленте из 891 элемента по записи экрана страницы: ни одного пустого кадра, первое ⌘↓ в конец всей ленты, фокус остаётся на своём элементе (свой Vite)
bun run test:keyboard-hints    # WebKit: записи нижней панели стоят ровно тогда, когда их клавиши действуют: закрытие элемента крестиком, Escape и ⌘[ ⌘], окно элемента, Grid ↔ Graph, каретка в тексте, элемент в фокусе вне экрана, окно поиска (свой Vite)
bun run test:element-drag-scroll  # WebKit: элемент у верхнего и нижнего края ленты и за ними ленту не прокручивает, список бокового меню у своего края прокручивается, нажатие отдаёт элементу фокус (свой Vite)
bun run test:drag-actions      # WebKit: что сделает бросок элемента: подпись и размер под указателем на своём месте, на свободном месте, над строкой, полем поиска и полосой вкладок, у низа и правого края, при быстром проходе и после Escape; бросок делает названное; обе темы, движение Full и Off (свой Vite)
bun run test:image-preview     # WebKit: движение просмотра изображения покадрово: первый и последний кадр на источнике, разворот, клавиатура, Off и Minimal (`mine.motion`, системная настройка без ключа), ввод во время движения, оригинал ещё в загрузке; с IMAGE_PREVIEW_STRIP_DIR пишет полосы кадров (свой Vite)
bun run test:element-peek-motion  # WebKit: окно элемента на трёх уровнях движения покадрово: подъём и уход Minimal, подсказка закрытия на прямой ухода (ОУ4), Off сразу, Full из элемента и обратно, переход в полный вид и обратно на трёх уровнях (О17, ОУ7), уровень на корне до первого рендера (свой Vite)
bun run test:element-open         # WebKit: открытие элемента со статьёй 100 КБ на заново загруженной странице: части сборки открытого элемента загружены до щелчка, время от щелчка до кадра с целой статьёй (предел 100 мс, известное исключение с потолком в 1,3 наибольшего замера, сейчас 340 мс, SPEC_READING_MODE.md, Ч14); своя сборка для продакшена
bun run test:tooltip-motion    # WebKit: подсказки ряда кнопок покадрово на трёх уровнях: первая после задержки со своим появлением, следующая сразу целиком на своём месте, прежняя уходит в том же кадре, никогда двух, текст в каждом кадре внутри подложки, уход с кнопок и из окна своим уходом, уход со страницы вверх после перетаскивания за ряд и его отпускания, клавиша во время задержки, Tab сразу, зазор 4 px от видимой плашки кнопки в рядах 40 и 30 и после переворота (свой Vite)
bun run test:swipe-scroller    # WebKit: жест над узлом с горизонтальной прокруткой: ответ страницы и настоящее колесо над таблицей статьи и блоком кода, в том числе на краю (свой Vite)
bun run test:native-shell      # Packaged macOS WKWebView + real Tauri invoke smoke
bun run test:clipper-worker    # Собранное расширение/CSP/WASM, цепочка X (x-thread-smoke) и новая версия X (x-web-smoke) в отдельном headless Chromium
bun run bindings:generate      # Обновить committed Rust/Specta TypeScript bindings
bun run bindings:check         # Проверить bindings на drift
bun run verify:core            # Сверка реестра, test:reliability, test:save-core, bindings:check, lint, build и test (Vitest, Rust, упаковка запуска, сценарии); браузерных проверок нет
bun run verify                 # verify:core, test:rust-speed и test:browser
bun run verify:changed         # Проверка перед сборкой и пушем: verify:core и только те сценарии test:browser, которые смотрят на файлы, изменённые с установленной сборки (коммит из `mine --version`, без утилиты origin/main; `--base <ревизия>`), включая незакоммиченные правки. Печатает выбранные сценарии с файлами-причинами и пропущенные. `--dry-run` только печатает отбор, `--to <коммит>` показывает отбор для прошлой пачки
bun run verify:built-app       # Проверки собранного расширения и приложения: test:clipper-worker, test:agent-clip, test:clipper-native-release, test:native-shell, verify:bundle-binaries
bun run check:reliability-registry # Сверка реестра надёжности, тестов не запускает: команда записи должна входить в verify; через verify:built-app привязываются только сценарии, которые она сама запускает (проверки собранного расширения и приложения и их сборка)
bun run verify:release         # check:release-evidence, verify и verify:built-app; первый шаг отказывает, пока выпуск не принят
bunx shadcn info               # Проверить CLI/config/base без изменения файлов
bunx shadcn add button --diff  # Read-only upstream diff; не перезаписывает компонент
cargo run -p mine --bin localize-remote-media --features tooling -- --dry-run <vault> # Найти медиа, оставшееся удалённой ссылкой
cargo run -p mine --bin cold-space-audit --features tooling -- <source> <empty-derived-dir> 2
cargo +1.88.0 check --workspace --all-targets --locked # MSRV gate
cargo clippy                   # Линтинг Rust
```

`extension/dist/` и `extension/generated/save-core/` не хранятся в Git.
`cargo tauri build` собирает расширение и включает минимальный payload в `.app`;
для отдельной разработки используйте `bun run build:extension`. Через
`Load unpacked` подключается стабильная установленная копия в
`~/Library/Application Support/com.mine.app/clipper/extension`, не checkout.

Native host и payload расширения входят в `.app`. Runtime maintenance начинается
после первого интерактивного кадра; build/install manifests убирают полное
хеширование из обычного startup path. Дальше запущенный Mine раз в 5 минут и
при возврате в окно сверяет помощник, копию расширения и регистрацию в
браузерах со своей сборкой и при расхождении ставит свои
(`SPEC_ONBOARDING.md`, О5).
Для dev-установки без `.app`: `bun run clipper:install-host`. После
`bun run install:local-app` его не запускать: он поставит отдельно собранный
помощник поверх помощника приложения, а запущенный Mine вернёт свой. Сборка
без запуска не меняет установленный host или стабильную browser-копию.
Capture больше не требует рабочего SQLite до записи исходников. Dev ID:
`eioalidaccoahofcggkbinalibpajokh`; старый browser storage другого ID не
переносится автоматически. При старом ID сначала выяснить исход pending;
до этого не запускать новую `.app`, `Repair registration` или
`clipper:install-host`: они заменяют allowlist. При unknown сохранить старые
расширение, helper и регистрацию. Диагностический native-shell smoke не меняет
пользовательский host.

## Operational launch rule

- Do not start localhost/Vite/browser dev server for routine app launch unless
  the user explicitly asks for a browser/dev-server workflow.
- When the user asks to launch the app, open the macOS `.app` bundle with
  `open` so no extra terminal window remains attached to the app.
- Use `cargo tauri dev` only when the task explicitly needs live frontend
  development or a localhost-backed dev session.
- Проверки с окнами открывают их на встроенном экране MacBook, а если его нет
  (крышка закрыта), на основном мониторе, и не отбирают фокус у программы
  пользователя (решение пользователя 29.11.2026). Экран выбирает одно правило
  `src-tauri/src/check_screen.rs`; тесты окон и запуск проверки собранного
  приложения берут его, а не своё (SPEC_SYSTEM_RELIABILITY.md, INV-05).

## Code culture

**Мы не делаем MVP. Мы делаем финальный продукт.** Код бесплатен (пишет ИИ), время дорого (тратит человек на отладку). Оптимизируем корректность, не скорость написания.

Полный набор принципов, антипаттернов и чеклист — в `PRINCIPLES.md`.

### Рабочий цикл на каждый модуль

```
1. SPEC    — спецификация (типы, API, поведение, edge cases)
2. REVIEW  — проверка SPEC на соответствие PRINCIPLES.md
3. CODE    — реализация строго по спецификации
4. TEST    — тесты на все сценарии из SPEC
5. VERIFY  — нет отклонений от SPEC, нет антипаттернов
6. COMMIT  — коммит с ссылкой на SPEC
```

### Ключевые правила

- Контракт первичен: SPEC → реализация → тесты (не наоборот)
- Нулевой технический долг: нет TODO, FIXME, HACK, «потом»
- Типобезопасность сквозная: Rust → specta → TypeScript (автогенерация)
- domain/ не знает о storage/, commands/ не содержит логики
- Ошибки типизированы (enum, не строки), содержат контекст
- Производительность — архитектурное решение, не оптимизация «потом»
- Правка, которую человек видит или трогает руками, сдаётся с проверкой его сценария: браузерная проверка без окна с настоящими событиями указателя и клавиатуры на реальной скорости и утверждениями о том, что человек видит. Проверка падает на коде до правки; если не падает, она не проверяет правку (решение пользователя 17.11.2026)
- Перед сборкой идёт только `bun run verify:core` (около 5 минут), за ней сборка и установка. Браузерные проверки изменённых мест (`bun run verify:changed`, сценарии `test:browser`, связанные с файлами, изменёнными с прошлой сборки) запускаются после установки, в фоне; упавшее в них становится строкой `PLAN.md`, и о нём сообщают пользователю. Полный набор `bun run verify` сборку и пуш не блокирует и запускается отдельно. Причина: за шесть полных прогонов 01–06.12.2026 набор не нашёл ни одной ошибки, заметной в приложении, и семь раз упал из-за самих сценариев, а сборка, заказанная 05.12, была готова 06.12; отбор по изменённым файлам для пачки интерфейса выбирает 33 сценария из 35 и время не возвращает. Правило возвращается к проверкам до сборки, если до установленного приложения дойдёт ошибка, которую они поймали бы (решение пользователя 06.12.2026; заменяет решения 17.11.2026 и 01.12.2026 о полной проверке)
- Сценарий браузерной проверки, который дважды упал из-за устаревания, а не из-за ошибки продукта, переписывается так, чтобы не зависеть от случайных деталей (текст заголовка плитки, порядковый номер плитки, момент чтения состояния), или удаляется (решение пользователя 06.12.2026)
- Между частями работы идут проверки изменённых файлов. Сборку и установку приложения (`build:local-app`, `install:local-app`) запускают только по команде пользователя. Нагрузочных циклов и повторных прогонов «для статистики» нет: пользователю нужна быстрая итерация, а не занятый на день компьютер (решение пользователя 01.12.2026)

## Style conventions

### Rust
- `snake_case` для функций и переменных
- `PascalCase` для типов и структур
- Clippy с правилами по умолчанию, без `pedantic`; предупреждение роняет `bun run check:clippy` в `verify:core` и CI
- Ошибки через `thiserror` + `anyhow`

### TypeScript / React
- Функциональные компоненты, хуки
- `camelCase` для переменных и функций, `PascalCase` для компонентов
- Строгий TypeScript (`strict: true`)
- Без `any`, без `as` кастов без обоснования

### Общее
- Длинное тире (—) вместо двойного дефиса в текстах
- Комментарии на английском в коде, документация на русском

## Documentation maintenance

| Document | When to update |
|---|---|
| PRINCIPLES.md | Крайне редко — только если принцип доказал неверность |
| CLAUDE.md | Structure, stack, commands, or git config changed |
| ARCHITECTURE.md | New component, architectural decision, dependency, or SPEC file created |
| PLAN.md | Task started/completed, new tasks discovered, scope changed, phase status changed. Живые проверки пользователем в план не вносятся: ни строками, ни припиской к статусу (решение пользователя 29.11.2026) |
| DEVLOG.md | After every git push. One entry = one work session |

When creating a feature specification, create `SPEC_<feature>.md` in the project root and add a link to "Required reading" section above (группа «По теме работы») and to "Related documents" line in ARCHITECTURE.md.

Первая строка под заголовком каждой `SPEC_*.md` начинается с `**Состояние:**` и называет состояние (реализовано, частично, не реализовано, отменено, отложено), его источник и дату последней сверки с кодом. Строку обновляет тот, кто меняет спецификацию или код по ней.
