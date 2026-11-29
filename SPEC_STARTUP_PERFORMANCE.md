# Startup Performance Specification

**Состояние:** реализовано 08.09.2026; остаётся ручная проверка после перезагрузки macOS. Источник: раздел «Статус» ниже; PLAN.md, Phase 33. **Сверка с кодом:** 15.11.2026, существование названных файлов.

Related documents: [PRINCIPLES.md](PRINCIPLES.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_INTEGRATION.md](SPEC_INTEGRATION.md) | [SPEC_CLIPPER.md](SPEC_CLIPPER.md) | [SPEC_DISTRIBUTION.md](SPEC_DISTRIBUTION.md) | [SPEC_TABS.md](SPEC_TABS.md)

## Статус

**Архитектура принята и реализована 08.09.2026. Автоматическая и release-
приёмка пройдены; остаётся ручная проверка после перезагрузки macOS.**

Этот документ задаёт один целевой startup-контракт. Release-сборка, уменьшение
бандла, неблокирующее обслуживание клиппера и первый paint из сохранённого
snapshot — части одного решения, а не альтернативные способы ускорения.

## Проблема и измеренный baseline

На исходном проверенном запуске development-сборки процесс Mine был создан в
`08:53:45.760`, а WebKit/window начали полезную работу около `08:53:53.9`.
До frontend bootstrap потеряно примерно **8,2 секунды**. После bootstrap:

- сохранённый путь прочитан сразу;
- local SQLite derived store открыт за **44 мс**;
- asset scope, SQLite и watcher подготовлены за **99 мс** суммарно;
- первые 200 из 604 элементов прочитаны в ту же секунду;
- фоновая сверка закончилась за **56 мс** и не была условием первого snapshot.

Следовательно, Markdown, iCloud vault и SQLite не объясняют наблюдаемое ожидание
больше 10 секунд. Основная пауза находится до WebView/frontend.

Исходный `.app` — `target/debug/bundle/macos/Mine.app`, 306 МБ. Основной
debug-бинарь занимает 114 МБ; рядом попали `mine-cli`, audit и migration
executables. Tauri `.setup` синхронно вызывал `refresh_installed_host`, который
до окна читал и хешировал bundled и installed копии `native-host`, `yt-dlp` и
extension payload. Реализация ниже убрала эту работу из critical path.

## Результат реализации

- release `.app` уменьшен с **306 МБ до 80 МБ**; в `Contents/MacOS` остались
  только `mine` и `native-host`;
- первый экран, snapshot и controls отделены от clipper/freshness maintenance;
- build manifest, installation marker, быстрый metadata-check, фоновая
  integrity-проверка и атомарная замена runtime реализованы;
- в последней серии из 10 запусков отдельного release-процесса shell имел
  p50 **163 мс**, p95 **216 мс**; первые элементы — p50 **472 мс**,
  p95 **584 мс**;
- blocking maintenance до элементов: **0 из 10 запусков**;
- финальная установленная сборка показала элементы за **632 мс**, затем выполнила
  полную установку runtime в фоне за **339 мс**; следующий запуск показал
  элементы за **456 мс** и использовал `fast_registration` за **0 мс**.

Серия выполнялась на реальном Apple Silicon Mac с новым процессом для каждого
запуска, но при текущем состоянии системных кэшей. Проверка после reboot и
полная ручная матрица состояний клиппера остаются отдельной приёмкой.

## Пользовательский контракт

**S1.** Нажатие Mine всегда сначала открывает приложение, а не запускает
обслуживание установленных компонентов.

**S2.** Window chrome и устойчивый каркас интерфейса появляются без белого или
прозрачного окна. Готовый local snapshot публикуется сразу после открытия.

**S3.** Проверка Markdown, watcher catch-up, thumbnails, clipper registration,
helper update, `yt-dlp` update и integrity audit не входят в критический путь
первого интерактивного кадра.

**S4.** Последний корректный snapshot остаётся доступным во время фоновой
сверки. Изменения появляются после новой committed projection revision.

