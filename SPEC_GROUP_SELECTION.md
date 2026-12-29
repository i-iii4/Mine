# SPEC_GROUP_SELECTION

**Состояние:** реализовано, живая приёмка группового удаления за пользователем. Источник: строка «Status» ниже; PLAN.md, Phase 26 и Phase 45. **Сверка с кодом:** 15.11.2026, существование названных файлов; ⌘-щелчок и ⇧⌘-щелчок («Scope», «Modified Click», «Testing Requirements») вместе с кодом и тестами 02.12.2026.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_FRONTEND.md](SPEC_FRONTEND.md) | [SPEC_ELEMENT_MERGE.md](SPEC_ELEMENT_MERGE.md) | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md)

Status: implemented. Полное групповое удаление из раздела «Batch Delete»
(одно окно, поведение как у удаления одного элемента) по решению пользователя
11.10.2026 реализовано 11.10.2026 в Phase 45 ([PLAN.md](PLAN.md), этапы 45.7
и 45.8) и заменило временную версию, которая удаляла только `.md` выбранных
элементов и никогда не трогала медиа. Живая приёмка за пользователем (этап
45.12).

## Goal

Add Grid-owned group selection and batch element actions to the desktop feed.
Selection must feel spatial and visual, not list-like: the user selects elements in
the masonry surface and acts on the selected set from a bottom floating action
commands row.

## Scope

In scope:

- `Shift+click` toggles individual elements in the current Grid.
- `Cmd+click` opens the element in a new tab and `Cmd+Shift+click` in a new
  window, in a tab's page (решение пользователя 02.12.2026, отменяет решение
  06.11.2026, по которому `Cmd+click` выделял: вкладки Mine устроены как в
  браузере, а для выделения есть `Shift+click`; SPEC_TABS.md, В82). With a
  selection made, `Cmd+click` opens the tab and leaves the selection as it is.
  A page without tabs (a dev route) keeps `Cmd+click` as a toggle.
- Empty-area pointer drag draws a marquee rectangle and selects every committed
  element that intersects it. With `Shift` held the rectangle starts anywhere in
  the feed, over an element too (решение пользователя 29.12.2026).
- Selected elements get a strong monochrome selected frame.
- Dragging a selected element drags the whole selected set.
- Dropping selected elements on a channel connects every dragged element to that
  channel.
- The selection commands row takes over the chrome content segment while one or more elements are selected.
- Batch actions: close selection, `Connect`, collection-scoped `Disconnect`,
  `Merge`, `Delete`.
- `Cmd+A` selects every element of the feed («Select All»).

Out of scope for the first implementation:

- Keyboard-only range extension.
- Cross-channel persistent selection.
- Selecting skeleton/provisional elements.
- Batch actions in Detail or non-Grid surfaces.

## Ownership

Grid owns selection state:

```ts
type GroupSelectionState = {
  selectedSlugs: Set<string>;
  marqueeSelection: MarqueeSelection | null;
};
```

`Element` does not own selection and does not query DOM selection state. Grid
derives `isSelected` from `selectedSlugs.has(element.slug)` and marks GridItem
with `data-feed-grid-item-selected="true"`.

All selection operations use stable element `slug` identity. Marquee selection
uses `layout.positions`; never `getBoundingClientRect()`, DOM order, or array
index math as source of truth.

## Pointer Selection

### Plain Click

Plain click without modifiers opens Detail only when no group selection is
active. If `selectedSlugs.size > 0`, plain click on a committed element becomes a
selection toggle for that element and must not open Detail:

- not selected -> add to `selectedSlugs`;
- selected -> remove from `selectedSlugs`.

If the user opens Detail from a non-selection state, any stale selection must be
cleared before Detail becomes interactive.

### Modified Click

`Shift+click` on a committed element toggles only that element (and
`Cmd+click` where the page has no tabs to open):

- not selected -> add to `selectedSlugs`;
- selected -> remove from `selectedSlugs`.

Modified click prevents the normal Detail open action.

If toggling removes the last selected element, `selectedSlugs` becomes empty and
the selection commands row disappears.

`Cmd+Shift+click` is no selection gesture: in a tab's page it opens a new
window (SPEC_TABS.md, В82).

### Marquee Drag

Empty-area primary-button drag starts marquee selection. Empty area means the
pointer target is not an element, button, input, link, menu item, or editable
surface.

While dragging:

- Grid draws an axis-aligned marquee rectangle in masonry layout coordinates;
- the rectangle becomes active only after a small drag threshold;
- every committed element whose layout rectangle intersects the marquee rectangle
  is selected;
- the current selected set is replaced by the current marquee intersection.

Elements are selected by rectangle intersection, not by center point containment.

### Marquee With Shift

With `Shift` held a primary-button drag starts the marquee from any place of the
feed: the empty area, an element, its picture and its buttons (решение
пользователя 29.12.2026). `Shift` means selecting, as in `Shift+click`, so the
press never picks the element up for a drag.

- The press alone changes nothing. Below the drag threshold it stays
  `Shift+click`; on the empty area it leaves the selection as it is.
- Past the threshold the pointer is captured and the drag is the marquee above,
  with its edge autoscroll. Letting go of `Shift` on the way does not end it.
