# SPEC: Grid Layout Readiness

**Состояние:** реализовано (Phase C8); в продукте раскладку ведёт детерминированная раскладка Phase 11, документ остаётся контрактом приёмки и диагностики. Источник: строка «Status» ниже. **Сверка с кодом:** 17.11.2026: запуск всех браузерных проверок до конца по `scripts/browser-audits.mjs` и `scripts/browser-audit-runner.mjs`; 15.11.2026: существование названных файлов.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_GRID.md](SPEC_GRID.md) | [SPEC_FEED_SCROLL_PERFORMANCE.md](SPEC_FEED_SCROLL_PERFORMANCE.md) | [AUDIT_PERFORMANCE.md](AUDIT_PERFORMANCE.md)

Status: implemented as Phase C8 and superseded in production by Phase 11
deterministic layout. This document remains as the historical readiness layer
and as the acceptance/diagnostic contract for preventing blank viewports.

## Goal

The feed must not show white or empty viewport states during fast scroll or
deep scroll jumps just because Grid is still measuring skipped elements above the
current viewport.

C7 covers media readiness: since 15.11.2026 an element's picture is prepared as
soon as the element is mounted (SPEC_FEED_SCROLL_PERFORMANCE.md).
C8 solved the adjacent layout-readiness layer: elements in the current viewport
were prioritized before prefix catch-up work. Phase 11 completed the migration:
current production elements render from deterministic height envelopes, and exact
DOM measurement no longer catches up in the background.

This document should not be read as the current production geometry source.
Current production geometry is deterministic; this readiness contract explains
why the live gate is non-contiguous and why the browser acceptance harness
checks for blank or skeleton-only viewports.

## Problem

Generation-safe masonry introduced a strict contiguous commit prefix:

```text
live elements = elements[0..committedEndIndex]
everything after that = skeleton-only
```

That was correct for preventing stale-generation clipping bugs, but it produced
a new fast-scroll failure mode. If the user jumps to index 800 while elements
20..799 are still unmeasured, the current viewport can remain skeleton/blank
even if its own elements could be measured immediately. Increasing media preload
cannot fix this: decoded media is useless while Grid refuses to render the live
element.

## Product Contract

- Fast scroll and deep jumps prioritize the current viewport before historical
  prefix catch-up.
- An element can render live when it has an exact height for the current
  `layoutGenerationKey`, or when its deterministic envelope is ready and inside
  the drift proof contract, even if earlier elements are still provisional.
- The contiguous `committedEndIndex` remains useful diagnostics, but it is no
  longer the only live-render gate.
- Grid must still keep bounded DOM. The solution must not mount the whole route
  to make a jump look smooth.
- The measurement path must remain media-safe: no source-media preload, no
  filesystem or IPC work from scroll handlers, no visible service text.
- Native scroll must not be able to expose an empty viewport while React waits
  for a RAF visibility update. `useGridScroll` may synchronously commit the new
  visible window only when the current viewport has zero mounted items.
- Keyboard focus, marquee selection and feed video autoplay can target only
  live elements, never unmeasured skeletons.
- Diagnostics must be developer-only through `window.__MINE_FEED_SCROLL_DEBUG__`.

## Definitions

| Term | Meaning |
|---|---|
| `layoutGenerationKey` | Route + width bucket + ordered layout fingerprint. Exact heights are valid only inside the current generation. |
| `measuredElementIds` | Historical C8 term for non-contiguous exact measured ids. In Phase 11 production diagnostics this slot is populated with deterministic render-ready ids. |
| `renderReadyElementIds` | Frontend render gate: elements with deterministic production geometry (`media`, ready word metrics, or fallback after metrics attempt settles). |
| `committedEndIndex` | Largest contiguous render-ready prefix. Diagnostic frontier, not the sole live gate. |
| `targetCommittedEndIndex` | Background catch-up target derived from visible max index and adaptive lookahead. |
| viewport backlog | Mounted positions that intersect the real viewport and do not yet have exact height. |
| overscan backlog | Mounted positions outside the real viewport but inside the render window and not yet measured. |

## Architecture

The new module boundary is pure and testable:

