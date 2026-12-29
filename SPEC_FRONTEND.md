# SPEC: Frontend

**Состояние:** реализовано; разделы несут свои даты и статусы. Источник: PLAN.md, Phase 5. **Сверка с кодом:** 15.11.2026, существование названных файлов; раздел «Медиа элемента из текста заметки» написан вместе с кодом и тестами 01.12.2026; ⌘-щелчок в «Grid Group Selection» вместе с кодом и тестами 02.12.2026; Р1, Р3, Р5, Р9, М2, М4 и «Видеопрезентация источника элемента» переписаны по SPEC_OPEN_ELEMENT_UNIFIED.md вместе с кодом и тестами 13.12.2026.

## Видеопрезентация источника элемента

Наличие текста не исключает просмотр видео. Проверенный основной URL поддерживаемого видеопровайдера задаёт внешнее воспроизведение независимо от вида элемента. В просмотре доступны проигрыватель и транскрипт; внешний проигрыватель загружается сразу при открытии элемента, без автоплея: воспроизведение запускает пользователь в самом проигрывателе (решение пользователя 27.09.2026). Основной локальный видеофайл сохраняет приоритет. Ссылки внутри обычного текста не меняют презентацию элемента. С 01.12.2026 видео YouTube это и строка `![](адрес)` в тексте: её проигрыватель стоит на месте строки (раздел «Медиа элемента из текста заметки»). С 13.12.2026 проигрывателя над текстом нет: у заметки, в тексте которой нет строки ролика из `url` и нет своего видео, проигрыватель стоит частью прежнего вида на месте, куда строку запишет перевод, после H1 или первым (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). Видео свойства `file` тоже стоит в тексте и играет, как любое видео текста.

Проигрыватель YouTube не встраивается в документ интерфейса. YouTube отказывает встраиванию без HTTP `Referer` (ошибка проигрывателя 153), а WKWebView со схемы `tauri://localhost` его не передаёт. Поэтому приложение по первому запросу поднимает локальный сервер на случайном порту, один порт на оба адреса, которыми macOS называет `localhost`: `127.0.0.1` и `::1` (SPEC_DEEP_AUDIT.md, Е2.17; до 13.10.2026 сервер слушал только IPv4, и по адресу `::1` не отвечал никто, его мог занять любой другой процесс). На Маке без IPv6 сервер слушает только `127.0.0.1`. Он отдаёт только страницу-обёртку `http://localhost:<порт>/youtube/<id>`, и уже она встраивает YouTube, передавая свой адрес как `Referer`. Имя `localhost` обязательно: с голым IP в `Referer` YouTube отказывает части роликов. Адрес обёртки выдаёт команда `youtube_player_url` по основному URL элемента. Она проверяет его той же грамматикой провайдера, иначе сервер не запускается. Интерфейс запрашивает адрес при открытии элемента; пока адреса нет, видна сохранённая обложка. Если адрес получить не удалось, поверх обложки показывается «This video can't play inside Mine.», ссылка на источник остаётся. CSP окна разрешает кадры только `'self'` и `http://localhost:*`. Реализация: [youtube_embed.rs](src-tauri/src/youtube_embed.rs), [YoutubeSourcePlayer.tsx](src/components/YoutubeSourcePlayer.tsx).

В ленте изображения тела и галереи сохраняют приоритет. Для видеоссылки без такого превью используется сохранённая миниатюра как изображение, не как локальный ролик. Изменённый рецепт использует существующее версионирование производного превью. Markdown и медиа старых элементов не переписываются.

Приёмка: старый элемент с транскриптом и миниатюрой; ссылка без транскрипта; обычная статья; локальное видео; галерея; недопустимый домен; отказ внешнего проигрывателя; восстановление превью из прежних исходников; фактическое воспроизведение в WKWebView со страницы на пользовательской схеме: прямое встраивание даёт ошибку 153, через обёртку проигрыватель переходит в состояние «играет».

## Медиа элемента из текста заметки (01.12.2026)

Часть Ч3 [SPEC_NOTE_BODY_CONTENT.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_NOTE_BODY_CONTENT.md>): МТ2.5, МТ2.6, МТ3.4, МТ11.3, МТ11.5. Лента, превью и боковое меню этим разделом не меняются. Реализация: `src/components/Detail.tsx`, `src/components/YoutubeSourcePlayer.tsx`, `src/lib/youtubeSource.ts`, `src/lib/openElementMenus.ts`, правило ширины в `src/styles/global.css`.

**Поля строки элемента.** `media_file` это путь главного медиафайла от корня пространства при любом происхождении. `media_file_origin` говорит, где заметка его называет: `property` (свойство `file`) или `body` (единственная вставка текста). Строка, прочитанная до появления поля, читается как `property`. `video_covers` это словарь «номер видео YouTube → путь файла обложки от корня пространства».

**М1. Действия главного медиафайла** (МТ2.5). Ссылка на медиа (`MediaAssetRef`) главного файла берёт `reference_kind` по происхождению: `frontmatter_file` у `property`, `body_embed` у `body`. Номер вхождения у `body` это место вставки среди `![` текста: первая `![`, которая не строка YouTube. У заметки из одной вставки это 0. Строка YouTube перед вставкой в счёт идёт, потому что ядро считает все `![` текста (SPEC_AUDIT_FIXES.md, Г1.4), поэтому у заметки «строка YouTube и картинка» номер 1.

**М2. Главный медиафайл показан один раз** (МТ2.6, МТ6.3). С 13.12.2026 (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1, ОЭ5) главный медиафайл рисует его вставка в тексте, на своём месте, как любую вставку; отрисовки над текстом нет.

- Файл свойства `file`, который не называет ни одна вставка текста вне кода (правило ядра `names_same_media_file`: пути равны, или одна ссылка это последние части пути другой), стоит частью прежнего вида на месте, куда его запишет перевод (МТ1.2). Действия этой части адресуются свойству (`frontmatter_file`), действия вставки адресуются вставке (`body_embed`).
- Файл, который называют и свойство, и вставка, рисует только вставка.
- До 13.12.2026 картинка, видео или файл стояли над текстом, а их вставка в тексте пропускалась; одиночное видео держало ширину своей рамки.

**М3. Картинка страницы у ссылки с заголовком** (МТ3.4). Заметка «заголовок и вставка картинки» это статья: картинку страницы рисует текст, под заголовком, с действиями картинки текста. Отдельного кода для неё нет.

**М4. Проигрыватель YouTube на месте строки** (МТ11.3).

- Вставка в синтаксисе картинки, адрес которой читается грамматикой `parseYoutubeSource`, это видео. Отрисовка картинок текста (`ArticleBodyImage`) рисует на её месте `YoutubeSourcePlayer`, в чтении и в виджете редактора. Картинка с этим адресом не рисуется. Обычная ссылка и голый адрес остаются ссылками.
- Проигрыватель тот же, что стоял над текстом до 13.12.2026, с тем же поведением: страница-обёртка запрашивается, когда проигрыватель нарисован, без автоплея (раздел «Видеопрезентация источника элемента», решение пользователя 27.09.2026). До ответа и при отказе виден кадр с обложкой.
- Место в тексте. Проигрыватель стоит в рамке действий медиа (`MediaAssetActionFrame` без медиафайла), в которой стоят все медиа текста, поэтому абзац из одних медиа ставит его своей строкой с теми же отступами, что картинку и видео (Р5: `my-5` у абзаца, 16 px между строками). Своего нижнего отступа у проигрывателя строки нет.
- Ширина. Проигрыватель строки занимает ширину колонки (Р1): правило `global.css` даёт его рамке в абзаце из медиа `width: 100%` вместо `fit-content` картинки. Пропорция `16:9`, чёрный фон, скругление `rounded-1` и обложка `object-contain` это кадр нынешнего проигрывателя, они не меняются. Новых значений нет.
- Предел высоты рамки медиа (Р7) проигрыватель не обрезает. Расчёт: при ширине колонки 680 кадр высотой 382,5 px, строка `Open Original` 28 px, строка загрузки около 40 px, всего около 451 px. Наименьшая высота страницы 600 px (`WINDOW_MIN_HEIGHT` без полосы вкладок), предел 85 % от неё это 510 px.
- Проигрыватель один на ролик из `url`. Проигрыватель по свойству `url` стоит частью прежнего вида, только если в тексте нет ни строки этого ролика, ни своего видео (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). Строка другого ролика его не снимает.
- С 13.12.2026 текст рисует любой элемент, строки YouTube рисует отрисовка картинок текста, и вида по типу элемента нет. До этого ссылка и медиаэлемент рисовали текст только ради строк YouTube, в коробке `p-6` под медиа.

**М5. Обложка ролика** (МТ11.5). Одно правило для проигрывателя над текстом и на месте строки (`youtubeCoverReference`): файл из `video_covers` по номеру видео; иначе файл `thumbnail`, если номер ролика равен номеру из `url`; иначе адрес `https://i.ytimg.com/vi/<номер>/hqdefault.jpg`. `thumbnail`, записанный веб-адресом, файлом обложки не считается, как прежде. Адрес из сети рисуется напрямую, политика страницы разрешает `img-src https:`.

**М6. Меню проигрывателя строки до части Ч6.** Команды `Download Media` и `Delete Embed` знают только элемент и берут ролик из его `url`. Поэтому проигрыватель ролика, который не равен ролику из `url` элемента, предлагает только `Open Original` и `Copy Link` по адресу своего ролика, не читает состояние загрузки элемента и не показывает её строку. Проигрыватель строки ролика из `url` предлагает все четыре пункта. Часть Ч6 даст командам пару «элемент и номер видео» и снимет ограничение (SPEC_NOTE_BODY_CONTENT.md, «Состояние после Ч3»).

**М7. Вложенная заметка.** Вставка заметки `![[заметка]]` рисует заметку элементом ленты (`ReadOnlyElementPreview`, SPEC_READING_MODE.md, Ч11), а не её текстом. Строка YouTube вложенной заметки там не рисуется ни проигрывателем, ни картинкой: лента этой частью не меняется.

Проверки: `src/components/Detail.noteBody.test.tsx`, `src/components/editing/youtubeLine.test.tsx`, `src/components/YoutubeSourcePlayer.test.tsx`, `src/lib/youtubeSource.test.ts`, `src/lib/openElementMenus.test.ts`, `src/lib/elementLayout.test.ts`. В браузере без окна `bun run test:detail-image-geometry`, случай `youtube line`: строка проигрывателя шириной колонки 680 от её левого края, кадр 16:9, отступы над и под строкой равны отступам строки картинки (20 px), своих отступов у проигрывателя нет, `Open Original` внутри строки, запросов в сеть нет. Без правила ширины проверка падает: строка шириной 300 вместо 680.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md) | [SPEC_PRD.md](SPEC_PRD.md) | [SPEC_DISPLAY_TITLE.md](SPEC_DISPLAY_TITLE.md) | [SPEC_SEARCH.md](SPEC_SEARCH.md) | [SPEC_INTEGRATION.md](SPEC_INTEGRATION.md) | [SPEC_GROUP_SELECTION.md](SPEC_GROUP_SELECTION.md) | [SPEC_ELEMENT_MERGE.md](SPEC_ELEMENT_MERGE.md) | [SPEC_FEED_SCROLL_PERFORMANCE.md](SPEC_FEED_SCROLL_PERFORMANCE.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md) | [SPEC_OBSIDIAN_WIKILINKS.md](SPEC_OBSIDIAN_WIKILINKS.md) | [SPEC_TEXT_SELECTION_EXTRACTION.md](SPEC_TEXT_SELECTION_EXTRACTION.md) | [SPEC_TABS.md](SPEC_TABS.md)

## Overview

React 19 + TypeScript + TailwindCSS v4 фронтенд для Mine. Работает внутри Tauri v2 WebView (Safari/WebKit). Взаимодействует с Rust-бэкендом через `@tauri-apps/api/core` (invoke). Ассеты (thumbnails, медиафайлы) отображаются через `convertFileSrc`.

С 03.10.2026 страниц интерфейса три вида, у каждого свой HTML-вход Vite: страница вкладки (`index.html`, метка `tab-<tab_id>`, одна на живую вкладку), полоса вкладок (`tabbar.html`, `src/tabbar/`, метка `tabbar-<window_id>`, одна на окно) и окно настроек (`settings.html`, метка `settings`). Окна `main` больше нет. Контракт вкладок: [SPEC_TABS.md](SPEC_TABS.md), раздел ниже «Страница вкладки».

## TypeScript types

Backend DTO и типизированные ошибки генерируются из Rust/Specta в committed
`src/types/generated.ts`. `src/types/index.ts` только реэкспортирует generated
контракт и объявляет действительно frontend-owned interaction/view types.
`bun run bindings:generate` обновляет файл, а `bun run bindings:check` и
`verify:core` запрещают drift между Rust и TypeScript. Примеры ниже описывают
форму generated типов, но не являются вторым ручным источником правды.
Generic `CommandError` сериализуется tagged union и нормализуется единым IPC
adapter в читаемый JavaScript `Error`; feature-specific tagged errors проходят
без потери `kind` к соответствующим UI handlers.

### IndexedElement

```typescript
interface IndexedElement {
  id: number;
  slug: string;
  element_kind: "article" | "media" | "link" | "channel"; // derived runtime/element kind
  title: string | null; // legacy frontmatter.title; not canonical for new writes
  content_heading: string | null; // first body H1, if present
  display_title: string | null; // first body H1, then legacy title; null for untitled elements
  fallback_label: string; // filename stem / media filename for non-title surfaces
  description: string | null;
  url: string | null;
  media_file: string | null; // the primary media file as a path from the space root, whichever way the note names it
  media_file_origin: "property" | "body" | null; // the `file` property or the text's only embed; null exactly when media_file is
  video_covers: { [videoId: string]: string }; // cover files of the YouTube videos of the text
  thumbnail: string | null;
  saved_at: string;
  source: string | null;
  width: number | null;
  height: number | null;
  author: string | null;
  body: string;
  preview_text?: string | null; // same stripped preview buffer used by feed elements
  first_image: string | null; // indexed primary inline image candidate
  media_urls: string | null; // indexed JSON array of inline/local media refs
  related_notes: string[];
  tags: string[]; // legacy physical name; semantic meaning: CollectionRef[]
}
```

`LightElement` mirrors the feed-safe subset of `IndexedElement`. In active Surface
Search mode it may include search-only metadata. The Hybrid Search metadata
shape is:

```typescript
interface SearchMatch {
  field: "title" | "description" | "author" | "body" | "url" | "semantic";
  kind: "exact" | "prefix" | "fuzzy" | "alias" | "semantic";
  excerpt: string;
  ranges: Array<{ start: number; end: number }>;
  score: number;
  explanation?: string;
}
```

`search_match` is search-only metadata. It must be absent or `null` in normal
route snapshots. `ranges` are backend character offsets, so `FeedElement` rendering
slices excerpts by Unicode characters rather than JavaScript UTF-16 code units.

Frontend title rendering follows [SPEC_DISPLAY_TITLE.md](./SPEC_DISPLAY_TITLE.md):
element title slots use `display_title` and render it as one line with ellipsis.
If `display_title` is null, social/quote/media elements do not invent a title
slot; utility surfaces can still show `fallback_label`.

`element_kind` is the source of truth for element/detail rendering. Element
rows carry no `frontmatter_type` since 29.11.2026 (SPEC_ELEMENT.md, «Типы
обмена»), and `create_element` takes none: the content decides. Media presentation is resolved from `element_kind`, `media_file`, `thumbnail`,
`preview_manifest`, dimensions, URL, and file extension.

### TagCount

```typescript
interface TagCount {
  tag: string; // legacy physical name; semantic meaning: CollectionRef
  count: number;
}
```