- The elements selected before the drag stay selected and the rectangle adds to
  them, as `Shift+click` adds to a selection. An element the rectangle leaves
  again returns to what it was before the drag.
- The click of the release opens nothing and presses no button under it.
- `Cmd`, `Option` or `Control` held with `Shift` starts no marquee.
- A text field inside the feed keeps its own `Shift` drag.

### Marquee Edge Autoscroll

Selection is not limited to what is on screen when the drag starts. Holding an
active marquee drag inside the top or bottom edge band of the Grid scrollport
pulls the feed in that direction and keeps extending the rectangle.

- The edge band is `56px` deep, measured from the scrollport edge.
- Speed ramps from `160px/s` at the outer boundary of the band to `1800px/s` at
  the scrollport edge, by depth into the band.
- A pointer past the scrollport edge keeps the maximum speed instead of losing
  the pull, so a drag that leaves the window still scrolls.
- Autoscroll runs only while the marquee is `active`; a drag below the
  threshold never scrolls.
- Pointer events stop arriving while the pointer is held still, so each frame
  scrolls the port, recomputes the marquee point from the unchanged client
  position, and reselects. The rectangle therefore grows by exactly the
  scrolled distance.
- Scrolling stops at the ends of the feed; it never extends beyond
  `scrollHeight - clientHeight` or above zero.
- Selection during autoscroll obeys the same rule as during pointer movement:
  every committed element intersecting the rectangle is selected, and elements that
  become render-ready as they scroll into the runway participate.

## State Reset

Selection is cleared when:

- current channel/tag changes;
- vault route changes or a fresh vault is opened;
- selected elements disappear from the current `elements` list;
- user presses `Escape` while Grid selection is active;
- user performs a primary click on empty Grid space without crossing the
  marquee drag threshold;
- a batch `Delete` or collection-scoped `Disconnect` completes successfully;
- plain click opens Detail from a non-selection state;
- Detail opens from another surface such as Sidebar previews, related notes or
  external App-level navigation.

Selection is preserved when:

- `Connect` menu opens and closes without applying changes;
- pointer hover moves between elements;
- keyboard focus moves through the Grid;
- `Cmd+K` opens an element overflow menu or the selected-element batch menu.

When selection starts while the main search input is focused, Grid notifies App
to release search keyboard ownership. Empty main search chrome closes; a
non-empty search query/filter stays active, but `Escape` now clears selection
instead of first blurring or closing the search input.

Keyboard focus, pointer hover, pinned `Cmd+K` menu anchor, and group selection
are separate states. An element can be focused, hovered, pinned, selected, or any
compatible combination of those states.

While `selectedSlugs.size > 0`, Grid suppresses feed element hover actions for all
elements: `ElementHoverMenu` does not receive CSS `group-hover` affordances and hidden
action layers stay non-interactive. Batch actions are exposed through the
selection commands row for pointer users and through a focused-element
`Cmd+K` batch menu for keyboard users.

### Keyboard Selection

When Grid keyboard focus is active:

- `Shift+Enter` toggles the focused committed element in `selectedSlugs`;
- after `selectedSlugs.size > 0`, plain `Enter` also toggles the focused element
  instead of opening Detail;
- the macOS `Delete` key (`⌫`, DOM `Backspace`) opens the batch delete window
  for the whole selected set, with one selected element the element's own
  `Delete element?` (раздел «Batch Delete», «Точки входа»); it never deletes
  without confirmation;
- arrow keys continue to move Grid focus by `layout.positions`;
- `Cmd+K` opens a contextual batch menu that comes out of the focused element's
  `⌘K` badge at the top right (решение пользователя 05.11.2026;
  SPEC_ELEMENT_STATES.md, С8.8).

When group selection is active, `Enter` must stay inside selection mode even if
the browser's DOM focus and Grid's interaction focus diverge:

- if the current interaction mode is keyboard, `Enter` toggles Grid
  `focusedSlug`; stale DOM focus on another element must be ignored;
- if the current interaction mode is pointer and the keyboard event target is a
  committed feed element, `Enter` toggles that element;
- if focus is on passive Grid/body space and the pointer is hovering a
  committed element, `Enter` toggles the pointer-hovered element;
- `Enter` must not fall through to `Element` activation and must not open Detail
  while `selectedSlugs.size > 0`.

The contextual batch menu is not the normal single-element menu. It shows a muted
count header (`1 элемент`, `2 элемента`, `5 элементов`) and only batch actions:

- `Connect` opens the existing `BatchCollectionPicker`;
- `Disconnect` appears only when `currentTag` exists and removes all selected
  elements from that current collection;
- `Merge` appears only when at least two elements are selected and opens the
  reorder-first merge dialog from [SPEC_ELEMENT_MERGE.md](SPEC_ELEMENT_MERGE.md);
- `Delete` calls `requestDeleteSelection()` (раздел «Batch Delete», «Точки входа»).

The order, the groups and the icons of the batch menu are those of every menu
([SPEC_MENU_WINDOW.md](SPEC_MENU_WINDOW.md), 2.3).