```ts
// src/lib/gridLayoutReadiness.ts
export function computeCommittedEndIndex(
  elements: readonly LightElement[],
  measuredElementIds: ReadonlySet<number>,
  warmedUp: boolean,
): number;

export function collectViewportFirstMeasurementBatch(input: {
  elements: readonly LightElement[];
  positions: readonly MasonryPosition[];
  visibleItems: readonly MasonryPosition[];
  measuredElementIds: ReadonlySet<number>;
  scrollTop: number;
  viewportHeight: number;
  targetEndIndex: number;
  batchSize: number;
}): LightElement[];

export function createGridLayoutReadinessDiagnostics(input: ...):
  GridLayoutReadinessDiagnostics;
```

Grid remains the owner of runtime geometry:

1. Build deterministic element heights from `computeElementHeight(element, columnWidth,
   wordWidths)`.
2. Derive `renderReadyElementIds` from deterministic readiness.
3. Compute `committedEndIndex` from `renderReadyElementIds` only for diagnostics.
4. Build `layout.positions` from deterministic heights only.
6. Compute `visibleItems` through the existing visibility index and adaptive C7
   render window.
7. Build a hidden measurement batch only when the dev height-drift audit is
   explicitly requested.
8. Render each `GridItem` as live when `renderReadyElementIds.has(element.id)`;
   otherwise render the existing skeleton/provisional surface.

The `visibleItems` runtime has two update paths:

- ordinary scroll uses a RAF-coalesced diff and updates React only when the
  mounted item set actually changes;
- deep/flick scroll that jumps outside the currently mounted item set uses a
  bounded synchronous emergency-window commit before paint, so the scrollport
  cannot display a fully empty viewport. The emergency window is viewport plus
  `128px`; regular adaptive overscan is restored on the next animation frame.

The anti-blank path must use Grid's measured `viewportHeight` from
ResizeObserver as the authoritative fallback when `scrollElement.clientHeight`
is `0` or not ready yet. A zero `clientHeight` must not silently disable
blank-viewport detection.

The hidden measurement pass waits for fonts only. It must not wait for image
load/error events: feed media slots reserve deterministic aspect-ratio
envelopes, and blocking layout readiness on media I/O would recreate the same
blank-viewport failure through a different path.

## Колонка элемента

Решение пользователя 08.10.2026 (SPEC_CLOUD_STORAGE.md, Х27). Раньше смена
высоты одного элемента (пришло превью, конверт сменился размерами артефакта)
раскладывала ленту заново целиком: каждый элемент снова искал самую
короткую колонку, и почти все элементы ниже перескакивали в другие колонки
(в макете 10 из 13), мгновенно.

**К1. Элемент остаётся в своей колонке.** Пока вид ленты тот же, раскладка
ставит каждый уже показанный элемент в его прежнюю колонку. Вид тот же, если
не изменились маршрут, ширина контейнера, число колонок и порядок элементов,
оставшихся с прошлой раскладки. Смена высоты элемента сдвигает только элементы
под ним в той же колонке, остальные колонки не двигаются. Элемент, которого не
было в прошлой раскладке, встаёт в самую короткую колонку, как прежде; новый
элемент перед прежними у верха ленты раскладывает ленту заново (К6).
Раскладка остаётся чистой функцией: `computeMasonryLayout` получает
необязательное `columnOf(index)`, Grid берёт его из последней показанной
раскладки. Запоминаются колонки только точной раскладки, где все высоты
настоящие: колонки раскладки на запасных высотах текста, пока грузятся шрифты,
не держатся, и первая точная раскладка выравнивает колонки заново. Подпись
раскладки (`buildElementLayoutSignature`) включает `width` и `height` строки:
от них зависит конверт неизмеренного медиа. Колонка не держится, если из-за этого
первый элемент окажется не в первой колонке или левее элемента останется пустая
колонка: лента раскладывается заново, как при К2 (SPEC_GRID.md, «Форма ленты»,
решение пользователя 06.11.2026). Смена высоты этого не вызывает, только уход
элементов из списка.

**К2. Новый вид раскладывается заново.** Смена маршрута, ширины, числа колонок
или порядка (`Sort`, `Show`) забывает колонки, и лента раскладывается целиком,
как раньше. Поэтому после такой смены раскладка может отличаться от той, что
сложилась по ходу загрузки превью.