`TagCount` и поле `tags` у `IndexedElement` несут только коллекции, у которых
есть страница (решение пользователя 10.10.2026,
[SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К9).
`addTag` к имени без страницы отказывает с `CommandError` вида
`collection_not_found` (К7); `removeTag` страницу не проверяет (К8).

### Статистика пространства

Типа `VaultStats` и команды `get_vault_stats` нет с 13.10.2026 (срез 46.10):
счётчик элементов показывал только ряд метаданных внизу окна (Alt 2), в
действующем ряду чисел нет (DESIGN_SYSTEM.md, «Верхние ряды»).

### ChannelDto

```typescript
interface ChannelDto {
  tag: string; // legacy physical name; semantic meaning: CollectionRef
  description: string | null;
  color: string | null;
  icon: string | null;
  position: number;
  created_at: string;
  element_count: number;
}
```

### ScanResult

```typescript
interface ScanResult {
  indexed: number;
  errors: number;
}
```

### RenameElementResult / RenameElementError

```typescript
interface RenameElementResult {
  old_slug: string;
  new_slug: string;
}

type RenameElementError =
  | { kind: "no_vault" }
  | { kind: "element_not_found"; slug: string }
  | { kind: "invalid_filename"; reason: string }
  | { kind: "name_taken"; requested: string }
  | { kind: "internal"; message: string };
```

### MergeElementsResult

```typescript
interface MergeElementsResult {
  element: IndexedElement;
  merged_slug: string;
  removed_slugs: string[];
}
```

## IPC layer — `lib/commands.ts`

Тонкая обёртка над `invoke()`. Каждая функция строго типизирована:

```typescript
selectVault(path: string): Promise<ScanResult>
getVaultPath(): Promise<string | null>
getElement(slug: string): Promise<IndexedElement | null>
createElementFile(params: CreateElementParams): Promise<IndexedElement>
extractTextSelection(params: ExtractTextSelectionParams): Promise<IndexedElement>
prepareDeleteElement(slug: string): Promise<DeleteElementPlan>
deleteElement(slug: string, deleteUnusedMedia?: boolean): Promise<DeleteElementOutcome>
prepareDeleteElements(slugs: string[]): Promise<DeleteElementsPlan>
deleteElements(slugs: string[], deleteUnusedMedia: boolean): Promise<DeleteElementsOutcome>
mergeElements(orderedSlugs: string[]): Promise<MergeElementsResult>
renameElementFile(oldSlug: string, newStem: string): Promise<RenameElementResult>
addTag(slug: string, tag: string): Promise<void>
removeTag(slug: string, tag: string): Promise<void>
setElementsMembership(slugs: string[], tag: string, connected: boolean): Promise<void> // all or none
checkCollectionName(oldTag: string | null, name: string): Promise<string | null>
listTaxonomySnapshot(): Promise<TaxonomySnapshot> // collections and their counts
createChannel(tag: string): Promise<ChannelDto>
deleteChannel(tag: string): Promise<boolean>
listVaultConflictPaths(): Promise<string[]>
listVaultConflicts(): Promise<VaultConflict[]>           // throws VaultConflictError
resolveVaultConflict(path: string, choice: ConflictChoice, expectedTokens: string[]): Promise<void> // throws VaultConflictError
```

## Конфликты iCloud

Реализовано 11.10.2026 ([SPEC_ICLOUD_CONFLICTS.md](SPEC_ICLOUD_CONFLICTS.md),
ВК10 по ВК12; команды в SPEC_INTEGRATION.md, «Конфликты iCloud»). Плашки в
шапке бокового меню больше нет: `VaultConflictsBanner` удалён.

- `VaultConflictsNotice` (`src/components/VaultConflictsNotice.tsx`, окно
  `VaultConflictsDialog` в том же файле) стоит в стопке уведомлений App только
  у ведущей вкладки готового пространства (`lead && vaultReady`), с ключом по
  пути пространства.
- Число конфликтов уведомление читает `listVaultConflictPaths()` (пути из
  индекса, без запуска помощника) при открытии и по событию своей страницы
  `vault-conflicts-changed { count }` (`listenPage`).
- Крестик прячет уведомление, пока среди путей не появится новый; память
  закрытия живёт только в странице. `Review` открывает окно, которое при
  открытии читает версии `listVaultConflicts()`.
- Решение идёт через `resolveVaultConflict(path, choice, expectedTokens)` с
  версиями, которые показало окно; ошибки приходят типом
  `VaultConflictError` (обёртка в `src/lib/commands.ts` приводит к нему любой
  отказ). Тексты и вид окна в DESIGN_SYSTEM.md, «Окна», и в
  SPEC_ICLOUD_CONFLICTS.md, ВК11.

## Страница вкладки

Реализовано 03.10.2026 ([SPEC_TABS.md](SPEC_TABS.md)). Каждая вкладка это отдельная страница `index.html` со своей памятью; бэкенд говорит странице, какая она вкладка, а страница сообщает, что показывает.

**События страницы** (В21, В22). Бэкенд адресует события страницам по меткам: новости пространства уходят вкладкам этого пространства, роль вкладке, состояние полосе её окна. Страница подписывается только на свои события через `listenPage` ([pageEvents.ts](src/lib/pageEvents.ts)), то есть `getCurrentWebview().listen()`; события без пространства (`settings-changed`, `shortcuts-changed`, `update-status`) приходят и так. Общий `listen` и `once` из `@tauri-apps/api/event`, `getCurrentWindow()` и `getCurrentWebviewWindow()` в коде вкладок и полосы запрещены правилом ESLint `no-restricted-imports` ([eslint.config.js](eslint.config.js); исключения `src/settings/**`, `src/test/**` и тесты), правило проверяет `src/lib/pageEvents.lint.test.ts`, исходники полосы проверяет `src/tabbar/sourceGuard.test.ts`. Общий `listen` слышал бы события чужих вкладок, а метка окна записывается в страницу один раз при создании и после переноса вкладки в другое окно устаревает. Действия с окном идут командами бэкенда: перетаскивание окна за хром `startWindowDrag` (`useChromeDragGesture`), цвет фона окна `reportWindowSurface` (`useNativeWindowChromeSurface`). Бросок файлов слушает `getCurrentWebview().onDragDropEvent`: слушатель уровня окна в дочерней странице ничего не получает.

**Запуск вкладки.** `App` до первого экрана читает `get_tab_bootstrap()`: `tab_id`, `window_id`, пространство вкладки, её `TabView`, раскладку бокового меню окна, роль ведущей и признак `fresh_start` (сохранённых окон не было). Вне Tauri (браузерные маршруты разработки) ответа нет, и страница ведёт себя как до вкладок. Вкладка возвращается к своей памяти (В18, В40): место открывается до первого чтения маршрута, поэтому лента сразу читает нужную коллекцию; режим Grid или Graph, открытый элемент с режимом связей, фильтр коллекций и прокрутка к элементу-якорю. Якорь ищется не дальше `SCROLL_RESTORE_PAGE_LIMIT` (25) страниц ленты, иначе лента открывается с начала. Исчезнувшая коллекция ведёт на Everything, исчезнувший элемент закрывается.

**Память вкладки** (В31). Вкладка сообщает свой `TabView` командой `report_tab_view` не чаще раза в 250 мс (`createTabViewReporter` в [tabPage.ts](src/lib/tabPage.ts)) и не повторяет уже сообщённое. Ключи `mine.mainViewMode`, `mine:sidebar` (и прежний `arena:sidebar`) уходят из `localStorage`: при запуске без сохранённых окон их значения становятся режимом первой вкладки и боковым меню первого окна, затем ключи удаляются; `mine:recentTags` удаляется вместе с записью в него (`takeLegacyTabState`, В79).

**Переключение вкладок** (В5, В41). Первый экран вкладки (первый маршрут, экран без пространства или ошибка) через два кадра сообщается командой `tab_painted`, и бэкенд только после этого скрывает прежнюю вкладку. Событие `tab-visibility-changed` говорит странице, показана она или скрыта ([tabVisibility.ts](src/lib/tabVisibility.ts)); собственный `visibilitychange` страницы сигналом не служит, потому что перенос вкладки в другое окно на 1 мс скрывает страницу. При скрытии `pauseTabMedia` ставит на паузу видео и звук страницы и встроенный проигрыватель YouTube (команда `pauseVideo` через `postMessage`); при показе ничего само не запускается, автозапуск ленты ждёт `useTabVisible` и свои правила, а страница снова сообщает кадр.

**Ведущая вкладка** (В19, В20). Роль приходит в `TabBootstrap.lead` и событием `space-lead-changed`. Только ведущая вкладка ведёт вторую фазу миниатюр (`useThumbnailUpgrade`), показывает уведомление о ходе индексации, пометку первого элемента и рекомендацию Keep Downloaded. Закрытое уведомление индексации запоминает бэкенд (`dismiss_space_notice`, `space_notice_dismissed`).

**Прочие события вкладки.** `tab-refresh-requested` запускает сверку с диском вместо прежних `focus` и `visibilitychange` (бэкенд шлёт его видимой вкладке окна, вернувшегося в фокус, раз на пространство и не чаще 10 с, В42). `tab-space-forgotten` переводит вкладку к выбору пространства (В70). `tab-go-everything` возвращает вкладку на Everything после открытия пространства из Finder или расширения (В72). `vault-changed` от команды другой вкладки несёт `renames`: место и открытый элемент следуют за переименованием (В15 по В18).

**Клавиши и новые вкладки.** ⌃Tab и ⌃⇧Tab страница ловит в фазе перехвата из любого экрана и передаёт `activateAdjacentTab` (SPEC_KEYBOARD.md, «Вкладки и окна»). Переключатель пространств открывает пространство в новой вкладке по ⌘-щелчку, ⌘Return и действию строки `Open in New Tab` (`onOpenInNewTab` у `VaultSwitcher`, команда `new_tab(vault_id)`, В52); обычный выбор меняет пространство этой вкладки.

**Ввод в дочерней странице** (В80). `installControlCharGuard` ([controlCharGuard.ts](src/lib/controlCharGuard.ts)) в `src/main.tsx` и `src/tabbar/main.tsx` отбрасывает ввод символов с U+001C по U+001F (`beforeinput` вида `insert*`): стрелки в дочерней странице macOS вставляют их в поле (tauri #10194).

## Delete confirmation

- Grid and Detail delete entry points open the same App-level delete dialog through `prepareDeleteElement` before committing.
- Решение пользователя 11.10.2026 ([SPEC_INTEGRATION.md](SPEC_INTEGRATION.md), «Поведение delete_element»): план окна приходит из индекса, окно открывается, когда план готов, и сразу в своей ширине. Файл, который окно предлагало удалить, а удаление оставило по сверке с диском, называет уведомление `Media kept`.
- If the plan has `unused_media`, the dialog shows compact previews, uses the element thumbnail/poster for video previews, and offers both `Keep media` and `Delete`.
- `Keep media` commits with `deleteUnusedMedia=false`: only the `.md` element and derived artifacts are removed.
- Media referenced by other elements is never offered for deletion and remains on disk.
- Batch delete uses the same plan-first contract through
  `prepareDeleteElements(slugs)`. The returned `DeleteElementsPlan` is computed
  against the whole selected set, so media shared only among selected elements can
  be offered as `unused_media` once. Commit uses one `deleteElements(slugs,
  deleteUnusedMedia)` backend command instead of looping over `deleteElement`.
- Групповое удаление (реализовано 11.10.2026, SPEC_GROUP_SELECTION.md, «Batch
  Delete»). Каждое `Delete` выделения (кнопка ряда команд, меню ⌘K, меню
  правого щелчка, Backspace) вызывает одну функцию Grid
  `requestDeleteSelection()`. Один выделенный элемент идёт в
  `onRequestDelete(slug)`, то есть в `Delete element?` этого элемента; два и
  более открывают окно группового удаления. Окно одно, у Grid:
  `DeleteSelectionWindow` в `DeleteSelectedElementsDialog.tsx`, новое на каждый
  запрос (ключ по номеру запроса). `GroupSelectionCommands` и
  `GroupSelectionElementMenu` своих окон не держат и только вызывают
  `requestDeleteSelection()`.
- Общие части обоих окон удаления живут в одном модуле
  `src/components/DeleteWindowParts.tsx`: описание `deleteWindowDescription`
  (DESIGN_SYSTEM.md, «Тексты окон»), описание ошибки плана
  `deletePlanErrorDescription`, сетка превью `DeleteMediaPreviewGrid`, выбор
  оставленных предложенных файлов `keptOfferedMedia` и уведомление
  `DeleteKeptMediaNotice` (`Media kept`).
- Окно группового удаления, в отличие от `Delete element?`, остаётся открытым,
  пока идёт пакет: нажатая кнопка показывает `Deleting…`, остальные
  недоступны, сбой показывается в окне над кнопками, выделение сохраняется.
  `Delete` передаёт `deleteUnusedMedia = true`, только когда окно предлагает
  медиа; окно удаляет элементы своего плана (`plan.slugs`). Успех закрывает
  окно, очищает выделение, закрывает открытый элемент, если он был в
  выделении, и показывает `Media kept` по `keptOfferedMedia`.
- Сбой удаления, чьё окно уже закрыто (DESIGN_SYSTEM.md, «Сбой после
  закрытия окна»): `performDeleteElement` показывает уведомление этой вкладки
  `Could not delete the element`, `handleDeleteTagFromAll` уведомление
  `Could not delete the collection` с тем, что успело измениться. Заголовки и
  строка «что изменилось» (`deleteCollectionFailureSummary`) живут в
  `src/lib/deleteFailure.ts`; вывод только в консоль запрещён.

## File drop overlay

The global file `DropZone` listens to its own page's Tauri drag/drop events
(`getCurrentWebview().onDragDropEvent`, SPEC_TABS.md, В22) and should
show the import overlay only for real file drags. It must gate overlay state on
the Tauri `enter` event carrying at least one path. Plain native drags inside
the WebView, including selected text extraction drags, must not show the `Drop
files to add` overlay. While the overlay is visible, `Escape` cancels the
overlay state without importing anything.

A drop that comes while another is still being added waits its turn; every
file of a drop becomes an element past one that fails; the import overlay
shows `Importing...` while any drop is being added. Files that could not
become elements are the tab's notice (`createElementsInTurn` in
`src/lib/createElements.ts`, shared with ⌘V; DESIGN_SYSTEM.md, «Сбой после
закрытия окна»; SPEC_DEEP_AUDIT.md, Е6.4, Е6.5). Before 13.10.2026 a second
drop was thrown away, a failure stopped the drop, and a red `Failed to import`
element over the feed did not name what had already come in.

One mounted `DropZone` owns exactly one Tauri subscription. React rerenders and
callback identity changes must not resubscribe it. If the asynchronous
registration resolves after unmount, the returned listener is immediately
removed. Repeated copies of the same path inside one native `drop` payload are
collapsed before import. One physical file drop therefore creates one element per
unique path, including in development Strict Mode and after hot reloads.

## Native selection policy

Mine runs as a native-feeling WebKit app, so app chrome must not expose random
blue system selection rectangles while the user drags across the toolbar,
sidebar, feed elements, metadata rail, hover previews, or media surfaces.
`global.css` disables `user-select` at the app level and disables native
image/video drag. Only editable controls (`input`, `textarea`, `select`,
`contenteditable`) and Detail article prose (`[data-article-body]`) opt back
into text selection.

Detail article text remains the only non-editable reading surface where native
selection is expected. Inline media extraction surfaces inside that prose opt
back out while they are draggable, so image extraction uses Mine's pointer
drag path rather than WebKit's native image drag.

## Text selection extraction

Detail article body supports sending a selected text range to a concrete
sidebar collection without turning article text itself into a draggable
surface. Normal selection creation, double-click word selection, triple-click
paragraph selection, system highlighting, `Cmd+C`, and the browser/WebView
context menu remain native.

The primary runtime path is a compact selection action bar. After a valid
selection inside the article body, Detail shows one horizontal floating menu
near the first selected rendered Markdown block:

- left: drag grip. The user drags this grip, not the native highlighted text.
  It is a `dnd-kit` draggable with payload `type: "text_selection"`, so it uses
  the same Pointer Events drag stack as element, tag, and inline-media drags and
  does not depend on WebKit HTML5 selected text drag behavior. Visually it uses
  the same ghost icon button contract as close: no independent border or fill.
- right: `Create Element`, `Delete Text`, and close.

`Create Element` opens the same searchable channel picker contract as media asset
`Create Element`: `Everything` plus channels, shared `SearchMenuInput`, shared
`QuantizedMenuScrollArea`, and optional channel creation when the filtered list
is empty. It uses the same `Plus` icon convention as the main grid group-action
bar. Selecting `Everything` creates the text element without collection membership.

`Delete Text` removes the selected text from the source article. It uses the
`Trash2` icon and patches only the selected text range; it does not delete the
source element and does not create a new element. Close clears the transient native
selection/action bar without creating, deleting, or modifying content.

Placement is calculated by the shared text-selection action-bar placement
helper. The action bar is rendered through a `document.body` portal and is
measured from its real DOM size; width constants are only first-frame fallback.
It is horizontally centered over the first valid `selection.getClientRects()`
rect, then clamped to the visible article safe area. It prefers the area above
the selected range; when there is not enough top room it flips below the
selected range. Top-right and top-left selections therefore stay visible by
applying flip first and horizontal clamp second.

Native selected-text drag is not a Mine command. If WebKit/OS allows the user
to drag the highlighted text range itself, Mine does not write Mine metadata to
that native drag and sidebar rows must not create elements from it. Element creation
is deterministic and only happens through the visible selection handle.

Rendered Markdown block elements carry source offsets in
`data-mine-md-start` / `data-mine-md-end`. The extraction payload anchors to
the first selected rendered Markdown block by these offsets. The backend still treats
the selected text itself as the source of truth and resolves the source element
from exact text search first, then from whitespace-normalized text search with
byte offsets preserved. This is required because rendered Markdown selections
can collapse source newlines into spaces, including CJK paragraphs split across
multiple Markdown lines. Frontend Markdown block offsets are only a fallback hint when
the selected text cannot be located directly. This prevents duplicate text from
anchoring to the wrong paragraph without rejecting valid rendered selections.

Drag/drop or `Create Element` creates a new article element through
`extractTextSelection`; it does not connect the source element itself and does not
enter the inline-media extraction path.

The new element body is a creation-time snapshot of the selected text. It is not a
live embed and must not auto-update when the source paragraph changes.

Source provenance is stored in `Mine Related Notes` as an Obsidian block
reference:

```yaml
Mine Related Notes:
  - "[[Source Article#^attention-is-selection]]"
```

If the user selects text across multiple paragraphs, the element body includes the
selected text across paragraphs, but the related-note link anchors only the
first selected paragraph. This is the intended v1 reverse-navigation behavior:
the anchor brings the user back to the start/context of the source passage.

Frontend drag payload:

```ts
type TextSelectionDragPayload = {
  type: "text_selection";
  sourceSlug: string;
  selectedText: string;
  firstMarkdownBlockStart: number;
  firstMarkdownBlockEnd: number;
  sourceBodyHash: string;
};
```

The action bar grip stores the active payload in same-WebView memory at
pointerdown so the payload survives selection changes or action-bar remounts
during the dnd-kit activation threshold. This store is internal to the Mine
selection-action path; it is not exposed through native `DataTransfer`.
Existing `dnd-kit` paths remain responsible for element/tag drag and inline-media
extraction.

After successful extraction:

1. Detail remains open on the source article.
2. The command emits normal `element:added` / `thumb:updated` events for the new
   element, and App schedules grid/taxonomy/preview refresh immediately after the
   successful drop.
3. Metadata renders the related note as provenance/source context, not as a
   synced body.

After successful deletion:

1. Detail remains open on the source article.
2. Backend validates source hash and selected source element range before writing.
3. Backend patches the source `.md`, re-indexes that same source element and emits
   `thumb:updated` for it.
4. App refreshes grid/taxonomy/previews immediately and updates the open Detail
   element if it is the patched source.
4. Clicking a related note that includes `#^block-id` opens the source article
   by base slug and scrolls the Detail body to the visible block-id marker when
   the marker is still present.

## Routing

| Путь | Компонент | Описание |
|---|---|---|
| `/` | AllElementsPage | Все элементы (по умолчанию после выбора vault) |
| `/channel/:tag` | ChannelView | Elements filtered by percent-encoded `CollectionRef` |
| `/author/:author` | AuthorPage | Элементы одного автора, имя как написано, в процентной записи; только сетка (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора») |

Route params encode `CollectionRef`, derived from the Obsidian wikilink target,
not a normalized tag. The URL currently keeps `/channel/:tag` for compatibility,
but the value is a percent-encoded page ref such as `Красивый веб`, not
`красивый-веб`.

Маршрут и место вкладки одно и то же: `tabLocationFromPath` читает из пути
`TabLocation` (Everything, коллекция, автор), `tabLocationPath` пишет путь
обратно, `placeKey` даёт строку места для кэша ленты и истории мест
(`src/lib/tabPage.ts`). `currentTag` в `App.tsx` остаётся коллекцией места,
если место коллекция; чтения, кэш и история идут по месту.

Vault-пикер — не маршрут, а состояние: если `vaultPath === null`, показываем пикер поверх.

## Components

### AppShell (`App.tsx`)

Корневой компонент. Управляет:
- Состояние vault (путь или null)
- При старте вызывает `getVaultPath()` (пространство этой вкладки) и
  `getTabBootstrap()` (память вкладки, раздел «Страница вкладки»); если пути
  нет, показывает VaultPicker
- После выбора vault — Layout с sidebar + router
- Подписывается на `element:renamed` и ретаргетит открытый Detail / scroll target на `new_slug` без закрытия текущего контекста

### VaultPicker

Полноэкранный экран первого запуска:
- Кнопка «Select Vault» — вызывает `open()` из `@tauri-apps/plugin-dialog` (directory mode)
- После выбора вызывает `selectVault(path)`
- Показывает ScanResult (сколько элементов проиндексировано)

### Layout

Двухколоночная раскладка:
- Sidebar (ширина от `350` до `600px`, может быть collapsed; решение пользователя 16.10.2026: наименьшая ширина меню равна наименьшей ширине окна минус 40 px, было `314`)
- Main area (flex-1, содержит Outlet роутера) имеет минимум `390px`, равный
  наименьшей ширине окна (решение пользователя 16.10.2026: наименьшая ширина ленты равна наименьшей ширине окна; было `304px`: `240px` минимальной metadata
  panel и два боковых inset по `32px`). Одна постоянная задаёт обе:
  `APP_MAIN_MIN_WIDTH_PX` выводится из `WINDOW_MIN_WIDTH_PX`.
- Ширины по SPEC_NARROW_WINDOW.md, У1 (15.10.2026): пока окно не уже
  `S_target + 390`, меню шириной `S_target` (ширина последнего
  перетаскивания), лента берёт остальное; уже этого лента держит `390px`, а
  меню сжимается до `W − 390`, но не уже `280px` (`S_beside`, решение
  пользователя 25.10.2026; до 22.10.2026 `350px`, с 23.10.2026 `240px`). Сжатие делает CSS:
  `--sidebar-width` равна `min(S_target px, 100vw - 390px)`
  (`sidebarWidthCss` в `src/lib/sidebarPlacement.ts`), изменение окна не
  вызывает рендер и не меняет `S_target`. Переменная не наследуется: она
  стоит на корне и на узлах, которые раскладываются по ней
  (`writeSidebarWidth`, `sidebarWidthHost` в `src/lib/sidebarWidth.ts`;
  SPEC_NARROW_WINDOW.md, «Как ширина доходит до раскладки»). Чистая функция `sidebarPlacement`
  там же описывает три состояния таблицы У1, `sidebarDragBounds` пределы
  перетаскивания.
- Уже `670px` (наименьшее меню рядом с лентой `280px` и `390px` наименьшей
  ленты; решения пользователя 22.10.2026, 23.10.2026 и 25.10.2026, было
  `740px`, с 22.10.2026 `563,5px` по левой группе полосы вкладок, с
  23.10.2026 `630px`)
  меню уходит из ряда: лента занимает всё окно, а меню ложится поверх неё, когда
  открыто (раздел «Меню поверх ленты»).
- Минимальная ширина desktop window: `390px`, ширина макета обычного
  телефона (решение пользователя 16.10.2026: 390 px вместо `314px`
  наименьшего меню и полосы `40px`; с шага 47.2b до 47.3c было `618px`);
  меню поверх ленты там шириной `350px`. Окна создаёт бэкенд по сохранённым окнам
  (03.10.2026), поэтому нативный минимум окна живёт в
  `src-tauri/src/domain/windows.rs`: `WINDOW_MIN_WIDTH` выводится из
  `WINDOW_MIN_WIDTH_PX`, `WINDOW_MIN_HEIGHT` 600
  плюс `TAB_BAR_HEIGHT_PX`; сохранённое окно уже минимума восстанавливается
  шириной минимума (`normalize`). `src/lib/appLayout.ts` повторяет
  `SIDEBAR_MIN_WIDTH_PX`, `APP_MAIN_MIN_WIDTH_PX` и
  `SIDEBAR_OVERLAY_STRIP_PX`, `appLayout.test.ts` сверяет их с Rust. Обе
  наименьшие ширины выводятся из наименьшей ширины окна: лента равна ей,
  меню на `40px` уже (решение пользователя 16.10.2026: наименьшая ширина меню равна наименьшей ширине окна минус 40 px). Три равные зоны строк меню остаются своей
  раскладкой шириной `314px` (`sidebarEqualZonesWidth()`, CSS
  `--sidebar-equal-zones-width`, до 16.10.2026 `sidebarMinWidth()` и
  `--sidebar-min-width`): колонки замирают на ней. Уже порога компактных
  строк (меню `367,2px`) меню показывает вид List (раздел «Временные пробы
  компактного меню»).
- Группа действий выделения, которую не вмещает верхний ряд над лентой,
  уходит во второй ряд; ничто другое в ряду во второй ряд не уходит, а
  сокращается с многоточием (SPEC_NARROW_WINDOW.md, У10;
  `src/hooks/useTopRowWrap.ts`, `src/lib/topRowFit.ts`; DESIGN_SYSTEM.md,
  «Верхние ряды»). Лента
  (`main[data-below-top-row]`) сдвигается на `--top-second-row-height`;
  прокрутка и раскладка ленты берут размер
  своего `main`, поэтому следуют за ним сами. Браузерная проверка
  `bun run test:top-row`.

### Меню поверх ленты

SPEC_NARROW_WINDOW.md, У4 по У8, У11, У12; PLAN 47.3b и 47.3c (15.10.2026).

- **Когда.** Окно уже `S_beside + 390px` (`sidebarOverlaid` в
  `src/lib/sidebarPlacement.ts`, от `S_target` не зависит). Меню рядом с
  лентой и его строка фильтра в верхнем ряду не монтируются,
  `--sidebar-width` равна `0px` (`useSidebarResize(windowSidebar, overlaid)`),
  лента занимает всё окно. Переключатель пространства с названием живёт
  только в меню: в верхнем ряду его нет, открытое меню показывает его на
  обычном месте над коллекциями (У12). С 11.11.2026 так же при меню,
  свёрнутом кнопкой вне узкого окна (DESIGN_SYSTEM.md, «Верхние ряды»,
  «Одно название в ряду»).
- **Открытость** принадлежит странице: `src/hooks/useSidebarOverlay.ts`.
  Она не сохраняется, закрыта при старте, при скрытии вкладки
  (`useTabVisible`) и при сужении окна через порог. Окно, расширенное через
  порог с открытым меню, ставит меню рядом с лентой показанным: свёрнутое
  кнопкой разворачивается (У7). Расширенное с закрытым меню оставляет
  свёрнутость как была. Страница сообщает бэкенду `beside`, `closed` или
  `open` командой `report_sidebar_overlay` (зеркало для кнопки полосы и
  пункта View, SPEC_TABS.md, В56), при уходе из пространства `beside`.
- **Переключатели.** Кнопку полосы, пункт View, ⌃⌘S и жест бэкенд в режиме
  перекрытия не исполняет сам, а передаёт странице событием
  `sidebar-overlay-command` (`{ kind: "toggle" }` или
  `{ kind: "swipe", open }`): жест вправо открывает, влево закрывает.
  Команда, пришедшая, когда окно уже не узкое, достаётся меню рядом с лентой.
  Кнопка нижнего бара и ⌃⌘S вне приложения (браузерная разработка) действуют
  на меню там, где оно стоит. ⇧⌘F открывает меню и ставит курсор в поиск
  коллекций.
- **Слой** `src/components/SidebarOverlay.tsx`: `absolute inset-0 z-30` в
  обёртке верхнего ряда и тела страницы (`data-sidebar-overlay-host`),
  поэтому выше ленты и второго верхнего ряда и ниже уведомлений (`z-40`),
  меню, диалогов и зоны броска (`z-50`). Подложка (`.sidebar-overlay-scrim`)
  на всю площадь: полоса `40px` справа и размытая лента; щелчок по ней
  закрывает меню. Панель слева шириной `min(600px, 100vw − 40px)`
  (`sidebarOverlayWidthCss`): от верха верхнего ряда, как меню рядом с
  лентой, до низа окна поверх нижнего бара (решение пользователя 16.10.2026: до низа окна, вместо высоты меню рядом с лентой). Слой стоит в
  `ChromeShell` (`relative`), подложка тоже до низа, нижний бар под ней
  `inert`. В панели строка фильтра (переключатель
  пространства, поиск коллекций, New Collection) на месте верхнего ряда и
  список коллекций под ней; части списка берут ширину панели из
  `SidebarOverlayWidthContext` (`--sidebar-width` не наследуется), поэтому
  колонки строк раскладываются по ней. Список стоит в ряду
  (`data-sidebar-overlay-body`), как тело страницы рядом с лентой: `aside`
  меню не сжимается, и в столбце панели он принимал высоту всего списка,
  заходил на нижнюю панель и не прокручивался (замечание пользователя
  16.10.2026); в ряду он растягивается на высоту под строкой фильтра до низа панели, а его
  `nav` прокручивается. Края для перетаскивания нет.
- **Закрытие.** Щелчок по коллекции, в том числе уже открытой, и открытие
  элемента из меню (сначала переход, потом закрытие: обёртки
  `handleSidebarNavClick`, `handleSidebarSameClick`, `handleSidebarOpenElement`
  в `App.tsx`), Enter в поиске коллекций, ведущий к коллекции, подложка и
  полоса, Escape, кнопка, пункт View, ⌃⌘S, жест влево. Escape слой слышит
  на фазе захвата окна раньше открытого элемента и забирает его
  (`preventDefault`): элемент под меню остаётся открытым; Escape поля,
  меню, списка и другого диалога остаётся им. Не закрывают ⌘-щелчок,
  действия контекстного меню строки, Rename, New collection и Enter,
  создающий коллекцию. Первый щелчок двойного щелчка по строке уже
  переходит и закрывает меню, поэтому переименование поверх ленты идёт
  через контекстное меню строки.
- **Доступность.** Панель `role="dialog"`, `aria-modal="true"`,
  `aria-label="Sidebar"`. Пока меню открыто, верхний ряд, лента и нижний бар `inert`.
  При открытии фокус уходит в панель, если страница уже не поставила его
  внутрь (⇧⌘F ставит в поиск), при закрытии возвращается туда, где был.
  `isDetailShortcutBlockedTarget` считает панель поверхностью страницы, как
  открытый элемент, а не слоем со своей клавиатурой: поиск, история и
  смена коллекций работают и из панели.
- **Переход через порог** (SPEC_NARROW_WINDOW.md, У7, 16.10.2026). Меню
  рядом с лентой уезжает из ряда и возвращается с анимацией ширины `200ms`,
  как при свёртывании кнопкой; во время изменения окна ширина не
  анимируется. `useSidebarResize` решает это в рендере, увидевшем переход:
  `besideShown` держит уходящее меню и его строку фильтра на странице до
  конца движения, возвращающееся начинает с `--sidebar-width: 0px` на один
  кадр. При «Уменьшить движение» сразу.
- **Нижняя панель** (SPEC_NARROW_WINDOW.md, У13). В узком окне её команды
  стоят слева одним рядом без разделителя групп, в `FadeScrollRow`: ряд
  прокручивается по горизонтали, края растворяются маской полосы вкладок
  (`hiddenEdges`, `stripFadeMaskStyle` в `src/lib/edgeFade.ts`), команды по
  приоритету не скрываются. Вне узкого окна панель как прежде.
- **Движение.** Панель въезжает слева, подложка проявляется, `200ms` на
  `cubic-bezier(0.22, 1, 0.36, 1)`; при «Уменьшить движение» сразу
  (`motionDuration`, `prefers-reduced-motion` в `global.css`). Закрываясь,
  слой остаётся смонтированным до конца движения.
- **Размытие, затемнение, тень** заданы по эталонам (решение пользователя 16.10.2026, эталоны Apple systemThinMaterial и Material 3 scrim 32%):
  подложка общая с окнами и просмотром изображения, `.modal-scrim`
  (SPEC_COLOR_RULES.md, 3.9.1): `--scrim-blur: 20px`,
  `--scrim-saturate: 150%`, `--scrim-color` = `--background` с
  непрозрачностью 32 %; тень панели ступень К11 `shadow-lg`.
- Меню монтируется заново при переходе через этот порог: прокрутка списка и
  незаконченное переименование теряются (риск плана).
- Браузерная проверка `bun run test:narrow-window`
  (`scripts/narrow-window-audit.mjs`, свой Vite): ширины 1200, 750, 749, 740,
  739, 700 и 670 рядом с лентой, 669, 400 и 390 поверх неё, полоса, Escape, коллекция, движение, переходы через порог,
  наименьшая ширина.

### Столбцы и вид List

Решение пользователя 15.11.2026: три пробы панели Display удалены, их
значения стали правилом. Столбцы строк бокового меню всегда стоят в порядке
Name, Previews, Count (название, превью, зона счётчика с Connect и
Connected), все показаны; шаг строк List всегда Tight, 24 px; вид List всегда
Contents (оглавление: название, точечный заполнитель, число), в том числе в
новой установке без сохранённого выбора. Раздел «Sidebar
columns» (`SidebarColumnsMenu.tsx`, `src/lib/sidebarColumnLayout.ts`) и
группы List spacing и List style удалены вместе с атрибутами корня
`data-sidebar-hide-*`, `data-sidebar-stack-left`, `data-sidebar-list-roomy`,
`data-sidebar-list-toc` и переменными порядка и мест столбцов. Места
направляющих, отступы ячеек и место Connect стоят в `Sidebar.tsx` и
`global.css` прямыми значениями порядка по умолчанию; правила вида Contents
действуют в компактном виде строк (`global.css`, «List sidebar»). Сохранённые
раньше ключи
`mine.sidebar.columns`, `mine.sidebar.listSpacing` и `mine.sidebar.listStyle`
не читаются и не удаляются, как ключ `mine.actionButtonStyle` удалённой
пробы кнопок. Проверки: `FeedDisplayMenu.test.tsx` (панель в ленте и графе
не держит этих выборов, старые ключи не меняют корень), `Sidebar.test.tsx`,
`sidebarListMorph.test.ts`, `test:narrow-window`, `test:sidebar-actions`.

### Временный переключатель фона светлой темы

Проба по просьбе пользователя 16.10.2026 (PLAN 47.7), группа «Light canvas»
панели Display (White или Soft), удалена вместе с `LightCanvasMenu.tsx` и
`src/lib/lightCanvas.ts`: холст светлой темы прежний, L 1 (К1). Вывод светлых
токенов из холста `src/lib/lightLadder.ts` остался: `colorLaw.test.ts`
проверяет по нему, что светлый раздел `global.css` следует закону цвета.

### Временные пробы компактного меню

Компактная таблица бокового меню удалена по решению пользователя 15.11.2026
(PLAN 51.21), код в истории Git. С ней удалены пробы PLAN 50.38: группы
Sidebar style (Table или List) и Compact stack edge (Shadow или Ring) панели
Display (`CompactStackMenu.tsx`, `src/lib/compactStack.ts`), стопка
мини-элементов узкой строки (`ChannelIcon.tsx`, `src/lib/channelIcon.ts`) и
превращение широких строк в узкие (`src/lib/sidebarRowsMorph.ts`). Вид меню
ниже порога компактных строк стал правилом: всегда List. Отметки корня
`data-sidebar-list` и `data-sidebar-stack-ring` больше не ставятся; правила
List в `global.css` действуют в компактном виде строк
(`data-sidebar-look="compact"`). Сохранённые раньше ключи `mine.sidebar.style`
и `mine.sidebar.compactStackEdge` не читаются и не удаляются. Пружина 0,3 с,
на которой шла стопка, осталась у поворота знака строки List, перехода между
List и таблицей и окна превью: `src/lib/spring.ts`. Общий механизм хранения
выбора (`trialChoice`) переехал в `src/lib/storedChoice.ts` под именем
`storedChoice`: им пользуется вид открытого элемента (`src/lib/elementView.ts`).
В виде List кнопки Connect, Connected и Disconnect стоят словами на месте
числа; указатель над кнопкой отмечает `data-sidebar-link-pointer`
(`Sidebar.tsx`), а не `:hover`, который WebKit называет только на следующем
движении. Проверки: `Sidebar.test.tsx`, `FeedDisplayMenu.test.tsx` (панель не
держит выборов меню), `spring.test.ts`, `test:sidebar-actions`.

Вид открытого элемента (`Open elements in`: `Full page` или `Peek`,
`Peek width`: `Fit element` или `Fill`) выбирают в окне настроек, на странице
`General`, в группе `Elements`;
состояние в `src/lib/elementView.ts`, правила в
[SPEC_ELEMENT_PEEK.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_PEEK.md>), О1.

### Sidebar

Sidebar uses one table-like row contract in both compact and non-compact
layouts. The earlier experimental channel display mode was removed; Settings
must not expose a channel display-mode selector.

Раскладка строки — три равные визуальные зоны (имя, превью, счётчик); модель
ширины, минимум панели и двусторонний контракт CSS + JS описаны в
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), раздел «Строка боковой панели: три зоны».