`Source`, `Rename`, `Reveal`, `Copy Path`, single-element collection actions and
other single-element actions are not present in this focused-element batch menu. This
keeps keyboard batch actions local to the active element while the count header
makes the selected-set scope explicit.

### Select All

`Cmd+A` выделяет все элементы места, которое показывает лента: всех элементов,
коллекции или автора (решение пользователя 28.12.2026; раньше сочетание
относилось к «Out of scope»).

- Лента берёт сочетание, когда она слышит клавиши (`feedHearsKeys`): фокус не в
  поле, меню или диалоге, элемент не открыт, окно поиска закрыто, фокус не в
  боковом меню. В поле и в редакторе заметки `Cmd+A` выделяет текст, как раньше.
- Сочетание первым получает меню Edit, поэтому путь к ленте идёт через пункт
  `Select All` (SPEC_EDITING.md, Л12). Пункт меню делает то же, что клавиши.
- Загруженные элементы выделяются сразу. Остаток ленты читается одним чтением
  (`onLoadMoreElements({ rest: true })`), и пришедшие элементы выделяются тоже.
  Групповые действия поэтому получают весь список.
- Любой другой выбор во время чтения (щелчок по элементу, рамка, Escape, другое
  место) отменяет добор: пришедшие элементы не выделяются. Элемент, сохранённый
  после того как лента прочитана целиком, в выделение не попадает.

## Right-click on a Selection

Right-click follows the same scope rule as `Cmd+K`, so the pointer path cannot
act on less than the user sees selected.

- right-clicking an element whose slug is in `selectedSlugs` opens a selection
  context menu carrying the same commands as the focused-element batch menu: count
  header, `Connect`, `Disconnect` (only with `currentTag`), `Merge` (only from
  two elements) and `Delete`. Every command applies to all selected elements, never to
  the clicked element alone;
- right-clicking an element outside the selection opens the ordinary single-element
  menu and leaves `selectedSlugs` untouched, so an accidental right-click never
  silently drops a selection;
- `Reveal in Finder`, `Copy Path`, `Rename…` and `Source` are absent from the
  selection menu rather than disabled: each addresses exactly one file or one
  URL, so on a selection they would either pick an element silently or open a window
  per element;
- the delete confirmation is the one batch delete window mounted by the grid,
  not by the menu content, which unmounts as soon as the menu closes; the
  focused-element batch menu (`Cmd+K`) mounts no window of its own either.

Both entry points read their state through one hook, so the two menus cannot
drift apart in what a batch command does.

## Selected Element Visual

> Заменено требованием С2 в [SPEC_ELEMENT_STATES.md](SPEC_ELEMENT_STATES.md)
> (реализовано 28.09.2026): рамки снаружи элемента больше нет, выделение
> получает затенение картинки и яркую границу `--feed-selection-frame` по
> собственному краю элемента. Ниже описана прежняя реализация, до 28.09.2026.

Selected elements use a strong monochrome frame, not the blue system selection
color.

Visual contract:

- the frame is individual per selected element, not a rectangle around the whole
  selected area;
- frame color is white in dark theme and black in light theme;
- frame thickness is `2px`;
- frame is outside the element, with a `1px` gap between element edge and frame;
- frame has no corner radius;
- no glow, shadow, blur, gradient, or colored outline;
- selected frame is the primary visual signal and must read stronger than
  hover/focus.

Implementation contract:

- GridItem receives `data-feed-grid-item-selected="true"`;
- selected frame is rendered by GridItem as a sibling overlay outside the
  clipped element layer, not by FeedElement;
- overlay is `pointer-events: none` and does not affect masonry layout;
- the ring sits on the element's edge, and one measurement serves twice: its own
  thickness, and how far the selected element grows outward to make room for it.
  Nothing inside the element moves or is covered when it is selected:

```css
[data-feed-grid-selection-frame] {
  position: absolute;
  inset: calc(-1 * var(--feed-selection-ring));
  box-shadow: inset 0 0 0 var(--feed-selection-ring) var(--feed-selection-frame);
  border-radius: calc(var(--radius-element) + var(--feed-selection-ring));
}
```

Rounding follows the element's own, widened by the growth, so the corner arc is
the ring's colour the whole way round. A fixed `border-radius: 0` used to cut a
square across a rounded element, and the ring — 2px thick, standing 3px off the
edge — read as a separate object laid on top of the element rather than as its
selected state (29.08.2026).

Tokens:

```css
:root {
  /* thickness and outward growth are the same value */
  --feed-selection-ring: 1px;
  --feed-selection-frame: oklch(0.145 0 0);
}

:root[data-theme="dark"] {
  --feed-selection-frame: oklch(0.985 0 0);
}
```

The selected frame layer must render above media wash and hover overlays. It may
render above the `Cmd+K` badge because the ring sits on the element's edge and does
not reach the badge at `right-2 top-2`. Contract — `src/lib/selectionRing.test.ts`.

## Marquee Visual

The drag marquee is a temporary Grid-owned overlay rendered inside
`data-grid-layout`.

Visual contract:

- no corner radius;
- `pointer-events: none`;
- fill uses the design-system surface +2 token: `--active`;
- border uses the next surface/border token: `--border`;
- implementation may use `color-mix(in oklch, var(--active) 72%, transparent)`
  for fill readability, but the source value must remain `--active`;