**S5.** Если snapshot отсутствует, Mine всё равно сразу показывает рабочее
окно и честное состояние `Preparing library…` с прогрессом. Полный filesystem
walk не задерживает создание окна.

**S6.** Ошибка фонового обслуживания не закрывает библиотеку и не превращается
в блокирующий startup-dialog. Она показывается типизированным статусом в
Settings; пользовательское действие требуется только когда без него нельзя
восстановить конкретную возможность.

**S7.** Если Tauri не может собрать приложение (ошибка `.setup`: замок
единственного экземпляра, журнал, меню, восстановление окон; ошибка самого
Tauri), окна нет и не будет. Тогда Mine пишет в журнал приложения строку
`Mine could not start: <причина>`, показывает системное сообщение «Mine could
not start» с причиной и путём к журналу и выходит с кодом 1. Если журнал ещё
не подключён, строка дописывается прямо в его файл
(`~/Library/Logs/<identifier>/<имя приложения>.log`). Нативная проверка
(`native_shell_smoke`) сообщения не показывает: её никто не закроет. Это не
противоречит S6: S6 говорит об ошибках фонового обслуживания при открытой
библиотеке, а здесь библиотеки нет, и сообщение остаётся единственным знаком,
почему Mine не открылся. Обычный запуск путь не замедляет: до сборки
копируются только идентификатор и имя приложения. До 29.11.2026 сбой
завершал процесс паникой `error while building tauri application` без окна и
без строки в журнале (PLAN.md, 9.9.1).

## Архитектура запуска

Запуск разделён на два независимых контура.

### Critical path

```text
process start
  -> single-instance decision
  -> read windows.json
  -> create and show the last window: shell, tab bar, its visible tab
  -> frontend bootstrap of that tab
  -> resolve saved vault identity
  -> open local SQLite snapshot
  -> publish first route snapshot
  -> interactive
```

С 03.10.2026 окна и вкладки восстанавливаются из сохранённых окон
([SPEC_TABS.md](SPEC_TABS.md), от В35 до В37). Окна `main` в
`tauri.conf.json` больше нет: при запуске `tabs::restore` читает
`windows.json`, исправляет его (`normalize` в `domain/windows.rs`) и создаёт
только последнее окно, то есть окно, которое было в фокусе последним: само
окно, его полосу вкладок и страницу его видимой вкладки. Остальные вкладки
этого окна страниц не получают: полоса показывает их по сохранённой записи,
страница создаётся при первом выборе вкладки. Чтение `windows.json` входит в
бюджет оболочки. Нативная проверка (`native_shell_smoke`) `windows.json` не
читает и не пишет.

Остальные сохранённые окна с их видимыми вкладками создаются после первого
маршрута, в сохранённом порядке. Команда `start_startup_maintenance`, которую
вкладка вызывает после кадра с первым маршрутом (`first_route_committed`, затем
`interactive`), а без пространства или при ошибке после кадра с этим экраном,
первым делом вызывает `tabs::restore_rest`; тот срабатывает один раз за
процесс. Так окна, восстановленные после первого, не стоят на критическом
пути.

Окно, которого не видно (за другими окнами, свёрнуто, на другом рабочем
столе, под заблокированным экраном), кадров анимации от WebKit не получает,
и команда не приходит. Поэтому `.setup` заводит срок `NO_FRAME_DEADLINE`,
15 секунд, в пятнадцать раз больше бюджета первых элементов (холодный p95
1 000 мс): если к нему команды не было, обслуживание начинается без неё.
Начинает его один раз за процесс тот, кто первым: кадр или срок. Остальные
окна срок не создаёт, они ждут кадра. До 13.10.2026 срока не было, и запуск
без кадра не обслуживал клиппер вовсе (SPEC_ONBOARDING.md, О5, «Запуск без
кадра»).