**Переход между List и таблицей** (решение пользователя 01.11.2026; правило,
времена и приёмка: [DESIGN_SYSTEM.md](</Users/i_iii/Проекты/Личные проекты/Mine/DESIGN_SYSTEM.md>),
«Переход между List и таблицей»). Когда список пересекает порог компактных
строк (366,2 px), строки одним движением раздвигаются из шага List в шаг
таблицы или сходятся обратно, названия едут со своими строками, части только
таблицы проявляются во второй половине движения и гаснут в первой трети,
части только List наоборот. `Sidebar` подключает к области прокрутки списка
`observeSidebarListMorph` ([sidebarListMorph.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/sidebarListMorph.ts>)).
Вид строк задаёт атрибут `data-sidebar-look` (`compact` или `table`) у
области прокрутки и у поднятой копии строки
([sidebarLook.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/sidebarLook.ts>)),
а не запрос контейнера (решение пользователя 01.11.2026): общая рамка
компактных строк в `global.css` вложена в
`:where([data-sidebar-look="compact"])`, правила List в
`:is([data-sidebar-scroll], [data-sidebar-drag-row])[data-sidebar-look="compact"]`.
Вид
области прокрутки ставит модуль: до первой отрисовки (`Sidebar` подключает
его в `useLayoutEffect`) и по ширине в каждом кадре её изменения; копия
следует своей ширине (`observeSidebarLook`). Пока ширина меню движется рядом
с лентой (`widthAnimating` из `useSidebarResize`: свёртывание, открытие, уход
из ряда с лентой и возвращение в него), `Sidebar` ставит на область прокрутки
`data-sidebar-width-motion` с открытой шириной панели (`openWidth`, то же
сжатие окном, что у `sidebarWidthCss`), и модуль с первого кадра движения до
последнего держит вид этой ширины (`sidebarLookOfPanel`: ширина панели без её
границы и без того, что область прокрутки берёт себе) и не двигает строки;
движение строк, идущее в этот момент, сразу встаёт на конечное место; когда
атрибут снят, вид сразу следует ширине (решение пользователя 01.11.2026;
заменяет прежнее правило, по которому свёртывание и открытие шли с движением
строк). На это же время `Sidebar` ставит области прокрутки и её обёртке
наименьшую ширину по открытой ширине панели, а `useSidebarResize` не меняет
ширину столбцов `--sidebar-columns-width`, от которой ячейки имени и левая
направляющая считают столбец имени (`writeSidebarWidth(ширина, столбцы)`,
[sidebarWidth.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/sidebarWidth.ts>)):
список стоит неподвижно, край панели идёт поверх него, и `observeTextClip` не
меняет `data-text-clipped` ни в одном кадре движения (решение пользователя
05.11.2026). В меню поверх ленты ширина не движется, и атрибута нет. Во время движения вид остаётся
таблицей в обе стороны. Если кадр, пересёкший порог, сдвинул ширину больше
чем на `LIST_MORPH_STEP_LIMIT_PX` (плитка с зазором, 36 px, величина ЛМ5),
вид меняется сразу, без движения (решение пользователя 01.11.2026). На
время движения модуль ставит `data-sidebar-rows-fade` (вид, к которому идут
строки: стили ставят части одного вида на начальную непрозрачность) и, где
движок анимирует псевдоэлементы, `data-sidebar-list-marks`, который рисует
метки List на таблице и число List на его месте в List. Метки рисуют два
пустых элемента тела строки размером с тело, `data-sidebar-list-mark`:
заполнитель (`leader`, перед названием, под ним) и число (`count`, после
числа таблицы, поверх него; цифры из его `data-sidebar-count`). Место и
шрифт числа модуль пишет в свойства этих элементов, а не тела строки:
свойство тела меняло стиль всех элементов внутри него, и кадр пересечения
пересчитывал стиль всего списка. Метки гаснут и проявляются как элементы, а
не как псевдоэлементы. Анимации проявления и угасания создаются так: сначала
все эффекты (`KeyframeEffect`), затем все анимации; эффект на
псевдоэлементе, созданный после запущенной анимации, пересчитывал стиль, и
так для каждой части. Обратно после первой трети `data-sidebar-rows-bare` выводит части
только таблицы из раскладки. К таблице места List читаются в кадре
пересечения, где он ещё разложен; обратно места List в кадре пересечения
читаются по копии списка без лент (`readListBeside`, `cloneWithout`),
разложенной видом List только для чтения, потому что переносы названий
зависят от ширины; кадры движения ничего не читают. К таблице в
кадре пересечения каждая движущаяся часть получает неподвижный сдвиг на
начальном месте: строка свойством `translate` (оно дешевле `transform` строки
в этом кадре). Обратно кадр пересечения ничего не пишет: все части стоят
там, где их рисует таблица. Концы названий, метки и число List и
`data-sidebar-rows-fade` пишет следующий кадр (`pendingWrites`,
`writePending`), анимации создаются в кадре после него (SPEC_SIDEBAR_STRIP.md,
ЛМ5).
Названия на строках, которые движение показывает, если таблица их обрезает
при текущей ширине (List переносит название и не обрезает его), получают
`data-sidebar-name-slide`: на время
движения ячейка
имени шириной List (`--sidebar-name-list-inset` от ширины панели, отступ после
неё возвращает столбцу таблицы его место), а маска ячейки обрезает текст у
края, который едет от конца таблицы к концу List по зарегистрированному
свойству `--sidebar-name-q` (концы видов `--sidebar-name-edge-table`,
`--sidebar-name-edge-list`; конец List стоит за краем ячейки и затуханием). В кадре пересечения свойство стоит на начальном значении,
анимация создаётся в следующем кадре вместе с остальными; продолжающееся
перетаскивание обновляет концы без чтения раскладки (решение пользователя
01.11.2026). Ячейка на время движения разложена
как в List: `white-space: normal`, высота List (`--sidebar-name-list-h`), отступ
снизу оставляет строке таблицы одну линию; первый слой маски ведёт конец первой
строки, второй проявляет остальные строки на второй половине пути; заполнитель
стоит на линии числа List. Продолжающееся перетаскивание читает
высоту текста скользящих названий и, если число строк изменилось, обновляет
высоту ячейки, место числа и цели строк ниже (`followLines`, `listRowAt`).
Название, которое помещается при текущей ширине, но которое обрезала бы более
узкая ширина, по пути к List получает `data-sidebar-name-whole` (без маски и
обрезки, без анимации). В следующем кадре создаются анимации WAAPI: `transform`
строк и частей обоих видов по выборкам пружины (`springRun` из
`src/lib/spring.ts`, `moveCurve`), линейно между ними, и `opacity` частей
одного вида равномерно. Разворот берёт текущее место и скорость пружины.
Прокрутка списка человеком во время движения ставит конечный вид. Как
движутся строки, решает `sidebarMorphMotion` ([sidebarLook.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/sidebarLook.ts>)):
под перетаскиванием края меню (класс `sidebar-resizing` на `body` от
нажатия на край до отпускания) и края окна (событие бэкенда
`window-live-resize`, признак держит [windowLiveResize.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/windowLiveResize.ts>),
его ставит `main.tsx`) на пружине на всех уровнях движения, после клавиши
сразу, иначе по уровню: пружина в `Full`, Перемещение в `Minimal`, сразу в
`Off` (SPEC_MOTION_LEVELS.md, Р1, С3; решения пользователя 15.11.2026). Где
строки не движутся, вид следует ширине сразу; ширина 0 (список не разложен)
не считается пересечением. Кадр, в котором вид меняется сразу, отмечен
`data-sidebar-look-switching` (снимается в следующем кадре): текст строк, и
число в нём, берёт цвет нового вида в этом же кадре, без своего перехода
ответа указателю (решение пользователя 15.11.2026: мгновенная смена вида
мгновенна целиком). Проверки: `sidebarListMorph.test.ts`,
`test:sidebar-strip`.

Обычный режим:
1. Пункт `Everything` — навигация на `/`
2. Список каналов (из `listTaxonomySnapshot()`) — навигация на `/channel/:tag`
3. Каждый канал: название + счётчик элементов (у пустой коллекции `0`, решение
   пользователя 28.10.2026; счётчик `Everything` пуст, пока снимок коллекций
   не пришёл, чтобы на запуске не мелькал `0`) + лента превью-элементов
   (thumbnails): столько, сколько помещается в ширину ленты, `N(W)`, из
   полного списка коллекции; своего предела у числа нет (24.10.2026,
   PLAN 50.41, [SPEC_SIDEBAR_STRIP.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_SIDEBAR_STRIP.md>)).