- no glow, blur, gradient, shadow, or color outside the monochrome system.

CSS contract:

```css
[data-feed-grid-marquee-selection] {
  position: absolute;
  border: 1px solid var(--border);
  background: color-mix(in oklch, var(--active) 72%, transparent);
  border-radius: 0;
  pointer-events: none;
}
```

## Group Drag To Channels

When `selectedSlugs.size > 0` and the user starts drag from a selected
committed element, the drag becomes a group element drag.

Payload contract:

- `Element` remains the draggable surface, but the dnd payload includes
  `dragSlugs` for the whole selected set;
- the element under the pointer is the first/front element in `dragElements`;
- the rest of `dragElements` follow the current Grid `elements` order, deduped by
  slug;
- if the pointer starts drag from a non-selected element, the operation is a
  normal single-element drag and any old selection is cleared on drag start;
- Detail drags and media/text-selection drags keep their existing single-item
  payload contracts.

Drop behavior:

- dropping a group element drag on `tag:<channel>` connects every `dragSlugs`
  entry to that channel in one batch operation;
- dropping on `Everything` is not a connect target;
- dropping on `create-channel` opens the existing create-channel flow and, once
  the channel is created, connects every dragged slug to the new channel;
- the operation is idempotent: elements already connected to the channel do not
  create duplicate membership or visible errors;
- Grid element order and sidebar taxonomy order must not reflow during the
  optimistic drag/drop interaction.

During group drag:

- real masonry elements do not move and do not reflow;
- the bottom action island is hidden/inert while an element drag is active;
- hover, focus and `Cmd+K` affordances do not become the primary visual signal;
- sidebar channel rows still use the normal drop-hover row state.

## Drag Stack Preview

Group drag uses a macOS-style element stack preview, not a single-element preview.

Visual contract:

- the front layer is the element where drag started;
- every visible layer is a real frozen element preview from the selected set, not
  an empty plate;
- up to four selected elements are shown; if more elements are selected, payload
  still includes all elements and the preview adds a count badge with the full
  dragged count;
- visible layers use read-only previews, not interactive `Element`: no hover menu,
  no playback, no selection frame, no `Cmd+K` badge;
- no layer uses `scale(...)`;
- front layer is not transformed; back layers use integer-pixel offsets and
  small rotations only;
- depth comes from real element occlusion, slight flocking angles and existing
  element frame/shadow;
- no new corner radius is introduced.

Layer transforms:

| Layer | Transform |
|---|---|
| 0 front | no transform |
| 1 element | `translate3d(-6px, -6px, 0) rotate(-0.9deg)` |
| 2 element | `translate3d(7px, -11px, 0) rotate(0.75deg)` |
| 3 element | `translate3d(-2px, -16px, 0) rotate(-0.45deg)` |

Forbidden in stack layers:

- `scale(...)`;
- fractional pixel offsets.
- interactive `Element` surfaces or controls.

Implementation markers:

- stack root: `data-feed-drag-stack`;
- root count attributes:
  `data-feed-drag-stack-count` and `data-feed-drag-stack-visible-count`;
- each layer: `data-feed-drag-stack-layer` with
  `data-feed-drag-stack-layer-index`.
- front real element wrapper: `data-feed-drag-stack-front`;
- visible element preview wrapper: `data-feed-drag-stack-element`;
- overflow badge for hidden dragged items:
  `data-feed-drag-stack-count-badge`.

## Selection Commands Row

**Superseded 23.08.2026, corrected 26.08.2026:** the bottom floating action
island is removed. The selection's commands live in the secondary chrome row
(`MainSecondaryTopBar`) as a layer while a selection exists — the same
layer-swap language the open-element states use. The row's surface does not
change: a selection swaps the half's content, and every control on the layer
computes its fill from the surface it stands on (relative elevation,
DESIGN_SYSTEM.md), so nothing shifts colour on activation.

The layer occupies the **content segment only**: it replaces that half's
ordinary content — the element count and the view switch. The sidebar segment
keeps its stats; the commands sit over the feed they act on, not over the
collections list.

Ownership and mechanics:

- selection state and every handler stay owned by Grid; only presentation
  moved. Grid portals `GroupSelectionCommands` into a host slot the row
  exposes (`createPortal`); without a host (unit renders) the commands mount
  in place;
- the host slot stays mounted so the portal target exists before the first
  selected element;
- hidden while an element drag is active, so the stack preview/drop operation is
  the only primary drag affordance;
- the error line anchored under the row says only why the selection's
  collections could not be read for `Connect`; a Connect or Disconnect that
  failed is the tab's notice, because the menu that made it may be closed by
  then (SPEC_DEEP_AUDIT.md, Н11, Е6.1; DESIGN_SYSTEM.md, «Сбой после закрытия
  окна»); ошибка удаления сюда не попадает: её показывает окно удаления
  (раздел «Batch Delete»), потому что строку под рядом закрывает затемнение
  окна;
- the row, the ⌘K menu and the right-click menu share one hook
  `useGroupSelectionMenuActions`: the same optimistic collection lookup and
  the same batch command;