В critical path разрешены только операции, без которых нельзя показать
сохранённый интерфейс пространства видимой вкладки последнего окна. Они имеют явные deadlines и не
могут неограниченно ждать сеть, iCloud inventory, хеширование больших файлов,
копирование runtime payload или запуск дочернего процесса.

### Maintenance path

После сигнала `first-route-committed`, а без него по сроку `NO_FRAME_DEADLINE`
(15 секунд после `.setup`), отдельный coordinator запускает:

1. watcher catch-up и bounded freshness pass;
2. проверку версии clipper runtime;
3. атомарное обновление helper, extension payload и `yt-dlp` при необходимости;
4. проверку browser manifests;
5. отложенные preview/thumbnail upgrades;
6. необязательную полную integrity-проверку.

Задачи имеют независимые состояния, таймауты и ошибки. Провал одной задачи не
отменяет остальные и не меняет состояние уже опубликованного snapshot.

Координатор обслуживания один на процесс, сколько бы окон и вкладок ни было
открыто ([SPEC_TABS.md](SPEC_TABS.md), В37). Перед ним, в том же вызове, идёт
создание остальных сохранённых окон (`restore_rest`).

## Clipper runtime

### Быстрая проверка версии

Сборка создаёт небольшой immutable manifest:

```text
schema_version
build_profile
app_version
native_host sha256 + bytes
extension tree digest + bytes
ytdlp sha256 + bytes
```

После успешной атомарной установки рядом хранится installation marker с теми же
значениями. Обычный запуск сравнивает manifest и marker, а не перечитывает
байты всех runtime-файлов. Marker не является доказательством целостности: это
решение о необходимости обновления.

Полная проверка фактических байтов допустима:

- в фоне по bounded расписанию;
- по `Repair registration`;
- после повреждённого marker;
- после ошибки запуска helper;
- как release/diagnostic acceptance.

### Атомарное обновление

Каждый изменившийся компонент сначала пишется во временный путь того же
каталога, проверяется по build manifest, получает нужные permissions и только
затем заменяет текущий файл atomic rename. До успешного переключения браузер
продолжает использовать прежнюю совместимую версию.

Неудачное обновление:

- не удаляет рабочую предыдущую версию;
- не блокирует Mine;
- сохраняет typed diagnostic;
- предлагает repair только для затронутого компонента.

Первичная установка также начинается после первого интерактивного кадра.
Отложить `yt-dlp` до первого пользовательского сохранения нельзя: это перенесёт
startup-задержку в критический момент Save. Он устанавливается фоновым
maintenance-pass после запуска или обновления Mine.

## Packaging contract

Обычный пользовательский и performance-acceptance запуск использует production
profile и стабильный установленный `.app`, а не bundle внутри `target/debug`.

GUI bundle содержит только:

- Mine GUI executable;
- обязательные framework/resources;
- versioned clipper runtime payload, необходимый для фоновой установки.

CLI, MCP entrypoint, audit binaries, migration utilities и export tools не
должны попадать рядом с GUI executable автоматически. Если Tauri/Cargo требует
отдельной доставки sidecar, она задаётся явным allowlist. Само уменьшение
бандла не заменяет разделение critical и maintenance paths.

Подпись/notarization остаются production-контрактом `SPEC_DISTRIBUTION.md`.
До публичного распространения внутренний release candidate всё равно должен
проходить startup acceptance; debug build не является эталоном скорости.

## Performance budgets

Все значения относятся к Apple Silicon Mac целевого минимального класса и
проверяются отдельно для cold и warm launch.

| Milestone | Cold p50 | Cold p95 | Warm p95 |
|---|---:|---:|---:|
| Process request → visible window shell | 300 мс | 500 мс | 250 мс |
| Process request → first saved elements | 800 мс | 1 000 мс | 500 мс |
| First saved elements → interactive controls | 100 мс | 200 мс | 100 мс |
| Blocking clipper/scan/thumbnail work before first elements | 0 мс | 0 мс | 0 мс |

Literal zero-time launch не является требованием: macOS должен создать процесс
и WebKit. Требование — устойчиво воспринимаемый мгновенный запуск без пустого
окна и без ожидания фонового обслуживания.