**К3. Сдвиг плавный.** Элемент, сменивший место внутри того же вида,
переезжает за 200 мс по `cubic-bezier(0.37, 0, 0.63, 1)`, тем же ходом, что
кнопка сегментного переключателя (DESIGN_SYSTEM.md). При уменьшении движения
сразу. При новом виде (К2) переезда нет: лента встаёт сразу. Двигаются только
показанные элементы, чьё место изменилось, не больше 120 за раз, анимацией
самого элемента от прежнего места (`Element.animate`), остальные встают сразу.
Переход, включённый атрибутом на контейнере ленты для всех элементов, при
каждом переключении пересчитывал стили всей ленты: проверка прокрутки
(`feed-scroll-audit`) теряла кадры, 125 и 175 мс при пределе 120 против 108 на
прежнем коде. С анимацией только сдвинутых элементов 108 и 92 мс.

**К4. Видимое не уезжает.** Удержание первого видимого элемента вдали от верха
ленты (`findViewportPreservationAnchor`) работает и при этих сдвигах: смена
высоты выше экрана не сдвигает то, на что вы смотрите.

**К5. Раскладка продолжается с запомненной (15.11.2026).** Память колонок это
сама последняя показанная раскладка и её список. Элементы с начала списка,
которые стоят на тех же местах с теми же высотами, берутся из неё как есть, и
раскладка идёт с первого изменившегося элемента: дозагрузка раскладывает только
новую страницу. Результат равен раскладке по К1 с первого элемента. Полное
правило и проверки: SPEC_GRID.md, «Кэш при элементе и продолжение раскладки».

**К6. Новые элементы перед прежними у верха ленты (08.12.2026).** Жалоба
пользователя 08.12.2026: несколько элементов, сохранённых подряд, во время
сохранения вставали друг под другом в первой колонке, а после переоткрытия
ленты стояли слева направо в первой строке. Причина: по К1 новый элемент
вставал в самую короткую колонку, а у верха ленты все колонки начинаются с
нуля, и выигрывает левая. Следующий новый элемент тоже вставал в первую
колонку, а предыдущий новый уже держал там своё место по памяти.

Движение, которое пользователь видел при этом (плитки въезжают снизу), это
сдвиг по К3 (SPEC_MOTION_LEVELS.md, Л4, Перемещение 200 мс) внутри той же
памяти колонок. Новая плитка не едет: прежнего места у неё нет, и она сразу
стоит на своём. Едут прежние плитки, каждая от своего места в прошлой
раскладке. Каждое сохранение сдвигало первую колонку вниз на высоту нового
элемента. Слияние ставило результат в первую колонку, а слитые элементы
уходили, и плитки под ними поднимались снизу: в тесте на прежнем коде четыре
плитки поднялись на 649 px. Плитка, которая до сдвига была ниже отрисованной
части ленты, тоже едет от прежнего места, то есть снизу из-за края экрана.
Конец анимации раскладку не фиксирует: анимация без `fill`, и плитка остаётся
на месте из стиля. Фиксирует память колонок: колонку нового элемента
запоминает первая раскладка, в которой он появился.

Правило: если в списке появился элемент, которого не было в прошлой раскладке,
и он стоит перед элементом, который в ней был, а лента в этот момент стоит у
верха (прокрутка не больше 0,5 px, тот же порог, при котором удержание
видимого элемента по К4 не действует), память колонок отбрасывается. Лента
раскладывается заново, как новый вид по К2, сразу и без переезда по К3.
Раскладка совпадает с раскладкой после переоткрытия. Новым элемент считается
по строке индекса (`id`), а не по имени файла: переименованный элемент не
новый. Сюда относятся новое сохранение и результат слияния, которые встают в
начало ленты при `Newest first`, и элемент, добавленный в открытую коллекцию.
При `Oldest first` новый элемент встаёт в конец, и К1 действует как прежде.

Основание: та же замена памяти раскладкой заново уже действует в правиле формы
ленты (SPEC_GRID.md, «Форма ленты», решение пользователя 06.11.2026): когда
память даёт ленту не того вида, лента встаёт заново сразу. У верха ленты
вставка в начало сдвигает весь видимый экран при любом правиле, и удержание
видимого элемента там намеренно выключено, чтобы новое было видно.

Вдали от верха ленты память держится: элементы на экране не меняют колонок, а
новые элементы над экраном встают по К1. Порядок вставленных так элементов
выправляется при следующей раскладке заново (К2) или при переоткрытии ленты.

Код: `arrivedBeforeHeld` (`src/components/grid/feedLayout.ts`) и выбор памяти
колонок в `Grid.tsx`. Проверки: `feedLayout.test.ts`, «the columns a layout
remembers»; `Grid.feedGrowth.test.tsx`: четыре элемента приходят по одному в
начало открытой ленты и стоят так же, как в ленте, разложенной с первого
элемента; три сохранения и слияние у верха ленты не сдвигают ни одной плитки
анимацией и дают раскладку переоткрытой ленты. На коде до правки оба теста
падают, второй на 19 сдвигах.