- при сужении ряда первым обрезается счётчик, команды сохраняют размер; ряд
  прокручивается по горизонтали, только когда не помещаются сами команды.

Layout order (выравнивание вправо по решению пользователя 05.10.2026; до
этого команды шли сразу за счётчиком, а справа стоял только крестик):

- счётчик слева: `font-mono text-sm text-muted-foreground`,
  `{n} element(s) selected` (English plural helper
  `selectedElementCountLabel`, not string concatenation); он занимает место
  между краем и командами и обрезается (`w-0 min-w-0 flex-1 truncate`);
- команды справа, в одной `ChromeActions` (`data-feed-selection-actions`)
  вместе с крестиком, по правилу «Иконочные кнопки хрома» (DESIGN_SYSTEM.md),
  как меню и закрытие открытого элемента: между кнопками `4px` (`gap-1`), от
  края окна до подсветки крестика `8px` (`--chrome-edge-pad`); у самого
  ряда только левый отступ `--main-secondary-pad-x`;
- последним стоит крестик `Clear selection`: `ChromeCloseButton`
  (`Button variant="chrome" size="chrome-icon"`), подсветка `24×24` при
  наведении, подсказка с `Esc`;
- порядок клавиатуры: команды слева направо, затем крестик.

Direct action buttons use standard design-system `Button` variants, whose
fills compute from the row's own surface (relative elevation — no hand-picked
colors). `Connect`, `Disconnect` and `Merge` use `variant="default"`
(`Disconnect` keeps `text-detach`); `Delete` uses `variant="destructive"`.

| Action | Availability | Behavior |
|---|---|---|
| `Connect` | always enabled when at least one element is selected | Opens batch collection picker for selected elements. |
| `Disconnect` | visible only when `currentTag` is present | Removes all selected elements from the current collection. |
| `Merge` | visible only when at least two elements are selected | Opens the merge reorder dialog, then one backend merge command creates one new element and removes the selected sources. |
| `Delete` | always enabled when at least one element is selected | При двух и более выделенных открывает одно окно группового удаления (раздел «Batch Delete»); при одном открывает окно `Delete element?` этого элемента. |

The bottom action bar narrows to the selection's commands at the same time:
navigation and `Focus` entries leave, a pressable `Clear selection esc`
arrives ([SPEC_KEYBOARD.md](SPEC_KEYBOARD.md)).

## Batch Delete

Решение пользователя 11.10.2026: полная версия вместо временной, одно окно,
поведение как у удаления одного элемента (`Delete element?`,
[SPEC_INTEGRATION.md](SPEC_INTEGRATION.md), «Поведение delete_element»).
Реализовано 11.10.2026 в Phase 45 ([PLAN.md](PLAN.md), этапы 45.7 и 45.8);
контракт команд в SPEC_INTEGRATION.md, «Поведение batch delete». Тексты окна в
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), «Окна», «Тексты окон».

### Что было (проверка по коду 11.10.2026)

- `delete_elements(slugs)` в `src-tauri/src/commands/elements.rs` удаляет только
  `.md` выбранных элементов и никогда не трогает медиа, а удаление одного
  элемента предлагает удалить медиа, которыми пользуется только он.
- Один выделенный элемент по Backspace идёт групповым путём и теряет это
  предложение.
- Окно существует в трёх экземплярах: `DeleteSelectedElementsDialog` у Grid (меню
  правого щелчка и Backspace), он же в `GroupSelectionElementMenu` (меню ⌘K) и
  отдельная копия разметки в `GroupSelectionCommands` (кнопка ряда команд).
  Копия в ряду при сбое остаётся открытой, а ошибку пишет строкой под рядом,
  за затемнением окна.

### Точки входа

Кнопка `Delete` ряда команд, пункт `Delete` меню ⌘K, пункт `Delete` меню
правого щелчка и Backspace (`delete-selection`) вызывают одну функцию Grid
`requestDeleteSelection()`:

- выделен один элемент: вызывается `onRequestDelete(slug)`, то есть окно
  `Delete element?` с его планом, как у пункта `Delete` самого элемента.
  Выделение очищается само, когда удалённый элемент уходит из ленты
  (правило «disappearing selected elements are removed from selection»);
- выделено два и более: открывается окно группового удаления.

Окно группового удаления одно: `DeleteSelectedElementsDialog`, один экземпляр у
Grid (`DeleteSelectionWindow`, новый на каждый запрос). Своё окно в
`GroupSelectionCommands` и экземпляр в `GroupSelectionElementMenu` удалены
11.10.2026; меню и ряд только вызывают `requestDeleteSelection()`.

### План

Бэкенд строит общий план всего выделения, как `prepare_delete_element` для
одного элемента: из индекса, без чтения заметок с диска (решение пользователя
11.10.2026: окно ждёт план и открывается сразу в своей ширине).

