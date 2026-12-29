# Media Asset Actions Specification

**Состояние:** реализовано, ручная проверка открыта. Источник: PLAN.md, Phase 25. **Сверка с кодом:** 15.11.2026, существование названных файлов; раздел «Copy Media» по коду и тестам 20.11.2026; «Меню видео источника» и «Системное меню WebKit» по коду и тестам 21.11.2026; строка журнала системного меню убрана 29.11.2026; `referenceKind` главного медиафайла и обложки роликов в действиях по коду и тестам 01.12.2026 (`commands/elements_body_media_tests.rs`); действия проигрывателя по ролику строки («Меню видео источника», «Ролик строки») по коду и тестам 01.12.2026 (`commands/elements_youtube_actions_tests.rs`, `source_video_download.rs`); «Медиа наружу» реализовано 02.12.2026 (`tabs/file_drag.rs`, `arm_media_file_drag`), живая проверка за пользователем.

Медиа-действия разрешают короткие имена через общий storage resolver независимо
от наличия плитки превью. Неоднозначное имя отклоняется без изменения файлов.
Подготовка удаления возвращает найденный путь относительно корня хранилища;
подтверждение использует именно этот путь. Ошибка подготовки не отображается
как пустой список связанных элементов.

Related documents: [PRINCIPLES.md](PRINCIPLES.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | [SPEC_ELEMENT.md](SPEC_ELEMENT.md) | [SPEC_STORAGE.md](SPEC_STORAGE.md) | [SPEC_FRONTEND.md](SPEC_FRONTEND.md) | [SPEC_INLINE_MEDIA_EXTRACTION.md](SPEC_INLINE_MEDIA_EXTRACTION.md) | [SPEC_OBSIDIAN_WIKILINKS.md](SPEC_OBSIDIAN_WIKILINKS.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md) | [SPEC_IDENTITY_ROBUSTNESS.md](SPEC_IDENTITY_ROBUSTNESS.md)

## Goal

Unify the behavior of every local media file rendered by Mine. A photo or video
referenced by `frontmatter.file` and a photo embedded in Markdown body are the
same product object for user interaction: a concrete local media asset.

The action target is the media asset itself, not the element or note that happens
to display it.

## Definitions

### Media asset

A `MediaAsset` is a local file inside the active vault, addressed by normalized
vault-relative path.

Valid sources:

- `frontmatter.file`, including canonical `file: "[[name.ext]]"` and legacy
  `file: name.ext`;
- body embeds, including canonical `![[name.ext]]` and legacy local
  `![alt](name.ext)`;
- resolved attachment paths found through the backend media resolver.

Not media assets:

- remote `http://` or `https://` images;
- generated thumbnails, preview tiles, stitched preview manifests, micro
  previews, and other derived artifacts;
- the `.md` element/note file;
- element-level preview chrome.

### Source context

The same file can be rendered from different contexts:

```ts
type MediaAssetSourceContext = {
  sourceSlug: string;
  referenceKind: "frontmatter_file" | "body_embed";
  bodyOffset?: number;
};
```

The context explains where the user saw the media. It must not change the action
target. Actions still operate on the local media file.

### Materialized media element

Some actions need an element-level object because collections attach to elements, not
raw files. A materialized media element is a normal `.md` file with empty body and
canonical `file: "[[media-ref]]"` frontmatter.

Materialization is a bridge from file-level interaction to collection
membership. It does not make the source article/element the action target.

## Product Invariants

1. Media actions never rename, delete, or connect the visible source element as a
   side effect.
2. `Create Element` and image drag always create a new standalone media element for
   the selected media asset. Choosing `Everything` creates it without channel
   membership; choosing a channel writes that channel to the new element.
3. `Rename Media` renames the physical media file and rewrites references to that
   media file, but it does not rename any `.md` file, title, H1, URL, or source
   note.
4. `Remove from Element` removes only this media reference from the current element.
   The media file and all other elements/notes remain unchanged.
5. `Delete` deletes only the physical media file and removes parseable
   references to that file from every element/note that used it. Elements and notes
   remain in the vault.
6. `Reveal in Finder`, `Copy Path`, and `Copy Media` all resolve and act on the
   media file, not the `.md` file.
7. The feature is local-media only. Remote media has no media-asset actions in
   this contract. The one exception is the element's source video, which has its
   own menu: see «Меню видео источника».
8. Video has no hover actions and no drag-to-sidebar behavior; its media menu
   opens on right click. A video, like a picture, leaves the window as its
   file (see «Медиа наружу»).

## Surface Contract

Every rendered local media asset must be wrapped by the same media-asset
interaction boundary.

Included surfaces:

- primary media in a media-element Detail view;
- local images embedded in article/channel Markdown body;
- local videos embedded in article/channel Markdown body;
- local video shown as primary media in a media-element Detail view;
- any future full-fidelity media renderer that displays an original local vault
  file.

Excluded surfaces:

- feed element hover menu, because it is element-level chrome;
- sidebar micro previews, because they are derived thumbnails and may not map to
  one exact source asset;
- Related Notes hover preview chrome, except for media rendered inside the
  opened preview if that preview later becomes interactive;
- remote images and iframes that do not resolve to a local vault file;
- картинка страницы у ссылки в открытом элементе: превью из кеша, а не
  медиафайл; у неё только ⤢ и открытие по щелчку, см. «Картинка страницы у
  ссылки».

If a renderer cannot produce a valid `MediaAssetRef`, it must not show
media-asset controls.

## MediaAssetRef

Frontend and backend commands pass one normalized media reference:

```ts
type MediaAssetKind = "image" | "video" | "file";

type MediaAssetRef = {
  mediaRef: string; // vault-relative, NFC-normalized filesystem path
  mediaKind: MediaAssetKind;
  sourceSlug: string;
  referenceKind: "frontmatter_file" | "body_embed";
  bodyOffset?: number;
};
```

`referenceKind` of an element's primary media file follows where the note names
it ([SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md), МТ2.5), which the
element row tells as `media_file_origin`: `frontmatter_file` for `property`,
`body_embed` with occurrence 0 for `body`. A note in the current form holds
its file as the only embed of its text, so every action on that file acts on
the embed.

Validation rules:

1. `mediaRef` must be relative to the vault root.
2. Absolute paths, URL strings, empty paths, and `..` traversal are rejected.
3. The canonical resolved path must stay inside the vault root after symlink and
   filesystem normalization.
4. `mediaKind` is derived from the resolved extension and backend media
   resolver, not from legacy `type`.
5. Commands that read, reveal, copy, rename, or delete the file require the file
   to exist at command start. If it is missing, the command returns a typed
   `media_not_found` error and asks the UI to refresh.

## Hover UI

Hovering a local media asset shows one standard overflow trigger in the top
right corner of that media rectangle.

Trigger:

- `Button variant="default" size="icon"`;
- `MoreHorizontal` icon, `size-4`;
- positioned `absolute right-2 top-2`;
- opaque `bg-component-fill` background;
- hover outline from the design-system button variant;
- visible while the media is hovered, focused, or its menu is open.

The media-asset menu is an overflow menu under the ellipsis trigger. It is not
three visible buttons on the media surface.

Menu items:

1. `Create Element` — submenu picker for `Everything` plus channels.
2. `Copy Media`.
3. `Rename Media…`.
4. `Reveal in Finder`.
5. `Copy Path`.
6. `Remove from Element`.
7. `Delete Media`.

The groups and the order are those of every menu (user's decision of
28.12.2026; [SPEC_MENU_WINDOW.md](SPEC_MENU_WINDOW.md), 2.3): `Create Element`,
`Copy Media`, `Remove from Element` and `Delete Media` each stand in a group of
their own; `Reveal in Finder`, `Copy Path` and `Rename Media…`, the commands of
the file on disk, stand in one group after `Copy Media`.

The menu must not include element-level actions such as `Source`, `Remove from
collection`, element rename, or element delete.

`Create Element` (`Plus`), `Remove from Element` (`Unlink`) and `Delete Media`
(`Trash2`) carry icons. The group between them has none, and its labels start at
the row's edge.

`Create Element` submenu height follows the global searchable floating-menu
contract: fixed search header, shared `QuantizedMenuScrollArea` for the channel
rows, `default` 32px row token, and no local `max-height` value.

Video has no hover trigger at all (decision of the user, 27.09.2026): the
ellipsis covered the player's own controls in the top right corner. A video's
media menu opens only on right click, as a context menu at the pointer.

Image click contract:

- left click on a local image opens the fullscreen preview;
- dragging the same image still works: the two are told apart by the shared
  `PointerSensor` activation distance of 8px, so a press that does not move is a
  click and a press that moves is a drag. There is no separate drag handle — a
  handle would be a small target for a gesture that already has a reliable
  discriminator;
- because of this the image surface must not suppress `mousedown`: doing so
  would also suppress the click. Native HTML `dragstart` stays suppressed, since
  dragging belongs to dnd-kit;
- the image has no resting cursor of its own; `grabbing` appears only while a
  drag is actually in progress;
- the top-right media controls keep the standard `Expand` icon button for
  fullscreen image preview;
- both entry points pass every image of the element, in reading order, so the
  viewer can step through them. The set is read from the rendered element: the body
  is Markdown turned into elements, so document order is reading order and no
  separate index can be more authoritative than what the reader sees;
- inside the viewer `ArrowLeft` / `ArrowRight` move between those images and
  wrap at both ends; zoom and pan reset on each step, and `Copy Media` copies
  whatever is on screen rather than the image the viewer was opened with;
- the arrows are claimed only while the viewer is open and the element holds more
  than one image, so element-to-element navigation on the same keys keeps working;
- fullscreen image preview is an app-level overlay, not a nested `Detail`
  dialog and not a Radix portal;
- the overlay is fixed to `top: 32px; bottom: 0`, covers the body and bottom
  action bar with a readable secondary canvas scrim, and leaves the app top bar
  outside the overlay and interactive;
- the secondary canvas keeps the underlying page readable as context while
  making it non-interactive and lower-priority: `background: rgb(0 0 0 / 0.28)`;
- the overlay must not use `backdrop-filter` or blur, because blur destroys the
  semantic readability of the secondary canvas;
- the opened element top bar is covered by the overlay because it belongs to the
  body/detail working area, not to the app shell;
- the viewer does not show a standalone top-right close button;
- viewer controls live in a bottom floating island that uses the same compact
  floating chrome as the opened-element floating top bar;
- the bottom island contains zoom out, current zoom label, zoom in, Copy Media,
  and Close controls;
  - исключение: картинка, которая не медиафайл (картинка страницы у ссылки),
    открывается без Copy Media, потому что копировать нечего: Copy Media
    копирует файл по `mediaRef`, а у такой картинки его нет
    (`ImagePreviewRequest.mediaRef = null`);
- clicking outside the sharp foreground image closes the preview, while clicking
  the image toggles zoom between 100% and 150%;
- plus/minus buttons adjust preview scale in `0.2` increments; wheel/trackpad
  input uses `0.0024` exponential sensitivity per delta unit;
- wheel/trackpad zoom and image-click zoom are anchored at the current cursor
  position, so the point under the cursor stays visually stable while scaling;
- pointer drag on the foreground image pans the preview image; it must not
  adjust preview scale and must not show a vertical resize cursor;
- pan is bounded: drag must never move the image fully off screen; at least a
  `48px` visible edge remains on each axis where the image can otherwise leave
  the stage;
- continuous zoom updates the image transform through a DOM ref and
  `requestAnimationFrame`, not React state on every wheel/pointer event; React
  state may update only low-frequency UI such as the numeric zoom label;
- the bottom island appears on pointer movement and fades out after 3 seconds
  of inactivity;
- right click on any local media asset (image or video) opens a context menu at
  the pointer, the way a feed element's right click does; it holds the same items
  as the ellipsis menu and never opens the ellipsis menu itself. Both menus are
  drawn from one item list (`MediaAssetMenuItems`), and their dialogs belong to
  the media frame, so either entry point opens the same Rename, Remove and
  Delete dialogs (decision of the user, 27.09.2026);
- the left click part of this contract does not apply to video, because video
  left clicks belong to playback controls; the right click context menu does.

## Картинка страницы у ссылки

Решение пользователя 16.10.2026. Картинка страницы над заголовком ссылки в
открытом элементе стоит в той же рамке, что картинка элемента
([SPEC_FRONTEND.md](SPEC_FRONTEND.md), «Раскладка открытого элемента», Р9),
но медиафайлом не является:

- у элемента ссылки нет ни `frontmatter.file`, ни медиа в тексте: иначе
  `derive_element_kind` дал бы ей вид `media` или `article`. Её
  `element.media_file` всегда пуст. Элемент медиа, который показывает
  ссылку, тоже без `file:`: с ним он показал бы свой файл;
- рисуется превью из кеша: `primary_preview_path` манифеста превью, которое
  генератор сделал из `thumbnail` (`detailPreviewImageSource`), и только без
  него сам `thumbnail`;
- `thumbnail` не источник `MediaAssetRef`: в Definitions источники только
  `frontmatter.file` и вставки в тексте, `MediaAssetReferenceKind` знает
  только `frontmatter_file` и `body_embed`, а превью и плитки прямо названы
  не медиафайлами.

Поэтому по правилу «If a renderer cannot produce a valid `MediaAssetRef`, it
must not show media-asset controls» у картинки нет меню ⋯, меню правого
щелчка и перетаскивания (Create Element перетаскиванием), а значит нет
Create Element, Reveal in Finder, Copy Path, Copy Media, Rename Media,
Remove from Element и Delete. По решению пользователя у неё есть ⤢ в правом
верхнем углу и открытие по щелчку в просмотре изображения поверх окна, как
у картинки медиафайла. Просмотр показывает ту же картинку без Copy Media,
масштаб, сдвиг и закрытие прежние; стрелкам листать нечего, картинка одна.

## Движение просмотра изображения

Решение пользователя 05.11.2026: переход от щелчка указателем к просмотру
изображения идёт быстрым и аккуратным движением. Пружина, доли времени и
подложка те же, что у окна элемента
([SPEC_ELEMENT_PEEK.md](SPEC_ELEMENT_PEEK.md), «Величины», О10 по О13). Своих
значений у просмотра нет.

Источник это рамка медиа на странице, из которой просмотр открыт: главная
картинка элемента, картинка в теле статьи и в редакторе, картинка страницы у
ссылки. Лента просмотр не открывает.

**Открытие щелчком (решение пользователя 05.11.2026).**

1. В первый кадр картинка стоит точно на своём месте в элементе, тем же
   прямоугольником на экране и с тем же скруглением. Видимых изменений нет.
   Часть источника, которую срезает прокрутка, срезана и в этом кадре.
2. Одним движением картинка едет и растёт до своего места в просмотре по
   пружине окна элемента: критическое демпфирование, без выброса, отклик
   0,25 с, остановка на 367 мс (`ELEMENT_PEEK_SPRING_RESPONSE_S`,
   `ELEMENT_PEEK_SPRING_MS`).
3. Если источник показывает картинку обрезанной (`object-cover`), обрезка
   непрерывно раскрывается до целого кадра, как в О10, п. 3. Ничего не
   растягивается.
4. Размытие фона (`.modal-scrim`) набирается той же долей движения. Панель
   кнопок (масштаб, копирование, сворачивание) проявляется во второй половине
   движения (`ELEMENT_PEEK_CONTENT_IN_FROM_MS`).
5. Движение ждёт, пока раскодируется оригинал, не дольше
   `ELEMENT_PEEK_PREPARE_MAX_MS` (100 мс), чтобы картинка не мигнула пустой.
   Не дождавшись, оно начинается с миниатюры, которую уже показывает источник,
   а оригинал ложится поверх, когда готов. Оригинал, который источник уже
   рисует, раскодирован: движение начинается сразу, и `decode()` у такого
   адреса не вызывается, потому что на время этого вызова WebKit гасит на
   странице все картинки с тем же адресом, сам источник в том числе.

**Закрытие кнопкой или щелчком по фону (решение пользователя 05.11.2026).**
Тем же путём обратно. Панель кнопок гаснет в первой трети движения
(`ELEMENT_PEEK_CONTENT_FADE_MS`). Картинка возвращается на своё место там, где
оно стоит в момент закрытия, и размытие уходит той же долей. Последний кадр
совпадает с источником.

Если источника больше нет на экране (его прокрутили, его больше нет),
просмотр гаснет с лёгким уменьшением, как диалоговое окно (`zoom-out-95`,
`fade-out-0`, `duration-200` в
[modal-window.ts](src/components/ui/modal-window.ts)).

Пока картинка стоит за источник, его место на странице пусто, как место
элемента в О14: двух картинок на экране нет. Источник скрывается со второго
кадра открытия и показывается под картинкой за кадр до её ухода.

**Клавиатура (решение пользователя 05.11.2026).** Открытие с клавиатуры (⤢
клавишей) и закрытие Escape мгновенны, как у окна элемента (О10, О11).
Просмотр, открытый с клавиатуры, при закрытии кнопкой или щелчком по фону
гаснет на месте, как окно элемента, открытое с клавиатуры (О10).

**Прерывание (решение пользователя 05.11.2026).** Движение разворачивается на
середине из текущего положения на экране и с текущей скоростью, без скачка.
Если просмотр увеличен или сдвинут, закрытие начинается с текущего положения
и масштаба.

**Ввод (решение пользователя 05.11.2026).** Ввод не блокируется: масштаб, сдвиг
и кнопки работают во время движения и перехватывают его. Во время открытия они
сразу меняют место, к которому едет картинка. Во время закрытия масштаб, сдвиг
и кнопки масштаба разворачивают движение обратно, и просмотр остаётся открытым.
С начала закрытия щелчок мимо картинки и кнопок доходит до страницы. Второй
щелчок двойного щелчка (`detail` 2 и больше) просмотр не закрывает и до страницы
под закрывающимся просмотром не доходит, как у окна элемента (О11).

**Уровни движения (решения пользователя 11.11.2026).** Правила этого раздела
описывают уровень `Full`. В `Minimal` просмотр появляется подъёмом на 6,67 px от
95 % за 150 мс и уходит на 40 px к 95 % за 100 мс, как окно элемента, в `Off`
появляется и уходит сразу
([SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>), ОУ9). Прежнее правило для
«Уменьшить движение» (решение пользователя 05.11.2026: просмотр проявляется на
месте и гаснет) заменено.

**Соседние картинки (решение пользователя 05.11.2026).** Стрелки листают
картинки элемента, как прежде. При закрытии картинка возвращается к медиа,
которое показано сейчас, если оно на экране, иначе гаснет как диалоговое окно.

**Вызов без источника (решение пользователя 05.11.2026).** Вызов, который не
передал источник, открывает просмотр как диалоговое окно (`zoom-in-95`,
`fade-in-0`, `duration-200`). Источник передаётся одним полем
`ImagePreviewRequest.source`.

**Как это нарисовано.** Анимируются только `transform` и `opacity`. Обрезка и
скругление идут клипом `clip-path: inset(… round …)` самой картинки, значения
которого пересчитаны на её масштаб, поэтому угол и картинка не растянуты ни в
одном кадре. Масштаб картинки в движении одинаков по обеим осям. Раскладка
читается один раз в начале движения. В покое при масштабе 100 % у картинки нет
своего слоя.

## Команды при открытом просмотре

Решение пользователя 15.11.2026. Пока открыт просмотр изображения, команды
приложения работают. До этого решения они молчали по двум причинам.
Просмотр (`[data-image-preview-overlay]`) лежит над всей страницей вкладки и
держит фокус, а у корня просмотра `role="dialog"`. Поэтому обработчики команд
страницы считали, что клавиатуру держит слой над страницей
(`isDetailShortcutBlockedTarget`, `isOverlayKeyboardTarget` в
`src/lib/keyboardTargets.ts`), и выходили: ⌘F и ⇧⌘F из нативного меню, кнопка
поиска полосы вкладок, ⇧⌘N, ⇧⌘O. Боковое меню по ⌃⌘S и по кнопке полосы
вкладок менялось под размытием, а картинка оставалась.

Подложку под картинкой (`.modal-scrim`, размытие 20 px и вуаль цвета фона
32 %) пользователь называет оверлеем.

**Группа А: команда закрывает картинку и выполняется.** Результат появляется
на той же странице.

- ⌃⌘S, скрыть или показать боковое меню: кнопка полосы вкладок, сочетание и
  пункт View. Так же меню поверх ленты в узком окне.
- ⌘F, поиск по элементам: кнопка поиска полосы вкладок и сочетание.
- ⇧⌘F, поиск по коллекциям в боковом меню.
- ⇧⌘N, новая коллекция.

**Группа Б: команда выполняется, картинка остаётся.** Результат появляется в
другом окне или вкладке.

- ⌘, (Settings) и ⌘/ (Commands): настройки это отдельное окно.
- ⌘T, ⌘N, ⌘W, ⇧⌘W, ⇧⌘[ и ⇧⌘], ⌃⇥ и ⌃⇧⇥, ⌘1 по ⌘9. Картинка принадлежит своей
  вкладке.
- ⇧⌘O, смена пространства. Системное окно выбора папки открывается поверх
  картинки. Картинка закрывается, только если пространство сменилось: вкладка
  открывает другое пространство заново. Та же папка, выбранная снова, ничего
  не меняет.

Все команды группы Б, кроме ⇧⌘O, работали и до решения: это пункты нативного
меню, которые исполняет бэкенд, а ⌃⇥ и ⌘/ страница слушает без проверки слоя.
⇧⌘O молчал и теперь работает.

**Группа В: не проходят, поведение прежнее.** Стрелки, ↵, ⇧↵, ⌘K, ⌘L, ⇥,
⌘⌥↑↓, ⌘[ и ⌘], ⌘V. У просмотра остаются свои Escape, ← и →.

**Движение группы А.**

- Команда с клавиатуры или из нативного меню, на всех уровнях движения:
  картинка уходит в кадре команды, как по Escape, и команда выполняется сразу,
  как любая команда с клавиатуры
  ([SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>), Р4).
- Щелчок по кнопке бокового меню полосы вкладок в `Full` и `Minimal`: строго
  по очереди. Сначала картинка, панель кнопок и подложка вместе растворяются
  на месте за время ухода Поверхности, 200 мс (`roleMs("surface", "exit")`,
  кривая поверхности), без полёта картинки к источнику. Боковое меню в это
  время стоит. Затем, в кадре, когда картинка уходит со страницы, боковое меню
  начинает своё обычное движение. Одновременно они не движутся: иначе
  непонятно, что отвечает на щелчок.
- Щелчок по кнопке поиска полосы вкладок в `Full` и `Minimal`: картинка и
  панель кнопок растворяются за те же 200 мс, затем окно поиска появляется
  своим обычным движением. Подложка всё это время стоит. В кадре, когда
  картинка уходит, её подложку сменяет подложка поиска, которая не проявляется
  заново: ни кадра без подложки, ни кадра с двумя подложками друг на друге
  ([SPEC_SEARCH_OVERLAY.md](SPEC_SEARCH_OVERLAY.md), «Открытие и закрытие»).
  Когда поиск закрывается, подложка уходит как обычно при закрытии поиска, а
  картинка не возвращается.
- `Off`: всё встаёт в одном кадре, щелчок тоже.
- Не меняется: щелчок по подложке и Escape закрывают картинку как раньше.
  Фокус после команды встаёт туда же, куда при обычном закрытии картинки, а
  дальше его ставит сама команда (поле поиска, поле коллекций, окно New
  collection).

Основания значения 200 мс без полёта: это время ухода Поверхности в системе
продукта, и окно элемента тоже уходит растворением, а не полётом, когда под
ним меняется место или вид ([SPEC_ELEMENT_PEEK.md](SPEC_ELEMENT_PEEK.md), О4 и О11;
[SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>), ОУ4). Новых
значений движения нет.

**Как это устроено.**

- У просмотра есть ручка `ImagePreviewHandle.leave(how, then)`
  (`src/components/ImagePreviewOverlay.tsx`). Способ `now` убирает просмотр в
  этом кадре, `fade` растворяет картинку, панель кнопок и подложку, а
  `keep-scrim` растворяет картинку и панель, а подложку оставляет стоять.
  Растворение начинается с того места и той прозрачности, где всё стоит
  сейчас: полёт, подъём `Minimal` и уход останавливаются на месте. Команда
  `then` выполняется в той же задаче, в которой просмотр уходит, а React
  отрисовывает это сразу (`flushSync`): результат команды и уход картинки
  встают в одном кадре. Вторая команда во время растворения присоединяется к
  нему, команда с клавиатуры заканчивает его сразу. Escape во время
  растворения закрывает просмотр сразу, и ожидающая команда выполняется.
- Страница выбирает способ по вводу: клавиша и пункт нативного меню дают
  `now`, щелчок даёт `fade`, а поиску `keep-scrim`
  (`src/hooks/useImagePreviewCommands.ts`, `previewLeavingFor`). В `Off`
  растворение длится 0 и сводится к `now`.
- Положение бокового меню приходит от бэкенда новым значением
  (`window-sidebar-changed`). Пока картинка открыта, страница показывает
  прежнее значение, пока картинка не растворится
  (`useHeldPastImagePreview`), а значение от пункта View встаёт сразу.
  Команды меню поверх ленты идут через `commandGate` у `useSidebarOverlay`.
- Кнопка поиска полосы вкладок шлёт странице `surface-search-shortcut` со
  значением `main-button`. Это нажатие кнопки, а не клавиша
  ([SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>), УД4, п. 2).

**Проверки.**

- `src/components/ImagePreviewOverlay.test.tsx`, «leaving for a command of
  the page»: `now` в кадре команды; в `Full` и `Minimal` растворение
  картинки, панели и подложки за 200 мс по кривой поверхности и команда только
  после него; `keep-scrim` оставляет подложку; `Off` сразу; вторая команда во
  время растворения и команда с клавиатуры; Escape во время растворения.
- `src/hooks/useImagePreviewCommands.test.tsx`: способ ухода по вводу; новое
  значение от щелчка ждёт растворения и не показывается раньше, значение от
  клавиши встаёт сразу, из нескольких значений остаётся последнее.
- `src/App.test.tsx`, «commands over the image preview»: ⌘F, кнопка поиска
  полосы вкладок с передачей подложки, ⇧⌘F, ⌃⌘S пункта View, кнопка бокового
  меню полосы вкладок, ⇧⌘N, ⇧⌘O с той же и с другой папкой, ⌘/, клавиши группы
  В.
- `scripts/image-preview-motion-audit.mjs` (`bun run test:image-preview`),
  «Commands over the picture»: в WebKit без окна по каждому кадру на настоящих
  часах. В `Full` и `Minimal` по щелчку ширина бокового меню стоит, пока
  картинка видна, картинка растворяется за 200 мс и уходит, а ширина меняется
  со следующего кадра. При переходе к поиску в каждом кадре одна подложка с
  неизменными прозрачностью, размытием и вуалью, поиск появляется в кадре
  ухода картинки. Клавиша и `Off` ставят всё в кадре команды.

## Меню видео источника

Согласовано с пользователем 27.09.2026. Касается проигрывателя YouTube в
открытом элементе ([SPEC_FRONTEND.md](SPEC_FRONTEND.md), «Видеопрезентация
источника элемента»). Видео источника не является локальным файлом, поэтому
меню отдельное, но вид, место и поведение у него те же, что у меню медиа.

### Ролик строки

С 01.12.2026 видео YouTube стоит в тексте заметки строкой
`![](https://www.youtube.com/watch?v=ID)`, и проигрыватель рисуется на месте
каждой такой строки
([SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md), МТ11.3). Меню у
всех проигрывателей одно, с теми же четырьмя пунктами. Каждый пункт
действует на ролик своего проигрывателя, а не на адрес `url` элемента
(МТ11.7). Команды получают номер видео:

- `start_source_video_download(slug, source_url)`: ролик читается из адреса;
- `cancel_source_video_download(slug, video_id)` и
  `source_video_download_status(slug, video_id)`;
- `delete_source_video(slug, video_id)`;
- событие `source-video-download` несёт `slug`, `video_id` и состояние.

Ролик принадлежит элементу, если его показывает строка текста вне кода или
его называет `url`. Строки ролика читаются во всех формах адреса единой
грамматики (`youtu.be/ID`, `/shorts/ID`, `/embed/ID`). Правила пунктов и
загрузки ниже написаны для обоих случаев: ролик стоит строкой или назван
только в `url` (заметка прежнего вида, проигрыватель над текстом).

### Правый клик

1. Правый клик в любой точке проигрывателя YouTube не показывает системное
   меню WebKit («Open Frame in New Window» и другие пункты).
2. Вместо него открывается контекстное меню Mine в точке клика, как у
   элемента в ленте и у локального медиа. Точку из окна macOS интерфейс
   воспроизводит событием `contextmenu` на поверхности проигрывателя.
3. Меню закрывается как у изображений: Esc или клик мимо.
4. Левый клик по-прежнему принадлежит проигрывателю: запуск, пауза, перемотка,
   полноэкранный режим.
5. В остальных местах окна правый клик не меняется, кроме правила
   «Системное меню WebKit» ниже.

Проигрыватель находится в кадре чужого источника, события из него интерфейс не
получает. Поэтому правый клик перехватывается на уровне окна macOS: до
показа меню WKWebView приложение отменяет системное меню и передаёт
интерфейсу координаты. Интерфейс открывает меню видео, только если точка
приходится на проигрыватель. Механизм опирается на внутренние классы wry и
закрытый метод делегата WebKit, а не на поддерживаемый API Tauri, и
перепроверяется при обновлении Tauri.
Реализация: [frame_context_menu.rs](src-tauri/src/frame_context_menu.rs).

Решение 25.11.2026: системное меню отменяется до того, как его получит
AppKit, а не очищается. WebKit предлагает меню делегату интерфейса
(`_webView:getContextMenuFromProposedMenu:forElement:userInfo:completionHandler:`
из `WKUIDelegatePrivate`). Приложение добавляет этот метод классу делегата
wry и заново назначает делегат каждой вкладке, потому что WebKit проверяет
методы делегата в момент назначения. Метод применяет правила ниже и
«Системное меню WebKit». Если меню заменяется меню Mine или в нём не осталось
команд, метод отвечает «меню нет», и WebKit ничего не показывает
(`WebContextMenuProxyMac::showContextMenuWithItems` выходит при пустом
`m_menu`). `willOpenMenu:withEvent:` применяет те же правила к тому, что
делегат пропустил.

Довод. Очищенное в `willOpenMenu:withEvent:` меню AppKit всё равно
показывает: пункт AutoFill она вставляет позже. В журнале установленной
сборки за 24.11.2026 и 25.11.2026 ни одно из 10 системных меню не содержало
AutoFill в `willOpenMenu:withEvent:`. При этом пользователь 21.11.2026
видел на видео меню из одного пункта «AutoFill ›», когда прежний код очищал
меню рамки целиком. Пока такое меню открыто, мышью владеет оно: пункты меню
Mine под ним не подсвечиваются, первый щелчок только закрывает системное
меню. Пользователь подтвердил это снимками 25.11.2026: пункты меню видео не
подсвечиваются, а поверх строки `Open Original` стоит системный пункт
«AutoFill ›» с подменю вставки контакта, пароля и данных банковской
карты. Закрываясь,
системное меню возвращает клавиатуру окну вкладки, и меню Mine в окне меню
закрывается как от щелчка мимо (МО44). Так Download Media и любой другой
пункт меню видео не срабатывали с 24.11.2026, когда меню по умолчанию
открываются в окне меню. В журнале 25.11.2026 все 5 меню видео закрылись
причиной `outside` с `key_returned=false`, то есть окно меню к закрытию уже
потеряло клавиатуру. Из 23 меню, открытых щелчком по самой странице и
закрытых щелчком мимо в те же дни, 20 закрылись с `key_returned=true`.

Решение пользователя 21.11.2026: приложение узнаёт щелчок по проигрывателю не
по составу меню WebKit, а по сообщению страницы. Решение 21.11.2026 после
независимой проверки: страница сообщает не прямоугольник проигрывателя, а то,
находится ли указатель над рамкой видео.

1. Страница вкладки сообщает приложению командой
   `report_source_video_pointer(over)`, находится ли указатель сейчас над
   рамкой проигрывателя (`iframe` в `data-source-video-surface`)
   ([sourceVideoPointer.ts](src/lib/sourceVideoPointer.ts)):
   - `pointerover` на элементе рамки: указатель над видео;
   - `pointerout` на элементе рамки: указатель ушёл с видео;
   - любой настоящий `contextmenu`, который получила сама страница: щелчок
     пришёлся на страницу, а не на рамку, что бы ни говорило последнее
     сообщение. `contextmenu`, который страница воспроизводит по точке от
     приложения, сюда не считается;
   - рамка ушла со страницы (элемент закрылся): указатель не над видео;
   - документ страницы загрузился (в том числе после `location.reload()`):
     указатель не над видео.
2. Когда WebKit предлагает меню вкладки, приложение смотрит последнее
   сообщение этой вкладки. Если указатель над видео, системное меню не
   показывается (решение 25.11.2026 выше), а точка щелчка в CSS-пикселях
   страницы (с учётом `pageZoom` и переворота координат) уходит вкладке
   событием `source-video-context-menu`. Точка берётся из нажатия, которое
   AppKit обрабатывает в этот момент, если это нажатие кнопки мыши в окне
   вкладки; иначе из положения указателя в окне. Интерфейс открывает меню
   видео, если точка внутри проигрывателя.
3. Пункт `WKMenuItemIdentifierOpenFrameInNewWindow` остаётся запасным
   признаком: если WebKit его добавил, меню вкладки тоже заменяется меню Mine.
4. Закрытая или заново созданная вкладка забывает своё сообщение.

Довод. Над чем указатель, решает сам WebKit по попаданию, поэтому учтены всё,
что лежит поверх рамки (шапка элемента, просмотр изображения, окно
подтверждения, затемнение Peek), обрезка прокручиваемым родителем и сдвиг
сменой `transform`. Прямоугольник `getBoundingClientRect` этого не знает:
независимая проверка 21.11.2026 нашла три дефекта прямоугольника (меню видео
поверх шапки и окон, прямоугольник прежнего документа после перезагрузки,
прямоугольник середины анимации Peek). Второе условие по прямоугольнику не
нужно: проба ниже показала, что сообщения страницы приходят раньше решения,
а прямоугольник вернул бы те же дефекты.

Проба WebKit 21.11.2026 (macOS 27, WKWebView в невыведенном окне, рамка с
другого источника, сообщения тем же путём, что IPC Tauri: `fetch` POST на
пользовательскую схему с заголовками `Tauri-*`):

- окно поверх рамки появилось под неподвижным указателем: страница получает
  `pointerout` рамки, окно ушло: `pointerover`;
- рамка сдвинута `transform` из-под неподвижного указателя: `pointerout`;
- правый щелчок по странице: `pointerout` (если был нужен), `mousedown` и
  `contextmenu`, и запросы страницы приходят приложению раньше
  `willOpenMenu:withEvent:`, в том числе когда окно появляется и щелчок
  следует сразу; предварительных запросов `OPTIONS` нет;
- правый щелчок в рамке: страница событий не получает, в меню WebKit есть
  пункт `WKMenuItemIdentifierOpenFrameInNewWindow`.

Ограничение. Если указатель попадает в рамку самим нажатием, без движения
перед ним, WebKit присылает `pointerover` уже после решения о меню. Живая мышь
всегда движется до щелчка. В этом случае меню Mine открывает запасной признак
из пункта 3, если WebKit добавил пункт рамки. Проба не проверила движение
указателя: WebKit не обрабатывает `mouseMoved` в окне, которое не выведено на
экран. Смену элемента под указателем без движения и при нажатии он
обрабатывает тем же путём.

### Системное меню WebKit

Решение пользователя 27.09.2026: пункт Reload не появляется в интерфейсе Mine
никогда. Решение пользователя 21.11.2026 расширило его до белого списка: в
системном меню WebKit любого окна остаются только текстовые команды, которые
относятся к выделенному тексту или полю ввода. Всё остальное убирается:
навигация браузера, ссылки, изображения, медиа, кадры, Share, а также пункты,
которые добавляет сама AppKit, например AutoFill. Разделители остаются только
между командами. Меню, в котором не осталось команд, не показывается.

Довод. Mine приложение, а не браузер. Действия над ссылками, изображениями и
видео дают меню Mine. Чёрный список отставал от системы: macOS 27 добавляет в
каждое контекстное меню поля ввода пункт AutoFill, поэтому меню без навигации
перестало быть пустым и показывалось с одним пунктом «AutoFill ›».

Пункты узнаются по идентификаторам WebKit и меткам WebCore, а не по подписи:
подпись зависит от языка системы.

1. Пункт остаётся, если его идентификатор в списке:
   `WKMenuItemIdentifierCopy`, `Paste`, `LookUp`, `Translate`, `SearchWeb`,
   `SpellingMenu`, `ShowSpellingPanel`, `CheckSpelling`,
   `CheckSpellingWhileTyping`, `CheckGrammarWithSpelling`, `SubstitutionsMenu`,
   `ShowSubstitutions`, `SmartCopyPaste`, `SmartQuotes`, `SmartDashes`,
   `SmartLinks`, `TextReplacement`, `SpeechMenu`, `WritingTools`, `Proofread`,
   `Rewrite`, `Summarize` (все с приставкой `WKMenuItemIdentifier`), а также
   `__NSTextViewContextSubmenuIdentifierWritingTools`: так AppKit называет
   подменю Writing Tools, которое WebKit берёт у неё.
2. Пункт команды WebKit (действие `forwardContextMenuAction:`) остаётся, если
   его метка WebCore `ContextMenuAction` в списке. Без идентификатора WebKit
   эти команды узнаются только по метке: Cut 13, варианты написания и Ignore
   или Learn Spelling 15–18 и 34, Start и Stop Speaking 49 и 50, направление
   письма и текста 52–54 и 59–61, Correct Spelling Automatically 62,
   преобразования регистра 71–74, варианты диктовки 83, Smart Lists 107,
   преобразования китайского письма 108 и 109. Метки команд из пункта 1 тоже
   в списке: 8, 14, 21, 22, 36–39, 64–69, 95, 103–105. Метка чужого пункта
   (AppKit, службы) ничего не значит: у него другое действие.
3. Подменю без идентификатора (Transformations, Writing Direction) остаётся,
   если все команды в нём текстовые по пунктам 1 и 2. Подменю Font с Bold,
   Italic и стилями убирается: оформление текста редактор Mine не принимает.
4. Остальное убирается. Пример: AutoFill от AppKit не имеет ни идентификатора,
   ни метки, ни действия, в его подменю команды AppKit
   `_handleInsertFromContactsCommand:` и соседние.

Источники списка: `WKMenuItemIdentifiersPrivate.h` и `WKMenuItemIdentifiers.mm`,
соответствие меток идентификаторам и сборка пунктов в
`WebContextMenuProxyMac.mm`, перечисление `ContextMenuAction` в
`ContextMenuItem.h` (WebKit, ветка main, 21.11.2026). Метки сверены с опытом
27.09.2026: Look Up 22, Translate 95, Search 21, Copy 8, Reload 12, Stop 11,
Open Frame in New Window 7.

Уточнение 25.11.2026: вывод от 21.11.2026, что AutoFill вставляется до
`willOpenMenu:withEvent:` и приложение его там убирает, опровергнут журналом
установленной сборки. Ни одно из 10 системных меню 24.11.2026 и 25.11.2026
не содержало AutoFill в `willOpenMenu:withEvent:`. AppKit запускает
расширения контекстного меню в `_NSPrepareForPopUpMenu`
(`NSContextMenuStartPluginsForMenuRef2`, внутри него проверка
`NSAutoFillSystemInsertMenuEnabled`), а их пункты вставляет позже. Поэтому
правила применяются к меню, которое WebKit предлагает делегату, и меню без
команд AppKit не получает вовсе (решение 25.11.2026 в разделе «Правый клик»).
AutoFill внутри меню с текстовыми командами, если AppKit вставит его после
`willOpenMenu:withEvent:`, приложение убрать не может.

Строки журнала на каждое системное меню нет. С 21.11.2026 по 29.11.2026
приложение писало временную строку `native context menu (<stage>)`: вкладку,
указатель над видео, решение и состав меню по идентификаторам и меткам. Журнал
пользователя 25.11.2026 подтвердил по ней причину на видео, и строка убрана
(PLAN.md, 51.44). В журнал по-прежнему идут только сбои установки правил:
нет делегата интерфейса у страницы, класс уже отвечает на меню.

### Пункты

1. `Open Original`: открыть ролик у источника в браузере по умолчанию.
   Название не привязано к провайдеру; так же названа ссылка под проигрывателем.
2. `Copy Link`: скопировать канонический адрес ролика
   `https://www.youtube.com/watch?v=<id>` в системный буфер обмена.
3. `Delete Embed`: убрать ролик этого проигрывателя из элемента. Команда
   `delete_source_video(slug, video_id)` одной атомарной мутацией:
   - убирает из текста все строки ролика. Строка, которая занимает свою
     строчку текста, уходит целиком с одной пустой строчкой рядом, как
     вставка медиа при Remove from Element; строка внутри абзаца уходит без
     слов вокруг;
   - убирает запись обложки ролика из `Mine Video Covers`;
   - если это ролик из `url` элемента, убирает свойства `url` и `thumbnail`.
     У ролика, встроенного в статью, `url` это адрес самой статьи, и он
     вместе с `thumbnail` остаётся;
   - удаляет файл обложки, если после записи его не показывает ничто: ни
     другой элемент, ни сам элемент свойством или текстом. Так же удаляется
     файл при Delete Media у изображения.

   Заголовок, остальной текст, расшифровка, коллекции и имя файла элемента
   не меняются. Команда отказывает, если элемент не показывает этот ролик.
   Перед удалением показывается подтверждение, как у удаления медиа; текст
   окна один для всех проигрывателей. После удаления проигрыватель исчезает,
   элемент остаётся текстом. Команда пишет текст заметки, поэтому перед ней
   сбрасываются сеансы правки этой заметки
   ([SPEC_EDITING.md](SPEC_EDITING.md), Л4.7).

Пункты медиафайла (Reveal in Finder, Copy Path, Copy Media, Rename Media,
Remove from Element, Create Element) в меню видео источника не входят: у
ролика нет локального файла.

### Download Media

Реализовано 27.09.2026. Пункт `Download Media` стоит в меню видео источника
отдельной группой между Copy Link и Delete Embed, с иконкой загрузки: он
создаёт файл на диске, а Copy Link кладёт адрес в буфер
([SPEC_MENU_WINDOW.md](SPEC_MENU_WINDOW.md), 2.3, решение пользователя
29.12.2026). Пока загрузка идёт, пункт недоступен.

Поведение:

1. Загрузка идёт в фоне, в процессе приложения. Элемент можно закрыть; при
   повторном открытии видно, где загрузка сейчас.
2. Прогресс показывается строкой под проигрывателем, не поверх него: ролик
   можно смотреть, пока он скачивается. Этапы: «Preparing…» (чтение форматов,
   длительность неизвестна: полоса без процента, Cancel доступен),
   «Downloading N%» (полоса с процентом, Cancel), «Joining video and sound…»
   (полоса без процента, Cancel). Полоса: `Progress` дизайн-системы.
3. Процент честный: доля полученных байтов обоих потоков по их размерам из
   метаданных; 100% означает готовый файл, до этого не больше 99%.
4. После записи элемент ведёт себя как штатно сохранённый пост с видео:
   скачанный файл стоит в тексте вставкой `![[<заметка> (video N).mp4]]`, в
   ленте у элемента превью «кадр видео» и автоплей, в открытом элементе
   видео играет само вместо проигрывателя YouTube. (Первая версия от
   27.09.2026 писала файл в свойство `file`: элемент оставался статьёй с
   картинкой-обложкой, без автоплея и без кадра видео в ленте; исправлено в
   тот же день.) С 01.12.2026 (SPEC_NOTE_BODY_CONTENT.md, МТ11.7):
   - Вставка встаёт на место строки ролика. Заменяется каждая строка этого
     ролика в заметке, остальные байты текста остаются на месте. У заметки
     без строки ролика (ролик назван только в `url`) вставка встаёт под
     заголовком, как раньше.
   - Файл называется `<заметка> (video N).mp4`, как видео текста у клиппера
     (`page_files::build_inline_media_name`). `N` это первый номер, имя с
     которым свободно во всём пространстве. До 01.12.2026 файл назывался
     `<заметка>.mp4`.
   - Свойства `url` и `thumbnail` не меняются. Запись обложки этого ролика в
     `Mine Video Covers` убирается: строк у ролика больше нет. Файл обложки
     удаляется, если его не показывает ничто другое.
   - Правый клик по видео открывает обычное меню медиа. Delete Media
     удаляет файл и все его вставки. Заметка, чей `url` называет этот
     ролик, возвращается к проигрывателю над текстом (МТ11.3). У ролика,
     встроенного в статью, адреса в свойствах нет, и видео из статьи уходит
     совсем.
   - Заметка со строкой ролика принимает скачанный файл, что бы ещё ни
     стояло в её тексте и свойствах: строка это своё место. Заметка без
     строки отказывает, если у неё уже есть своё видео (свойство `file` или
     локальная видеовставка), как раньше.
5. При ошибке элемент не меняется, недокачанные файлы удаляются, под
   проигрывателем видна причина своим предложением и кнопка `Try Again`,
   которая начинает загрузку заново; повтор есть и в том же меню. Тексты по
   решению пользователя 14.10.2026 (SPEC_DEEP_AUDIT.md, «Решения
   пользователя 14.10.2026»): YouTube отказал и после обновления загрузчика
   (пункт 9): `YouTube refused the download. Try again later.`; загрузчик
   заблокирован macOS, замолчал, упал или его нет: один текст `Could not
   download the video.`, подробности только в журнал. Остальные причины
   (`YouTube asked to sign in to confirm this is not a bot.`, строка
   `ERROR:` загрузчика, сбой склейки) показываются как прежде, без приставки
   «Download failed:».
   Отмена удаляет недокачанное без сообщения и действует на любом шаге: и до
   того, как процесс успел зарегистрироваться, и во время склейки. Отмена,
   пришедшая, когда готовое видео уже вставляется в элемент, опоздала:
   видео вставляется, и строка под проигрывателем говорит, что загрузка
   закончена, а не отменена (SPEC_DEEP_AUDIT.md, Е2.6; до 13.10.2026 она
   говорила Cancelled при вставленном видео).
6. Задание принадлежит пространству, элементу и ролику (SPEC_AUDIT_FIXES.md,
   Ф9; SPEC_NOTE_BODY_CONTENT.md, МТ11.7): у
   каждого задания своя рабочая папка, одноимённые элементы двух пространств
   качаются отдельно, прогресс показывается только в открытом пространстве
   задания. Два ролика одной статьи качаются одновременно, у каждого свои
   строка под проигрывателем, Cancel и результат. Вторая загрузка того же
   ролика того же элемента, пока идёт первая, не начинается. Один ролик в
   двух местах заметки это одна загрузка: её строку показывают оба
   проигрывателя. Результат попадает в пространство, где загрузка начата: открыто
   оно или нет, пока его папка на месте и хранит ту же идентичность. Если
   папки нет, файл остаётся в производном хранилище пространства
   (`source-videos/`, список `kept.json`) и вставляется при следующем
   открытии, если элемент всё ещё ссылается на ролик.
7. Задание привязано к элементу, а не к его имени (SPEC_DEEP_AUDIT.md, Н4,
   Е2.3). Элемент, переименованный в Mine, уносит загрузку под новым именем:
   прогресс, Cancel и события идут с новым именем. Элемент, переименованный
   или перенесённый вне Mine (Finder, Obsidian, CLI), находится по своему
   файлу: задание помнит устройство и номер узла файла элемента с начала
   загрузки, они не меняются при переименовании и переносе внутри тома. Так
   его находят и запрос состояния из открытого элемента, и вставка готового
   видео (среди элементов индекса, которые показывают этот ролик адресом
   `url` или строкой текста). Элемент, не
   найденный ни по имени, ни по файлу, видео ждёт в `kept.json`, а не
   удаляется; запись хранит и ключ файла элемента (поле `element`, у записей до
   13.10.2026 его нет). До 13.10.2026 переименование во время загрузки
   удаляло скачанное видео, а прогресс и Cancel пропадали. С 14.10.2026
   видео, оставленное в `kept.json` (элемент пропал, занят или папка
   недоступна), ничего не говорит: состояние задания `kept`, строка под
   проигрывателем пуста, причина в журнале; видео вставляется при следующем
   открытии пространства.
8. Выход из Mine (⌘Q, Quit, закрытие последнего окна) останавливает загрузки
   (SPEC_DEEP_AUDIT.md, Н3, Е2.2): новые не начинаются, группа процессов
   каждой загрузки останавливается, рабочая папка удаляется, а видео, уже
   скачанное и ещё не вставленное, записывается в `kept.json` и вставляется
   при следующем запуске. Список `kept.json` и перенос видео в производное
   хранилище пишутся мимо шлюза записей источников: выход закрывает этот шлюз
   (SPEC_STORAGE.md, «Выход»), а список принадлежит производному хранилищу.
   Выход ждёт задания загрузки до 10 с. Всё это пишется только в журнал:
   загрузка, запрошенная во время выхода, не начинается молча.
9. Загрузчик обновляется сам (SPEC_DEEP_AUDIT.md, Н15; SPEC_ONBOARDING.md,
   О8.4). Отказ YouTube 403 означает, что загрузчик старше проигрывателя
   YouTube: задание один раз обновляет загрузчик (строка снова «Preparing…»)
   и повторяет загрузку с тем, что выбрано после обновления. Сбой обновления
   пишется в журнал и оставляет прежний загрузчик; повтор идёт всё равно.
   Только второй отказ 403 показывается текстом из пункта 5. Обновление идёт
   в потоке задания, его утилиты в наборе утилит задания, поэтому Cancel и
   выход останавливают и его.

Устройство ([source_video_download.rs](src-tauri/src/source_video_download.rs)):

- загрузчик выбирает `ytdlp_update::choose`: обновлённая копия из данных
  приложения этого Мака, если она новее встроенной, иначе встроенная;
- `yt-dlp -J` читает форматы; выбирается самое высокое видео
  H.264 в MP4 не выше 720p и лучший стерео AAC, а если отдельной пары нет,
  один MP4 со звуком (обычно 360p);
- `yt-dlp` скачивает выбранные потоки отдельными файлами во временную папку и
  печатает прогресс строками `MINE-PROGRESS`;
- помощник `video-mux-helper` ([video_mux_helper.swift](src-tauri/native/video_mux_helper.swift))
  склеивает видео и звук без перекодирования через AVFoundation. Длительность
  он берёт из метаданных источника: для фрагментированных MP4 YouTube
  AVFoundation считает дорожки вдвое длиннее, и без этого файл заканчивался
  бы пустой половиной;
- `attach_downloaded_source_video` находит элемент (пункт 7), перечитывает
  его, проверяет, что он всё ещё показывает этот ролик (пункт 4), называет
  файл по элементу с уникальностью по всему пространству, переносит его в
  папку медиа, ставит вставку на место строк ролика или под заголовком и
  убирает запись и файл обложки ролика одной атомарной мутацией.
  Индекс строит из вставки превью `video_poster` и описание автоплея ленты,
  как для поста X. Рассылка вкладкам после вставки сбоем вставки не
  становится (SPEC_DEEP_AUDIT.md, Е2.15);
- каждая утилита (`yt-dlp` и склейщик) запускается по правилам
  [tool_process.rs](src-tauri/src/tool_process.rs) (SPEC_DEEP_AUDIT.md, Н4,
  Е2.4): своя группа процессов в наборе утилит задания, построчное чтение
  вывода (`run_lines`) и срок. Чтение форматов (`yt-dlp -J`) ограничено
  120 с от начала; скачивание ограничено молчанием: 120 с без единой строки
  от загрузчика значит, что он встал, а длинный ролик качается, пока
  сообщает о ходе; склейка ограничена 15 мин. Отказ macOS загрузить
  загрузчик (`Blocked`), истёкший срок, падение без причины и отсутствие
  загрузчика показываются одним текстом `Could not download the video.`, а
  что именно случилось, пишется в журнал. Cancel и выход закрывают набор утилит задания
  (`RunningTools::close`): идущая утилита останавливается вместе со своей
  группой, а утилита, запущенная после закрытия, останавливается сразу.

Версия `yt-dlp` важна: YouTube меняет проигрыватель, и сборка 2026.07.04 к
27.09.2026 получала HTTP 403 даже с Deno, а 2026.08.19 скачивает и без Deno.
Закреплённая версия задаётся в `scripts/fetch-ytdlp.mjs`; при её смене уже
лежащий бинарник заменяется. Если в системе установлен Deno, он доступен
`yt-dlp` через стандартные пути Homebrew и `~/.deno/bin`. С 14.10.2026
закреплённая версия только начальная: после отказа 403 Mine берёт свежий
выпуск сам (пункт 9). До этого отказ 403 называл возможную причину текстом
«The bundled video downloader may be out of date.» (Е2.5).

Проверки: выбор форматов, разбор прогресса, общий процент и тексты отказов
покрыты тестами; тест `real_youtube_download_produces_one_playable_mp4`
(запуск вручную с `--ignored`) скачивает настоящий ролик и склеивает его.
С 13.10.2026 добавлены тесты без сети: молчащий загрузчик останавливается по
сроку, отказ macOS распознаётся, Cancel во время вставки опаздывает,
переименованный и перенесённый элемент сохраняет загрузку, выход
останавливает загрузку с её группой и убирает рабочую папку, готовое видео
при выходе и видео ненайденного элемента остаются в `kept.json`. С
14.10.2026: отказ 403 ведёт к одному обновлению и одному повтору, второй
отказ даёт `YouTube refused the download. Try again later.`, другой отказ
обновления не вызывает, молчащий и заблокированный загрузчик дают `Could not
download the video.` с подробностями в журнале, видео ненайденного элемента
не даёт сообщения, загрузка во время выхода не начинается без сообщения;
строка под проигрывателем показывает текст отказа и `Try Again`, а для
`kept` пуста.

## User Flows

### Create Element from primary media

1. User opens a media element whose primary file is `photo.jpg`.
2. User hovers the image and opens `...`.
3. User selects `Create Element`.
4. User picks `Everything` or a channel from the plain list. Rows do not contain
   separate per-row action buttons.
5. Backend creates a new standalone media element for `photo.jpg`.
6. If the user picked a channel, backend writes that channel to the new element's
   `Mine Collections`; if the user picked `Everything`, the new element has no
   collection membership.
7. The menu closes after the selection: once the new element is made, the menu
   and its `Create Element` submenu close. See «Что видит человек после
   выбора коллекции» below.
8. The currently open element is not otherwise renamed, deleted, or rewritten.

Even if the current element already points to `photo.jpg`, `Create Element` still
creates a new element. Reuse is not part of the contract.

#### Что видит человек после выбора коллекции (решение пользователя 21.11.2026)

Подменю `Create Element` есть в одном меню медиафайла: «…» на картинке,
правый щелчок по картинке и по видео (`mediaAssetSpec`, [openElementMenus.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/openElementMenus.ts>)).
Поведение одинаково во всех трёх местах, на странице и в окне меню, и
согласовано с `Copy Media` («Что видит человек после нажатия»).

1. Строка коллекции мигает при нажатии, как все пункты меню: подсветка гаснет
   на 75 мс и загорается на 75 мс. Меню и подменю во время мигания открыты.
   Так же мигает строка `Create “…”`, которая создаёт коллекцию из набранного
   в поиске.
2. После мигания начинается создание элемента. Пока оно идёт, в строке стоит
   `Creating...`, остальные строки недоступны, меню и подменю открыты.
3. Элемент создан: меню и подменю закрываются. Для `Create “…”` сначала
   создаётся коллекция, затем элемент в ней, и меню закрывается так же.
4. Элемент не создан: меню и подменю остаются открытыми, строка снова
   называет коллекцию, под списком стоит причина цветом ошибки. Набранный
   поиск остаётся для новой попытки.
5. Меню закрыли, пока элемент создавался (Escape, щелчок мимо), и открыли
   снова: конец создания это новое меню не закрывает. Закрывается только то
   открытие меню, в котором выбрали коллекцию, как у `Copy Media` (п. 7).

После закрытия меню открытый элемент остаётся открытым и не меняется, новый
элемент не открывается. Так же ведут себя соседние пути создания элемента из
файла: перетаскивание картинки на коллекцию («Drag image to sidebar») и
`Create Element` по встроенной картинке («Create Element from inline image»,
п. 5: исходная статья остаётся открытой). `Create Element` выделенного текста
закрывает меню и панель выделения и тоже не открывает новый элемент
([SPEC_TEXT_SELECTION_EXTRACTION.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_TEXT_SELECTION_EXTRACTION.md>)). Других знаков созданного элемента
спецификация не задаёт: лента и счётчики коллекций перечитываются после
создания (`reloadAllSnapshots` в [App.tsx](</Users/i_iii/Проекты/Личные проекты/Mine/src/App.tsx>)), как и раньше.

Почему так:

- До 21.11.2026 строки выбора коллекции не мигали (`staysOpen`), а меню
  после создания оставалось открытым с прежними строками. Человек видел
  только `Creating...` на мгновение и не видел, что элемент создан
  (независимая проверка 20.11.2026). Требование п. 7 выше не выполнялось.
- Меню закрывает страница элемента по результату, а не строка при выборе:
  иначе негде показать причину неудачи. Окно меню отправляет выбор без
  закрытия (МО24 в [SPEC_MENU_WINDOW.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MENU_WINDOW.md>)), вкладка закрывает меню после
  создания элемента.
- Счётчик открытий меню общий с `Copy Media` (`openingRef` в
  `useMediaAssetMenu`): второго механизма «своего открытия» нет.
- Выбор коллекции для `Create Element` выделенного текста сделан тем же
  компонентом `NewElementCollectionPicker`, поэтому его строки тоже мигают.
  Закрытие после создания там было и раньше.

Код: `useMediaAssetMenu` в [Detail.tsx](</Users/i_iii/Проекты/Личные проекты/Mine/src/components/Detail.tsx>), строки в
[NewElementCollectionPicker.tsx](</Users/i_iii/Проекты/Личные проекты/Mine/src/components/NewElementCollectionPicker.tsx>). Проверки: сценарии человека
`page, Create Element`, `page, Create Element of a new collection`,
`page, Create Element failed`, `window, Create Element` и
`window, Create Element failed` в [menu-person-audit.mjs](</Users/i_iii/Проекты/Личные проекты/Mine/scripts/menu-person-audit.mjs>); Vitest
«Create Element in the file's menu, on the page» и «does not close a menu
opened after an element was chosen in the last one» в `Detail.test.tsx`, мигание
строк в `NewElementCollectionPicker.test.tsx`.

### Create Element from inline image

1. User opens an article containing `![[photo.jpg]]`.
2. User hovers that exact inline image and opens `...`.
3. User selects `Create Element` and picks `Everything` or a channel.
4. Backend creates a new standalone media element for `photo.jpg`.
5. The source article stays open and unchanged.

### Drag image to sidebar

1. User drags any local image asset.
2. User drops it on a sidebar collection.
3. Frontend routes `type: "media_asset"` to the media materialization path.
4. Backend creates a new standalone media element and connects it to the target
   collection.
5. The source element/article is not connected to the collection.

Video is excluded from drag. Native browser image drag is disabled so Mine owns
the drag payload and can distinguish media drag from element drag.

### Медиа наружу

Решение пользователя 02.12.2026. Слова пользователя: «когда я на этой
карточке перетягиваю медиа за пределы страницы, я ожидаю, что я могу его
вставить, например, в мессенджер или куда-то еще».

Картинку или видео открытого элемента вытягивают за край окна Mine и бросают
в другую программу: мессенджер, письмо, Finder. Туда попадает сам файл
пространства, как при перетаскивании файла из Finder. Это касается каждого
медиафайла с `MediaAssetRef`: главного медиа медиа-элемента и медиа в тексте
статьи, в полном виде и в окне элемента. Плитки ленты и миниатюры бокового
меню это элементы, для них действует SPEC_OUTSIDE_WINDOW.md, ПК4.

Что видит человек:

1. Внутри окна всё как раньше. Картинка идёт за указателем видом страницы,
   и боковое меню её принимает («Drag image to sidebar»). Нажатие на видео
   принадлежит проигрывателю.
2. Указатель с зажатой кнопкой вышел за край окна. Вид страницы исчезает, за
   указателем идёт картинка файла: сама картинка или кадр видео, в рамке
   256 × 192 pt, как вид страницы; файл без картинки показывает свой значок.
   Верхний левый угол стоит в 4 pt выше и левее острия указателя, как у вида
   элемента (SPEC_OUTSIDE_WINDOW.md, ПК1).
3. Бросок над программой, которая принимает файлы, отдаёт ей копию файла.
   Бросок там, где файл не берут, ничего не делает. Картинка исчезает на
   месте без полёта обратно, как вид элемента при отмене (ПК5).
4. Указатель вернулся в окно Mine, не отпустив кнопку: окно Mine файл не
   берёт, файл уже в пространстве. Боковое меню в этом случае тоже не
   принимает: перетаскивание уже системное.
5. `Escape` до выхода за край отменяет перетаскивание страницы, и файл
   наружу уже не уходит. После выхода `Escape` отменяет системное
   перетаскивание.

Видео внутри окна не перетаскивается, а наружу уходит. Нажатие на видео
нужно его элементам управления. Внутри окна у видео нет цели. Поэтому
системное перетаскивание начинается только за краем окна, где элементов
проигрывателя нет. Следствие: перемотка, которую довели с зажатой кнопкой за
край окна, становится перетаскиванием файла.

Устройство и основание:

- Принять файл другая программа может только из системного сеанса
  перетаскивания с адресом файла (`public.file-url`), как у Finder.
  Перетаскивание страницы (dnd-kit) за пределы окна не выходит, а
  перетаскивание HTML5 из WebKit отдаёт картинку, а не файл пространства, и у
  видео его нет.
- Системный сеанс начинается при выходе за край окна, а не при нажатии. Так
  цели страницы, боковое меню, работают по-прежнему. Начать сеанс при нажатии
  значило бы отдать мышь системе и потерять их.
- Сеанс начинает бэкенд, `-[NSView beginDraggingSessionWithItems:event:source:]`
  с событием движения, которое вывело указатель за край. Это событие видит
  тот же монитор событий мыши, что ведёт отрыв вкладки и перетаскивание
  элемента (`tabs/drag.rs`, SPEC_TABS.md, В64). Нажатие на медиа страница
  сообщает командой `arm_media_file_drag(media_ref)`. Бэкенд находит файл
  тем же путём, что `Copy Media` (`resolve_media_asset_path`), и заранее,
  вне главного потока, уменьшает картинку для вида (`reduced_picture`,
  `poster_frame`). Нажатие, кнопка которого уже отпущена к приходу команды,
  забывается.
- Источник сеанса (`MineFileDragSource`) разрешает копию другим программам и
  ничего окнам Mine (`NSDraggingContextWithinApplication`). Окно Mine не
  передаёт странице файловое перетаскивание, пока сеанс несёт файл Mine
  (`route_file_drags`).
- Пока идёт сеанс, страница не получает ни движений, ни отпускания. WebCore
  ждёт парного отпускания, поэтому по концу сеанса бэкенд отдаёт странице
  отпускание, которое забрал сеанс. Так же поступает сам WebKit после своих
  перетаскиваний (`WebHTMLView.mm`, `draggedImage:endedAt:operation:`).
  Страница узнаёт о выходе событием `media-file-drag-out`: вид страницы
  уходит, и её цели броска не получают.
- Новой зависимости нет: `objc2-app-kit` уже в проекте.

Проверки: Vitest «tells the backend which file a press on a picture or a
video holds» в `Detail.test.tsx`; Rust `the_picture_fits_the_pages_box` в
`tabs/file_drag.rs`. Выход указателя за окно и приём файла другой программой
проверка без окна не воспроизводит: это живая проверка пользователя.

### Reveal in Finder

1. User chooses `Reveal in Finder` from a media menu.
2. Backend/frontend resolves the media file path.
3. Finder reveals the media file itself.

It must not reveal `<sourceSlug>.md`.

### Copy Path

1. User chooses `Copy Path`.
2. Clipboard receives the absolute filesystem path to the media file.

It must not copy the Markdown note path, wikilink syntax, or element slug.

### Copy Media

1. User chooses `Copy Media`.
2. Clipboard receives the media object itself.

Expected platform behavior:

- images: native image data, so pasting into image-aware apps pastes the image;
- video and other local files: native file URL / file promise when supported by
  macOS pasteboard.

`Copy Media` is distinct from `Copy Path`; it must not degrade to copying a
plain string path unless the UI explicitly reports that native media copy is
unsupported.

С 02.12.2026 копирование кладёт в буфер файловые адреса, по элементу буфера на
файл, как Finder (`NSPasteboard writeObjects:` с `NSURL`, `commands/clipboard.rs`,
`write_files`), вместо прежнего вызова `osascript`. Команда
`copy_media_asset_to_clipboard` принимает список файлов: меню медиафайла
передаёт один файл, меню элемента все медиафайлы элемента
([SPEC_MENU_WINDOW.md](SPEC_MENU_WINDOW.md), группа А, `Copy Media`). Строка
ожидания для нескольких файлов: `Downloading N files from iCloud`.

#### Что видит человек после нажатия (решение пользователя 20.11.2026)

Пункт есть в одном меню медиафайла: «…» на картинке, правый щелчок по
картинке и по видео (`mediaAssetSpec`, [openElementMenus.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/openElementMenus.ts>)).
Поведение одинаково во всех трёх местах, на странице и в окне меню.

1. Пункт мигает при нажатии, как все пункты меню: подсветка гаснет на 75 мс и
   загорается на 75 мс ([SPEC_MOTION_LEVELS.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_MOTION_LEVELS.md>), решения
   13.11.2026 и 20.11.2026). Меню во время мигания открыто.
2. Копирование начинается после мигания. Меню остаётся открытым, пока
   копирование идёт.
3. Копирование удалось: меню закрывается, как после `Copy Path`. Файл на
   диске копируется сразу, поэтому человек видит мигание и закрытие меню.
4. Копирование идёт дольше общей задержки метки облака (1,5 с,
   `CLOUD_BADGE_DELAY_MS`): под строкой `Copy Media` появляется строка
   `Downloading from iCloud` приглушённым цветом. Та же строка стоит внизу
   картинки ([SPEC_CLOUD_STORAGE.md](</Users/i_iii/Проекты/Личные проекты/Mine/SPEC_CLOUD_STORAGE.md>), Х13). Когда файл пришёл и
   скопирован, меню закрывается.
5. Копирование не удалось: под строкой стоит причина цветом ошибки, меню
   остаётся открытым.
6. `Copy Media`, нажатый снова, пока копирование файла идёт, второго
   копирования не начинает: меню ждёт первое.
7. Меню, открытое заново, ничего не говорит о прошлом копировании, на
   странице и в окне меню одинаково. Строка под пунктом принадлежит тому
   открытию меню, в котором выбрали копирование, и снимается, когда это меню
   закрывается. Копирование, выбранное в закрытом меню, не закрывает меню,
   открытое после него, и не пишет в него строк.

Почему так:

- Мигание до копирования, а не во время: так выбирается каждый пункт меню
  (`useMenuItemBlink`, [menuBlink.ts](</Users/i_iii/Проекты/Личные проекты/Mine/src/lib/menuBlink.ts>)). Повторное нажатие во время
  мигания пункт не выбирает, поэтому команда уходит один раз.
- Меню не закрывается при выборе, а закрывает его страница элемента по
  результату. Ожидание iCloud и ошибку больше негде показать: если меню
  закрылось бы сразу, человек не увидел бы ни того, ни другого.
- Закрытие и после ожидания iCloud. Если бы меню после ожидания оставалось
  открытым и строка ожидания просто пропадала, удачное копирование снова
  ничем бы себя не показало. До 20.11.2026 так и было при любом копировании:
  пункт не мигал, меню не закрывалось, сообщения не было, и нажатие казалось
  несработавшим.
- Строка снимается при закрытии меню, а не при следующем открытии. Окно меню
  получает описание в момент открытия, раньше, чем страница элемента узнаёт об
  открытии. Описание, очищенное только при открытии, уходило бы в окно со
  строкой прошлого копирования, и окно оставляло её навсегда (найдено
  независимой проверкой 20.11.2026).
- Граница «быстро или ждёт» та же 1,5 с, что у строки на картинке и у метки
  облака: признака «файл в iCloud» копированию не нужно (Х13).

Код: `useMediaAssetMenu` в [Detail.tsx](</Users/i_iii/Проекты/Личные проекты/Mine/src/components/Detail.tsx>), вид строки ожидания
`note` с тоном `waiting` ([menu_panel/spec.rs](</Users/i_iii/Проекты/Личные проекты/Mine/src-tauri/src/menu_panel/spec.rs>), [MenuSpecView.tsx](</Users/i_iii/Проекты/Личные проекты/Mine/src/components/MenuSpecView.tsx>)).
Проверки: сценарии человека `page, picture`, `page, picture in iCloud`,
`window, picture`, `window, failed copy`, `window, copy from iCloud` и
`window, copy from iCloud, menu opened again` в [menu-person-audit.mjs](</Users/i_iii/Проекты/Личные проекты/Mine/scripts/menu-person-audit.mjs>); Vitest
«Copy Media in the file's menu», «closes the panel's menu once Copy Media
chosen in it is done» и два теста «opens the menu again without…» в
`Detail.test.tsx`, мигание строки в
`MenuSpecView.test.tsx`, строки под пунктом в `openElementMenus.test.ts`.

### Rename media

1. User chooses `Rename Media…` from a media menu.
2. Dialog edits the media filename stem; extension is preserved.
3. Backend renames the physical media file.
4. Backend rewrites all parseable references to the old media ref:
   - `frontmatter.file`;
   - `thumbnail` and every entry of `Mine Video Covers` that names the file
     (SPEC_NOTE_BODY_CONTENT.md, МТ11.5);
   - body wikilinks;
   - legacy local markdown image URLs.

   An element whose file is the only embed of its text keeps it as its
   primary media file: the embed is renamed, and the row's `media_file`
   follows with the origin `body`.
5. Backend refreshes index rows, media dimensions, preview manifests, and
   affected derived thumbnails.
6. Element filenames, titles, H1s, source URLs, and collection membership stay
   unchanged.

Conflicts are explicit errors. The command must not silently suffix, overwrite,
or rewrite the user's requested name without confirmation.

Media-action scans must use the same Obsidian-compatible Markdown read path as
indexing:

- Markdown files without `type` are valid scan inputs and must not stop
  `prepare_delete_media_asset`, `delete_media_asset`, or `rename_media_asset`.
- Unrelated Markdown files must be ignored without rewriting.
- Only files with matched media references are rewritten.

`rename_media_asset`, `prepare_delete_media_asset` и `delete_media_asset`
читают только кандидатов из индекса: «Delete media», «Какие заметки
читаются». Переименование перешло на это правило 13.10.2026
(SPEC_DEEP_AUDIT.md, Е5.5).

### Delete media

1. User chooses `Delete` from a media menu.
2. UI calls `prepare_delete_media_asset(media_ref)`.
3. UI confirmation shows:
   - thumbnail/preview of the exact media file that will be deleted;
   - `Connected elements` subsection title above the reference list;
   - every element/note that currently references that file, rendered with the
     same clickable related-note row component used in the Detail right sidebar.
     Rows keep the same thumbnail, hover preview, and click-to-open behavior.
     Long element titles must stay inside the dialog width: the dialog body,
     scroll area and related-note list are `min-w-0`, and row labels truncate
     instead of widening the confirmation surface.
   - reference kind is not shown as custom text in the primary confirmation UI.
   - the list shows up to 5 connected-element rows without scrolling; additional
     rows scroll inside the list area.
4. Backend removes all parseable references to that file:
   - `frontmatter.file`;
   - matching `thumbnail`;
   - matching entries of `Mine Video Covers`; the video lines of the text
     stay, and the player of such a video draws its cover from its address on
     YouTube (SPEC_NOTE_BODY_CONTENT.md, МТ11.5);
   - body wikilink embeds;
   - legacy local Markdown image URLs.

   An element whose file was the only embed of its text is left empty, as an
   element whose `file` was removed is.

   The plan (`prepare_delete_media_asset`) tells for each element how it
   names the file, `reference_kinds`: `frontmatter_file`,
   `frontmatter_thumbnail`, `frontmatter_video_cover`, `body_embed`. Beside
   them stands `primary_media` when the file is the element's primary media
   file, whichever way the note names it (decision of 01.12.2026): the
   window says of such an element that it will show nothing in the file's
   place.
5. Backend deletes the physical media file.
6. Backend refreshes affected index rows and thumbnails/previews in the same
   command, before it answers: the row with its source stamp, the feed's
   tiles, the previews and the thumbnail (SPEC_THUMBNAILS.md, «Свои записи
   Mine»).
7. Affected elements/notes remain in the app; they no longer intentionally contain
   stale references to the deleted file.

#### Какие заметки читаются

Реализовано 13.10.2026 по [SPEC_DEEP_AUDIT.md](SPEC_DEEP_AUDIT.md), Н5,
Е5.5 и Е5.6. Случай: удаление медиа в пространстве iCloud больше чем на 700
элементов держало приложение около 30 секунд, потому что подготовка шла в
главном потоке и читала с диска каждую заметку.

`prepare_delete_media_asset`, `delete_media_asset` и с 13.10.2026
`rename_media_asset` читают с диска только заметки-кандидаты. То же правило
служит удалению элемента и группы с медиа, переименованию элемента, склейке и
Orphans (SPEC_INTEGRATION.md, «Поведение delete_element»):

1. Индекс приводится к файлам той же сверкой, что и перед действиями с
   коллекциями (Н2): `reconcile_vault` читает только заметки, изменившиеся
   после прошлой сверки. Заметка, которая начала ссылаться на файл в Obsidian,
   пока Mine не следил за пространством, становится кандидатом.
2. Кандидаты берутся из индекса без чтения заметок: строка, у которой
   `media_file`, `thumbnail` или ссылка в тексте (`iter_file_references`)
   содержит имя файла в одной нормализации Юникода и одном регистре, как
   написано или после декодирования процентов. Это та же проверка, что у окна
   удаления элемента (`MediaUsers`). Любая ссылка, которая ведёт к файлу,
   содержит его имя, поэтому каждая заметка с файлом попадает в кандидаты;
   лишним кандидатом может стать заметка с другим файлом того же имени.
   Кандидаты также все страницы коллекций, известные сверке
   (`source_index_state`): индекс не хранит их текст, а в нём может быть
   вставка файла (`element_queries::list_collection_page_slugs`).
3. С диска читаются только кандидаты, и решение о ссылке принимает их текст,
   как раньше. Кандидат, исчезнувший после сверки, пропускается. Кандидат,
   который не читается или не разбирается, останавливает действие: без него
   нельзя ни показать полный список, ни убрать ссылку.
4. Заметка вне кандидатов не читается. Нечитаемая заметка вне кандидатов не
   останавливает действие, выгруженная из iCloud не скачивается.
5. Один снимок списка файлов (`MediaResolver`) служит всему действию.

#### Холсты Obsidian

Холст (`.canvas`, формат JSON Canvas) показывает файл, если на файл ведёт
узел-файл (`file`, путь от корня пространства), фон группы (`background`)
или ссылка либо вставка в тексте текстового узла, прочитанная как из заметки
рядом с холстом. Разбор в `domain/canvas.rs`.

Индекс холстов не знает, поэтому кандидатом считается каждый холст. Обход
папок ищет имена `.canvas` (`files::scan_canvas_files`, те же пропуски папок,
что у заметок) и не открывает ни одной заметки; читаются только холсты.
Холст, содержимое которого в iCloud, не скачивается и не проверяется. Холст,
который не читается или не является JSON, пропускается с записью в журнал.
Ни тот, ни другой не останавливают подготовку.

План удаления перечисляет холсты, которые показывают файл, в поле
`canvases`: пути от корня пространства. Холст не элемент Mine, удаление его не
переписывает: узел остаётся и указывает на удалённый файл. Окно удаления
холсты пока не показывает: это клиентская часть.

```ts
type DeleteMediaAssetPlan = {
  media_ref: string; // vault-relative path the confirmation deletes
  media_kind: DeleteMediaAssetKind;
  referenced_by: MediaAssetReferenceElement[];
  canvases: string[]; // .canvas files that show the file
};
```

`delete_source_video` (Delete Embed) решает, показывает ли обложку другая
заметка, тем же путём: сверка, кандидаты из индекса, чтение только
кандидатов. Тем же путём это решает вставка скачанного ролика, когда
убирает запись обложки из `Mine Video Covers` («Download Media», пункт 4).

### Remove media from element

1. User chooses `Remove from Element` from a media menu.
2. UI confirms that only the current element reference will be removed.
3. Backend removes `frontmatter.file`/matching `thumbnail` for primary media
   named by the property (`frontmatter_file`), or removes matching inline body
   embeds (`body_embed`): the embed of a note in the current form, occurrence
   0, or an embed of an article. The element stays, empty when it held
   nothing else (SPEC_NOTE_BODY_CONTENT.md, МТ2.5). Entries of
   `Mine Video Covers` are not touched: a cover has no menu of its own.
4. Backend does not delete the media file.
5. Backend does not rewrite other elements/notes that reference the same file.

### Missing media

If the file disappears before the action:

- hover controls may still render from stale indexed state until refresh;
- the next command must fail with `media_not_found`;
- UI refreshes the affected element/media surface;
- no fallback element-level action is attempted.

## Backend Commands

The existing element commands remain element-level and must not be reused for
media-level mutations.

Command shape (`commands/elements.rs`). Every media command waits for the
space's lock and reads files, so none runs on the main thread: an `async fn`,
or `async` in the attribute (SPEC_INTEGRATION.md, «Команды вне главного
потока»). `webview` names the calling tab, whose space the command acts on.

```rust
#[tauri::command(rename_all = "snake_case")]
async fn create_media_asset_element(
    webview: Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: CreateMediaAssetElementParams, // media_ref, target_tag, source_slug
) -> Result<IndexedElement, MediaAssetActionError>;

#[tauri::command(async, rename_all = "snake_case")]
fn rename_media_asset(
    webview: Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: RenameMediaAssetParams, // media_ref, new_stem
) -> Result<MediaAssetMutationResult, MediaAssetActionError>;

#[tauri::command(async, rename_all = "snake_case")]
fn prepare_delete_media_asset(
    webview: Webview,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<DeleteMediaAssetPlan, MediaAssetActionError>;

#[tauri::command(async, rename_all = "snake_case")]
fn delete_media_asset(
    webview: Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<MediaAssetMutationResult, MediaAssetActionError>;

#[tauri::command(async, rename_all = "snake_case")]
fn remove_media_asset_from_element(
    webview: Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    params: RemoveMediaAssetFromElementParams, // media_ref, source_slug, reference_kind, occurrence_index
) -> Result<MediaAssetMutationResult, MediaAssetActionError>;

#[tauri::command(async, rename_all = "snake_case")]
fn copy_media_asset_to_clipboard(
    webview: Webview,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<(), MediaAssetActionError>;
```

`prepare_delete_media_asset` до 13.10.2026 работал в главном потоке и держал
все окна, пока читал заметки. `copy_media_asset_to_clipboard` тоже ждёт
замок пространства и читает файл, который iCloud может сначала скачать
(SPEC_CLOUD_STORAGE.md, Х13), поэтому вынесен из главного потока тогда же.

`Reveal in Finder` and `Copy Path` may use existing frontend utilities only if
they first resolve the media path from `mediaRef`. They must never derive a path
from element slug.

### Materialization

`create_media_asset_element` and drag-to-sidebar share the same materialization
path.

Algorithm:

1. Validate and resolve `media_ref`.
2. Normalize `target_collection_ref`. Empty value means `Everything` and is
   valid only for this command.
3. Always create a new empty-body media element:

   ```markdown
   ---
   type: image
   file: "[[photo.jpg]]"
   Mine Collections:
     - "[[Target Collection]]"
   Mine Related Notes:
     - "[[Source Article]]"
   Mine Source Media: photo.jpg
   saved_at: 2026-05-09T00:00:00Z
   source: media-asset-action
   ---
   ```

4. If `target_collection_ref` is empty, write no `Mine Collections` entries.
5. Generate/refresh thumbnail from the media file.
6. Index affected elements and emit the same refresh events as normal element
   creation/update.

`Mine Related Notes` and `Mine Source Media` are written only when the source
context is known and useful. They are provenance, not identity.

### Error type

```rust
#[derive(Debug, Error, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum MediaAssetActionError {
    NoVault,
    InvalidMediaRef { reason: String },
    MediaNotFound { media_ref: String },
    UnsupportedMediaKind { media_ref: String },
    NameTaken { target: String },
    InvalidFilename { reason: String },
    ClipboardUnsupported { media_ref: String },
    CollectionNotFound { collection: String },
    Internal { message: String },
}
```

`CollectionNotFound`: `create_media_asset_element` получил коллекцию, у которой
нет страницы с `type: channel`; ничего не записано. Коллекция существует
только как страница (решение пользователя 10.10.2026,
[SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md), К7;
реализовано 10.10.2026, PLAN.md, Phase 44).

## Frontend Contract

### Shared renderer wrapper

Use one wrapper for all local media surfaces:

```ts
type MediaAssetActionFrameProps = {
  asset: MediaAssetRef;
  canDrag: boolean;
  children: ReactNode;
};
```

Rules:

1. The wrapper owns the hover trigger and menu.
2. The wrapper does not know about element-level actions.
3. Image renderers set `canDrag=true`; video renderers set `canDrag=false`.
4. The wrapper keeps native media playback controls accessible.
5. Remote media renderers do not instantiate the wrapper.

### Drag payload

```ts
type MediaAssetDragPayload = {
  type: "media_asset";
  asset: MediaAssetRef & { mediaKind: "image" };
};
```

Drop routing:

| Active payload | Drop target | Behavior |
|---|---|---|
| `element` | `collection:<ref>` | Existing element connect path |
| `media_asset` | `collection:<ref>` | `create_media_asset_element` |
| `media_asset` | anything else | No-op |
| `collection:<ref>` | `collection:<ref>` | Existing reorder path |

`media_asset` must never fall through to the element connect path.

## Testing Plan

### Rust tests

| Area | Scenarios |
|---|---|
| media ref resolver | rejects absolute/remote/traversal, normalizes NFC, resolves frontmatter/body refs |
| create element | creates a new media element from primary/inline image, optional channel membership, no source element membership change |
| rename | renames file, rewrites frontmatter/body references, preserves element slugs/titles/H1s, rejects conflict |
| delete | prepares referenced-element plan, deletes file, keeps `.md`, removes frontmatter/body refs, invalidates stale thumbnails |
| delete, Н5 | plan and deletion read from disk only the 2 notes of 42 that name the file (`media_delete_reads_only_the_notes_that_name_the_file`, counter of `read_element_file`); an unreadable note that does not name the file stops neither (`an_unreadable_note_that_does_not_name_the_file_stops_nothing`) |
| delete, Е5.6 | plan names the canvases that show the file by a file node or a text embed, leaves out a canvas of another file, one that is not JSON and one in a skipped folder; deletion leaves the canvas as it is (`the_delete_plan_names_the_canvases_that_show_the_file`); canvas parsing in `domain/canvas.rs` |
| main thread | every registered command runs off the main thread unless `MAIN_THREAD_COMMANDS` in `commands/effects.rs` lists it with a reason (`no_command_runs_on_the_main_thread_unless_listed`) |
| copy | image copy success path, unsupported media kind error/fallback |

### Frontend tests

| Area | Scenarios |
|---|---|
| Detail primary image | shows media menu, menu target is media asset |
| Article inline image | same menu and same commands as primary media |
| Video | shows menu, no drag payload |
| Drag | image drag creates `media_asset`, sidebar drop calls media command |
| Menu | contains Create Element, Copy Media, Rename Media…, Reveal in Finder, Copy Path, Remove from Element, Delete Media only |
| Icons | every command but Copy Media carries an icon; Copy Media keeps no place for one |
| Regression | element hover menu remains element-level and still uses element actions |

### Manual QA

1. Open a media element with `file: "[[photo.jpg]]"` and verify menu/actions act on
   `photo.jpg`.
2. Open an article with `![[photo.jpg]]` and verify the same menu/actions.
3. Drag primary image to sidebar collection and verify a media element, not the
   source article, is connected.
4. Drag inline image to sidebar collection and verify the source article is
   unchanged.
5. Rename inline image and verify both the source article embed and any
   media-element `file` field point to the new filename.
6. Delete media and verify `.md` files remain, parseable references to the media
   file are removed, and affected previews refresh.
7. Reveal/copy path and verify they target the media file, not `.md`.
8. Copy image and paste into an image-aware app.
9. Hover local video and verify menu works while native video controls remain
   usable.

## Acceptance Criteria

- [ ] Frontmatter media and inline media share the same hover menu behavior.
- [ ] The hover trigger is the standard icon-only default Button under an
      ellipsis menu.
- [ ] Menu actions target only the media file.
- [ ] `Create Element`, `Remove from Element` and `Delete Media` carry icons in
      the media menu; the group between them keeps no place for them.
- [ ] Create Element always creates a new standalone media element and optionally
      connects that element.
- [ ] Create Element submenu uses the shared quantized menu list height and never
      clips a partial channel row.
- [ ] Image drag to sidebar uses the same media materialization path.
- [ ] Video has actions but no drag.
- [ ] Rename media does not rename any element.
- [ ] Delete media does not delete any element and removes parseable references to
      the deleted file.
- [ ] Reveal in Finder and Copy Path resolve the media file.
- [ ] Copy Media copies the media object, not the path string.
- [ ] Remote media does not show local media actions.