## Measurement Scheduling

`collectViewportFirstMeasurementBatch` has one bounded batch size and this
strict order:

1. mounted items intersecting the real viewport;
2. mounted overscan items nearest to the viewport;
3. missing prefix/background items up to `targetCommittedEndIndex`;
4. remaining layout positions only if the batch still has room.

This keeps visible readines ahead of historical catch-up without discarding the
generation-safe prefix model entirely.

## Integration With C7

C7 media readiness remains a separate system:

- render and priority windows are still computed from viewport and scroll
  velocity;
- an element's picture is prepared by the element itself as soon as it is mounted;
  the separate media preload window and its counters were removed on
  15.11.2026 (SPEC_FEED_SCROLL_PERFORMANCE.md, «Подготовка картинки
  элемента»);
- C8 publishes layout diagnostics into the same
  `window.__MINE_FEED_SCROLL_DEBUG__` object, so real runs can distinguish
  layout backlog from late pictures.

C7 cannot mask C8 failures. If `viewportUnmeasuredCount > 0`, the problem is
layout readiness whatever `bun run test:feed-images` shows for pictures.

## Interaction Contracts

- Arrow-key focus starts from the first visible render-ready element.
- If manual scroll leaves previous keyboard focus outside the viewport, the next
  arrow press resyncs to the first visible render-ready element.
- `Enter` in selection mode and marquee selection target render-ready elements only.
- Feed video autoplay targets render-ready elements only.
- Detail-close focus restore waits until the restored element is render-ready for the
  current generation.
- Unmeasured skeletons remain inert for selection, focus and autoplay.

## Diagnostics

Development builds expose:

```ts
window.__MINE_FEED_SCROLL_DEBUG__ = {
  layoutGenerationKey: string;
  scrollDirection: "forward" | "backward" | "idle";
  scrollVelocityPxMs: number;
  isFastScrolling: boolean;
  mountedGridItems: number;
  renderWindowPx: { forward: number; backward: number };
  priorityWindowPx: { forward: number; backward: number };
  layout: {
    layoutGenerationKey: string;
    committedEndIndex: number;
    targetCommittedEndIndex: number;
    maxVisibleIndex: number;
    mountedGridItems: number;
    visibleUnmeasuredCount: number;
    viewportUnmeasuredCount: number;
    measurementBatchSize: number;
    measuredElementCount: number;
    totalElementCount: number;
  };
  viewport: {
    checkedAtMs: number;
    layoutGenerationKey: string;
    scrollTop: number;
    viewportHeight: number;
    layoutTotalHeight: number;
    layoutViewportPositionCount: number;
    visibleItemCount: number;
    mountedDomItemCount: number;
    domViewportItemCount: number;
    liveDomViewportItemCount: number;
    skeletonDomViewportItemCount: number;
    scrollBeyondLayout: boolean;
    blankViewportRisk: boolean;
    reason:
      | "ok"
      | "empty-route"
      | "zero-viewport"
      | "no-layout-positions"
      | "no-mounted-dom-in-viewport";
  };
};
```

Diagnostics must never render visible labels in the feed.

`viewport` is the paint-layer diagnostic. It compares `layout.positions` with
the actual mounted `[data-feed-grid-item]` wrappers in the current scrollport.
The fields are interpreted as follows:

- `blankViewportRisk === true` with `reason:
  "no-mounted-dom-in-viewport"` means the layout has elements for the current
  viewport but the virtual DOM window has not mounted any of them yet. This is a
  scroll-window/commit failure, not media decode.
- `layoutViewportPositionCount === 0` means the layout model itself has no
  elements at the current scroll position. That points at layout height, scroll
  range or route data.
- `domViewportItemCount > 0` with `liveDomViewportItemCount === 0` means the
  viewport is occupied by skeleton/provisional items. That points at layout
  readiness.
- `liveDomViewportItemCount > 0` while the user still sees blank media means
  the failure is below Grid layout: media paint, image decode, preview asset, or
  Element rendering.

In development builds Grid may emit `[Mine/Grid] blank viewport risk` only when
`blankViewportRisk` flips for a new scroll signature. This is a factual
diagnostic event, not a user-visible loading state.

## Browser Acceptance Harness