```rust
#[derive(Serialize, specta::Type)]
pub struct DeleteElementsPlan {
    /// Выбранные элементы, которые есть в индексе, по алфавиту, без повторов.
    pub slugs: Vec<String>,
    /// `{slug}.md` в том же порядке.
    pub markdown_files: Vec<String>,
    /// Медиа, которыми после удаления всего выделения не пользуется ни одна
    /// заметка; каждый файл один раз; `referenced_by` это выбранные
    /// элементы, которые им пользуются.
    pub unused_media: Vec<DeleteElementMedia>,
    /// Медиа выбранных элементов, которыми пользуется хотя бы одна
    /// невыбранная заметка; `referenced_by` это невыбранные заметки.
    pub shared_media: Vec<DeleteElementMedia>,
}

#[derive(Serialize, specta::Type)]
pub struct DeleteElementsOutcome {
    /// Сколько строк индекса ушло вместе с файлами.
    pub removed: usize,
    /// Медиа выделения, которые удаление оставило, потому что ими пользуется
    /// невыбранная заметка по индексу или по сверке с диском; как
    /// `DeleteElementOutcome::kept_media`. Предложенные окном среди них
    /// выбирает окно (`keptOfferedMedia`). Заполняется только при
    /// `delete_unused_media = true`.
    pub kept_media: Vec<DeleteElementMedia>,
}
```

`prepare_delete_elements(slugs) -> Result<DeleteElementsPlan, CommandError>`:

1. Медиа каждого выбранного элемента собираются тем же сборщиком, что у одного
   элемента (`collect_delete_media_for_element`), и объединяются по абсолютному
   пути.
2. Кто ещё пользуется файлом, читается из индекса так же, как у одного
   элемента (`list_note_file_mentions`), но исключаются все выбранные
   элементы, а не один: функция принимает множество исключаемых имён.
3. Выбранного элемента нет в индексе: он не попадает в `slugs` (его уже
   удалили); отказа нет. Окно считает элементы по `plan.slugs.length`.

Примеры:

- один выбранный элемент, его картинкой больше никто не пользуется: картинка
  в `unused_media`;
- два выбранных элемента с одной картинкой, невыбранные ею не пользуются:
  картинка в `unused_media` один раз;
- выбранный элемент и невыбранная статья с одной картинкой: картинка в
  `shared_media` и остаётся на диске.

### Удаление

`delete_elements(slugs, delete_unused_media: bool) -> Result<DeleteElementsOutcome,
CommandError>`, одна команда вне потока интерфейса:

1. План строится заново из индекса по тем же правилам; медиа, которые он
   называет неиспользуемыми, сверяются с заметками на диске
   (`media_users_on_disk`, пропуская все выбранные `.md`); файл, которым
   пользуется заметка на диске, переходит в `kept_media` и остаётся. Так же
   поступает удаление одного элемента (`build_delete_element_plan`). Окно
   передаёт `offered_media`, и уходят ровно показанные им файлы: файл,
   ставший ненужным, пока окно было открыто, остаётся на месте (решение
   пользователя 13.10.2026, SPEC_DEEP_AUDIT.md, Е1.12).
2. `delete_unused_media = false`: медиа не трогаются, разбор ссылок всего
   пространства не выполняется (быстрый путь `delete_elements_inner`, прежде
   единственный путь временной версии).
3. Все `.md` выбранных элементов и подходящие медиа уходят в Корзину одной
   `StagedSourceMutation` с подавлением наблюдателя; строки индекса
   удаляются в той же фиксации. Сбой откатывает пакет целиком: ни один файл
   не тронут.
4. После фиксации убираются превью и звук статей удалённых элементов.
5. Удаление одного элемента с `Keep media` по-прежнему идёт через
   `delete_elements_inner` с одним именем и `delete_unused_media = false`.

### Окно

`DeleteSelectedElementsDialog` повторяет `DeleteElementDialog` и берёт у него части:
сетку превью медиа (`DeleteMediaPreviewGrid`; постер видео берётся у первого
элемента из `referenced_by`), счёт файлов и уведомление `Media kept`
(`DeleteKeptMediaNotice`, `keptOfferedMedia`). Общие части, вместе с
описанием окна `deleteWindowDescription`, живут в одном модуле
`src/components/DeleteWindowParts.tsx`, копий разметки нет.

- Заголовок `Delete selected elements?`.
- Окно ждёт план и открывается сразу в своей ширине: без медиа к удалению
  `question`, с ними `content`; состояния «проверяем» нет.
- Описание по плану, формулировки в DESIGN_SYSTEM.md, «Тексты окон». Ошибка
  плана: `Could not prepare delete plan: {error}`, `Delete` недоступна.
- Кнопки: `Cancel`; `Keep media` (`secondary`, только при `unused_media`);
  `Delete` (`destructive`). `Delete` удаляет элементы и `unused_media`,
  `Keep media` только элементы. `shared_media` к удалению не предлагается
  никогда.
- После нажатия окно остаётся открытым до ответа команды, нажатая кнопка
  показывает `Deleting…`, остальные недоступны. Групповое удаление одним
  атомарным пакетом может идти долго, поэтому ход держит окно; в этом его
  отличие от `Delete element?`, которое закрывается сразу.
- Сбой: окно остаётся открытым, ошибка строкой `MODAL_ERROR_CLASS` над
  кнопками, ничего не удалено, выделение сохраняется.
- Успех: окно закрывается, выделение очищается, лента сохраняет место по
  якорю (ниже). Непустой `kept_media` показывает уведомление `Media kept`
  этой вкладки, как после удаления одного элемента.