Активный route сохраняется в router state, но sidebar navigation rows,
включая `Everything` и строки каналов, не получают визуальную hover/active
плашку: без `hover:bg-*`, `bg-sidebar-accent` и
`text-sidebar-accent-foreground`. Default label/count color — `text-muted-foreground`.
Текущий выбранный route (`Everything` или активный канал) всегда остаётся
`text-foreground`, даже без hover surface. На hover/focus конкретной строки
sidebar поднимает только текст focused row до `text-foreground`; все остальные
row labels/counts остаются `text-muted-foreground`. Выбранный route также
остаётся `text-foreground`, даже если hover/focus находится на другой строке.
Thumbnail strips и превью-элемента не участвуют в этом state и не меняют ни
opacity, ни layout. Вход/выход text-state анимируется
`180ms cubic-bezier(0.22, 1, 0.36, 1)`;
переключение между строками внутри уже активного focus-mode происходит
мгновенно через `data-sidebar-row-switching="true"` на один animation frame.
Каналы отсортированы по `channels.position`: месту в порядке из
`.mine/collection-order.json`, `0` сверху. Решение пользователя 24.11.2026:
перестановка идёт командой `moveCollection(tag, after)` и пишет только этот
файл, страницы коллекций не меняются
([SPEC_COLLECTION_ORDER.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_COLLECTION_ORDER.md>), КП9; реализовано, PLAN.md, 51.52).
`channels` является source of truth для порядка; legacy `tags` используется
только как физическое имя текущего индекса. Строки списка (`orderedTags` в
`App`) берутся только из `channels`, то есть из страниц коллекций: названия
из `Mine Collections` элементов без страницы в список не входят (решение
пользователя 10.10.2026,
[SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К1,
К2 и К9; часть `noPos` убрана 10.10.2026, PLAN.md, Phase 44). Место `/channel/<имя>` существует, только
если имя есть в `channels`; иначе место становится Everything. Жест даёт
одно перемещение `{ tag, after }` (`collectionMove` в
`src/lib/collectionOrder.ts`): `after` это строка над `tag` в новом порядке,
у первого места `null`. Перетаскивание и ⌘⇧↑↓ (SPEC_KEYBOARD.md, М11) пишут
перемещения одной очередью: одна запись за раз и по порядку; несколько ещё не
отправленных перемещений одной коллекции подряд сливаются в последнее
(`enqueueCollectionMove`), перемещения разных коллекций не отбрасываются.
Предварительный порядок показывается сразу и снимается после последней
записи и чтения снимка. Отказ показывает уведомление вкладки
`Could not move the collection` с текстом ошибки, снимает предварительный
порядок и перечитывает снимок. Runtime использует `CollectionRef`
из `Mine Collections` wikilinks. Изменение количества элементов в канале не
должно менять порядок каналов в sidebar.
Если локальный индекс был создан старой версией, `element_tags` может временно
содержать user-owned Obsidian `tags`; backend обязан очистить это через
versioned collection-index backfill до формирования стабильного списка каналов.

Режим открытого Detail:
1. `Everything` остаётся обычным пунктом навигации на `/` с общим счётчиком и
   без checkbox.
2. Sidebar показывает все каналы. Фильтра `All / Connected` нет: убран из
   всех режимов 03.10.2026, удалён из кода 07.10.2026 вместе с режимом
   `linkMode` и полем `link_mode` сохранённой вкладки.
3. Связанные с открытым элементом каналы отмечены по правилу 4a.
4. Строка канала продолжает работать как навигация на `/channel/:tag`.
4a. Visual highlight в link-editor привязан только к membership: связанные
   каналы (`Connected`) используют `text-foreground`, все остальные остаются
   `text-muted-foreground`. Обычный sidebar route highlight и row focus-mode
   внутри link-editor не применяются для текста. Separator contract общий для
   всех режимов sidebar: у каждой строки есть только нижняя seam-owner line.
   По hover/focus accent получают seam текущей строки и seam предыдущей строки,
   так что визуально подсвечиваются обе направляющие hovered row без второй
   линии и без изменения толщины.
5. Правый action slot строки управляет membership через текстовую кнопку, не
   через checkbox. Нажатие на строку вне action slot не меняет membership.
6. Если канал уже связан с открытым элементом, action slot всегда показывает
   `Connected`; на hover/focus строки кнопка замещается действием
   `Disconnect`.
7. Если канал не связан с открытым элементом, без hover/focus виден счётчик; на
   hover/focus счётчик скрывается и появляется кнопка `Connect`.
8. Клик по `Connect`/`Disconnect` вызывает membership toggle и не должен
   вызывать навигацию строки.
9. Строки каналов должны сохранять stable row identity при переключении
   ordinary sidebar ↔ Detail link-editor. Нельзя менять весь row component tree
   только ради action slot: thumbnail strip остаётся тем же DOM-поддеревом, меняется
   только правый action slot. Это предотвращает remount `<img>` и blink превью
   при открытии элемента.

Geometry не добавляет ad-hoc пустой header над списком. Основной shell имеет
второй top-bar level: `h-8 border-b border-border bg-background`, split на
sidebar segment и main/content segment, с тем же sidebar width contract
(`var(--sidebar-width)`) и `border-r border-sidebar-border`. Сам список sidebar
держит только `pt-8` (`32px`) на `data-sidebar-scroll`; суммарный visual top
offset expanded главной = второй bar `32px` + list inset `32px` = `64px`.
Link-editor selector живёт в полноширинном
`bg-accent` second-level shell row, а не как дополнительная flow-плашка или body
overlay. Открытие Detail не должно добавлять случайный flow-элемент над списком.

Sidebar link-editor chrome использует тот же motion contract, что и Detail top
chrome: мягкий `opacity + translateY` enter/exit (`220–280ms`,
`cubic-bezier(0.22, 1, 0.36, 1)`). Close detail не должен блокировать возврат
к grid: sidebar сразу возвращается в обычный interactive state, а exit sidebar
chrome доигрывается неблокирующим overlay-путём.
Переключение между открытыми элементами не является lifecycle-событием для
этой плашки: изменение `linkedElementSlug` не должно сбрасывать `data-entered` и
не должно повторно запускать enter transition.

Row actions не являются частью closing snapshot. Когда `detailChromeClosing`
становится `true`, `Connect`/`Disconnect` overlay-кнопки и фильтр строк
link-editor выключаются сразу, даже если верхний link-editor chrome ещё
доигрывает exit-анимацию.

Count остаётся единственным участником правого row-action layout slot
(`h-8 w-8`). Link-editor action button не должен участвовать в flex layout:
он рисуется как absolute overlay строки (`right-0 top-1/2 -translate-y-1/2`,
`z-10`) с `h-6 w-[10ch]`, `rounded-1 bg-component-fill` и тем же hover
outline, что Button. Появление `Connect`/`Disconnect` не должно менять ширину
thumbnail strip, положение mask/fade или baseline count.
Когда linked action замещается на `Disconnect`, видимый текст получает
`text-destructive`; `Connected` и `Connect` остаются нейтральными.

В полном sidebar mode строки не имеют собственного горизонтального padding:
левое название канала, правый счётчик и правый link-editor action button
выравниваются по краям `data-sidebar-scroll` padding (`px-8`). Правые счётчики
используют `font-mono text-sm text-right`; названия каналов остаются в обычном
UI-шрифте. Освобождённая ширина должна доставаться центральной strip-зоне
preview-элементов. Из-за font side bearings применяется только визуальная
оптическая компенсация в 1 px: название получает её в левом отступе своей
ячейки (с 16.10.2026; прежний `translate-x-px` заводил ячейку на
направляющую), а правый count text получает `-translate-x-px`.
Thumbnail strip использует один постоянный CSS mask на самом strip element.
В row-mode у списка есть две общие непрерывные вертикальные направляющие:
левая на границе `title` → `strip` и правая на границе зоны счётчика
(`right: var(--sidebar-zone)`). Это не per-row fragments.

У миниатюр своя ячейка (решение пользователя 07.10.2026): `SidebarPreviewRail`
от левой направляющей до правой, `4px` воздуха после левой (плюс её пиксель).
Следующая ячейка строки, счётчик и Connect вместе с пикселем правой
направляющей, стоит в потоке строки сама (`SidebarMetaCell`, ширина
`calc(var(--sidebar-zone) + 1px)`); счётчик и кнопки кладутся поверх неё, как
раньше. Поэтому strip кончается в своей ячейке и не тянется под счётчик, а
ширина соседней ячейки и Connect в расчёт маски не входят; пиксель
направляющей остаётся её цветом.

Правый край ячейки по теме (global.css, «Previews' right edge»):
- светлая: никакого эффекта, превью идут до самой направляющей
  (`--preview-edge-gap: 0px`) и обрезаются краем своей ячейки (решение
  пользователя 07.10.2026: «миниатюра просто уходит за край и всё»);
- тёмная: как было, `4px` воздуха перед направляющей и растворение в
  прозрачность на последних `24px` по eased multi-stop alpha-кривой, без
  прозрачного хвоста (`createRightFadeMaskStyle(24, 0)`). Кривую strip
  публикует свойством `--sidebar-preview-mask`, маску ставят только правила
  тёмной темы.

Опробованы и отклонены пользователем 07.10.2026 для светлой темы: растворение
в белом (читается как туман), приглушение прозрачностью с размытием (варианты
A, B, C), приглушение цветом (D), scroll edge effect macOS и iOS 26 и 27 с
размытием и затягиванием цветом фона (E) и одним затягиванием (F), в том числе
на `4px` и с зазором `1px`. Источники по эффекту: документация Apple
[ScrollEdgeEffectStyle](https://developer.apple.com/documentation/swiftui/scrolledgeeffectstyle),
[HIG Scroll views](https://developer.apple.com/design/human-interface-guidelines/scroll-views),
[WWDC25 Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/);
замеры macOS 27 по дампу слоёв [egoist/mygo #90](https://github.com/egoist/mygo/pull/90).

Проверено в WebKit при 2x: в светлой теме пиксели миниатюр во всей ячейке
совпадают с миниатюрами без края и доходят до пикселя перед направляющей; в
тёмной 0 изменённых пикселей против прежней раскладки; направляющая цела. Это
не hover-gated state; ordinary sidebar и link-editor режим видят один и тот же
край.
Hover navigation row не должен менять background. Обычный sidebar count slot не
должен заменяться hover-многоточием или другим action trigger; Rename, Reveal
in Finder и Delete остаются в меню строки по правому щелчку. Active route не должен иметь отдельный
selected background. Hover/selection меняют только яркость текста строки; ни
thumbnail strip, ни preview elements не должны участвовать в этом contract и не
могут менять ширину, opacity или layout.
Hover на thumbnail открывает только read-only element preview. Preview не
интерактивен (`pointer-events: none`), не содержит `Source` / `Connect` /
`More` и не имеет hover bridge. Выделение строки и outline thumbnail остаются
локальными состояниями trigger'а и не переносятся на popup. Это одно окно на весь
список, общее с панелью открытого элемента и графом (SPEC_ELEMENT_STATES.md, С7.11, решение
пользователя 05.11.2026; `HoverPreviewWindow` в `src/lib/hoverPreviewWindow.ts`):
оно стоит справа от бокового меню, его центр стоит на центре текущей миниатюры, а
элемент и место меняются вместе только на новой миниатюре в режиме внимания. Время
первого появления задаёт общее правило превью элемента (SPEC_ELEMENT_STATES.md,
С7.10; `HoverPreviewOpener` в `src/lib/hoverPreviewTiming.ts`): cold open delay
`500ms`, затем остановившийся указатель; в течение `800ms` warm window после того,
как preview последний раз был на экране, новое появление идёт с `0ms` delay.
Right/context click на thumbnail открывает app-level меню элемента
(`ElementPointMenu`) для конкретного элемента из preview strip. Thumbnail обязан
`preventDefault()` и `stopPropagation()` для `contextmenu`, чтобы событие не
попало в `ContextMenuTrigger` строки канала. Right/context click по любой другой
области строки канала продолжает открывать только меню управления каналом
(`Rename` / `Delete`). Пока меню элемента открыто, sidebar thumbnail hover
updates frozen так же, как в Graph View: текущий hover preview не заменяется
другим элементом и pending preview timers отменяются. Когда меню элемента
закрывается, frozen preview сохраняется только если последняя позиция pointer
всё ещё внутри исходного thumbnail trigger. Если pointer ушёл, preview
закрывается на том же unfreeze transition; freeze не должен превращать hover
preview в sticky element.

**Миниатюра ушла из-под превью (16.10.2026).** Превью принадлежит своей
миниатюре. Обновление полосы (`thumb:updated` и другие события превью
коллекций: элемент сохранили или удалили, его миниатюра больше не
подтверждена, строка ушла из списка) может снять миниатюру под неподвижным
указателем или поставить на её место другую, а узел, снятый со страницы, об
уходе указателя не сообщает: `pointerleave` не приходит. Поэтому снятие
миниатюры со страницы закрывает её превью так же, как уход указателя: сразу,
а пока превью держит открытое меню элемента (freeze), на снятии заморозки,
потому что исходной миниатюры уже нет.

- Миниатюра остаётся той же, пока у неё тот же ключ: строка, элемент и
  место в полосе. Новая версия картинки того же элемента и обновление другой
  строки превью не закрывают; элемент, сдвинутый на другое место, считается
  другой миниатюрой.
- Миниатюра, оказавшаяся под неподвижным указателем, молчит, пока указатель не
  сменит координаты (решение пользователя 05.11.2026, SPEC_ELEMENT_STATES.md, С7.5).
  До этого решения остановившийся указатель получал новое превью сразу, в тёплом
  окне. После реального движения превью открывается по С7.11, и тёплое окно 800 мс
  отсчитывается от закрытия прежнего превью.
- Правило держит реестр миниатюр `Sidebar` (`setPreviewTriggerRef`): снятие
  миниатюры с открытым превью идёт тем же путём закрытия, что уход
  указателя. Своих таймеров нет, время открытия по-прежнему задаёт
  `HoverPreviewOpener`.
- До 16.10.2026 превью закрывал только `pointerleave` миниатюры, и превью
  снятой миниатюры оставалось на экране до входа указателя в другую
  миниатюру.

**Перетаскивание миниатюры (09.10.2026).** Миниатюра полосы строки (коллекции
или `Everything`) несёт свой элемент, как элемент ленты (`FeedElement`), и
перетаскивается на коллекции так же.

- Порог тот же, что у ленты: общий `PointerSensor` с `distance: 8`. Нажатие
  без сдвига остаётся щелчком и открывает элемент, наведение открывает
  превью, правый щелчок открывает меню элемента, как раньше: правая кнопка
  перетаскивания не начинает.
- Источник: `useDraggable` с данными `ElementDragData` (`type: "element"`,
  `slug`, ключ своей строки `sourceRow`, у строки коллекции ещё `sourceTag`,
  имя этой коллекции).
  Идентификатор `sidebar-thumbnail:<ключ миниатюры>`: один элемент стоит в
  ленте и в полосах нескольких строк, и у каждого места свой идентификатор.
  Своих `tabIndex` и роли кнопки миниатюра не получает, порядок обхода с
  клавиатуры прежний.
- Нажатие на миниатюру не доходит до строки (`stopPropagation`), поэтому
  перетаскивание миниатюры не переставляет строку, в которой она стоит.
- За указателем идёт тот же вид, что у элемента ленты: `DragElementStackPreview`
  с одним элементом, прижатый к курсору (`snapToCursor`). У миниатюры есть
  только `slug`, поэтому `App` берёт элемент из ленты, если он там есть,
  иначе читает его (`getElement`) и показывает вид, когда ответ пришёл. Ответ,
  пришедший после конца жеста, отбрасывается. Сама миниатюра на время жеста
  тускнеет, как элемент ленты (`opacity-30`).
- Признак перетаскивания элемента (`isDropDragging` у `Sidebar`) включается с
  первого кадра жеста, не дожидаясь чтения: строки и поле
  `Find or create...` отвечают броску, превью по наведению не открывается,
  открытое закрывается.
- Бросок на строку коллекции подключает к ней элемент (`handleElementDrop`), на
  поле `Find or create...` создаёт коллекцию из броска, как у элемента ленты
  (DESIGN_SYSTEM.md, «Бросок на фильтр»). Бросок на свою строку, в том числе
  на `Everything`, ничего не меняет: это место, откуда миниатюру взяли, подписи
  там нет.
- Что сделает бросок, говорят подпись под элементом и его размер, на
  свободном месте страницы бросок открывает новое окно
  ([SPEC_DRAG_ACTIONS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_DRAG_ACTIONS.md>)).
- Выделение ленты жест не снимает и не переносит: миниатюра не часть ленты,
  тащится только её элемент.

**Бросок миниатюры в открытую коллекцию (09.10.2026).** Миниатюру из полосы
бокового меню можно бросить и в правую часть окна: в ленту или граф открытой
коллекции. Элемент подключается к этой коллекции так же, как при броске на
её строку.

- Цель: вся правая часть окна (`main`), пока открыта коллекция
  (`/channel/<имя>`) и не открыт элемент: `Detail` закрывает собой ленту и
  граф. В `Everything` и в ленте автора правая часть броска не принимает,
  коллекции для подключения там нет.
- Цель принимает только элемент с миниатюры бокового меню (идентификатор
  `sidebar-thumbnail:…`). Для элемента ленты, медиа из статьи и выделенного
  фрагмента цель выключена (`disabled`): над правой частью они цели не
  находят. Элемент ленты, брошенный там вне своего места, открывается в
  новом окне ([SPEC_DRAG_ACTIONS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_DRAG_ACTIONS.md>), ДП4), медиа и фрагмент бросок не меняет.
- Идентификатор цели `open-collection:<имя коллекции>`. Имя для подключения
  берётся из него.
- Строки бокового меню отвечают первыми: под указателем строка, значит цель
  строка (`sidebarPointerWithin`). Правая часть находится общим
  `pointerWithin`, когда указатель вне бокового меню. Под панелью меню,
  которая в узком окне лежит поверх ленты, цели нет.
- Бросок идёт тем же путём, что бросок на строку коллекции: `handleDndEnd`,
  затем `handleElementDrop` (`addTag`, перечитывание снимков).
- Бросок элемента, который уже в этой коллекции, ничего не меняет: команда не
  вызывается. В чьих коллекциях элемент уже стоит, страница узнаёт в начале
  жеста: из ленты, для миниатюры чтением элемента (`getElement`), а до ответа
  известна только коллекция её строки (`sourceTag`). Подпись говорит тогда
  `Connected`.
- Подсветка: пока элемент над правой частью, на ней рамка изолированной
  цели броска из дизайн-системы (DESIGN_SYSTEM.md, «Состояния
  Drag-and-Drop»: `ring-2 ring-ring ring-inset`). Слой рамки пропускает
  указатель (`pointer-events-none`) и не меняет раскладку; вне жеста его не
  видно.

**Бросок элемента на полосу вкладок (15.11.2026, решение пользователя;
SPEC_TABS.md, В86 и В87; с 16.11.2026 и за окно, SPEC_OUTSIDE_WINDOW.md,
часть Б).** Элемент ленты и миниатюру бокового меню можно бросить на полосу
вкладок любого окна Mine: элемент открывается в новой вкладке на месте
вставки. Бросок на строку коллекции бокового меню другого окна того же
пространства подключает элемент к коллекции.

- Жест тот же: общий `PointerSensor` с `distance: 8`, `ElementDragData`,
  `DragElementStackPreview`, исходный элемент тускнеет. Вид за указателем
  рисуется в наружном окне поверх всего (ПК1). Кто рисует его до конца, решается
  один раз за перетаскивание, не позже 100 мс от начала (ПК2, `drawer`:
  `undecided`, `page`, `outside`). До решения вид стоит в странице как в ленте,
  без размера и подписи. Если рисует наружное окно, вид в странице становится
  невидимым, сохраняя коробку для целей страницы, и страница подтверждает это
  командой `element_drag_handed`.
- Перетаскиванием владеет страница (`useElementDragAcrossWindows`). При пороге
  она сообщает бэкенду начало (`beginElementDrag`): заголовок схваченного
  элемента по `getNavigationLabel`, а для миниатюры, чей элемент ещё
  читается, по имени файла (`getFileName`); вкладку на каждый элемент; имена
  элементов; нужен ли вопрос `Open N tabs?`; вид для наружного окна. Что
  прочитано позже, уходит обновлением (`updateElementDrag`), конец жеста
  `endElementDrag`. Сообщения пронумерованы: вызовы доходят в любом порядке.
- Где указатель, решает бэкенд по экрану (ПК4): полоса любого окна, страница
  другого окна того же пространства или ничего. Бросок, отпущенный вне своей
  страницы, страница не применяет к своим целям: она спрашивает бэкенд, над
  ней ли отпустили элементы (`elementDropIsHere` в `handleDndEnd`).
- Порядок вкладок даёт `elementTabsOrder` (решение пользователя 15.11.2026):
  первым схваченный элемент, его вкладка встаёт на место заготовки, за ней
  остальные в порядке ленты. Фокус на новые вкладки не переходит: видимая
  вкладка окна полосы и активное окно не меняются (решение пользователя
  16.11.2026). Каждый элемент
  получает `TabView`, как у ⇧⌘-щелчка (`openPlaceElsewhere`): текущий раздел
  вкладки, её вид Grid или Graph, элемент открыт.
- 15 вкладок и больше (`asksBeforeOpening`, `CONFIRM_ELEMENT_TABS_FROM` в
  `src/tabbar/constants.ts`) спрашивают окном `Open N tabs?`
  (`OpenElementTabsDialog`) на странице, где тянули (`element-tabs-confirm`):
  `Open` отдаёт ответ бэкенду (`answerElementTabs`), `Cancel` ничего не
  создаёт; промежуток в полосе закрывается сразу после броска.
- Страница другого окна слышит указатель над собой (`element-drag-over`) и
  бросок (`element-drag-drop`): строку коллекции, поле или ленту открытой
  коллекции под точкой находит `dropTargetAt` (`src/lib/remoteElementDrop.ts`),
  одна функция для своего и чужого перетаскивания. Строка выглядит как под
  своим перетаскиванием (`remoteDropRowKey` бокового меню), у ленты рамка цели
  `remoteOver`. Лента другого окна принимает любой элемент (решение
  пользователя 02.12.2026). Действие под указателем страница отвечает бэкенду
  (`report_element_action`).
- Escape, бросок не на полосу и уход указателя с полосы закрывают промежуток.

**Что сделает бросок (26.12.2026, требование пользователя; [SPEC_DRAG_ACTIONS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_DRAG_ACTIONS.md>)).** Элемент,
группу, картинку или текст открытого элемента ведёт `DragView`
(`src/components/DragView.tsx`): размер говорит о виде исхода, подпись
называет действие. Действие находит `PageDrag` (`src/lib/pageDrag.ts`) в том
же событии указателя, и по этому же значению выполняется бросок.

- Элемент, брошенный на свободном месте страницы (лента, граф, открытый
  элемент, верхние ряды, нижняя панель, пустое место бокового меню),
  открывается в новом окне 390 × 640: элемент растёт до места окна
  (`src/lib/dragGrowth.ts`). Картинка и текст там ничего не делают.
- Возврат на место, откуда элемент взяли, и `Escape` отменяют перетаскивание.
  Щелчок, которым браузер завершает отпускание кнопки после `Escape`, страница
  гасит (`src/lib/cancelledDragClick.ts`).
- Элемент, брошенный на строку, поле или полосу вкладок, уходит туда и гаснет,
  на другую цель гаснет на месте (ДП22–ДП25). Место называет страница, над
  которой отпустили (`elementDropLands`), движение считает
  `src/lib/dragLanding.ts`. Строку и поле до его конца держит яркими
  `useLandingTarget` (`src/hooks/useLandingTarget.ts`).
- Проверка сценария человека: `bun run test:drag-actions`.

#### Лента не прокручивается под перетаскиванием элемента

Решение пользователя 15.11.2026: элемент (один или группу выделенных, из
ленты и из миниатюр бокового меню), подведённый к верхнему или нижнему краю
ленты, лента не догоняет и сама не прокручивается. Элементы в ленте не
переставляются, и цели для броска вне видимой части ленты нет, поэтому такое
движение только отвлекает.

- Прокручивала не библиотека перетаскивания: её `autoScroll` у `DndContext`
  в `App.tsx` и раньше прокручивал только список бокового меню
  (`canScroll` пропускает лишь `[data-sidebar-scroll]`). Ленту прокручивал сам
  WebKit: действие нажатия по умолчанию заставляет прокручиваться область, в
  которой нажали, пока зажатый указатель стоит у её края или за ним. Это
  установлено замером в WebKit без окна 15.11.2026: ни один сценарий страницы
  ленту не прокручивал (`scrollBy`, `scrollTo`, `scrollTop` не вызывались), а
  нажатие с отменённым действием по умолчанию оставляло ленту на месте.
- Нажатие основной кнопкой на элемент ленты и на миниатюру бокового меню
  отменяет действие по умолчанию (`holdScrollUnderElementPress` в
  `src/lib/elementPressScroll.ts`) и само отдаёт фокус туда, куда его отдало бы
  нажатие: ближайшему элементу с `tabindex` (элементу, у миниатюры её строке),
  а если такого нет, снимает фокус. Кнопки и поля внутри элемента сохраняют
  своё нажатие. Правая и средняя кнопки не меняются.
- Список коллекций бокового меню прокручивается у своих краёв под элементом,
  как прежде: это `autoScroll` библиотеки, когда элемент над строкой списка.
  У миниатюры, нажатой в списке, WebKit раньше прокручивал и сам список, пока
  указатель был за его краем; теперь список прокручивает только библиотека у
  его краёв.
- Граф элементов не перетаскивает. Открытый элемент и окно элемента под
  перетаскиванием элементы ленты не прокручиваются: нажатие начато в ленте.
  Полоса вкладок при броске элемента ведёт себя по SPEC_TABS.md, В86 и В87.
- Остальные перетаскивания (строки бокового меню, вкладки, картинки из
  элемента, строки окна слияния, выделение текста) не меняются.
- Проверка: `bun run test:element-drag-scroll` (`scripts/element-drag-scroll-audit.mjs`,
  WebKit без окна, свой Vite): лента стоит у верхнего и нижнего края и за
  ними, список бокового меню прокручивается у своего края, нажатие отдаёт
  элементу фокус; без правки проверка падает на прокрутке за краями.
  `src/lib/elementPressScroll.test.tsx`: отмена действия, фокус, кнопки внутри
  элемента, правая и средняя кнопки.

Title text в row-mode не должен уходить в жёсткое ellipsis. Он использует тот
же right-fade contract, что и preview strip: fade `24px` + `4px` прозрачный
tail перед левой направляющей. Title slot остаётся responsive
`min-w-[100px] max-w-[150px] flex-1`: пока хватает места, сначала сужается
preview strip, и только после этого начинает ужиматься текстовая колонка.

**Виртуализация.** CSS-native подход: `content-visibility: auto` + `contain-intrinsic-size: auto 42px` на каждом `TagNavItem`. WKWebView на macOS 14.4+ пропускает layout/paint для offscreen channel rows автоматически. Отключается во время любого drag-to-channel (`isDropDragging || isDragging`), чтобы `getBoundingClientRect` в dnd-kit возвращал реальную геометрию. Для sidebar drop-target применяется `sidebarPointerWithin`: фактический row под курсором берётся через `document.elementsFromPoint()` и `[data-sidebar-row]`, после чего fallback идёт в `pointerWithin`. Это защищает drop/hover от stale droppable rects при sidebar scroll/перерисовке и привязывает цель к реальному положению курсора. Drag-over элемента, inline-media или выделенного фрагмента над channel row визуально равен обычному sidebar row hover/focus-mode: `data-sidebar-row-focus-mode`, `data-sidebar-row-focused` и seam accent; отдельный `ring-2 ring-ring ring-inset` для sidebar drop target запрещён. `SortableContext` получает полный список channels IDs независимо от видимости.

**Event-driven previews.** Превью элементов в sidebar обновляются через Tauri events (`element:added`, `element:removed`, `thumb:updated`, `vault-changed`), а не через polling. Initial state и event refresh идут через `listChannelPreviews()`: полный список каждой коллекции и `__all__` без предела ([SPEC_SIDEBAR_STRIP.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_SIDEBAR_STRIP.md>), ЛМ1); ответ перерисовывает только строки, чей список изменился; `useChannelPreviewsEvents` коалесцирует события и фильтрует `has_thumb=false` как defense-in-depth. Cache-bust: initial load использует `?m=<mtime>` из SQLite `thumb_mtime`, real-time updates используют `?v=<counter>` (per-slug version counter, инкрементируется на `thumb:updated`). Два механизма дополняют друг друга: `?m=` покрывает межсессионные изменения (Phase 2 worker перезаписал PNG→JPEG), `?v=` покрывает live-обновления внутри сессии.

**Нет файла превью** (11.10.2026, SPEC_THUMBNAILS.md, «Нет файла
миниатюры»). Элемент сохранён только что или превью ещё собирается: ошибка
загрузки прячет картинку, ячейка остаётся с заливкой загрузки, значка битой
картинки нет. После `thumb:updated` своего элемента файл грузится снова с
меткой `retry=<n>` (`withRetry` в `src/lib/assets.ts`). Случай принадлежит
общему хуку `usePreviewFileRetry` (`src/hooks/usePreviewFileRetry.ts`), им
пользуются `MicroPreviewThumbnail` (строки поиска, связанные заметки, окно
слияния), плитки лент бокового меню через
`useMicroPreviewPicture` того же файла (картинка стоит прямо в плитке) и подложка превью открытого элемента
(`data-detail-preview-backing` в `Detail.tsx`); своих обработчиков ошибки у
вызывающих нет.

**Sidebar hover preview.** С 06.10.2026 превью мини-элемента бокового меню
показывает тот же элемент, что лента, в итоговом виде наведения и без
активных элементов (SPEC_ELEMENT_STATES.md, С10), с галереей из
`preview_manifest.tiles`, как в ленте. Сама полоса мини-элементов берёт уровень
`micro` подтверждённой миниатюры, `<slug>.micro.jpg`, с `decoding="async"`, а
не полную миниатюру 640 px ([SPEC_SIDEBAR_STRIP.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_SIDEBAR_STRIP.md>), ЛМ4).

**Main secondary top bar + sidebar inset.** На главной под permanent top chrome
есть второй structural bar `h-8`, split на sidebar/content segments. Sidebar
scroll-content использует `pt-8` (32px), поэтому вместе с bar получается
визуальный offset 64px без пустой плашки внутри scroll container. Не создавать
отдельную пустую header surface для
опциональных баннеров: если banner component возвращает `null`, над списком не
должно оставаться фиксированной белой плашки, которая обрезает scroll-content.
Когда Detail открыт в non-compact режиме, этот же второй bar становится
App-level Detail chrome: sidebar segment показывает `Collections:` + `All /
Connected` + иконочную кнопку `+` (New Collection), content segment показывает
title/filename, `ElementMoreMenu` и close. Кнопка `+` стоит на том же месте, что
над закрытым списком (`ChromeActions windowEdge={false} className="ml-auto
mr-2"`), и при открытии элемента не сдвигается.
Sidebar и Detail body не должны рендерить свои дополнительные top overlays в
этот момент; иначе получается третий слой chrome под вторым bar.

В main browsing state половину над лентой рисует `MainSecondaryTopBar`: с
03.10.2026 у неё нет своего ряда, она стоит в верхнем ряду после
переключателя коллекции (DESIGN_SYSTEM.md, «Верхние ряды»). Чисел коллекций и
элементов нет; `+` новой коллекции стоит справа в ряду поля `Find collections`
(`data-sidebar-top-search-actions`). Сегмента над боковым меню, счётчиков,
ряда метаданных внизу окна (Alt 2) и пропов `part`, `placement`, `stats`,
`collectionCount` в коде нет с 13.10.2026 (срез 46.10).

**Создание коллекции в `App`.** Один путь для всех мест (SPEC_DEEP_AUDIT.md,
Е6.2, 13.10.2026; контракт в DESIGN_SYSTEM.md, «Создание коллекции»):
`createCollection(name, contents)` создаёт страницу (`createChannel`), кладёт в
неё, что коллекция берёт сразу (`contents`: брошенный элемент или элементы
одной командой `setElementsMembership`, медиа, выделенный текст), и перечитывает
снимки. Отказ имени отклоняет обещание, и место, где имя набирали, показывает
причину: строка создания бокового меню (`handleSidebarCreateCollection`).
С 16.11.2026 `+` и ⇧⌘N создают сразу: с именем из фильтра или, без него, с
первым свободным `Untitled Collection` (`createUntitledCollection`, команда
`create_untitled_channel`); бросок на фильтр создаёт такую же коллекцию с
брошенным (DESIGN_SYSTEM.md, «Создание коллекции»). Окна `New collection`
приложение больше не открывает. Выбор коллекций элемента и выделения, у которых поля
для причины после нажатия нет, идут через `createCollectionReporting`: отказ
это уведомление вкладки `Could not create the collection`, затем снимки
перечитываются. `Enter` в фильтре сначала проверяет имя
(`checkNewCollectionName`); отклонённое имя открывает строку создания с ним,
и причина стоит под именем. Новая коллекция встаёт первой по правилу ядра
`collection_order::arrange` без записи файла порядка и без `position` в
странице (решение 24.11.2026, SPEC_COLLECTION_ORDER.md, КП5; до него правило
`new_collection_position` писало позицию в страницу); `moveCollection` при
создании не вызывается. Ни один путь не переходит в новую коллекцию. До
13.10.2026 путь бокового меню вызывал `reorderChannels` и переписывал позиции
всех страниц, переключатель коллекций переходил в новую коллекцию, а меню
`Connect` элемента и выделения, медиа и текст ставили её последней.

Половина над лентой держит единственный main view-mode switcher: пилюля
`Grid / Graph` (`Tabs` chrome, размер `row`; DESIGN_SYSTEM.md, «Пилюля») у
правого края рядом с `Display`, без подписи `View:`. С 03.10.2026 режим
принадлежит вкладке: он входит в её `TabView.mode` и сообщается бэкенду
(SPEC_TABS.md, В78); ключ `mine.mainViewMode` больше не пишется. Старые
`ActionButton`-переключатели `Graph/Grid` в bottom action bar или top fallback
не рендерятся.

**Thumbnail upgrade.** Для элементов с inline media которое Rust не умеет декодировать (WebP VP8X, HEIC, AVIF, HEVC), Rust Phase 1 пишет text placeholder на диск. Main app через `useThumbnailUpgrade` hook подписан на `thumb:upgrade-requested` event и отправляет работу в Web Worker (`src/workers/thumbWorker.ts`). Worker декодирует через `createImageBitmap` (native browser decoder, поддерживает все форматы которые WebView рендерит) → `OffscreenCanvas.convertToBlob('image/jpeg', 0.85)` → IPC `save_thumb` → Rust пишет поверх placeholder. После `thumb:updated` event sidebar cache-bust'ит `<img>` URL. Полная архитектура: [SPEC_THUMBNAILS.md](SPEC_THUMBNAILS.md).

### Grid

Сетка элементов с собственным virtualized masonry renderer:
- Источник данных: `LightElement[]`
- Количество столбцов: адаптивное, на основе content-box ширины scrollport
  Grid. Initial mount и последующие `ResizeObserver` updates должны читать один
  и тот же width source; padding scrollport не входит в masonry layout width.
- Layout считается чистой функцией: `containerWidth + estimatedHeights -> positions[]`
- **Элемент с открытым меню остаётся на месте.** Пока у элемента открыто любое
  его меню — «…» или `Connect`, — он не покидает ленту, даже если правка вывела
  его из текущей коллекции. Запись уже произошла, ждёт только перестроение
  списка: иначе снятие текущего канала выдёргивало бы элемент вместе с
  открытым меню прямо из-под курсора, посреди жеста. Элемент возвращается на
  свой прежний индекс, поэтому соседи не сдвигаются. Как только меню
  закрывается, страница читает строку этого одного элемента («Обновление
  ленты»), и элемент, которому в ленте места больше нет, уходит.
  Механика: `FeedElement` сообщает наверх через `onMenuOpenChange` (покрывает оба меню
  и мышь, в отличие от `onKeyboardMoreMenuOpenChange`, который срабатывает
  только на клавиатурное открытие «…»), `Grid` пробрасывает как
  `onElementMenuOpenChange`, `App` держит множество слагов и передаёт его в
  `reconcileElements`.
- `columnWidth` и `left` позиций снапятся к целым CSS-пикселям. Скрытая
  measurement pass использует тот же pixel-snapped width, что и visible render,
  чтобы hover controls внутри `translate3d`-позиционированных элементов не
  переснапливались при opacity/focus transitions.
- Элементы позиционируются абсолютно (`translate(x, y)`), контейнер имеет вычисленную `totalHeight`
- Top inset ленты — `32px` через `marginTop` на `data-grid-layout`, не через padding scrollport.
- Empty channel state: when a real channel route has an authoritative loaded
  route snapshot with zero elements and Grid search is inactive, Grid renders a
  centered italic text placeholder instead of an empty masonry layout:
  `Elements connected to this collection will appear here.` The placeholder is
  centered in the visible Grid viewport, uses a plain `p`, and has no quote
  marker, border, element surface, icon, or CTA. It is not shown for Everything,
  empty search results, or while a route switch/search request is still pending.
- В DOM находятся только видимые элементы + direction-aware overscan: forward 2200px / backward 600px (зависит от направления scroll'а). Предзагружает больше элементов по направлению движения.
- **Priority bounds**: зона ±1400px по направлению scroll'а. Элементы внутри зоны получают `priority=true` → `<img loading="eager">` для image/link/article элементов. Элементы вне зоны — `loading="lazy"`.
- Planned feed scroll readiness is specified separately in
  [SPEC_FEED_SCROLL_PERFORMANCE.md](SPEC_FEED_SCROLL_PERFORMANCE.md). The
  target contract keeps render overscan bounded, computes render and priority
  windows from viewport height and scroll velocity, and has every mounted element
  prepare its own picture with `HTMLImageElement.decode()` (since 15.11.2026;
  the separate preload window and its queue were removed). Implementations
  must not solve canvas feel by mounting the whole route or by loading
  original source media.
- Порядок: по `saved_at` descending (новые вверху)

Оценка высоты:
- `image` — по aspect ratio из `width/height` (если frontmatter содержит размеры)
- `video` / `link` / `file` — по фиксированным эвристикам
- `article` — по длине заголовка, indexed `preview_text` и наличию `first_image`
- После первого paint реальная высота уточняется через `ResizeObserver` и кешируется по `slug`

`preview_text` не является визуальным лимитом элемента. Backend отдаёт
очищенный buffer до 768 символов, рассчитанный из максимальной геометрии
article-element без media (8 lines × widest single-column inner width). Frontend
сохраняет финальное решение за CSS line-clamp/реальной измеренной высотой, так
что текст не обрезается заранее на уровне SQLite payload.

**CLS prevention**: слот медиа элемента (`ElementMediaSlot`, [SPEC_ELEMENT_UNIFIED.md](SPEC_ELEMENT_UNIFIED.md)) получает форму артефакта превью (`aspectRatio`). Картинка через `absolute inset-0 object-cover`. Размер элемента стабилен до загрузки — нет layout shift.

Это даёт быстрый resize и мгновенное переключение между разделами при тысячах элементов, потому что browser layout работает только с окном видимых элементов, а не со всей коллекцией.

### Обновление ленты

Решение 15.11.2026 (`AUDIT_PERFORMANCE.md`, Л3 и В2, пункт 10 плана). Список
элементов страницы обновляется двумя путями, и оба обязаны давать одинаковый
результат (условие пользователя 15.11.2026; SPEC_STORAGE.md, «Частичное
чтение ленты»).

**Частичный путь.** Когда страница знает, какие элементы изменились, она
читает только их (`read_feed_changes`) и правит список: убирает названные
элементы и ставит пришедшие строки на их места в ленте (`applyFeedPatch` в
`src/lib/feedPatch.ts`). Названные элементы страница узнаёт из четырёх
источников:

- ответ своей команды изменения (`Changed.elements`; SPEC_INTEGRATION.md,
  «Список изменённых элементов»). Обёртки `commands.ts` записывают список в
  журнал страницы (`src/lib/feedChanges.ts`) и возвращают значение команды,
  как прежде;
- известие `vault-changed` со списком: команда другой вкладки пространства;
- `thumb:updated`: у элемента готово новое превью, читается его строка. До
  15.11.2026 это делала отдельная очередь строк превью;
- закрытие меню элемента, который лента удерживала на месте (раздел `Grid`):
  читается строка этого элемента.

**Полный путь.** Лента читается с первого элемента на всю загруженную длину
(`refreshPageLimit`), когда список изменений неизвестен: известие без списка
(наблюдатель, сверка, окно настроек), ошибка команды изменения, смена места,
порядка ленты и пространства, ответ частичного чтения `range_lost`, и когда
названных элементов больше, чем загружено. В последнем случае полное чтение
читает меньше строк, чем частичное.

Правила частичного пути:

- Чтения списка идут по одному. Частичное чтение ждёт, пока идущее полное
  придёт, и только потом начинается: позже начатое чтение не старше раньше
  начатого. Полное чтение, начатое, пока частичное в пути, покрывает его, и
  ответ частичного отбрасывается.
- Изменения, названные до начала полного чтения, оно покрывает: журнал
  очищается в момент его начала. Названные позже читаются после него.
- Ответ применяется, если место, порядок и пространство те же, что при
  запросе.
- Список после правки проходит через `reconcileElements`: неизменившиеся
  элементы остаются теми же объектами, удерживаемый элемент остаётся на
  месте.
- Поколение списка становится поколением ответа, счётчик и признак «есть
  ещё» берутся из ответа, кэш лент других мест сбрасывается.
- После правки, вызванной командой или известием, страница шлёт
  `vault-refreshed`, как после полного чтения. Правка только по `thumb:updated`
  его не шлёт, как и прежде.
- Свои изменения читаются сразу; строки превью собираются 32 мс, чтобы пачка
  готовых превью шла одним чтением.

Коллекции (`list_taxonomy_snapshot`) и превью бокового меню
(`list_channel_previews`) после изменения читаются целиком, как прежде
(`AUDIT_PERFORMANCE.md`, Л6: решено не менять).

**Страница ленты** читается по ключу последнего элемента списка
(SPEC_STORAGE.md, «Страница ленты по ключу»): `listGridElements(place, after,
limit, order)`, где `after` это `saved_at` и `slug` последнего элемента.
Страница с поколением новее списка принимается, с поколением старше списка
отбрасывается и запрашивается заново.

Проверки: `App.feedChanges.test.tsx` (после подключения элемента при 7 000
загруженных чтений ленты с первого элемента ноль, лента обновлена за 50 мс;
известие без списка ведёт к полному чтению; известие со списком к
частичному; закрытие меню элемента читает одну строку); `feedPatch.test.ts`
(правка списка) и `feedChanges.test.ts` (журнал и очерёдность чтений).

### Sidebar Resize

Ширина и свёрнутость у каждой вкладки свои и хранятся бэкендом между
сессиями в `windows.json`, не в `localStorage`; новая вкладка открывается с
меню той вкладки, из которой её открыли (SPEC_TABS.md, В56; решение
пользователя 07.10.2026 подтверждает это правило). Итог перетаскивания уходит
командой `set_window_sidebar`, ответ бэкенда приходит событием
`window-sidebar-changed`. Пока край тащат, пришедшее событие не сдвигает
панель из-под указателя. Ширина первого запуска 360px
(`SIDEBAR_DEFAULT_WIDTH_PX` в `domain/windows.rs`).

Хранится ширина последнего перетаскивания (`S_target`, SPEC_NARROW_WINDOW.md,
У2); узкое окно показывает меньше неё (раздел «Layout»). Перетаскивание,
стрелки, Home и End начинают с показанной ширины и держат её от `280px`
(`S_beside`, решение пользователя 25.10.2026) до `W − 390`: своего предела у меню рядом с лентой нет
(решение пользователя 23.10.2026, было `min(600, W − 390)`); конец
перетаскивания и клавиши задают новую `S_target`.
Значение разделителя (`aria-valuenow`, `aria-valuemax`) и курсор у пределов
ручка берёт из ширины окна сама, рендерится только она. Ширина меню
анимируется (`200ms`) только при сворачивании и разворачивании кнопкой,
пунктом View, сочетанием клавиш или жестом, и не анимируется при
«Уменьшить движение»; изменение окна, перетаскивание и ширина от другой
вкладки меняют её сразу (`widthAnimating` в `useSidebarResize.ts`). Второй
ряд над лентой сдвигается вместе с краем меню.

Ручка это сама линия между боковым меню и лентой с видом и ответом на
указатель рельса shadcn `SidebarRail` (решение пользователя 07.10.2026,
[SidebarResizeHandle.tsx](src/components/SidebarResizeHandle.tsx)). Как у
рельса: невидимая полоса захвата 16px, 9px слева от края меню и 7px справа,
поверх линии меню 1px рисуется линия 2px, она занимает пиксель линии и
следующий за ним.

Полоса лежит там же, где линия, и берёт высоту у элементов, а не у чисел:
одна часть внутри верхнего ряда (портал в ряд, вниз до его разделителя
включительно), другая внутри тела страницы (тело `relative`, часть от его
верха до низа). Поэтому полоса совпадает с линией при любой высоте верхнего
ряда (30 или 40px, SPEC_TABS.md, В83) и останавливается над нижним баром, не
заходя в него (замечание пользователя 07.10.2026: полоса с зашитыми высотами
32px не доставала до разделителя высокого ряда и пересекала нижний бар).

Подсветка: наименьший сдвиг, линия 2px на полшага тихого шага ярче самой
линии, `--sidebar-border-hover` (SPEC_COLOR_RULES.md, 3.5; замечание
пользователя 07.10.2026: индикатор наведения `--border-accent` был слишком
ярким). Наведение зажигает её только после
300мс, как у разделителей VS Code, затем за 180мс; указатель, прошедший над
полосой быстрее, её не зажигает (замечание пользователя 07.10.2026: подсветка
без задержки срабатывала случайно). Нажатие, перетаскивание и фокус с
клавиатуры зажигают её без ожидания, уход указателя гасит без ожидания. Линия
горит в обеих частях сразу и всё перетаскивание. Курсор как у рельса
показывает, куда может пойти край: `e-resize` на минимуме, `w-resize` на
максимуме, между ними `col-resize`. Под полосой лежат только пустые поля:
правое поле строк меню (счётчик кончается раньше) и левое поле переключателя
коллекции в верхнем ряду. Сам рельс shadcn только сворачивает меню щелчком и
ширину не меняет;
здесь перетаскивание меняет ширину в пределах от минимума до максимума и
упирается в них, меню не сворачивает; сворачивает кнопка бокового меню и её
сочетание клавиш. Щелчок по линии ничего не делает. Свёрнутое меню линии не
имеет. С клавиатуры линия это `role="separator"`: стрелки сдвигают её на
16px, Home и End к пределам, фокус зажигает линию цветом `--ring`.

Ручка блокирует нативное WebKit text selection с первого `pointerdown`, а не
только после порога перетаскивания: ставит `body.sidebar-resizing`, вызывает
`preventDefault()`, очищает `document.getSelection()` и захватывает pointer;
отпускание без перетаскивания снимает класс.

### FeedElement

Диспатчер по derived runtime/element kind (`element_kind` API field):

| Тип | Отображение |
|---|---|
| `article` | Body preview, optional body-derived media preview, display title if present |
| `media` | Resolved `media_file` / thumbnail / extension-specific affordance; no synthetic title |
| `link` | Compact title/domain element without a graphic shell unless a ready image preview exists |
| `channel` | Not rendered in feed/grid as a normal element |

Thumbnail отображается через `convertFileSrc(thumbsRootPath + "/" + slug + ".jpg")`,
где `thumbsRootPath` приходит из `open_vault()` и указывает на local derived
store, а не на source vault.

Медиафайлы (для media-элементов без thumbnail): `convertFileSrc(vaultPath + "/" + media_file)`.

Feed element frame is a persistent `border border-border bg-card` surface.
In light theme `--card` uses the same half-step surface as top chrome
(`--chrome`, `oklch(0.99 0 0)`), so elements sit slightly above the page without
becoming a stronger component fill. In dark theme `--card` uses the same
one-step surface as top chrome (`--chrome`, `oklch(0.17 0 0)`), so elements,
hover previews and floating menu shells are visibly filled above the page
background.
Read-only hover previews in Sidebar, Search Overlay, Graph View and Detail
related notes are the feed element itself (`ReadOnlyElementPreview`, one path
`StaticElement`): the same surface `bg-card` (one element surface for every
variant in both themes since 06.10.2026), the feed's current `Show`, lifted to the final hover state
with nothing to press (SPEC_ELEMENT_STATES.md, С10).
Hover does not change the element frame: no border recolor, outline, inset border,
shadow, glow, transition, or extra overlay. The feed hover affordance is the
element action controls. Feed keyboard focus is not `FeedElement` state: Grid owns
`focusedSlug` and marks the focused masonry item with
`data-feed-grid-item-focused="true"`. The visual treatment reuses the left
sidebar focus token: the existing element frame border changes to
`var(--border-accent)` with the same 180ms transition. No element-frame overlay,
extra line, ring, glow, or `foreground` border is rendered. Real graphic slots
inside the focused GridItem are marked by `FeedElement` as `data-element-graphic-surface`
and receive a visible media wash only in focus mode: light theme darkens with
`oklch(0 0 0 / 14%)`, dark theme brightens with `oklch(1 0 0 / 18%)`. Text-only
elements do not get a graphic surface state.
Every feed element stands on `bg-card` (`--card`) in both themes (06.10.2026);
the former dark-only `--accent` fill of article elements is gone.

Article inline media renders from backend-derived paths. For bare Obsidian
embeds such as `![[01.jpg]]`, Detail first asks `preview_manifest.tiles` for a
resolved `source_path` and then loads `convertFileSrc(vaultPath + "/" +
source_path)`. The frontend must not reimplement vault-wide attachment search;
that belongs to `storage::media_refs`.

Markdown paragraphs that contain only embedded media and whitespace are rendered
as a vertical media stack (`data-article-media-stack`), even if the source file
stores several embeds on one physical line. This preserves Obsidian-readable
markdown while preventing inline image wrapping/overlap in Detail. Mixed
text+media paragraphs remain `<div>` wrappers with `display: block` to avoid invalid
`<p><div /></p>` markup.

### ElementHoverMenu

- Hover overlay содержит сверху справа `Source` (только при безопасном
  адресе) и `…`, снизу ряд коллекций элемента обычным текстом и `Connect`
  плюсом; `Connect` открывает `CollectionPicker` для связи элемента с
  каналами, имя коллекции открывает её. Все кнопки `icon-xs`. Ряд выезжает с
  подъёмом элемента (SPEC_ELEMENT_STATES.md, С8, С8.8, С8.9).
- Состав overflow `…` menu задаёт SPEC_MENU_WINDOW.md, 2.3. Правый клик (`ElementPointMenuHost`, то же описание меню) зеркалит этот контракт.
- Членство элемента в меню, в правом клике и в плюсе `Connect` берёт один хук
  `useElementMembership`: с первого кадра это коллекции, которые знает лента
  (`collections` лёгкого элемента, `tags` полного), а пока меню открыто, файл
  элемента читается заново (`getElement`) и его ответ их заменяет; чтение,
  которое не удалось, оставляет коллекции ленты (SPEC_DEEP_AUDIT.md, Е6.12; до
  13.10.2026 меню до ответа показывало элемент ни в одной коллекции, а сбой
  чтения был необработанным отказом).
- `Source`, `Reveal in Finder` и `Copy Path` идут через `openLinkInBrowser`,
  `revealInFinder` (`src/lib/systemActions.ts`) и `copyTextToClipboard`
  (`src/lib/clipboard.ts`): сбой это уведомление вкладки (DESIGN_SYSTEM.md,
  «Сбой после закрытия окна»; Е6.16). Те же помощники у `Open Original` и
  `Copy Link` проигрывателя YouTube, `Source` открытого элемента и строки
  поиска, Reveal in Finder медиафайла, коллекции, пространства и первого
  элемента, `⌘L`.
- Overflow `…` menu uses the shared `DropdownMenu` focus surface: item
  hover/focus and open submenu trigger render `bg-active`, not `bg-accent`.
- Overflow `…` dropdown and right-click context menu shells use the feed element
  surface (`bg-card text-card-foreground`), not `bg-popover`, so floating lists
  and hover preview elements sit on the same fill.
- Ширину меню задаёт его роль (DESIGN_SYSTEM.md, «Всплывающие элементы»,
  «Ширина»). Меню `…` и правый клик элемента имеют роль `action`: по самой
  длинной строке, от `160px` до `240px`; подменю
  `Connect` в них и отдельная кнопка `Connect` нижнего ряда открывают список
  под полем поиска с ролью `search` (`300px`). Роль передаётся свойством
  `widthRole` обёртки, границы ширины держит `global.css`; не помещающаяся
  строка режется многоточием, при фильтрации ширина списка не меняется.
- Каждое выпадающее меню открывается в `4px` от видимой плашки своей кнопки и
  вровень с её краем (решение пользователя 11.10.2026; DESIGN_SYSTEM.md,
  «Всплывающие элементы», «Отступ от кнопки» и «Выравнивание»). Оба сдвига
  Radix считает обёртка `DropdownMenuContent` при каждом открытии из рамок
  кнопки и её плашки (`menuPlateOffsets`, `menuPlateOf` и `MENU_PLATE_GAP_PX`
  в `src/lib/floatingLayer.ts`). Свойств `sideOffset` и `alignOffset` у
  обёртки нет: место вызова называет только сторону (`side`) и край
  (`align`, `start` или `end`). Контекстные меню и подменю правило не трогает.
- A menu's group has icons on all its rows or on none, and only a group with
  icons keeps a place for them (SPEC_MENU_WINDOW.md, 2.3). Element membership
  removal is always named `Disconnect`, never `Remove`.
- Programmatic `Cmd+K` requests toggle this overflow menu: first request opens,
  repeated request closes, including when focus is already inside the menu or
  its `Connect` submenu. Keyboard-opened element menus pin only top-right `…`;
  bottom hover actions remain hidden.
- `Rename…` открытого элемента переводит пользователя в имя файла в его шапке, если это поле на экране. В остальных случаях пункт открывает единый rename dialog для выбранного элемента (решение пользователя 05.11.2026; раздел «RenameElementDialog»).
- Rename не делает silent auto-fix: занятое имя и invalid stem показываются как явные ошибки

### MediaAssetActionMenu

Media asset actions are defined by
[SPEC_MEDIA_ASSET_ACTIONS.md](SPEC_MEDIA_ASSET_ACTIONS.md). This is not a
variant of `ElementHoverMenu`: the action target is the local media file rendered
inside Detail/article content, not the element that contains it.

Frontend rules:

- render the same wrapper for local media from `frontmatter.file` and body
  embeds;
- show one `Button variant="default" size="icon"` ellipsis trigger in the
  media's top-right corner;
- menu items are `Create Element`, `Copy Media`, `Rename Media…`,
  `Reveal in Finder`, `Copy Path`, `Remove from Element`, `Delete Media`
  (SPEC_MENU_WINDOW.md, 2.3);
- `Copy Media` blinks like every chosen item; a successful copy closes the menu,
  a copy that waits for iCloud or fails keeps it open with a line under the row
  (decision of the user 20.11.2026; SPEC_MEDIA_ASSET_ACTIONS.md, «Что видит
  человек после нажатия»);
- media action menu icon policy matches element menus: only `Create Element` renders
  the `Plus` icon; all other media commands reserve the leading icon slot but
  render it empty so text aligns without decorative per-command icons;
- the `Create Element` submenu is part of the same searchable floating-menu
  contract as `CollectionPicker`: search stays fixed, the channel list scrolls
  through `QuantizedMenuScrollArea`, rows use the shared `default` 32px token,
  and no raw `max-h-*`/ad hoc scroll cap is allowed;
- `Delete` opens a media-level confirmation that shows the exact media preview
  and all elements/notes returned by `prepare_delete_media_asset`;
- the media-level delete confirmation must not grow or overflow horizontally:
  connected-element rows use the element-reference row component (`ElementReferenceRow`,
  the Merge dialog's row), but every wrapper in
  the dialog/list chain is `min-w-0` and long titles truncate inside the fixed
  AlertDialog width;
- image drag uses `type: "media_asset"` and drops on sidebar collections call
  the media materialization command;
- video gets the hover menu but no drag payload;
- remote images and generated thumbnails do not get media-asset controls.

Image media expansion:

- local images expose a top-right `Expand` icon button; left click on the image
  surface is inert and reserved for drag/pan behavior;
- expanded image preview is an app-level overlay over the whole page of the
  tab (`fixed inset-0`), the top row included; the tab bar above is a page of
  its own (with the shared modal scrim, решение пользователя 16.10.2026; before it the overlay left the
  top 32 px uncovered);
- the secondary plane is the shared scrim `.modal-scrim` (global.css), the
  same as the dialogs' and the narrow window's sidebar's:
  `backdrop-filter: blur(var(--scrim-blur)) saturate(var(--scrim-saturate))`
  (20px, 150%) over `--scrim-color`, the palette's canvas at 32 %
  (SPEC_COLOR_RULES.md, 3.9.1; user's decision of 16.10.2026 from Apple's
  systemThinMaterial and Material 3's 32 % scrim);
- the foreground image is the primary plane: no frame line and no shadow
  (решение пользователя 16.10.2026: без теней; before it briefly the K11 step
  `shadow-lg`, and for the old always dark plane a dark line and
  `shadow-2xl` that drew a black frame and a heavy shadow on the light scrim);
- the control island is a floating layer like a menu: `bg-popover`, `border
  border-border`, no shadow (решение пользователя 16.10.2026: без теней;
  before it briefly `shadow-lg`; the translucent `bg-accent/90` with its own
  backdrop blur all but vanished on the light scrim); it is
  always on screen and never hides (user decision 16.10.2026; until then it
  left after 3 s without pointer movement);
- the bottom floating control island contains zoom out, current zoom, zoom in,
  Copy Media, and `Collapse image preview` (`Minimize2`, inward arrows). There
  is no top-right X close button;
- переход от щелчка к просмотру и обратно идёт движением из рамки медиа по
  пружине окна элемента (решение пользователя 05.11.2026;
  [SPEC_MEDIA_ASSET_ACTIONS.md](SPEC_MEDIA_ASSET_ACTIONS.md), «Движение
  просмотра изображения»).

### CollectionPicker

`CollectionPicker` используется в hover menu, context menu и Detail action row
для связи элемента с каналами. Он не использует checkbox UI. Строка канала сама
по себе не toggles membership; toggle делает только правая action button.

- Host dropdown/submenu content takes the `search` width role (`300px`,
  11.10.2026; DESIGN_SYSTEM.md, «Ширина»): the width does not depend on the
  rows and does not change while the search filters them; a collection label
  that does not fit is cut with an ellipsis, at the count or, while it shows,
  at the action button («Поля строки меню», 28.12.2026).
  The scrollable list height is owned by
  `QuantizedMenuScrollArea`, not by raw `max-h-*` classes: visible height is
  `list padding + N × rowHeight` after subtracting the fixed search header and
  footer/create action from `--floating-menu-available-height`. This is the
  invariant that prevents partial clipped channel rows in dropdown, context
  submenu and Clipper surfaces.
- Inline picker shells use the same feed element surface as floating menu content:
  `COLLECTION_PICKER_INLINE_SURFACE_CLASS` must include
  `bg-card text-card-foreground`.
- Порядок каналов всегда равен порядку `tags`, полученному из taxonomy/sidebar.
  `selectedTags`, recent tags, current route и optimistic membership changes не
  пересортировывают список; connected-канал после действия не прыгает наверх.
- Search uses the shared `SearchMenuInput` menu-header contract: a flat
  `Input variant="ghost"` row behind the menu's top divider, without its own
  rounded input frame/pill. This must match `Search spaces`; Connect menus do
  not get a separate form-field surface.
- Rows use shared menu row tokens: `default` = 32px for app dropdown/search
  rows, `clipper` = 40px for clipper-sized rows. Any future token change must
  update the row renderer and the quantized scroll calculation together.
- Printable key из любого места внутри picker фокусирует search input и
  добавляет символ в search query; parent DropdownMenu typeahead не перехватывает
  эти клавиши.
- `ArrowUp` / `ArrowDown` перемещают active item внутри отфильтрованного списка
  и условной строки `Create collection`, когда она показана. Active row/action
  использует `bg-active`, показывает правую action button и скрывает count.
  Pointer hover и keyboard navigation не являются двумя независимыми visual
  states: pointer move и ArrowUp/ArrowDown обновляют один общий
  `activeIndex`. Pointer enter не меняет active row: keyboard-triggered scroll
  не должен отдавать выделение неподвижному курсору, а первый post-keyboard
  pointermove с теми же координатами игнорируется.
- Автоподскролл active row разрешён только для keyboard ownership. Pointer
  hover по частично видимому row не вызывает `scrollIntoView`, чтобы menu не
  дёргался под курсором.
- `Enter` на active row выполняет `Connect`/`Disconnect`, оставляя меню
  пригодным для дальнейшей навигации. `Enter` на active `Create collection`
  создаёт канал и присоединяет текущий элемент: сначала страница коллекции
  (`createChannel`), затем `addTag`; присоединения к имени без страницы не
  бывает ([SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md),
  К5 и К7).
- Имя новой коллекции проверяется по мере набора той же командой, что во всех
  местах создания (`check_collection_name`, SPEC_DEEP_AUDIT.md, Е6.2): проверку
  даёт приложение через контекст `CollectionNameCheckContext`
  (`src/hooks/useCollectionNameRefusal.ts`) или свойство `onCheckName`; у
  клиппера проверки нет, его помощник проверяет имя при записи. Отклонённое
  имя не даёт строки `Create collection`, а причина стоит строкой ошибки
  `text-sm text-destructive` (`role="alert"`) под полем поиска.
- `onToggleTag` и `onBatchSetTag` отвечают, сделано ли изменение
  (`MembershipAnswer`): ответ `false` значит «не сделано, вызывающий уже
  сказал почему», и picker снимает показанное сразу состояние строки
  (SPEC_DEEP_AUDIT.md, Е6.1, Е6.3; до 13.10.2026 после сбоя строка оставалась
  `Connected`).
- `Escape` внутри submenu закрывает только Connect submenu и возвращает фокус
  на parent `Connect` item. Так во всех подменю Connect: в меню элемента по
  кнопке `···` и по ⌘K, в контекстном меню элемента по правому щелчку (решение
  пользователя 15.11.2026, до него оно закрывало всё контекстное меню), в меню
  и контекстном меню выделения и в пробе меню элемента в отдельном окне. С
  набранным запросом первый `Escape` только очищает запрос, меню и подменю
  остаются открытыми, каретка в поле; следующий закрывает подменю, ещё один
  меню. Выбор коллекций слышит `Escape` на окне раньше Radix
  (`usePickerEscape` в `CollectionPicker.tsx`). В standalone DropdownMenu
  content `Escape` после очистки запроса отдаётся родительскому меню.
  Directional back arrow также закрывает Connect submenu по реальному
  `data-side`: `right -> ArrowLeft`, `left -> ArrowRight`,
  `bottom -> ArrowUp`, `top -> ArrowDown`.
- Connected channel: action button видна всегда и показывает `Connected`; на
  active row текст замещается на `Disconnect`.
- Unconnected channel: без active row справа остаётся count; на active row
  count скрывается и появляется `Connect`.
- `Connect`/`Disconnect` используют absolute overlay внутри фиксированного
  right slot `relative h-6 w-[10ch]`: action button —
  `absolute right-0 h-6 w-[10ch] rounded-1 bg-component-fill px-[1ch]
  font-semibold`, button hover outline —
  `outline-1 -outline-offset-1 outline-component-fill-hover`.
  Count/action visibility переключается мгновенно, без `transition-opacity`.
- Batch Connect использует `BatchCollectionPicker` из того же
  `CollectionPicker.tsx`, а не отдельную самодельную menu-разметку. Отличается
  только membership adapter: `all -> Disconnect`, `not-all -> Connect`, без
  partial labels вроде `1/3`.
- Overlay-кнопка не является flex item и не меняет ширину thumbnail strip или
  положение gradient mask.
- Видимый `Disconnect` использует destructive button semantics:
  `text-destructive` без изменения серой заливки и outline-hover.
- Клик по action button должен останавливать propagation/default, чтобы событие
  не уходило в parent element, dropdown/context menu trigger или sidebar row.
- UI оптимистически обновляет selected membership внутри открытого picker после
  клика и не откатывается от stale `selectedTags`, пока backend mutation и
  snapshot reload догоняют состояние. Откатывается он только по ответу
  `false`: изменение не сделано.

### RenameElementDialog

- Один modal для всех entry points (`ElementHoverMenu`, `Detail`), когда поля имени этого элемента нет на экране
- Поля:
  - текущее имя файла
  - input `Filename`
  - preview финального `<stem>.md`
- При success закрывается и UI уже работает с `new_slug`
- Ошибки `name_taken` / `invalid_filename` показываются inline

`Rename…` открытого элемента (решение пользователя 05.11.2026). Пункт, который
называет открытый элемент, переводит пользователя в имя файла в его шапке, а
диалог не открывает.

- Правило действует для каждого входа в пункт, пока элемент открыт: кнопка
  `⋯` в окне элемента и на полной странице, `⌘K`, который открывает то же
  меню, и меню этого же элемента из бокового меню или с графа.
- Пункт закрывает меню, и имя становится полем точно так же, как от щелчка по
  нему: курсор в конце имени, те же сохранение, отказ и Escape. Поле одно, путь
  сохранения один: `handleRenameElement`.
- Поле открывается, когда поверхность закрывающегося меню исчезла
  (`afterMenuCloses` в `src/lib/openMenus.ts`), и меню не возвращает фокус на
  свою кнопку. Раньше открывать нельзя: закрывающаяся поверхность ещё принимает
  указатель, Radix ставит фокус на пункт под указателем и на саму поверхность,
  когда указатель уходит с пункта, и поле потеряло бы фокус и закрылось.
- Диалог остаётся там, где поля этого элемента нет на экране или оно не может
  принять фокус: меню элемента ленты, меню другого элемента (список связей в
  открытом элементе, превью бокового меню), строка результатов поиска (поиск
  модальный и держит фокус у себя), боковое меню поверх ленты в узком окне (всё
  под ним `inert`), элемент, который уже закрывается.
- Пункт `Rename Media…` на медиа открытого элемента переименовывает файл медиа,
  а не элемент, и этим правилом не затронут.

Переименование на месте (решение пользователя 05.10.2026). Имя файла
открытого элемента в пути и имя коллекции в боковом меню правятся прямо в
строке, а не в диалоге: уход из поля и Enter сохраняют, Escape оставляет
прежнее имя. Поле имени элемента открывает один щелчок (решение пользователя
16.10.2026): остаток двойного щелчка ничего сверх этого не делает, второе и
третье нажатие не выделяют слово или строку в новом поле, курсор остаётся в
конце имени. Щелчок, который только делает окно без фокуса активным, до
страницы не доходит (`acceptsFirstMouse` выключен, SPEC_TABS.md, В85) и поля
не открывает. Поле имени коллекции открывает двойной щелчок, потому что
одиночный щелчок открывает коллекцию. При наведении у имени элемента нет
подложки: текст становится ярче (`text-muted-foreground`, при наведении
`text-foreground`) и курсор становится текстовым (`cursor-text`); поле, пока
оно открыто, стоит на подложке `state-active`, как прежде. Поведение одно, хук
`src/hooks/useNameEdit.ts`: пока имя набирается, команда, которая ничего не
пишет (`check_element_rename` для элемента, `check_collection_name` для
коллекции), отвечает теми же правилами, что и переименование, и причина стоит
под полем; отказ трясёт поле, после Enter поле остаётся с набранным текстом,
после ухода из поля возвращается прежнее имя. Правила имени общие для элементов
и коллекций (`name_problem` в `src-tauri/src/domain/vault.rs`): нельзя
`\ : # ^ | [ ]`, точку в начале части пути, пустые части и имя длиннее 255
байт вместе с `.md`. Название элемента в пути не перетаскивается.
Имя, отличающееся от прежнего только регистром букв, сохраняется: хук
сравнивает его с прежним с учётом регистра, а команды переименования не
считают его занятым и дают файлу новое написание (06.10.2026).

### Search

Новый поиск — surface filter, а не command palette. Полный контракт:
[SPEC_SEARCH.md](SPEC_SEARCH.md).

- `Cmd+F` сейчас переключает App-owned main search state без rendered main
  search component. Route-facing механизм поиска не удалён: `searchQuery`
  остаётся входом для фильтрации Grid route: Everything или текущей коллекции.
  Permanent top chrome uses `bg-chrome`, the app-shell surface midway between
  `bg-background` and the bottom/action/search `bg-accent` surface.
  The settings window has the switch `Bottom bar` (General, `Appearance`),
  persisted in `localStorage` as `mine.bottomActionBarHidden`. When it is off,
  the bottom app bar is not rendered at all and no placeholder row remains. The
  settings window opens by the logo button and `Cmd+,` whatever the switch says
  (SPEC_SETTINGS_WINDOW.md, «Кнопка логотипа»).
  The `80px` traffic-light reserve is not a transparent spacer: it receives
  the same surface class as permanent top chrome and is marked with
  `data-traffic-light-reserve`; since 03.10.2026 it lives in the tab bar and
  in the settings window, not in the tab page's first row. Every page reports
  the same resolved surface (`--chrome`) to the backend through
  `reportWindowSurface` (`useNativeWindowChromeSurface`), and the backend
  paints every tab window and keeps the colour in `windows.json`
  (SPEC_TABS.md, В25), so the AppKit
  titlebar area never shows a mismatched fill behind overlay controls. Native
  macOS traffic lights remain AppKit controls, not DOM. Desktop Rust must not
  hide, recolor, alpha-toggle, or install a custom tracking state machine over
  the real `Close` / `Miniaturize` / `Zoom` standard window buttons. Inactive
  gray circles, hover color, native outline, disabled/active states and click
  behavior are owned by macOS. The frontend only reserves the `80px` zone and
  reports the resolved top-chrome surface for the native titlebar background.
  The frontend must not draw fake traffic lights or outline the native buttons.
  Theme selection also syncs native appearance through Tauri `setTheme()`:
  explicit `Light` calls `setTheme("light")`, explicit `Dark` calls
  `setTheme("dark")`, and `System` calls `setTheme(null)` so AppKit follows the
  OS. This is the only allowed way to align traffic-light light/dark rendering
  with Mine's theme; arbitrary button colors remain unsupported and forbidden.
  Пока меню открыто рядом с лентой, top chrome делится той же границей
  `--sidebar-width`, что и body: слева
  space selector, sidebar channel search и
  `border-r border-sidebar-border`, справа название места и
  оставшийся drag region. Так разделитель Sidebar/Main продолжается до
  верхнего края окна, а search не является overlay над Grid. При скрытом
  меню левой части нет, ряд называет одно место (решение пользователя
  11.11.2026, DESIGN_SYSTEM.md, «Верхние ряды», «Одно название в ряду»).
- В правой части bottom app bar есть `Search elements` action с shortcut label
  `⌘F`. Это command trigger, не selected/toggle visual state: кнопка не
  остаётся визуально нажатой при активном search state. Кнопка и повторное
  `Cmd+F` закрывают main search state и очищают query. Закрытие не анимирует
  страницу и не меняет scroll viewport.
- Действующие кнопки нижней панели используют только стандартное представление
  `ActionButton`: рамка сочетания имеет высоту 20 пикселей, название действия
  стоит рядом. Вся пара является одной областью нажатия.
- Пока visual component скрыт, `Cmd+F`/`Search elements` не создают input и не
  переносят caret.
- Если пользователь начинает Grid group selection при активном main search,
  пустой search становится inactive; непустой
  query/filter остаётся активным, но следующий `Escape` принадлежит selection.
- `Shift+Cmd+F` фокусирует search в левом top chrome segment и фильтрует
  только список каналов. Визуальный порядок в сегменте: traffic-light spacer,
  separator `w-px bg-border`, top-chrome `VaultSwitcher`/space selector,
  separator `w-px bg-border`, no-icon `Input ghost` (`h-8 px-3 py-0
  rounded-0`), затем штатный `border-r border-sidebar-border`.
- При свёрнутом меню левого top chrome segment в ряду нет (решение
  пользователя 11.11.2026, DESIGN_SYSTEM.md, «Верхние ряды»): его ширина
  `--sidebar-width`, при свёртывании он уходит вместе с меню до `0px`, при
  развёртывании возвращается с ним, и правая часть ряда начинается от края
  окна. До 11.11.2026 свёрнутый сегмент сжимался до `VaultSwitcher` в
  collapsed mode с пределом `max-w-[200px]`. У развёрнутого меню
  переключатель не шире `max-w-[min(50%,200px)]`, `200px` это ширина
  вкладки `TAB_MAX_WIDTH_PX` (решение пользователя 25.10.2026, было
  `240px`). Hidden measurement/probe и вычисление ширины по visible
  `[data-vault-switcher]` запрещены. Короткие имена пространства не получают
  ellipsis; truncation допустим только для длинных имён, превышающих cap.
- Space selector показывает текущую папку, открывает searchable dropdown
  известных vaults и заменяет старый bottom-bar vault switcher.
  `Cmd+Shift+O` продолжает открывать native folder picker.
- Список пространств перечитывается при каждом открытии selector, включая
  pointer-путь верхнего хрома и клавиатуру. Источник обновления — общее состояние
  открытия, а не отдельный обработчик клика; ответ закрытого меню игнорируется.
  Добавленная через клиппер папка появляется без перезапуска приложения.
- `Open app` из клиппера переключает приложение в выбранное native-пространство
  и открывает Everything. При холодном запуске запрос ждёт завершения startup;
  при работающем приложении используется тот же механизм выбора пространства.
  Без выбранной папки действие только запускает приложение.
- Каждая строка списка несёт два действия над самой папкой: `Reveal in Finder`
  (`FolderOpen`) и удаление из списка (`X`). Иконки появляются при наведении
  или когда строка активна, и живут рядом со строкой, а не внутри неё: строка —
  `button`, вложенный в неё контрол был бы невалидной разметкой. Оверфлоу-меню
  здесь сознательно не используется — меню внутри открытого меню борется с
  внешним за указатель и фокус, а два действия не нуждаются в контейнере.
- Иконка удаления — `X`, а не `Unlink`. `Unlink` в дизайн-системе закреплён за
  `Disconnect`, то есть за разрывом связи элемента с коллекцией; здесь речь о
  другом действии, и одна иконка на два смысла делает оба менее читаемыми.
- Оформление действий строки: `Button variant="ghost" size="icon-xs"` с
  `text-muted-foreground` в покое и `bg-component-fill-hover` +
  `text-foreground` при наведении/фокусе — тот же контракт, что у кнопки
  очистки поиска. Размер глифа задаёт контракт `icon-xs`; локально его не
  переопределять, иначе иконки расходятся по размеру с остальным приложением.
  `--detach` появляется только при наведении на удаление: постоянно окрашенная
  иконка читается как предупреждение о самой папке, а не как доступное
  действие.
- Удаление из списка требует подтверждения, и текст диалога обязан снимать
  главное заблуждение: файлы на диске не трогаются, папка просто перестаёт
  числиться в списке. Кнопка подтверждения — обычная, не `destructive`:
  красный сообщал бы о потере данных, то есть ровно то, что диалог опровергает.
- Every `vault-selected` event replaces the mounted vault subtree by source
  path identity. During rapid `A -> B -> A -> B` switching, promises and events
  from an unmounted subtree cannot publish elements, taxonomy, preview updates or
  readiness into the final subtree. The final visible Grid must contain only
  the latest selected space even when earlier IPC responses resolve later.
- Space selector подстраивается под имя текущей папки, но ограничен половиной
  доступной ширины после traffic-light зоны (`max-w-[50%]`). Имя папки режется
  end ellipsis. Root trigger остаётся прозрачным, использует `px-3` и не
  содержит dropdown chevron. Текст использует тот же typography mode, что
  Detail top bar: `font-mono text-sm text-muted-foreground`, regular weight.
  Hover/open/focus рисует только inner pill вокруг имени (`h-6 rounded-1 px-2
  bg-active text-foreground`), тем же state token, что `DropdownMenuItem`
  hover/focus. Space selector уже идёт после traffic-light reserve, поэтому
  root `px-3` плюс inner pill `px-2` ставят текст на compact `20px` axis после
  separator, а не на правую `32px` content axis. Focus fill разрешён только для keyboard focus. Pointer-open не
  восстанавливает focus на trigger после закрытия dropdown, чтобы click не
  оставлял sticky hover-colored state. Pointer drag не открывает dropdown:
  Radix pointer-open отложен до click, а click подавляется, если gesture
  перешёл в window drag. При свёрнутом меню selector в ряду нет (выше).
  Search input занимает остаток и полагается на native
  input scrolling, чтобы при вводе были видны последние символы.
- Space dropdown renders a `Search spaces` input, only destination spaces and
  three pinned actions in this order: `Reveal in Finder`, `Copy Path` (the
  current space's folder path, user's decision of 24.11.2026) and `Add space`,
  each with its icon; the spaces have none (SPEC_MENU_WINDOW.md, 2.3). The
  current space is
  omitted entirely, with no checkmark/selected/disabled duplicate row.
  The dropdown takes the `list` width role (`240px`, 28.12.2026;
  DESIGN_SYSTEM.md, «Ширина»), the same while the search filters. A name has
  the whole row until the row's actions show («Поля строки меню»). The dropdown is
  anchored to the visible inner selector pill, not to the invisible root
  layout slot: Radix `align="start"`, and the `DropdownMenuContent` wrapper
  measures both offsets from the pill on every opening (DESIGN_SYSTEM.md,
  «Отступ от кнопки», 11.10.2026), as for every dropdown menu; a copied
  `alignOffset=12` against the 8px inset opened it 4px adrift until
  07.10.2026.
- Sidebar search renders as a `data-sidebar-top-search-surface` wrapper with a
  transparent `Input ghost` and an optional clear action. Подсказка
  `Find or create...` в покое стоит в `text-muted-foreground`, при
  наведении на поле становится `text-foreground`; фона пустое поле не
  получает. Маску растворения правой кромки (`SIDEBAR_SEARCH_MASK_STYLE`)
  несёт само поле `Input`, а не surface, поэтому кнопка очистки рядом не
  гаснет. Search input text uses the same permanent top-chrome typography
  as Detail top bar: `font-mono text-sm text-muted-foreground`, regular
  weight. When the trimmed query is non-empty, only the search surface is filled
  with `bg-accent`, matching the bottom action bar surface. The top header,
  space selector and separator lines remain on `bg-chrome`.
- The clear action appears only when the input value is non-empty. It is an
  icon-only `X` button (`w-6`, plate `ChromePlate w-6 rounded-1`,
  `aria-label="Clear collection search"`), `8px` from the column's right edge
  (`mr-2`; `mr-1` in Compact Detail top menu), on one vertical with the `+`
  below it. Clicking it clears the query, restores the full channel list and
  returns focus to the input. `Escape` with a non-empty value clears the field;
  `Escape` with an empty value blurs the input. Пришедшего со строки меню Escape
  возвращает на эту строку (SPEC_KEYBOARD.md, «Ввод текста в меню»).
- `ArrowDown` в поле фильтра переводит клавиатурный фокус на верхнюю строку списка,
  `ArrowUp` в поле ничего не делает, а символ, набранный на строке меню, переводит
  фокус в поле (SPEC_KEYBOARD.md, «Ввод текста в меню»). Строка создания коллекции в
  ходьбу не входит (`buildSidebarSearchNavigationRows`): это не результат фильтра.
- `Enter` действует на набранное имя (trimmed;
  пустое поле не обрабатывается). Коллекция с таким тегом или подписью без
  учёта регистра открывается. Иначе создаётся пустая коллекция
  (`createCollectionReporting(name, null)`): открытый элемент в неё не попадает,
  её связи меняются на строке. Затем фильтр очищается.
- All search inputs suppress native browser/WebKit typing suggestions through
  shared `SEARCH_INPUT_SUPPRESSION_PROPS`: `autoComplete="off"`,
  `autoCorrect="off"`, `autoCapitalize="none"`, `spellCheck={false}`. This
  applies to top chrome search, `Search spaces` and channel connect pickers,
  without changing normal text-entry dialogs.
- Название места в верхнем ряду (`TopCollectionSwitcher`): `Everything`,
  название открытой коллекции или автор в его ленте (`currentAuthor`,
  SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»), в `font-mono text-sm
  text-muted-foreground`, на прежнем месте пути. Меню и стрелки у него нет
  (решение пользователя 31.10.2026; прежде оно открывало выпадающий список
  коллекций с полем `Search collections` и пунктом `Create collection`).
  Место меняют боковое меню и ⌘⌥ ↕; коллекцию создают боковое меню, ⇧⌘N и
  меню элемента. Название коллекции переименовывает её щелчком, так же как
  имя файла открытого элемента (общий `ChromeNameField`, тот же вид в покое,
  то же поле, Enter и уход из поля сохраняют, Escape оставляет прежнее имя,
  причина отказа под именем, отказ встряхивает поле): той же командой и той
  же проверкой, что переименование в боковом меню (`rename_channel` через
  `handleRenameTag` в `App.tsx`, `check_collection_name`), с теми же
  словами отказа (`collectionNameRefusal`). `Everything` и автор это простой
  текст: щелчок ничего не делает, подсветки и текстового курсора нет. При
  скрытом меню название места стоит в ряду первым, а при открытом элементе
  его нет ни в полном виде, ни в окне элемента (решение пользователя
  11.11.2026, DESIGN_SYSTEM.md, «Верхние ряды», «Одно название в ряду»).
  Название занимает ряд до соседа справа и кончается многоточием, только
  когда упирается в него (решение пользователя 15.11.2026), как имя
  открытого элемента до его кнопок. Слот названия сжимается
  (`flex h-full min-w-0 shrink`), а `MainSecondaryTopBar` не уже кнопок
  ленты: у него `min-w-min`, и слой `Grid / Graph` и `Display`
  (`data-main-secondary-main-layer`) стоит в его потоке с `pl-1`, остальные
  слои лежат поверх. Длинное название кончается в 4 px перед
  `Grid / Graph`, кнопки ленты не сжимаются и не сдвигаются. Пока
  выделение есть, у слота `max-w-[50%]` (`selectionActive`), при командах
  во втором ряду предела снова нет (`global.css`, У10). Вне потока ряда
  (`overlay`) слот сохраняет ширину из потока (`--top-place-flow-width`,
  её пишет `ResizeObserver`). До 15.11.2026 предел был `max-w-[50%]` всегда.
- Верхний ряд страницы целиком двигает окно (требование пользователя
  12.12.2026; [SPEC_TABS.md](SPEC_TABS.md), В88). Жест `useChromeDragGesture()`
  стоит один раз на ряду (`topRowWindowDrag` в `App.tsx`) и обслуживает всё
  внутри него: пустые места, кнопки, названия. Движение дальше общего порога
  `4px` зовёт `startWindowDrag()` (бэкенд находит окно страницы, В23) и
  отбрасывает щелчок в конце жеста; движение меньше порога остаётся щелчком,
  фокусом или правкой. Поле `Find or create…` и поле имени окно не двигают:
  движение в них выделяет текст. Название в покое (`ChromeNameField`: файл
  открытого элемента, коллекция) двигает окно при сдвиге и открывает поле по
  щелчку; до 12.12.2026 названия окно не двигали. Двойной щелчок по пустому
  месту ряда отвечает как заголовок окна (`chromeDoubleClick()`). Кнопки меню
  берут `useTopChromeTriggerInteraction({ deferPointerOpen: true })`: меню
  открывается по щелчку, поэтому нажатие, ставшее перетаскиванием, его не
  открывает, а закрытие указателем не оставляет кнопку в цвете фокуса.
  `Grid / Graph` выбирает вид по щелчку. Команды выделения лента ставит в ряд
  порталом, и у них свой вызов того же жеста (`movesWindow` в
  `GroupSelectionCommands`). `data-tauri-drag-region` в страницах вкладок не
  используется. Так же двигают окно нижняя панель команд
  (`bottomBarWindowDrag`), строка над боковым меню поверх ленты
  (`overlayRowWindowDrag`), шапка окна элемента и полоса над ним
  ([SPEC_ELEMENT_PEEK.md](SPEC_ELEMENT_PEEK.md), О9, О15).
Следующее описание компактного меню сохранено как история проектирования.
Флаг больше не применяется, а контрол удалён из настроек.

- Compact Detail top menu is an optional Settings flag, persisted in
  `localStorage` as `mine.compactDetailTopMenu`. The setting changes top-chrome
  geometry before Detail opens: the right collection switcher uses compact
  geometry (`px-3`) even on the main Grid screen, so `Everything` and channel
  names keep the same horizontal position before, during and after Detail.
  Opening Detail must not remount or shift that collection switcher; Detail only
  adds animated sibling controls. When the flag is on and Detail is open, the
  global top chrome still remains on `bg-chrome` and owns the Detail controls. The
  internal Detail top bar is not rendered, and the Sidebar `Channels:`
  link-editor top bar is not rendered.
- Compact Detail has no `All / Connected` control: the filter left every mode
  on 03.10.2026 and its code (`linkMode`, `SidebarLinkModeSwitch`,
  `DetailLinkModeTabs`) was removed on 07.10.2026. The Sidebar lists every
  channel while an element is open. The `Channels:` label is omitted.
- Compact Detail right top chrome layout after the Sidebar/search divider:
  persistent clickable `TopCollectionSwitcher`, opened-element title, element
  overflow button, close button. The collection control must keep the normal
  dropdown behavior and stable DOM/layout identity across Detail open/close;
  plain text collection labels are forbidden.
- Compact Detail controls inherit the same top-chrome drag contract. The
  close button and the compact element overflow trigger are directly draggable
  via the shared threshold. `ElementMoreMenu` uses this behavior only
  when explicitly rendered with top-chrome interaction enabled; regular element
  menus keep ordinary element/menu pointer behavior.
- Compact Detail top chrome uses compact control spacing only: `px-3` root
  slots and `h-6 p-[2px]` segmented controls/buttons. The right-side `32px`
  content axis (`px-6` / `px-8`) is forbidden throughout this setting, including
  the main Grid state before any Detail is open. The far right edge still keeps
  compact inset (`pr-3`) so the close button never touches the window edge.
- The gap between the visible collection pill and the element title is a single
  compact slot. `TopCollectionSwitcher` owns the right-side `px-3`; the element
  title starts with `pl-0` and does not add a second left padding layer.
- Compact Detail motion uses the existing Detail chrome animation language.
  Detail-only controls (element title, overflow, close and
  their collapsed-sidebar separator) enter and exit with `opacity + translateY`
  using `detail-top-bar-enter` / `detail-top-bar-line-enter`. The top chrome
  background is not animated and remains `bg-chrome`; Detail-only controls use the
  same `cubic-bezier(0.22, 1, 0.36, 1)` motion. Route/collection labels that
  already existed on the main Grid screen must not animate, remount or move.
  Close starts the exit state synchronously in the close handler, before
  selected Detail state is cleared, so exit uses the same animated path as
  enter and does not jump to the normal top chrome.
- Responsive priority in Compact Detail top chrome: element title shrinks first
  (`min-w-0 flex-1 truncate`), current collection switcher shrinks second
  through its own compact trigger constraints, Sidebar search shrinks third
  through its existing flex slot. Overflow and close stay
  non-shrinking and visible.
- `Cmd+K` while Compact Detail top menu is active opens/toggles the compact
  top overflow menu. `Cmd+L` keeps copying the opened element path. Closing Detail
  returns the global top chrome to the normal main-page layout.
- Desktop shortcut delivery идёт через native Tauri menu accelerators:
  `Cmd+F`/`Shift+Cmd+F` emit `surface-search-shortcut` (`main`/`sidebar`).
  DOM `keydown` остаётся browser/dev fallback и принимает physical
  `KeyboardEvent.code === "KeyF"` плюс Latin `key === "f"`.
- `Cmd+K` открывает меню `More` активной строки выдачи Search Overlay, как у
  элемента под указателем в ленте (06.10.2026, SPEC_SEARCH_OVERLAY.md,
  «Команды строки»); в остальном он остаётся scoped shortcut для element/Detail
  overflow menus.
- Search Overlay вызывает `search_grid_elements` для непустого query и получает
  `SearchSnapshot`; обычный Grid и recent-режим используют `list_grid_elements`
  без query-параметра, поэтому поиск не может изменить route snapshot под ним.
- `GridSnapshot.generation` is the persisted SQLite projection generation, not
  a request counter or layout key. `App` accepts generations monotonically for
  the mounted vault. An older route/cache response cannot replace a newer one.
- Pagination may append only when its generation equals the currently rendered
  route generation. A newer page response invalidates the old route snapshot
  and restarts from offset zero; an older page response is discarded.
- Grid receives `elements`, `total_elements`, `has_more` and `generation` as one
  atomic IPC envelope. Preview batches update Grid only through a newer full
  snapshot; UI code never patches a ready manifest into rows from another
  generation.
- Taxonomy, sidebar previews and Graph carry the same `ProjectionRevision`.
  `useProjectionRevisionOwner` is the single mounted-vault owner for all four
  surfaces: it accepts revisions monotonically per surface and resets only
  when vault identity changes. Components do not implement independent stale
  response rules.
- `SearchSnapshot` additionally carries `SearchRevision` and an opaque next
  cursor. The cursor binds projection revision, search revision and query
  fingerprint; a reset response replaces results from offset zero instead of
  appending incompatible ranking generations.
  Frontend не знает, какой backend дал результат: FTS5, alias/transliteration,
  fuzzy или semantic. Разница видна только через `search_match.kind`.
- Article-derived feed elements в search mode получают optional `search_match`,
  включая social elements с media preview: title matches подсвечиваются в title,
  body matches заменяют обычный preview на 2-3 строки excerpt вокруг первого
  совпадения. Author/URL matches являются searchable metadata: элемент
  попадает в выдачу и ранжируется, но preview не заменяется, URL не
  раскрывается, `<mark>` не рисуется. Semantic-only matches заменяют preview
  на excerpt, но не рисуют fake `<mark>`, потому что `ranges` пустой.
- Semantic-only matches заменяют обычный preview на semantic excerpt, но не
  рисуют `mark`, если backend не вернул реальный текстовый range.
- Глобальная Search route, нижняя Search-кнопка, `Search.tsx`, `cmdk` UI и
  `Cmd+K` Search fallback остаются удалёнными.

### Detail (fullscreen overlay)

Полноэкранный detail layer при клике на элемент:
- Занимает app content area: `absolute inset-0 z-10`
- Не использует отдельный dim/blur overlay; это полноценный режим просмотра внутри приложения
- Верхнее меню detail имеет фиксированную высоту `h-8`.
- В App shell Detail chrome всегда внешний: в non-compact режиме он живёт во
  втором top-bar level, в Compact Detail top menu — в permanent top chrome.
  Detail body получает `topChromeMode="external"` и не рендерит внутренний
  top menu.
- Внешний non-compact Detail chrome показывает filename/title в
  `font-mono text-sm text-muted-foreground`; справа находятся shared overflow
  menu (`ElementMoreMenu`) и close button. Filename это имя файла без папки
  (`Шуховская башня.md`, не `Elements/Шуховская башня.md`); путь от корня
  пространства остаётся в подсказке `title`.
- Между `⋯` и `×` этого ряда стоит кнопка «свернуть в окно» (`Minimize2`
  из lucide в `ViewToggleIcon`, тот же вариант `chrome` и размер
  `chrome-icon`, что у соседних кнопок), пока правой части хватает места
  для окна элемента, при любом значении «Open elements in». Она ставит этой
  настройке значение «Peek», как выбор в окне настроек, и открытый
  элемент сразу встаёт в своё окно. Пока правая часть не шире 470 px, кнопки
  нет (решения пользователя 30.10.2026;
  [SPEC_ELEMENT_PEEK.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_PEEK.md>),
  О1, О9, О16).
- Внешний non-compact Detail chrome закрывается как единый top-bar transition,
  а не как серия независимых переключений. `MainSecondaryTopBar` держит main
  layer (число коллекций, счётчик элементов) и Detail/link-editor layer в одних и тех же sidebar/content
  segments. При close `detailEntered` сразу становится `false`, surface второго
  bar возвращается в main state, Detail controls получают
  `data-entered="false"`, main layer получает `data-entered="true"`.
  Closing snapshot может оставаться смонтированным до конца exit-анимации, но
  он не имеет права удерживать `bg-accent` или откладывать возврат main layer.
  Non-compact close budget — `190ms`; compact Detail top chrome использует
  отдельный `260ms` budget.
- Если Detail получает `topChromeMode="external"`, внутреннее верхнее меню не
  рендерится, а `Cmd+K`/overflow/close принадлежат App-level chrome.
- Верхний chrome Detail входит и выходит через мягкий `opacity + translateY`
  transition; нижняя hairline живёт отдельным visual layer и анимируется
  отдельно от fill
- Верхний chrome Detail анимируется по lifecycle самого Detail (`open` /
  `closing`), но не по смене активного `element.slug`. При переходе между
  открытыми элементами верхний chrome остаётся тем же DOM
  subtree; меняются только filename/action data.
- Sidebar link-editor chrome следует тому же правилу: при переходе между
  открытыми элементами меняются linked channel rows, но `Channels: All /
  Connected` не сбрасывает entered-state и не переанимируется.
- Двухслойный layout: scroll-слой (article content + невидимый rail spacer)
  и fixed-слой (метаданные). Оба слоя используют один Detail grid contract,
  чтобы article column, fixed metadata rail и invisible spacer сохраняли одну
  горизонтальную систему.
- Панель не отнимает место у содержимого (решение пользователя 07.10.2026):
  у содержимого открытого элемента есть полный размер, и рядом с панелью оно
  всегда стоит в нём, никогда не сжимаясь из-за панели. Полный размер,
  место содержимого рядом с панелью и под ней, переход в мобильный вид и
  рамка медиа описаны ниже, в разделе «Раскладка открытого элемента»
  (правила Р1 по Р9, решения пользователя 16.10.2026).
- Metadata panel itself has `min-width: 240px`, so the `Source` / `Connect`
  action row cannot squeeze below its content minimum.
- Article column не добавляет внутренний left guard: article body starts at
  the left edge of its bounded article column. Горизонтальную дистанцию до rail
  задаёт grid, not a local padding/margin on article content.
- Fixed rail допускает только vertical scroll (`overflow-y-auto`, своя
  прокрутка колонки панели, Р8) и запрещает horizontal scroll
  (`overflow-x-hidden`); metadata/actions/related notes не
  должны создавать внутреннюю горизонтальную прокрутку.
- Scroll/content top padding: `pt-8`; вместе с in-flow верхним `h-8` меню это
  сохраняет общий visual top offset `64px`. Article column и invisible
  right-rail spacer используют одни compensated layout classes, а fixed
  metadata rail держит тот же верхний отступ внутри своей прокрутки (Р8),
  so left sidebar rows, article body and right rail start on
  the same horizontal line.
- Scroll/content bottom inset: the content's own inset `pad` (16 px, the same as above it; decision of 25.11.2026, before it `pb-20`) lives on the inner content layer, not on `[data-detail-scroll]`, so the final article line does not press against the bottom edge while scrollbar geometry stays unchanged
- Article content keeps a stable top inset (`pt-4`) even when duplicate
  author/title chrome is removed. The inset belongs to the article content
  wrapper; `ArticleBody` itself does not carry a compensating `mt-*` margin.
- Статья открытого элемента рисуется конвейером чтения (реализация
  18.10.2026, правила Ч0 по Ч14
  [SPEC_READING_MODE.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_READING_MODE.md>)):
  `ArticleBody` в `Detail.tsx` держит выделение текста, действия медиа и
  прыжок к блоку Markdown `^id` и рисует `ArticleMarkdown` из
  `src/components/reading/`; картинки и видео тела он отдаёт ему своим
  компонентом `ArticleBodyImage`, который берёт тело, медиа и действия из
  контекста, поэтому новое тело (после записи флажка задачи) не
  пересоздаёт статью. Корень статьи держит `data-article-body`,
  `data-content-font` и класс `mine-article` (стили `src/styles/article.css`).
  Прыжок к блоку Markdown ждёт первых ответов по вставкам заметок (Ч11.4). Запись
  флажка задачи отдаёт открытому элементу новый полный элемент
  (`setFullElement`); отказ, после которого файл не тот, что видел читатель,
  перечитывает тело (`refreshFullElement`).
- Метаданные справа (Geist Mono): AUDIO, WARNING, RESOLUTION, DATE, TYPE, SOURCE, AUTHOR
- Metadata labels используют `text-sm leading-4 text-muted-foreground`;
  значения — `text-sm leading-4 text-foreground`, matching feed-element text scale.
- `FILENAME`, `Rename…` и `TAGS` не рендерятся в metadata panel. Metadata
  table и action row живут в одной коробке `DetailPanelSection`:
  `overflow-hidden rounded-[var(--radius-element)] border border-border bg-card
  p-surface`. Отступы коробки следуют системе поверхностей
  (DESIGN_SYSTEM.md, «Система отступов поверхностей», 08.10.2026): плашки
  (кнопки, свет строк) на 4 от рамки, их содержимое на 8 внутри, текст без
  плашки на 12. Metadata content `px-surface`: подписи и значения на 8 от
  рамки, как текст элемента ленты (решение пользователя 08.10.2026); строки
  `MetadataRow` рядами 32 (`py-plate`, текст по центру), разделитель на
  нижней кромке ряда от 8 до 8. Action row `m-surface gap-surface`: кнопки на
  8 от рамки и низа коробки, на 4 друг от друга и от последней строки. В row остаются только `Source` и `Connect`;
  обе кнопки `flex-1` и занимают всю ширину коробки. Overflow menu остаётся в
  верхнем chrome Detail, а не внутри metadata panel.
  `RELATED NOTES` это вторая такая же коробка ниже (решение пользователя
  07.10.2026): обе рисует одна оболочка `DetailPanelSection`
  (`data-detail-panel-section`: рамка, радиус, `bg-card`, `min-width: 240px`),
  зазор между коробками `--shell-rhythm`, 16 px, интервал оболочки (решения пользователя 08.10.2026 и 15.11.2026: Spacing трогает только ленту). Без связанных заметок второй коробки нет.
- Для `article` author не дублируется над body; в открытой странице author
  показывается только в metadata panel
- `RELATED NOTES` is a derived note-graph view, not raw `Mine Related Notes`
  frontmatter. It shows the union of direct note links from the current note
  and backlinks from other notes, excludes `channel` docs and self-links, and
  deduplicates by base slug.
- Строки `RELATED NOTES` это строки поиска один в один (решение пользователя
  07.10.2026): общий компонент `ElementRow` (`src/components/ElementRow.tsx`,
  контракт в [SPEC_SEARCH_OVERLAY.md](SPEC_SEARCH_OVERLAY.md), «Строка
  результата» и «Команды строки»). Миниатюра 32 пикселя, имя файла заметки
  (`getFileName`, не видимый заголовок), за ним тусклым начало её текста
  (`preview_text` без повтора имени, `deriveSearchResultRow`). Своего фона и
  рамки у строки нет: она светится `state-active` только под указателем и
  при фокусе клавиатуры. Подпись `Related notes` стоит внутри коробки
  сверху рядом 32 (`h-row px-surface`), её текст на 8 от рамки по
  горизонтали (как сведения, 08.10.2026) и на 12 сверху, вровень с левым
  краем миниатюр. Строки идут под ней без зазора, по 40
  пикселей (`h-element-row pl-element-thumb-inset pr-plate`), свет строки на 4 от
  рамки, миниатюра в 4 от левого края света, как сверху и снизу (решение
  пользователя 08.10.2026), команды строки на 8 от правого края света, то
  есть на 12 от рамки, на 4 левее правого края значений; миниатюра стоит на
  8 от рамки, вровень с подписями.
  Миниатюра это общий `MicroPreviewThumbnail`: рисуется, только когда
  `IndexedElement.thumb_format` подтверждает микропревью, дописывает
  `?m=<thumb_mtime>` против кеша и получает PNG `dark:invert`, как миниатюры
  бокового меню.
  Под указателем строка показывает у правого края команды элемента ленты
  (`ElementRowActions`): `More`, `Source` (только при безопасном адресе) и
  `Connect` у самого края. Действия те же, что у ленты и поиска: `Connect` через
  `onToggleTag` и `onCreateAndAssign`, `Rename…` и `Delete` открывают
  диалоги App. Удаление заметки из строки не закрывает открытый элемент:
  App закрывает его, только если удалён он сам. Открытое меню держит свою
  строку и её свет; уход указателя, прокрутка панели и смена элемента прячут
  команды (SPEC_ELEMENT_STATES.md, С7.5). Закрытое меню
  не возвращает фокус на скрытую кнопку, фокус остаётся у страницы, и
  клавиши открытого элемента работают. `⌘K` в открытом элементе открывает
  меню самого элемента, поэтому подсказка `More` в строке его не называет.
  Нажатие на строку вне команд открывает заметку. Ссылка на заметку, которой
  нет (или ещё не загруженная), показывает одно имя тусклым и не нажимается.
  Hover shows a read-only feed-style element preview in the one window the sidebar
  and the graph share (SPEC_ELEMENT_STATES.md, С7.11, user's decision 05.11.2026;
  `HoverPreviewWindow` in `src/lib/hoverPreviewWindow.ts`). It lives while the
  pointer goes over the rows, is keyed by row identity rather than base slug, and
  stands left of the panel, its centre on the current row's centre, 8 px off the app
  window's edges. The pointer's Y is no input: inside one row the window does not
  move. Its element and its place change together, the place by one motion of the
  spring, and only for a new row in the attending mode (one threshold, 500 px/s,
  user's decision 05.11.2026). In the stacked view the row
  spans the column and neither side has room: the window then stands under the
  row, or over it when there is no room below, its right edge on the row's right
  edge (user's decision 08.10.2026). It fades in place when the pointer leaves the
  panel, or after `leaveGraceMs` over no row in the attending mode. While a row's
  menu is open the window stays closed. It is non-interactive
  (`pointer-events: none`), has no hover bridge, and does not show
  `Source` / `Connect` / `More`. Its first appearance takes the shared element preview
  rule (`HoverPreviewOpener` in `src/lib/hoverPreviewTiming.ts`,
  SPEC_ELEMENT_STATES.md, С7.10): `500ms` cold open delay, then the attending mode, so
  a pointer passing over the rows opens nothing; `0ms` warm delay inside an `800ms`
  warm window counted from when a preview was last on screen. The association
  sections' rows share this.
- Article inline image hover preview is a separate, not-yet-implemented feature.
  It must not be added by copying the related-notes implementation. The required
  contract is: image wrapper gets the same button-like hover/focus outline
  (`outline-component-fill-hover`, `outline-1`, `-outline-offset-1`), preview
  opens below or above the image depending on available vertical space, and a
  resolver maps `image src/mediaRef` to an existing extracted media element before
  interactive element actions are shown. If no media element exists, only the image
  hover outline is allowed; a fake element preview is not valid.
- Open Detail must refresh its hydrated `IndexedElement` snapshot on
  `vault-refreshed`, so a newly added connector/link updates `RELATED NOTES`
  in-place without closing and reopening the page.
- Разделы связей (с 07.10.2026, контракт
  [SPEC_ELEMENT_ASSOCIATIONS.md](SPEC_ELEMENT_ASSOCIATIONS.md), «Открытый элемент»):
  под Related notes, в обоих видах (рядом и мобильном), каждая связь своей
  коробкой `DetailPanelSection`, той же, что у Related notes, подпись внутри.
  Порядок и предел строк задаёт бэкенд (`ELEMENT_ASSOCIATION_ORDER`,
  `ELEMENT_ASSOCIATION_MAX_ROWS` в `storage/element_associations.rs`), подписи
  лежат в `src/lib/elementAssociations.ts`: `Same URL`, автор как написан
  (кнопка: лента автора, подсказка `All elements by <автор>`), хост сайта
  текстом. Строки это общий список строк панели `PanelElementRows`, тот же, что
  у Related notes (`ElementRow`, команды под указателем, превью при
  наведении); ключ строки содержит список, поэтому один элемент в двух
  списках это две строки. Раздел показывает все строки группы сразу, до 200
  (решение пользователя 08.10.2026); кнопок `Show all` и `Show N more` нет,
  все элементы автора открывает его подпись. Данные читает `useElementAssociations` после загрузки полного
  элемента (исключаются его Related notes), снова на `vault-refreshed`; ответ с
  поколением проекции меньше показанного отбрасывается. Ошибка чтения
  разделов не рисует.
- После успешного rename Detail продолжает показывать тот же элемент уже под новым slug; visible title меняется только если изменился body H1 or legacy `frontmatter.title`, а filename-only surfaces используют новый `fallback_label`
- Markdown body H1 не полагается на prose-default sizes; Detail задаёт `text-lg leading-6 font-semibold` для `h1` и `text-base leading-5 font-semibold` для `h2-h6`, чтобы article typography не выходила за рамки дизайн-системы
- Кнопка X справа вверху, Esc для закрытия. Escape не должен закрывать Detail,
  если событие принадлежит вложенному menu/listbox/input/contenteditable
  surface.
- Стрелки внутри Detail остаются нативными для reading surface и не делают
  линейную навигацию между разделами.
- Detail — plain div с `absolute inset-0 z-10` (не Radix Dialog), но с
  `role="dialog"` и accessible name по текущему filename.
- Close Detail должен быть мгновенным для navigation state: `selectedElement`
  сбрасывается сразу, grid/sidebar становятся interactive immediately, а exit
  верхнего chrome доигрывается через отдельный closing snapshot без ожидания
  таймера пользователем

#### Раскладка открытого элемента

Решения пользователя 16.10.2026 (PLAN.md, Phase 48) поверх решения
07.10.2026 «панель не отнимает место у содержимого». Постоянные и чистые
функции раскладки и рамки медиа лежат в `src/lib/detailLayout.ts`, их
применяет `src/components/Detail.tsx`.

- **Р1. Полный размер содержимого `W`.** Одно правило для любого элемента
  (видов элементов нет, SPEC_ELEMENT_UNIFIED.md): колонка чтения `680px`
  (решение пользователя 16.10.2026: 680 вместо 768, как у Medium; шрифт
  статьи не меняется). Одна постоянная `DETAIL_CONTENT_MAX_WIDTH_PX` в
  `src/lib/detailLayout.ts`: за ней следуют ширина колонки, рамка одной
  картинки или одного видео, порог мобильного вида (Р3) и наибольшая
  ширина коробок панели в мобильном виде (Р4). С 13.12.2026 `W` это
  колонка `680` у любого элемента (решение пользователя 13.12.2026,
  SPEC_OPEN_ELEMENT_UNIFIED.md, ОВ1): одна картинка и одно видео стоят
  своей рамкой (Р6) по центру колонки, вверху текста. Причина: колонка это
  ширина текста, а текст может появиться в любой момент; ширина по рамке
  расширяла колонку от первой буквы и переносила панель (ОЭ3). До
  13.12.2026 одна картинка или одно видео без текста держали колонку
  шириной своей рамки, `min(680, w, 0.85 × высота окна × w / h)`.
- **Р2. Рядом с панелью** (решение пользователя 16.10.2026): содержимое
  всегда стоит по центру свободного места между боковым меню (левым краем
  открытого элемента) и колонкой панели. Сетка `grid w-full` с колонками
  `minmax(pad,1fr) | W | minmax(pad,1fr) | 321px + 2 × pad`, где `pad` это
  `--element-content-pad`: две гибкие колонки по бокам содержимого всегда
  равны, каждая `(ширина - W - 321 - 2 × pad) / 2`, а колонка панели
  постоянна: слева вертикальная линия `--border` 1 px на всю высоту под
  верхним рядом, затем `pad`, панель `20rem` (`320px`) и `pad` до правого
  края; колонка залита фоном бокового меню `--sidebar` (решения
  пользователя 24.10.2026), в полном виде и в окне элемента
  ([SPEC_ELEMENT_PEEK.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_ELEMENT_PEEK.md>), О7). Колонка содержимого
  своих боковых отступов не добавляет; содержимое уже `W` (видео в колонке
  чтения, файл без превью) стоит по центру колонки, поэтому тоже по центру
  свободного места. Слой прокрутки и неподвижный слой панели строятся по
  одной сетке (`detailRailGridTemplate`).
- **Р3. Переход в мобильный вид** (решение пользователя 16.10.2026): при
  сужении окна поля слева и справа от содержимого сужаются одинаково, и
  панель уходит под содержимое только тогда, когда поля дошли до
  наименьшего отступа `pad`: при ширине меньше `4 × pad + W + 321` вид
  сразу мобильный, без промежуточного сжатия содержимого (`detailLayout`).
  У колонки чтения `680` при `pad` 16 это `1065`: `pad` постоянный, интервал
  оболочки, Spacing его не меняет (решение пользователя 15.11.2026; при
  прежнем `pad` 32 было `1129`; решения пользователя 16.10.2026: 680 вместо
  768, прежде `1184`; 24.10.2026: линия перед панелью и поле с обеих её
  сторон, прежде `1096`).
  Порог один для любого элемента, `W` всегда `680` (Р1). До 13.12.2026
  поля считались от рамки одной картинки, и узкая картинка стояла рядом с
  панелью дольше статьи.
- **Р4. Мобильный вид** (решение пользователя 16.10.2026): сетка
  `grid-cols-[var(--element-content-pad)_minmax(0,1fr)_var(--element-content-pad)]`.
  Содержимое по центру шириной `W`, а в узком окне по ширине между
  отступами. Под ним с отступом `mt-[var(--element-content-pad)]` горизонтальная
  линия `--border` во всю ширину открытого элемента, ниже полоса до низа
  элемента, залитая `--sidebar`, как колонка панели в Р2
  (решение пользователя 24.10.2026). В полосе в `pad` под линией элемента
  панели (сведения с кнопками, Related notes, разделы связей) по центру и не
  шире колонки чтения `680` (решения пользователя 16.10.2026, включая 680
  вместо 768): та же одна постоянная `DETAIL_CONTENT_MAX_WIDTH_PX`, что у
  колонки содержимого, независимо от ширины статьи или картинки. В окне,
  где между боковыми отступами `pad` меньше `680`, коробки панели на всю
  ширину между ними, как прежде. Неподвижного слоя панели в мобильном виде нет, прокрутка
  одна, вертикальная.
- **Р5. Медиа в теле статьи и поста** (решение пользователя 16.10.2026):
  картинки и видео абзаца только из медиа (`data-article-media-stack`)
  стоят по центру колонки статьи, каждое своей строкой
  (`margin-inline: auto` в `global.css`). Медиа в одной строке с текстом
  (абзац, где есть и текст, и медиа) остаётся в строке текста. С
  19.10.2026 так же стоят медиа пункта списка из одних медиа и медиа
  абзаца через жёсткий перенос, в чтении и в редакторе
  (SPEC_READING_MODE.md, Ч15; SPEC_EDITING.md, Л8.6). С 13.12.2026 так же
  стоит строка из одних медиа среди строк текста одного абзаца (Ч15.6), а
  видео над текстом (`data-detail-lead-video`, `mb-6`) больше нет: видео
  стоит в тексте (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1). Вставка файла, который
  не картинка и не видео, стоит плашкой файла по тем же правилам (ОЭ6).
- **Р6. Рамка медиа** (решение пользователя 16.10.2026): одна рамка для
  картинки и видео открытого элемента (`DetailMediaFrame`,
  `detailMediaFrameStyle`), коробка элемента всегда равна нарисованному
  кадру: без полос по краям, родные кнопки видео не шире кадра. При
  известном размере `w × h` рамка берёт `width: min(w px, предел × w / h)`,
  `max-width: 100%` и `aspect-ratio: w / h`, картинка или видео внутри
  `absolute inset-0 size-full object-contain`. Размер даёт запись: у
  картинки элемента `width` и `height` записи, иначе манифест превью; у
  видео его плитка в манифесте, иначе `width` и `height` записи, когда это
  файл элемента; у картинки и видео в теле их плитка. Без размера рамку
  задаёт первая загруженная версия (`naturalWidth` картинки, `videoWidth`
  из метаданных видео) и держит её до смены источника. Загрузка картинки
  рамку не меняет (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Развёрнутое
  изображение»), кроме неверного размера ниже. У видео пропорция самого
  файла важнее записи: если метаданные видео дают пропорцию, отличную от
  записи больше чем на 1 % (видео телефона с поворотом), рамка берёт
  размер видео. Так стоят видео элемента видео, видео в теле статьи и
  поста и первое видео статьи над текстом. У картинки так же (решение
  пользователя 16.10.2026): если пропорция загруженного оригинала
  (`naturalWidth × naturalHeight`) отличается от пропорции рамки больше
  чем на `DETAIL_MEDIA_PROPORTION_TOLERANCE` (1 %, та же постоянная, что у
  видео, новых значений нет), размер в записи неверен, и рамка берёт размер
  оригинала. Случай: запись хранит `1077 × 1500`, а файл `1920 × 1080`;
  рамка была портретной, широкая картинка стояла посередине с пустотой
  сверху и снизу, а ⤢ и ⋯ висели над пустым верхним углом. Правит рамку
  только оригинал: стороны превью округлены, и у тонкого превью пропорция
  читалась бы иной. Ширина рамки, предел высоты (Р7), центровка и кнопки
  следуют исправленной рамке, у одной картинки за ней следует и `W` (Р1).
  Картинка с верной записью (в пределах 1 %) не сдвигается. Правило одно для
  каждой картинки в рамке: картинка элемента, картинки в теле и картинка
  страницы у ссылки (Р9).
- **Р7. Предел высоты** (решение пользователя 16.10.2026: предел
  остаётся): картинка и видео открытого элемента не выше `85 %` высоты
  окна. Одна постоянная `DETAIL_MEDIA_MAX_HEIGHT_VH = 85` в
  `src/lib/detailLayout.ts`: из неё считается `W` (Р1), и она же стоит на
  корне открытого элемента переменной `--detail-media-max-height: 85vh`,
  которой пользуются рамка медиа (Р6) и рамка действий медиа
  (`MediaAssetActionFrame`). Своих `85vh` у элементов нет.
- **Р8. Своя прокрутка колонки панели** (решение пользователя 16.10.2026):
  рядом с содержимым, коробки панели, которые выше видимой области,
  достижимы все до последней. Прежде колонка панели росла до высоты своих
  коробок, а неподвижный слой с `overflow-hidden` обрезал её низ, поэтому
  её `overflow-y-auto` не прокручивал ничего и нижние коробки были
  недостижимы. Колонка прокручивается сама, а не вместе со страницей:
  содержимое прокручивается в своём слое (`data-detail-scroll`), а панель
  стоит в неподвижном слое и не уезжает при чтении (двухслойная
  раскладка выше). Прокрутка вместе со страницей увела бы сведения и
  кнопки от читателя, пока он листает статью, и отменила бы этот слой.
  Сетка неподвижного слоя в одну строку высотой открытого элемента (`h-full`,
  `grid-rows-[minmax(0,1fr)]`), колонки прежние (`detailRailGridTemplate`).
  Прокрутка панели (`data-metadata-scroll`) в колонке
  `data-detail-panel-column` по высоте своих коробок с отступами, но не
  выше открытого элемента; под короткой панелью колёсико по-прежнему
  прокручивает содержимое. Отступы лежат внутри прокрутки, как у
  содержимого: сверху и снизу `pad`. С 25.11.2026 нижний запас под колонкой
  текста, под панелью сбоку и под панелью под текстом равен верхнему отступу
  того же содержимого, `pad` (16 px), а не 80 px (`pb-20`): под последней
  панелью оставалась пустота (решение пользователя 25.11.2026). Поэтому
  коробки уходят под верхний хром, как статья, а последняя не упирается в
  нижний край.
- **Р9. Картинка страницы у ссылки.** Снято 13.12.2026 (требование
  пользователя «С какой стати такие кейсы вообще?»,
  SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1, ОВ4): отдельной страницы ссылки в
  открытом элементе нет. Картинка страницы стоит в тексте вставкой
  (МТ3.1) и рисуется, как любая картинка текста; у ссылки прежнего вида с
  картинкой в свойстве `file` она стоит частью прежнего вида (ОЭ5).
  Заголовок прежнего вида (`title`) виден в верхнем ряду, описание
  (`description`) в ленте. `DetailLinkPage` и `DetailLinkPicture` удалены.
  Правило до 13.12.2026 ниже.
  Решение пользователя 16.10.2026: превью ссылки, картинка страницы над её заголовком и описанием, стоит в
  той же одной рамке медиа, что картинка элемента (Р6): в своей пропорции,
  без серых полос, шириной `min(w px, предел × w / h)` и не шире колонки,
  не выше предела (Р7), по центру колонки (`data-detail-link-picture`,
  `flex justify-center`). Размер берётся так же, как у картинки элемента:
  `width` и `height` записи, иначе манифест превью, без них первая
  загруженная версия; неверный размер записи правит оригинал (Р6).
  Прежняя коробка `16:9` (`aspect-video bg-accent`) снята, а с ней серые
  поля по бокам картинки другой пропорции. Элемент ссылки и элемент
  медиа, который показывает ссылку, рисуют её одним кодом
  (`DetailLinkPage`, `DetailLinkPicture` в `src/components/Detail.tsx`).
  Ссылка держит колонку `680` (Р1), заголовок и описание под картинкой
  прежние. Картинка, которая не загрузилась, уходит вместе с рамкой и
  кнопками, как прежде уходила сама картинка. Картинка страницы это превью
  из кеша, а не медиафайл элемента, поэтому из кнопок медиа у неё ⤢ и
  открытие по щелчку в просмотре изображения; меню ⋯, меню правого щелчка,
  перетаскивания и Copy Media в просмотре у неё нет
  (SPEC_MEDIA_ASSET_ACTIONS.md, «Картинка страницы у ссылки»).
- Не меняются: шрифт статьи, пропорция `16:9` проигрывателя YouTube,
  плашка файла без превью, просмотр изображения поверх окна, лента.
  Проигрыватель YouTube стоит по ширине колонки, поэтому вместе с ней не
  шире `680`.
- Проверки: `src/lib/detailLayout.test.ts` (порог мобильного вида, равные
  поля, рамка медиа), `src/components/Detail.test.tsx` (`W` одной картинки
  и одного видео, колонка `680`, панель в мобильном виде не шире `680` и
  при узкой картинке, своя прокрутка панели с отступами и полосой, рамка
  видео; картинка страницы у ссылки в рамке своей пропорции без коробки
  `16:9` у обоих элементов, её размер при загрузке, ⤢ и щелчок в просмотр
  без меню ⋯, уход при ошибке загрузки; запись `1077 × 1500` при оригинале
  `1920 × 1080` даёт рамку `16:9` и `W` колонки, запись в пределах 1 %
  рамку не меняет), `src/components/ImagePreviewOverlay.test.tsx`
  (картинка без медиафайла в просмотре без Copy Media),
  `bun run test:detail-image-geometry` (Chromium без окна, боковое
  меню 240: статья рядом с панелью на 1600 и 1336, мобильный вид на 1335 и
  900, содержимое по центру между боковым меню и панелью, переход в
  мобильный вид при полях `pad`, коробки панели в мобильном виде шириной
  `680` по центру на 1335, 1199 и 1038 и на всю ширину между отступами на
  900, медиа в теле по центру колонки, коробка видео равна его рамке,
  колонка панели в окне 1600 × 400 высотой с открытый элемент
  прокручивается колёсиком до последней коробки, картинка страницы у
  ссылки `400 × 300` в своей рамке по центру колонки `680` с ⤢ в её углу и
  заголовком под ней, запись `1077 × 1500` при файле `1920 × 1080`: рамка
  `16:9` шириной `680` по центру рядом с панелью и кнопки в углу картинки).
  С 13.12.2026 проверки по SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ9: картинка
  страницы у ссылки ушла из `test:detail-image-geometry` вместе с Р9;
  одна картинка и одно видео стоят в колонке `680` вверху текста по центру,
  рядом с панелью на 1600 и 1305 и в мобильном виде на 1304; новые случаи
  на странице `/__editing` (каретка под одиночной картинкой и видео,
  клавиатура, плашка файла, заметка прежнего вида, пустой элемент) и
  `Detail.unified.test.tsx` (одна разметка колонки при любом типе).

### Клавиатурная навигация

#### Sidebar
- `Control+Cmd+S` — свернуть/развернуть Sidebar.
- Desktop delivery принадлежит native
  `View -> Hide Sidebar` / `View -> Show Sidebar` menu accelerator. С 03.10.2026
  событие `sidebar-toggle-shortcut` снято: пункт меню исполняет бэкенд и
  меняет боковое меню видимой вкладки окна в фокусе, а без него последнего окна
  (SPEC_TABS.md, В56). Frontend `keydown` остаётся только browser/dev
  fallback: при `isTauri() === true` он не меняет состояние, чтобы один жест не
  вызывал native event и второй toggle из WKWebView. Browser fallback проверяет
  physical `KeyboardEvent.code === "KeyS"`, чтобы команда работала на
  нелатинских раскладках.
- С 03.10.2026 у каждой вкладки своё боковое меню: ширину и свёрнутость
  хранит бэкенд в памяти вкладки (`SavedTab.sidebar` в `windows.json`,
  SPEC_TABS.md, В56). Кнопка в полосе вкладок, пункт View и свайп двумя
  пальцами (`swipe_gesture.rs`, событие `sidebar-swipe` снято) меняют меню
  видимой вкладки, перетаскивание края меню меняет меню своей вкладки; меню
  рядом с лентой меняется командой `set_window_sidebar`, бэкенд шлёт
  `window-sidebar-changed` странице этой вкладки. С 15.10.2026 (47.3b)
  кнопка полосы зовёт `toggle_window_sidebar`, а бэкенд выбирает путь: рядом
  с лентой меняет свёрнутость, в узком окне передаёт намерение странице
  событием `sidebar-overlay-command` (раздел «Меню поверх ленты»). Полоса
  узнаёт, показано ли меню, из `sidebar_shown` в `tabbar-state`. Заголовок
  пункта View (`Hide Sidebar` или `Show Sidebar`) бэкенд ставит сам по тому
  же признаку видимой вкладки (`window_chrome::reflect_sidebar`), при
  переключении вкладки тоже; команды `set_sidebar_menu_collapsed` нет
  (удалена 13.10.2026, срез 46.10).
- Одно сочетание toggles оба состояния; отдельного shortcut для expand нет.
  Внутри вкладки `useSidebarResize(windowSidebar)` держит меню вкладки:
  применяет пришедшую, приводя ширину к минимуму панели,
  показывает изменение человека сразу и отправляет его `set_window_sidebar`.
  Страница вне вкладки держит раскладку в памяти, начиная с минимума.

#### История страниц
- `Cmd+[` / `Cmd+]` — перейти назад/вперёд по router/browser history.
- Shortcut не срабатывает из input/textarea/select/contenteditable и вложенных
  overlay/menu/listbox/dialog. Из корня Detail shortcut разрешён: route change
  закрывает Detail тем же путём, что обычная навигация.
- Dropdown/menu triggers не открываются от modified shortcut keys:
  `Cmd`/`Ctrl`/`Alt` + `ArrowDown`/`ArrowUp`/`Enter`/`Space` считаются
  глобальными/системными shortcut candidates, а не keyboard-командой trigger.
  Поэтому `Cmd+ArrowDown` на главной странице не может открыть случайное
  element overflow menu, даже если DOM focus остался на скрытой кнопке `…`.

#### Grid (экран коллекции)
- Стрелки (4 направления) — перемещение фокуса между элементами
- Grid владеет `focusedSlug`; App только передаёт `keyboardNavigationDisabled`
  и restore-сигнал `restoreFocusSlug` + `restoreFocusSequence` после закрытия Detail.
- Визуальная навигация идёт по `layout.positions`, а не по DOM. Ближайший
  элемент в направлении стрелки выбирается по функции
  `primaryAxis + 3 × crossAxis`.
- Первое нажатие стрелки выбирает первую реально видимый committed-element в
  текущем viewport, не первый элемент коллекции.
- Если пользователь вручную проскроллил ленту и текущий `focusedSlug` оказался
  вне текущего viewport, следующее нажатие стрелки сначала ресинхронизирует
  фокус на первый видимый committed-element текущего viewport и не продолжает
  навигацию от старой offscreen-позиции.
- У ленты один interaction owner: `keyboard` или `pointer`. Arrow navigation
  переводит Grid в `keyboard` mode: keyboard focus/badge/media wash включены,
  а ElementHoverMenu получает `hoverEnabled=false`, поэтому CSS `group-hover` от
  неподвижного курсора не может параллельно показать hover controls. Реальное
  движение pointer с новыми координатами переводит Grid обратно в `pointer`
  mode. Pointer events с теми же координатами, включая первый stationary
  `pointermove` после keyboard-scroll, игнорируются.
- Меню `…`, открытое через focused-element `Cmd+K`, создаёт отдельный pinned
  anchor visual state: пока menu open, исходный элемент сохраняет
  `data-feed-grid-item-focused`, `⌘K` badge, frame focus и graphic wash даже
  если pointer уже вернул Grid в `pointer` mode. Это не второй interaction
  owner: pointer hover продолжает работать на других элементах. На pinned
  anchor `ElementHoverMenu.hoverEnabled=false`, поэтому bottom hover actions не
  появляются и под открытым menu ничего не меняет layout/opacity. Pin снимается
  при закрытии этого keyboard-opened menu.
- Enter — открыть выделенный элемент в Detail
- Esc — сбросить фокус
- Выделение: GridItem получает `data-feed-grid-item-focused="true"`, а
  существующий element frame меняет border color на тот же token, что sidebar
  focus seam — `var(--border-accent)` — с тем же `180ms cubic-bezier(0.22, 1,
  0.36, 1)` transition. Это не element-frame overlay, не extra line, не ring/glow
  и не `foreground` border. `FeedElement` не получает focus props/classes.
- Графические surface внутри focused GridItem получают дополнительный
  `data-element-graphic-surface::after` wash: в light theme `oklch(0 0 0 / 14%)`,
  в dark theme `oklch(1 0 0 / 18%)`. Состояние применяется только к реальным
  media/preview slots; текстовые элементы не меняются.
- Элемент в клавиатурном фокусе показывает значок `data-feed-grid-action-badge`
  с текстом `⌘K` последним в верхнем правом ряду `data-element-top-row` (`absolute
  right-2 top-2`, `gap-1`), `Source` и `More` в клавиатурном режиме скрыты (решения
  пользователя 05.11.2026; SPEC_ELEMENT_STATES.md, С8.5, С8.8). Значок рендерится только в Grid keyboard
  focus mode, не от pointer hover, не перехватывает pointer events и использует
  interface radius `rounded-1` (3px). Меню `Cmd+K` выходит из него (`plateOf` у
  `DropdownMenuContent`, `ElementMenuBadge`).
- `Cmd+K` — scoped Grid shortcut: если Grid keyboard focus активен и focused
  committed-element виден в текущем viewport, Grid показывает/pin-ит top-right
  `…` action button и toggles overflow menu этого элемента: первое нажатие
  открывает, повторное закрывает. Нижний hover action row (`Source` /
  `Connect`) при этом не появляется и не pin-ится; он остаётся только pointer
  hover / interactive hover-action affordance. Если Grid focus отсутствует,
  focused element невалидна/offscreen или открыт Detail/dialog/menu, `Cmd+K` не
  открывает глобальный Search, потому что такого surface больше нет.
- Автоподскрол идёт по `layout.positions` и scroll container, без
  `scrollIntoView`/DOM lookup.
- При закрытии Detail фокус возвращается на последний просмотренный элемент
  по slug, только если лента в режиме клавиатуры (`feedInteractionMode`
  `keyboard`). Элемент, открытый и закрытый указателем, садится без
  подсветки (решение пользователя 26.10.2026).

#### Grid Group Selection

Полный контракт группового выделения и batch actions живёт в
[SPEC_GROUP_SELECTION.md](SPEC_GROUP_SELECTION.md). Кратко:

- `Shift+click` toggles only the clicked committed element without opening
  Detail. `Cmd+click` opens the element in a new tab and `Cmd+Shift+click` in a
  new window, the selection left as it is (решение пользователя 02.12.2026,
  отменяет решение 06.11.2026: вкладки Mine устроены как в браузере, а для
  выделения есть `Shift+click`; SPEC_TABS.md, В82).
- While group selection is active, plain element click also toggles the clicked
  element and does not open Detail.
- Empty-area pointer drag renders a marquee rectangle and selects every
  committed element whose `layout.positions` rectangle intersects it. With
  `Shift` held the drag starts anywhere in the feed, over an element too, and
  adds to the selection (решение пользователя 29.12.2026).
- Grid owns `selectedSlugs` and transient `marqueeSelection`; `FeedElement` receives
  only derived visual state.
- Starting group selection deactivates empty main search state; non-empty
  query/filter remains active.
- Marquee visual uses design-system tokens: fill from `--active`, border from
  `--border`, no radius.
- Selected GridItem renders `data-feed-grid-item-selected="true"` and an
  individual monochrome external selection frame: `2px` black/white frame with
  a `1px` gap outside the element and no corner radius.
- While one or more elements are selected, Grid suppresses ElementHoverMenu hover
  affordances for every feed element. Hidden hover action layers stay
  non-interactive.
- Keyboard batch selection is fully usable from Grid focus: `Shift+Enter`
  toggles the focused element, and once selection exists plain `Enter` toggles the
  focused element instead of opening Detail. Keyboard mode uses Grid `focusedSlug`
  as the source of truth and ignores stale DOM focus on another element. Pointer
  mode can still toggle a committed pointer-hovered or DOM-focused feed element.
  `Enter` must not fall through to `FeedElement` activation. The macOS `Delete` key
  (`⌫`, DOM `Backspace`) goes through `requestDeleteSelection()`, as every
  `Delete` of the selection: один выделенный элемент открывает `Delete
  element?`, два и более общее окно группового удаления (раздел «Delete
  confirmation»). `Cmd+K` opens a contextual
  batch menu anchored to the focused element's top-right overflow action; the menu
  contains a muted selected-count header plus `Connect`, collection-scoped
  `Disconnect` outside Everything, `Merge` when at least two elements are
  selected, and `Delete`, in the order and with the icons of
  SPEC_MENU_WINDOW.md, 2.3. The menu shell takes the `action` width role and its `Connect`
  submenu the `search` role (`300px`) (11.10.2026; DESIGN_SYSTEM.md,
  «Ширина»).
- Команды выделения стоят в ряду вторичного хрома, а не в плавающем
  островке внизу ленты (островок снят 23.08.2026, место уточнено 26.08.2026;
  SPEC_GROUP_SELECTION.md, «Selection Commands Row»). Пока выделение есть,
  `GroupSelectionCommands` занимает только половину ряда над лентой
  (`MainSecondaryTopBar`, слой `data-secondary-selection-bar`) вместо счётчика
  элементов и переключателя вида; статистика над боковым меню остаётся.
  Название места в это время занимает другую половину ряда, без выделения
  оно доходит до `Grid / Graph` (решение пользователя 15.11.2026).
  Выделением и всеми обработчиками владеет Grid: он переносит команды в слот
  ряда через `createPortal`, без слота (в модульных тестах) команды стоят на
  месте; слот смонтирован всегда, а на время перетаскивания элементов команд
  нет. Слева счётчик `{n} element(s) selected` (`selectedElementCountLabel`,
  `font-mono text-sm text-muted-foreground`), при сужении ряда он обрезается
  первым; справа в одной `ChromeActions` (`data-feed-selection-actions`)
  кнопки `Connect` (`default`, меню `search` с краем `end`), `Disconnect`
  только внутри коллекции (`default`, `text-detach`), `Merge` при двух и более
  (`default`), `Delete` (`destructive`) и последним крестик `Clear selection`
  (`ChromeCloseButton`). Ряд прокручивается по горизонтали, только когда не
  помещаются сами команды. Ошибка действия стоит строкой под рядом; ошибку
  удаления показывает окно удаления.
- `Merge` opens the reorder-first dialog from
  [SPEC_ELEMENT_MERGE.md](SPEC_ELEMENT_MERGE.md). The dialog reuses the shared
  element-reference row (`ElementReferenceRow`), lets the user reorder
  selected elements by a drag handle, and commits through one backend
  `mergeElements(orderedSlugs)` command. Frontend must not implement merge as
  create-plus-N-deletes.
- Batch Delete opens a plan-first destructive dialog equivalent to single-element
  deletion. It calls `prepareDeleteElements(selectedSlugs)`, shows eligible
  unused media when present, offers `Keep media` and `Delete`, and commits
  through one backend `deleteElements` command. Media still referenced by
  non-selected elements/notes is never offered for deletion. Точки входа, одно
  окно у Grid и ход пакета в окне: раздел «Delete confirmation».
- Selection clears on plain empty-Grid click, route/channel change, plain element
  opening and any App-level Detail open from Sidebar/related surfaces.
- After single-element or batch element deletion, Grid preserves the approximate
  viewport by anchoring to a surviving element from the previous
  `layout.positions` and restoring that element's viewport offset after the new
  masonry generation is committed. Delete reflow must not be driven by the old
  absolute `scrollTop`, and stale keyboard focus must not autoscroll over the
  pending delete anchor.
- Dragging a selected element creates a group element drag: draggable data carries
  every selected slug, App applies channel drops to all dragged slugs, and
  DragOverlay renders a macOS-style `data-feed-drag-stack` preview capped at
  four visible real frozen element-preview layers. The front layer is not
  transformed; back layers use only integer `translate3d(...)` and small
  `rotate(...)`; `scale(...)` is forbidden. If selected count exceeds the
  visible cap, the preview shows a count badge while the payload still carries
  every slug. Dragging a non-selected element while selection exists is a
  single-element drag and clears the old selection on drag start.

#### Detail
- Escape закрывает Detail, кроме случаев, когда keyboard event уже
  defaultPrevented или пришёл из вложенного menu/listbox/input/contenteditable.
- Стрелки не перехватываются: чтение статьи не должно случайно переключать
  элементы.
- `Cmd+L` при открытом Detail копирует абсолютный путь к текущему `.md` файлу
  элемента (`<vault>/<slug>.md`).
- `Cmd+K` внутри открытого Detail toggles верхнее `…` меню classic top bar:
  первое нажатие открывает element overflow menu, повторное закрывает. Shortcut
  не срабатывает внутри nested dialog / image preview overlay.
- Остальные модификаторы (Cmd/Alt/Ctrl) пропускаются — Detail не перехватывает
  системные/browser shortcuts.

#### Переключение каналов
- Opt+Cmd+Up/Down — навигация по `orderedTags` (All → каналы по порядку). Открытый
  элемент при этом закрывается, и канал переключается: элемент
  принадлежит покидаемому каналу. Detail — полноэкранный просмотрщик внутри того
  же маршрута, а не модальное окно, владеющее клавиатурой, и стрелки он не
  перехватывает. Шорткат по-прежнему молчит в полях ввода, меню, списках и
  прочих диалогах (`isDetailShortcutBlockedTarget`)
- Shortcut не срабатывает, когда открыт Detail, overlay/dialog/menu, или
  фокус находится в input/textarea/select/contenteditable.
- Автоподскрол сайдбара к активному каналу (`[aria-current="page"]`)
- При переключении Detail закрывается (`useEffect` на `location.pathname`)

## Путь к ассетам

Tauri WebView не может загружать файлы напрямую по file:// пути. Используем `convertFileSrc()` из `@tauri-apps/api/core`:

```typescript
import { convertFileSrc } from "@tauri-apps/api/core";

const thumbUrl = convertFileSrc(thumbsRootPath + "/" + slug + ".jpg");
const mediaUrl = convertFileSrc(vaultPath + "/" + mediaFile);
```

## Slug-sensitive DOM lookups

После перехода на human-readable filenames `slug` может содержать пробелы, Unicode и пунктуацию. Поэтому любые DOM selector interpolation по `data-element-slug` должны идти через helper (`src/lib/domSelectors.ts`), который использует `CSS.escape`, а не через raw `querySelector(\`[data-element-slug="${slug}"]\`)`.

## Тема

Системная тема (dark/light) через `prefers-color-scheme`. Tailwind v4 автоматически поддерживает `dark:` варианты при наличии `@media (prefers-color-scheme: dark)`.

Цветовая палитра — `neutral` (Tailwind). Минималистичный, чистый интерфейс.

## Ограничения WebKit (Tauri на macOS)

- `backdrop-filter` использовать только на маленьких fixed-height floating
  surfaces (`h-8`); для больших оверлеев и полноширинных баров использовать
  сплошной фон
- `scrollbar-width: none` не поддерживается — использовать `::-webkit-scrollbar { display: none }`
- `gap` в flexbox/grid — поддерживается с Safari 14.1+, безопасно

## Порядок реализации

1. TypeScript types (`src/types/index.ts`)
2. IPC layer (`src/lib/commands.ts`)
3. VaultPicker — экран выбора vault
4. Layout + Sidebar — навигация
5. Grid + FeedElement — сетка элементов
6. Detail — lightbox
7. Доработки: drag-and-drop, горячие клавиши, анимации