Development builds expose a dedicated route for deterministic scroll
acceptance:

```text
/__feed-scroll-audit
```

This route renders the real `Grid` component with a large synthetic mixed feed:
text elements plus media-heavy article elements backed by deterministic local preview
assets. It uses Tauri asset URL mocks and does not call vault IPC. Its purpose
is narrower and stricter than real-vault QA: prove that the virtual masonry
window, deterministic-ready render gate, FeedElement paint path and paint diagnostics
do not allow an empty or skeleton-only viewport during aggressive scroll jumps.
It also requests Phase 11 height-drift validation after recording the scroll
performance sample, so diagnostic measurement cannot be counted as scroll
settle time.

The command is:

```bash
bun run test:feed-scroll
```

The test opens the route through Playwright, runs desktop and narrow viewport
profiles, performs deterministic deep scroll jumps, samples immediately inside
the scroll dispatch and again on the first animation frame before waiting for
settle, then fails if any sampled viewport has:

- `viewport.blankViewportRisk === true`;
- zero mounted `[data-feed-grid-item]` elements intersecting the scrollport;
- zero live elements in the scrollport;
- zero immediate or first-frame live elements in the scrollport;
- a near-blank screenshot according to the pixel-dominance check;
- mounted `GridItem` count above the DOM budget;
- viewport settle, frame-gap or long-task samples above the scroll budget.

This harness is not a replacement for product acceptance on a real vault. It is
the non-negotiable automated guard for the layout/virtual-window layer.

`bun run test:browser` (`scripts/browser-audits.mjs`) запускает эту и все
остальные браузерные проверки по очереди, и упавшая проверка не останавливает
следующие (решение пользователя 17.11.2026, PLAN.md 51.32). Основание: прогон
17.11.2026 остановился на первой упавшей проверке, и состояние остальных
осталось неизвестным. Вывод каждой проверки идёт в журнал прогона как прежде.
После последней проверки сценарий перечисляет все упавшие, каждую строкой: имя
проверки и первая строка её ошибки. Первая строка ошибки это первая строка
вывода ошибок, которая начинается с имени ошибки (`AssertionError …:`,
`Error: …`), иначе первая строка `FAIL` в любом из выводов, иначе последняя
непустая строка вывода ошибок, иначе код выхода. Код выхода сценария ненулевой,
если упала хоть одна проверка. Сбой подготовки (холодное пространство, Vite)
прерывает прогон сразу: без неё проверки не на чем запускать. `SIGINT` и
`SIGTERM` останавливают текущую проверку, не начинают следующих и итога не
печатают: прогон выходит с кодом 130 или 143.

## Acceptance Criteria

Automated:

- `computeCommittedEndIndex` reports contiguous prefix without hiding the fact
  that later exact islands are measured.
- Measurement scheduling prioritizes current viewport items before missing
  prefix items.
- Diagnostics separately report viewport and overscan unmeasured backlog.
- Paint diagnostics report blank risk when layout has current-viewport
  positions but no mounted DOM item intersects the current viewport.
- The deep-scroll Grid regression must assert that the final viewport diagnostic
  has `blankViewportRisk === false` and `domViewportItemCount > 0`; a console
  warning without a failing assertion is not an accepted regression harness.
- Grid can render a deep-viewport live element when that element has exact height or
  deterministic-ready height in the current generation, even while earlier
  positions remain provisional.
- `bun run test:feed-scroll` must pass against a running Vite/Tauri dev server;
  it is the browser-level acceptance gate for blank viewport, skeleton-only
  viewport, visually blank screenshot failures and height-drift budget failures.

Real-vault acceptance:

- On real `Everything`, aggressive trackpad scroll down/up should not produce a
  blank or white viewport.
- A deep jump must show current-viewport elements before background prefix
  catch-up completes.
- DOM remains bounded by the render window.
- `window.__MINE_FEED_SCROLL_DEBUG__.layout.viewportUnmeasuredCount` should
  quickly return to `0` after a jump.
- If a blank viewport is still observed, capture
  `window.__MINE_FEED_SCROLL_DEBUG__.viewport` at that moment before applying a
  new performance fix.

## Non-goals

- Do not reintroduce production DOM measurement. Phase 11 removed it from the
  user-facing layout path.
- Do not reintroduce scroll anchoring; previous masonry anchoring created a
  feedback loop.
- Do not solve unrelated IPC payload or mutation cascade problems here.
- Do not prepare pictures earlier or wider to hide layout backlog.