### Решения реализации (11.10.2026)

Решения, которых не было в документах, приняты при реализации этапов 45.7 и
45.8 как самые осторожные; пользователь их не утверждал.

- `kept_media` собирается, как у одного элемента: все медиа выделения, которые
  остались, потому что ими пользуется заметка вне выделения. Бэкенд не знает,
  что показывало окно; окно само выбирает из них предложенные
  (`keptOfferedMedia`), и уведомление называет только их.
- `Delete` передаёт `deleteUnusedMedia = true`, только когда окно предлагает
  медиа. Без предложенных медиа идёт быстрый путь без разбора ссылок, как у
  `Delete element?`: удаление не трогает файлы, которых окно не показывало.
- Окно удаляет элементы своего плана (`plan.slugs`), а не выделение целиком:
  элемент, которого уже нет в индексе, окно не считало и не удаляет.
- Все выбранные элементы исчезли из индекса до чтения плана: описание
  `The selected elements are no longer in the space.`, `Delete` недоступна,
  окно закрывает `Cancel`.
- В плане остался один элемент: формы единственного числа
  (`1 element goes to the Trash.`, `with it`, `this element`).
- Пока пакет идёт, Escape окно не закрывает; `Keep media` тоже показывает
  `Deleting…`, когда нажата она.
- Открытый элемент закрывается после успешного удаления и только если он
  был в выделении; при сбое он остаётся открытым, как и выделение.
- Окно создаётся заново на каждый запрос (ключ по номеру запроса), поэтому
  новое окно никогда не показывает план прошлого; закрытое окно хранит свой
  план, пока уходит.

### Место ленты после удаления

After a successful delete, Grid must preserve the user's approximate viewport
instead of keeping the old absolute `scrollTop`. The source of truth is the
previous `layout.positions`: Grid captures a surviving element near the viewport
top before the element list changes, carries that anchor across the new layout
generation, and restores the same viewport offset only after the anchor element is
committed in the reflowed masonry layout. Pending delete anchoring suppresses
stale keyboard-focus autoscroll, so an old focused element cannot pull the feed
away from the user's current reading position.

## Batch Connect

Batch Connect uses `BatchCollectionPicker` from the same
`src/components/CollectionPicker.tsx` implementation family as existing
single-element `Connect`. It must inherit the same search input, active row,
right action slot, hover outline and keyboard/pointer conflict contract.
Batch mode intentionally has only binary membership behavior:

- all selected elements connected to channel -> row action is `Disconnect`;
- at least one selected element not connected to channel -> row action is
  `Connect`.

The picker must not render selected-element membership counts like `1/3` or
`2/3`; partial membership is not a separate visible state.

Toggling a channel applies to all selected elements:

- from partial/none -> connect all selected elements to the channel;
- from all connected -> disconnect all selected elements from the channel.

The visible channel order must match sidebar taxonomy order exactly. Realtime
membership updates must not reorder rows while the picker is open.

The row label/state update is local and optimistic. The picker must switch
`Connect`/`Disconnect` before the filesystem mutation or snapshot refresh
starts; persistence runs after the UI update, and App refreshes grid/taxonomy/
previews through the coalesced refresh queue instead of blocking the open menu
with `reloadAllSnapshots()`.