Если target hardware будет определён иначе, числа меняются отдельным решением;
порядок этапов и нулевой blocking-maintenance budget не меняются.

Вкладки (03.10.2026) бюджеты не меняют. «Visible window shell» это последнее
окно с полосой вкладок, чтение `windows.json` входит в его бюджет; «first
saved elements» это элементы видимой вкладки последнего окна. Остальные окна
восстанавливаются после этих отметок и в них не входят.

## Observability

Один `launch_id` связывает монотонные timestamps:

- `process_started`;
- `setup_started` / `setup_finished`;
- `window_created` / `window_visible`;
- `frontend_entry`;
- `saved_vault_resolved`;
- `local_snapshot_opened`;
- `first_route_committed`;
- `first_elements_painted`;
- `interactive`;
- начало/конец каждой maintenance-задачи;
- что начало обслуживание: `startup_maintenance scheduled trigger=first_frame`
  или `trigger=no_frame`.

Исход каждого прохода обслуживания клиппера, при запуске и в самопроверке,
пишется одной строкой в журнал Mine, отказ строкой уровня WARN с причиной
(SPEC_ONBOARDING.md, О5, «Каждый исход в журнале»).

Метрики используют monotonic clock для длительностей и wall clock только для
читаемого журнала. Production logging не содержит путь vault, названия элементов
или пользовательский контент. Отсутствующий timestamp считается провалом, а не
нулевой длительностью.

## Acceptance

### Автоматическая

- [x] startup coordinator ждёт два animation frame после первой committed route;
- [x] зависший maintenance promise не задерживает Grid и `interactive`;
- [x] существующий snapshot читается до filesystem freshness work;
- [x] одинаковые build/installation manifests используют быстрый metadata path;
- [x] изменившийся manifest запускает атомарную background update;
- [x] failed replacement не оставляет частично записанный helper;
- [x] production bundle inventory не содержит неразрешённых executables;
- [x] startup trace проверяет порядок milestones и нулевой blocking maintenance;
- [x] запуск, страница которого кадра не дала, по сроку ставит пакет новой
  сборки и обе копии расширения поверх пакета предыдущей и пишет об этом
  строку в журнал; срок после кадра второго обслуживания не начинает
  (`a_launch_whose_page_never_paints_installs_this_builds_runtime` в
  `clipper_setup.rs`, `launch_tests` в `commands/startup.rs`).

### Реальная

1. Собрать один release candidate.
2. Установить его в стабильный путь.
3. Выполнить не менее 10 cold launches после прекращения предыдущего процесса;
   отдельно выполнить 10 warm launches.
4. Проверить p50/p95 по instrumentation, а не секундомером или появлению
   process entry.
5. Повторить с установленным и отсутствующим клиппером, outdated helper,
   недоступным браузером, 604-element snapshot и новым пустым пространством.
6. Подтвердить, что ни один clipper/freshness failure не меняет время первого
   сохранённого кадра и доступность Grid.

## План перехода

1. [x] Добавить сквозную instrumentation и снять baseline.
2. [x] Вынести clipper refresh из synchronous Tauri `.setup` за первый paint;
   сохранить ручной `Repair registration`.
3. [x] Ввести build manifest, installation marker и атомарный versioned updater;
   убрать полное хеширование из обычного запуска.
4. [x] Ограничить состав GUI bundle и получить внутренний release artifact.
5. [x] Закрыть автоматическую матрицу и clean-process release acceptance.
6. [ ] Выполнить reboot-cold и оставшуюся ручную clipper-state матрицу.

## Non-goals

- смена Tauri, React, SQLite или Markdown storage;
- отказ от автономного клиппера;
- сохранение скрытого долгоживущего Mine-процесса ради видимости быстрого старта;
- перенос задержки на первое сохранение, первый переход или открытие Settings;
- объявление debug launch эталоном production UX;
- оптимизация frontend без измеренного вклада в critical path.