All the selected elements change in one backend command,
`set_elements_membership(slugs, tag, connected)` (`commands/tags.rs`): one
source mutation, every element or none. An element already as asked is not written,
an element whose file is gone is skipped, connecting needs the collection's page
(SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7), and one element that cannot take the
change refuses the whole batch with nothing written. A batch that was not made
answers `false`: the picker takes back the state it showed, the lookup is read
again, and the tab's notice says `Could not connect {N} elements` or `Could not
disconnect {N} elements` with `Nothing changed.` and the reason
(SPEC_DEEP_AUDIT.md, Е6.1). Before 13.10.2026 App called `addTag` or
`removeTag` element after element: a failure in the middle left the first elements
changed, and the reason went to the console only. A drop of several elements on a
collection uses the same command.

## Collection-Scoped Disconnect

`Disconnect` is only available inside a concrete collection route
(`currentTag` exists).

The operation removes every selected element from that current collection and then
clears selection, only after the command answered that it was made: a
Disconnect that was not made keeps the selection, to be tried again, and the
tab's notice says why (SPEC_DEEP_AUDIT.md, Е6.1; before 13.10.2026 the
selection was cleared on the press, and the error line had nothing left to
stand under). If a selected element is not in the current collection because of
a stale UI snapshot, the operation skips it without failing the whole batch.

## Testing Requirements

Frontend tests must cover:

- `Shift+click` adds and removes individual selected elements without opening Detail;
- in a tab's page `Cmd+click` opens a new tab and `Cmd+Shift+click` a new window,
  with and without a selection, and the selection stays as it is;
- `Shift+Enter` toggles the keyboard-focused element;
- plain `Enter` toggles the keyboard-focused element while `selectedSlugs.size > 0`;
- while `selectedSlugs.size > 0`, plain `Enter` ignores stale DOM element focus in
  keyboard mode, toggles the Grid-focused element and does not open Detail;
- while `selectedSlugs.size > 0`, plain `Enter` can also toggle a committed
  pointer-hovered or DOM-focused feed element in pointer mode;
- `Cmd+K` opens the focused-element batch menu with count header, `Connect`,
  collection-scoped `Disconnect` outside Everything and `Delete`;
- plain element click toggles selection instead of opening Detail while
  `selectedSlugs.size > 0`;
- empty-area marquee drag renders `data-feed-grid-marquee-selection`;
- marquee selection selects every committed element whose `layout.positions`
  rectangle intersects the marquee rectangle;
- a `Shift` drag from an element draws the marquee, adds to the selection, drags
  no element and opens nothing on release; a `Shift` press without a drag stays
  `Shift+click`;
- a marquee drag held inside the bottom edge band scrolls the feed while the
  pointer stays still, and the rectangle grows by the scrolled distance;
- autoscroll speed is zero away from the edge bands, ramps with depth, and
  keeps its maximum past the scrollport edge;
- changing channel clears selection;
- disappearing selected elements are removed from selection;
- `Escape` clears selection before other Grid escape behavior;
- selected GridItem renders `data-feed-grid-item-selected` and selection frame;
- active group selection suppresses element hover action buttons on selected and
  unselected elements;
- bottom island appears/disappears based on count;
- Russian pluralization for `1`, `2`, `5`, `21`, `25`;
- `Disconnect` only appears when `currentTag` exists and is absent in
  Everything;
- `Merge` appears in the bottom island and focused-element batch menu only when
  two or more elements are selected;
- `Merge` opens the reorder-first merge dialog from
  [SPEC_ELEMENT_MERGE.md](SPEC_ELEMENT_MERGE.md);
- кнопка ряда, пункт меню ⌘K, пункт меню правого щелчка и Backspace открывают
  один и тот же экземпляр `DeleteSelectedElementsDialog`; при одном выделенном
  элементе все четыре открывают `Delete element?` этого элемента;
- окно без медиа к удалению: ширина `question`, кнопки `Cancel` и `Delete`;
  с медиа: ширина `content`, превью, `Keep media`; общие медиа к удалению не
  предлагаются;
- `Delete` передаёт `deleteUnusedMedia = true`, когда окно предлагает медиа, и
  `false` без них (раздел «Решения реализации»); `Keep media` передаёт `false`;
- пока команда идёт, окно открыто и показывает `Deleting…`; сбой оставляет окно
  открытым с ошибкой в окне и выделение целым;
- непустой `kept_media` показывает уведомление `Media kept`;
- Disconnect ряда команд, меню ⌘K и правого щелчка ждёт ответа: сделанный
  снимает выделение, несделанный оставляет его (`GroupSelectionCommands.test.tsx`);
- Connect и Disconnect выделения идут одной командой `setElementsMembership`, а
  сбой показывает уведомление вкладки (`App.test.tsx`); строка выбора
  коллекций выделения после ответа `false` возвращается к прежнему виду
  (`CollectionPicker.test.tsx`).

Rust tests (`commands/elements.rs`) must cover `prepare_delete_elements` and
`delete_elements`:

- медиа, общее только внутри выделения, попадает в `unused_media` один раз и
  удаляется при `delete_unused_media = true`;
- медиа, которым пользуется невыбранная заметка в индексе, попадает в
  `shared_media` и остаётся;
- медиа, которым по индексу никто не пользуется, а по диску пользуется
  невыбранная заметка, остаётся и возвращается в `kept_media`;
- `delete_unused_media = false` оставляет все медиа;
- выбранного элемента нет в индексе: план его пропускает, удаление остальных
  проходит;
- сбой одного файла откатывает пакет целиком;
- раскладка `Elements/` и `Media/` и плоское пространство.
- deleting elements preserves the viewport anchor after masonry reflow, including
  when removed elements are scattered above and below the current viewport;
- stale keyboard focus does not override delete scroll anchoring;
- selected-element draggable data exposes the whole selected group as
  `data-feed-element-drag-count`/`data-feed-element-drag-slugs`;
- element drag hides the bottom action island without clearing selected frames;
- group drag stack renders at most four real frozen element-preview layers;
- stack layers use no `scale(...)`, front layer has no transform, back layers
  use only integer `translate3d(...)` plus small `rotate(...)`;
- stack preview shows an overflow count badge when selected count exceeds the
  visible layer cap;
- group drop on a channel applies connect to all dragged slugs;
- group drop on create-channel carries all dragged slugs into the channel
  creation flow;
- sidebar channel hover/drop target is resolved from the actual
  `[data-sidebar-row]` under the pointer, not only from cached droppable rects;
- selection visual coexists with keyboard focus and `Cmd+K` pinned menu anchor.

Manual QA must cover:

- marquee selection across uneven masonry element heights;
- marquee selection on empty spaces between columns and rows;
- edge autoscroll over a feed longer than several screens, including selection
  of elements that were not rendered when the drag started;
- edge autoscroll stopping cleanly at the top and bottom of the feed;
- dark and light theme selected frames;
- selection frame on image, video, article and mixed media elements;
- bottom island does not overlap open popovers/menus;
- real vault batch connect/remove/delete with Obsidian `Mine Collections`
  wikilinks.
