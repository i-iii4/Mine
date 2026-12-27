# Identity Robustness Specification

**Состояние:** реализовано; раздел о конфликтах iCloud заменён SPEC_ICLOUD_CONFLICTS.md. Источник: строка «Статус» ниже. **Сверка с кодом:** 15.11.2026, существование названных файлов.

Актуальные требования к сохранению связей при перестановке файлов:
[Требования к пространству и сохранению файлов](</Users/i_iii/Проекты/Личные проекты/Mine/docs/space-storage-requirements.md>).
Они заменяют прежнее допущение, что внешнее переименование может оставлять
устаревшие ссылки.

Related documents: [PRINCIPLES.md](PRINCIPLES.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_STORAGE.md](SPEC_STORAGE.md) | [SPEC_DISPLAY_TITLE.md](SPEC_DISPLAY_TITLE.md) | [SPEC_INTEGRATION.md](SPEC_INTEGRATION.md) | [SPEC_CLIPPER.md](SPEC_CLIPPER.md)

## Целевой контракт совместимости

[Требования к совместимости с Obsidian](</Users/i_iii/Проекты/Личные проекты/Mine/docs/space-storage-requirements.md#совместимость-с-obsidian>) имеют приоритет над описанной ниже текущей реализацией. Действующие связи восстанавливаются из документов без реестра. Mine записывает кратчайшие однозначные Obsidian-ссылки и обеспечивает уникальность новых имён во всём пространстве. Существующие одноимённые файлы сохраняются раздельно.

Реестр нужен только как история для распознавания внешнего переименования. Он не переопределяет ссылку, изменённую в Obsidian, и не является условием чтения или перемещения файлов с уникальными именами. Найденное новое имя записывается в сами ссылки. Оба приложения должны показывать одну и ту же цель.

Статус: общее ядро, вспомогательная история, безопасное исправление источников и адаптеры сохранения реализованы. Прошли 1045 тестов Rust и 1255 тестов интерфейса. Цели ссылок и перестановка без истории сверены с реальным Obsidian 1.13.7 на временном пространстве. [Протокол проверки](</Users/i_iii/Проекты/Личные проекты/Mine/docs/obsidian-compatibility-acceptance.md>) отдельно фиксирует границы этого результата.

## Архитектура нового механизма

### Источники и производные данные

| Слой | Содержимое | Последствие удаления |
| --- | --- | --- |
| Документы и медиа | Текст, свойства, явные ссылки, содержимое вложений | Удаляется сам материал |
| Каталог текущих путей | Снимок подходящих файлов всего пространства | Перестраивается сканированием |
| SQLite и превью | Представления текущих документов | Перестраиваются из источников |
| История переименований | Прежние пути и подтверждение непрерывности физического файла | Теряется только возможность доказать прежнее имя, действующие ссылки читаются без истории |

Основной путь чтения: документ, разбор ссылки, каталог текущих файлов, выбранная цель. История переименований в эту цепочку не входит. Отсутствие или повреждение истории не блокирует обычное чтение и подтверждение сохранения.

### История переименований на этом Маке

Решение 13.10.2026 по [SPEC_DEEP_AUDIT.md](SPEC_DEEP_AUDIT.md), Е5.7 и Е5.8. История доказывает перенос по физическому ключу файла: устройство, inode и время создания. Этот ключ знает только Мак, который видел файл, поэтому история лежит в производном хранилище пространства на этом Маке (`~/Library/Application Support/com.mine.app/vaults/<vault-id>/file-identity.json`, рядом с `indexes/`), а не в пространстве. До 13.10.2026 она лежала в `.mine/file-identity.json`, синхронизировалась на другой Мак, и там каждый файл выглядел новым: медиа получали новые id, привязки ссылок к ним считались затронутыми, проход читал и переиндексировал заметки и записывал историю со своими ключами, а первый Мак затем делал то же самое.

- Каждый Мак ведёт свою историю. Перенос, сделанный при закрытом Mine на этом Маке, распознаётся как прежде; перенос, сделанный на другом Маке, приходит сюда уже готовыми ссылками, которые тот Мак записал в Markdown, и история здесь не нужна.
- История, которую прежний Mine оставил в пространстве, принимается один раз, когда своей истории у Мака ещё нет: каждый файл, который стоит там, где она говорит, получает ключ, размер и время этого Мака, остальные записи уходят вместе с их привязками. После этого ничего не новое и ничего не перечитывается. Файл в `.mine` остаётся на месте и больше не пишется: миграция не требует удалять прежний реестр (раздел «Переход и проверки»).
- Удалённое производное хранилище теряет историю этого Мака: распознавание внешнего переименования без истории невозможно, действующие ссылки читаются по документам.
- Сбой чтения или записи истории пишется в журнал приложения со временем (`log::warn!`), а не только в стандартный поток ошибок, и чтения не останавливает.

Проверки: `a_history_another_mac_wrote_into_the_space_changes_nothing_here`, `a_history_left_in_the_space_is_taken_over_by_path`, `a_history_that_cannot_be_read_is_logged` в `storage/file_identity.rs`; `tests/space_storage_acceptance.rs` удаляет историю вместе с производным хранилищем.

### Скорость сверки истории

Решение 15.11.2026 по [AUDIT_PERFORMANCE.md](AUDIT_PERFORMANCE.md), Б4. Время сверки истории (`file_identity::reconcile`) растёт линейно с числом файлов и ссылок пространства. Файл сверка находит по пути, по идентификатору и по имени через словарь, а привязки и неразрешённые ссылки заметки через список этой заметки. Прохода по всем записям истории на каждую ссылку нет. До 15.11.2026 такой проход был: первая сверка 7 000 элементов занимала 18,4 с, 30 000 элементов 451 с.

Остальное время сверки без изменений уходило на опись файлов и на копии истории. Опись читает атрибуты каждого файла один раз, папки корня пространства перечисляются одновременно (не больше четырёх списков сразу), и одновременно с описью читается файл истории. Копий истории сверка не держит: списки привязок и неразрешённых ссылок сами отвечают, изменились ли они, и перегруппируются только когда есть заметки к чтению.

Результат сверки прежний: те же привязки, те же исправленные ссылки и тот же порядок записей в файле истории, что давали списки. Формат файла истории не меняется.

Пределы в сборке, оптимизированной как приложение, на наборе 10 000 заметок с 30 МБ текста (18 434 файла, 23 334 ссылки):

- первая сверка, которая читает каждую заметку и привязывает каждую ссылку, не дольше 5 с;
- сверка пространства без изменений не дольше 100 мс; предел относится к медиане пяти сверок подряд: сверка перечисляет папки в своих потоках, и на занятой машине одна из пяти может ждать ядро.

Проверки в `storage/file_identity.rs`: `a_reconcile_of_10_000_notes_answers_within_its_limit` (её запускает `bun run test:rust-speed`) и `the_files_of_many_folders_are_all_listed_once`. При правке 15.11.2026 новая сверка сравнивалась с прежней на 2 400 проходах по случайным пространствам с переносами, переименованиями и удалениями: файл истории и заметки совпали во всех.

### Общее ядро ссылок

Чистый модуль общего Rust-ядра получает перечень путей относительно корня и выполняет разбор адресов, разрешение цели и формирование кратчайшего однозначного адреса. Файловый доступ, время, SQLite и история в модуль не входят. Нативные потребители и WASM используют одни правила.

Разрешение возвращает `Resolved`, `Missing` или `Ambiguous`. Неподдерживаемый адрес не разрешается и возвращает `Missing`. Список файлов индексируется один раз на проход, а не сканируется для каждой ссылки.

Для Obsidian-ссылки сначала проверяется существующий явный адрес, затем однозначное совпадение по суффиксу пути. При устаревшем адресе допустимо единственное совпадение имени во всём пространстве. Несколько совпадений не разрешаются по близости или алфавиту. Для обычной Markdown-ссылки учитываются её синтаксис и относительная база; правила восстановления Obsidian-ссылок не применяются к ней неявно.

`resolve_strict` использует те же правила без восстановления устаревшей папки по имени. История вызывает его перед попыткой восстановления прежнего файла. Это сохраняет приоритет действующей ссылки и исключает отдельную трактовку корневых файлов или имён с точками в обработчике истории.

Формирование ссылки начинает с имени и добавляет родительские сегменты до однозначного разрешения в ту же цель. Для заметок допустимо опустить расширение Markdown; расширения вложений сохраняются. Псевдоним и якорь отделяются от адреса и сохраняются. Блоки кода и произвольный текст свойств не переписываются как ссылки.

### Запись и уникальность имён

Планировщик сохранения получает актуальный снимок всех путей, включая корень и вложенные папки. Он выбирает свободное имя во всём пространстве и окончательный адрес по настройке записи. Ссылки формируются после выбора окончательных имён. Повторное использование медиа не создаёт новую копию.

Уникальность относится к полному имени с расширением: `photo.md` и `photo.jpg` не конфликтуют. Два новых `photo.jpg` в разных папках конфликтуют. Для уже существующей коллекции повторное создание с тем же именем сохраняет прежнее правило отказа, а не создаёт вторую коллекцию с числовым суффиксом.

Адаптер публикует новый файл без перезаписи существующего. При конкурирующем появлении цели нельзя подтвердить запись поверх чужих данных. Восстановление операции с тем же идентификатором использует журнал и доказательства уже опубликованных файлов, а не создаёт второй элемент. История переименований не является обязательным этапом перед успешной квитанцией.

### Обработка перемещений и переименований

1. Перечитать текущие источники и обновить каталог путей.
2. Разрешить действующие ссылки только по документам и каталогу. Валидная изменённая пользователем ссылка имеет приоритет над старой историей.
3. Для устаревшей однозначной Obsidian-ссылки подготовить минимальное исправление адреса в исходном документе.
4. Для отсутствующего старого имени использовать историю только при подтверждённом переименовании того же физического файла и неизменённой соответствующей ссылке.
5. Безопасно записать исправленные ссылки. Лишь после успешной записи обновить производные представления и историю обработки.

Удаление истории перед перемещением уникальных имён между папками не меняет результат шага 2. Удаление истории перед произвольным переименованием не даёт права угадывать прежний файл по одинаковым байтам.

Что это значит для человека и агента:

| Как изменили имя                                                   | Что со ссылками                                       |
|--------------------------------------------------------------------|-------------------------------------------------------|
| Переименовали в Mine или командой `element_rename`                 | Исправлены сразу                                      |
| Переименовали в Finder или `mv`, Mine открыт                       | Исправлены, как только пришло событие файла           |
| Переименовали в Finder или `mv`, Mine закрыт                       | Исправлены при следующем открытии пространства        |
| Записали текст в новый файл и удалили старый                       | Не исправлены: это другой физический файл             |
| Переименовали при закрытом Mine и удалили историю до его запуска   | Не исправлены: прежнее имя узнать неоткуда            |

Агенту, который переименовывает заметку, нужен `element_rename`, а не новый файл с тем же текстом.

### Параллельные изменения

Внутренняя блокировка Mine упорядочивает только собственные операции. Она не считается защитой от записи Obsidian. Исправление ссылок должно проверять исходную версию и сохранять фактически вытесненные конкурентные данные до подтверждения успешной записи. Конфликт не подтверждается как успешное исправление, а его данные остаются восстанавливаемыми.

Для macOS реализация проверяет атомарный обмен подготовленного файла и исходника с анализом вытесненной версии. Простая последовательность «прочитать, сравнить, заменить» недостаточна: между сравнением и заменой возможна чужая запись. Откат не должен уничтожать третью версию, появившуюся после обмена. Без участия второго редактора нельзя обещать сериализуемость всех записей; проверяется отсутствие тихой потери версий при собственном исправлении Mine.

Повторное наблюдение собственных изменений не вызывает нового переписывания неизменённых документов. Ошибка одного документа не прерывает чтение остальных.

### Переход и проверки

Старые подтверждённые соответствия используются только для переноса информации в однозначные ссылки при отсутствии противоречащей пользовательской правки. Миграция повторяема и не требует удаления исходного реестра. После перехода его удаление не меняет разрешение действующих ссылок.

Обязательные проверки: отсутствие и повреждение истории; удаление истории и индекса до перемещения; уникальные и совпадающие имена; кратчайшие различающие суффиксы; материал клиппера при закрытом приложении; новое имя через Finder с историей; новая пользовательская цель вместо старой; конкурентная запись на границе публикации; повторная обработка без переписывания; одинаковое разрешение ссылок в реальном Obsidian на временном пространстве.

## Разделение реализации

1. Агент общего ядра: индекс путей, разрешение и формирование ссылок, нативные адаптеры чтения.
2. Агент истории: переименования, переход, безопасное исправление документов, наблюдение и интеграционные проверки.
3. Агент сохранения: единые правила новых имён и ссылок во всех путях записи и обоих режимах клиппера.

Основной агент согласует интерфейсы до интеграции, проверяет сценарии целиком и отличает автоматические проверки от ручной приёмки. Агенты не создают дополнительных субагентов.

## Предыдущая реализация до перехода

Этот раздел описывает заменяемую реализацию, а не действующее правило чтения. Источник привязок находился в `.mine/file-identity.json` внутри пространства; с 13.10.2026 история лежит в производном хранилище Мака (раздел «История переименований на этом Маке»).
Он хранит записи файлов с `id`, текущим `path`, физическим ключом
`device/inode/created_ns`, размером и временем изменения. Привязки ссылок
хранят `source_id`, исходный текст ссылки, синтаксис и `target_id`. Журнал
незавершённых изменений хранит `pending_source_ids` и `pending_revisions`.

При нативном сохранении захваченного файла регистрация источника завершается в той же
восстанавливаемой операции до подтверждения успешной записи. Повтор операции
после прерывания восстанавливает регистрацию, поэтому открывать приложение для
первой регистрации нативного захвата не требуется. Автономный браузерный
клиппер не записывает физический ключ файла; для созданных им источников
первичная регистрация выполняется при первом нативном сканировании.

При первом чтении ссылка привязывается только к единственной подходящей цели.
Одинаковое имя в нескольких папках, одинаковый текст или одинаковые байты
файлов не разрешают выбрать одну из них. На том же томе перенос подтверждается
физическим ключом файла. Атомарная замена Markdown по прежнему пути сохраняет
идентичность только если прежний ключ не найден в другом месте пространства.
Позже появившаяся единственная цель может разрешить прежнюю неоднозначность.
Одинаковый исходный текст в frontmatter, wikilink и Markdown хранит отдельные
привязки по синтаксису. Если исходный текст в индексе противоречит файлу,
обновление ссылки не производится.

После подтверждённого переноса затронутые ссылки переписываются по точным
позициям в исходном Markdown. Для wikilink, Markdown-ссылки и ссылки в
frontmatter применяются соответствующие правила синтаксиса. Перемещение само
по себе не требует правки заголовка, текста элемента или иных пользовательских
свойств. SQLite и превью остаются производными.
Ошибка чтения одного документа оставляет его в очереди; остальные документы
продолжают обрабатываться.

Если файл перенесён до первой регистрации или перенос лишил его физического
ключа без переносимого маркера, одинаковые подходящие файлы не позволяют
доказать соответствие. Произвольное копирование между устройствами с удалением
исходника не гарантирует сохранение идентичности. Такая связь остаётся
неразрешённой. Автоматические проверки открытого и закрытого приложения,
одноимённых файлов и пересоздания индекса прошли. Ручная проверка интерфейса
установленной версии остаётся открытой. Сборка и установка приложения
подтверждены, но видимый результат не проверен.

## Историческая спецификация

Разделы ниже описывают прежнюю модель по имени файла и хэшу. Их допущения о
потере ссылок, выборе дублей по пути и отсутствии исходных метаданных отменены
текущим контрактом выше.

## Goal

Укрепить текущую filename-based модель идентичности элементов против реальных сценариев, при которых она сейчас теряет identity:

- in-app rename внутри Mine;
- rename `.md` файла в Obsidian или Finder;
- iCloud sync conflict files;
- Unicode normalization mismatch (NFC vs NFD) между устройствами;
- slug collision при clip'е второго элемента с тем же H1/readable seed.

**Не меняется:**

- идентичность элемента остаётся производной от имени `.md` файла (`file_stem`);
- никаких служебных UUID, `id`, `slug` полей не добавляется во frontmatter;
- `.md` файл остаётся чистым, human-readable markdown — принцип Markdown First сохраняется строго;
- Obsidian wikilink compatibility без изменений.

## Problem statement

Текущий контракт (`src-tauri/src/storage/files.rs:37`):

```rust
pub fn read_element_file(vault: &VaultLayout, path: &Path) -> Result<(String, String)> {
    let slug = vault.slug_for_path(path)...;
    ...
}
```

`slug = vault.slug_for_path(path)` делает identity filename-first и
vault-relative:

- **mutable**: rename файла = смена identity;
- **collision-prone**: два элемента с одинаковым заголовком получают суффикс `-2` в имени файла;
- **normalization-sensitive**: `закат-в-токио.md` на HFS+ (NFD) и APFS (NFC) могут не совпадать byte-level;
- **duplicate-prone**: iCloud conflict `sunset-tokyo (conflict).md` создаёт второй элемент с тем же контентом.

Последствия для пользователя:

- rename `sunset-tokyo.md` → `закат-токио.md`: thumb cache orphan, audio position потерян, wikilinks в других `.md` ломаются;
- iCloud conflict: в vault появляется дубликат элемента, пользователь не понимает, что это тот же контент;
- clip того же Twitter поста дважды: файлы `spotted-in-prod.md`, `spotted-in-prod-2.md`, `spotted-in-prod-3.md` засоряют vault.

## Scope

Входит в scope:

- явная in-app команда `rename_element_file(old_slug, new_stem)`;
- rename detection через content hash сопоставление в watcher;
- iCloud conflict detection и явный UX разрешения;
- NFC нормализация на всех boundary (watcher, scan, clipper);
- slug collision UX: semantic suffix вместо `-N`.

Не входит в scope:

- `id` / `uuid` / `slug` поле во frontmatter;
- sidecar `.meta.json` файлы;
- extended attributes (xattr) для идентификации;
- move в subfolder vault (остаётся flat-structure требованием);
- migration существующих `-2`, `-3` файлов (backfill tool — отдельный follow-up).

## Invariants

### Identity invariants

1. Identity элемента выводится только из `file_stem` `.md` файла.
2. Identity stable для immutable контента: если `.md` файл не менялся и не был перемещён, slug гарантированно тот же при каждом scan.
3. Rename файла без изменения body содержимого **не создаёт** новый элемент в DB — существующая запись обновляется.
4. iCloud conflict file (`<name> (conflict).md`) **не создаёт** второй элемент автоматически — требуется user decision.
   Заменено 11.10.2026: конфликт это неразрешённые версии `NSFileVersion` у одного файла, файл с любым именем индексируется как элемент ([SPEC_ICLOUD_CONFLICTS.md](SPEC_ICLOUD_CONFLICTS.md), ВК1).
5. In-app rename через Mine — канонический smart path: `.md` файл переименовывается, Mine-owned media rename-family переименовывается, wikilinks и file references переписываются по vault.
6. External rename через Finder / Obsidian сохраняет identity и derived artifacts, но **не** переписывает другие `.md` файлы и не переименовывает source media.

### Markdown First invariants

7. `.md` файл не содержит служебных полей идентификации.
8. Obsidian может открыть любой элемент Mine, увидеть только человекочитаемые поля (`Mine Collections`, `saved_at`, `url`, body H1, и т.д.); `frontmatter.title` остаётся legacy metadata, а не обязательным новым полем.
9. Wikilinks `[[sunset-tokyo]]` работают в Obsidian без Mine-specific processing.
10. In-app rename меняет filename stem only: it must not synthesize or rewrite
    `frontmatter.title`, and it must not edit body H1. External rename через
    Finder / Obsidian также не меняет title/H1.

### Watcher invariants

11. `notify` события `Remove` и `Create` в одном debounce окне с совпадающим content hash трактуются как rename, не как delete + create.
12. Rename detection работает только в пределах одного vault root — не корректирует cross-vault moves.
13. Content hash считается по **body после frontmatter**, чтобы rename с одновременной правкой тела не давал false positive.
14. In-app rename suppress'ит собственные watcher path events на короткое TTL-окно, чтобы source rewrite + file rename не re-enter'или watcher как внешние мутации.

## Architecture

### In-app rename

**Компоненты:**

1. **Tauri command** `src-tauri/src/commands/elements.rs`:
   - `rename_element_file(old_slug, new_stem) -> RenameElementResult { old_slug, new_slug }`;
   - `new_stem` трактуется как новое имя файла, не как `title` or body H1;
   - boundary normalizes stem в NFC, запрещает path traversal и пустое имя через общий `validate_slug`;
   - при занятом target возвращает typed error `NameTaken`, без silent suffix.

2. **Vault rewrite policy** в `src-tauri/src/commands/elements.rs`:
   - `.md` файл элемента переименовывается;
   - по всем parseable `.md` в vault переписываются `[[old_slug]]` / `![[old_slug]]` → `[[new_slug]]` / `![[new_slug]]`;
   - `frontmatter.file` / `thumbnail` и inline media references переписываются только для Mine-owned rename-family:
     - primary media `old_slug.ext` → `new_slug.ext`;
     - generated inline assets `old_slug (image N).*` / `old_slug (video N).*` → `new_slug ...`;
     - custom media filenames, не совпадающие с этими паттернами, остаются нетронутыми.

3. **Shared markdown rewrite helpers** в `src-tauri/src/domain/markdown.rs`:
   - `rename_wikilink_targets(body, old_slug, new_slug)` — pure rewrite text/link wikilinks;
   - `rename_inline_media_references(body, renames)` — pure rewrite для `![[...]]` и legacy `![](local_file)`;
   - remote URLs не меняются.

4. **Derived artifact migration**:
   - `src-tauri/src/storage/files.rs::rename_derived_artifacts(vault, old_slug, new_slug)` — переименовывает element-level thumb;
   - `src-tauri/src/storage/article_audio.rs::rename_all_artifacts(vault, old_slug, new_slug)` — переименовывает slug-bound audio `.wav` и sidecar, сохраняя `position_ms` и корректируя `audio_file_name` внутри sidecar;
   - если in-app rename меняет speakable article text, higher-level command инвалидирует перенесённый article-audio state вместо silent stale migration.

5. **Watcher suppression**:
   - `src-tauri/src/commands/state.rs` держит short-lived `suppressed_paths`;
   - `src-tauri/src/watcher/watch.rs` отфильтровывает эти события до `handle_event`;
   - это делает in-app rename атомарной для runtime: команды сами выполняют rewrite + rename, watcher не дублирует ту же работу.

Переименование, меняющее только регистр букв (решение пользователя 06.10.2026). На диске без различия регистра (по умолчанию в macOS) новое написание находит собственный файл элемента, и проверка отказывала с `NameTaken`. Теперь имя занято, только если путь называет другую запись каталога: `files::names_same_entry` сравнивает устройство и inode и требует одинакового канонического пути, так что вторая жёсткая ссылка на тот же файл остаётся чужим именем, а сравнения строк без учёта регистра нет. Новое написание допускается только для имени файла: путь, где в другом регистре набрана папка элемента, по-прежнему занят, потому что переименование папку не трогает. Правило общее для файла элемента и его медиа, страницы коллекции, превью и звука статьи, для `check_element_rename` и `check_collection_name` и для назначения в `StagedSourceMutation`. Простое переименование делает один `renamex_np(RENAME_EXCL)`, им APFS меняет регистр на месте; при переписанном тексте исходник сначала уходит в скрытое имя рядом и проверяется там, затем новый файл занимает имя, а при неудаче исходник возвращается. Ссылки, строка индекса с прежним id, подавление наблюдателя для обоих написаний и оповещение вкладок работают как при любом переименовании. Новая коллекция, отличающаяся от существующей только регистром, по-прежнему отклоняется.

### Rename detection

**Компоненты:**

1. **Pending remove queue** в `src-tauri/src/watcher/handler.rs`:
   - при `notify::Event::Remove` для `.md` файла — читаем content hash из DB (добавляется новая колонка `body_hash TEXT`);
   - помещаем `{ slug, body_hash, deadline: now + 500ms }` в in-memory `PendingRemoves`;
   - через 500ms без `Create` match — commit как реальное удаление, orphan cleanup запускается.

2. **Rename match** при `notify::Event::Create` для `.md` файла:
   - читаем новый файл, парсим frontmatter + body, считаем body hash;
   - ищем в `PendingRemoves` запись с тем же hash;
   - если найдена — выполняем `rename_slug(old_slug, new_slug)`, переименовываем derived artifacts в app data;
   - эмитим событие `element:renamed { old_slug, new_slug }`;
   - Pending remove помечается как consumed, не обрабатывается дальше.

3. **Cache file rename helpers** в `src-tauri/src/storage/files.rs`:
   - `rename_derived_artifacts(vault, old_slug, new_slug)` — переименовывает element-level `.jpg`;
   - `storage::article_audio::rename_all_artifacts(vault, old_slug, new_slug)` — переименовывает `.wav`, sidecar `.json`, сохраняет `position_ms`;
   - rename в app data derived store, не в vault.

**Boundary:** external rename **не** переписывает другие `.md` файлы и **не** переименовывает source media. Это deliberate отличие от in-app rename.

### iCloud conflict detection

> Заменено решением пользователя 11.10.2026:
> [SPEC_ICLOUD_CONFLICTS.md](SPEC_ICLOUD_CONFLICTS.md). Конфликт определяет
> системный механизм версий файлов (`NSFileVersion`), а не имя файла; таблица
> хранит путь от корня с папками; прежняя версия уходит в Корзину, а не в
> `conflicts-archive`. Ниже описана прежняя реализация; замена реализована
> 11.10.2026 в Phase 45 ([PLAN.md](PLAN.md), этапы от 45.3 до 45.6).

**Компоненты:**

1. **Conflict filename pattern** в `src-tauri/src/watcher/handler.rs`:
   - regex `(?i)\s*\(conflicted? copy[^)]*\)\.md$|\s*\(conflict\)\.md$` на filename;
   - iCloud Drive использует варианты `(conflicted copy)`, `(conflict)`, `(user's MacBook Pro conflicted copy)`.

2. **Conflict surface в DB:**
   - новая таблица `vault_conflicts`:
     ```sql
     CREATE TABLE vault_conflicts (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         base_slug TEXT NOT NULL,
         conflict_slug TEXT NOT NULL,
         detected_at TEXT NOT NULL,
         UNIQUE(base_slug, conflict_slug)
     )
     ```
   - при scan conflict file — записываем в таблицу вместо создания элемента.

3. **Frontend UX** в `src/components/Sidebar.tsx` через `VaultConflictsBanner`:
   - badge `N conflicts detected` в sidebar header slot;
   - клик открывает диалог `ConflictResolutionDialog`;
   - для каждого конфликта три варианта (соответствуют `ResolveAction` enum в [`src-tauri/src/commands/conflicts.rs`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/commands/conflicts.rs)):
     - `Keep original` (`keep_original`) — удалить conflict file;
     - `Keep conflict version` (`keep_conflict`) — архивировать base в `.arena/conflicts-archive/<slug> (archived <timestamp>).md` и переименовать conflict file поверх base slug;
     - `Dismiss for manual merge` (`dismiss_for_manual_merge`) — закрыть запись в `vault_conflicts` без изменений на диске; пользователь мержит файлы вручную в Obsidian.

> Diff-view как опциональное расширение перед dismiss — backlog ([PLAN.md](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/PLAN.md) § Backlog → «Conflict diff view»).

### NFC normalization

**Правило:** все входящие filename паттерны нормализуются в NFC **на boundary**.

**Канонический helper:** [`domain/vault.rs::normalize_filename_stem`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/domain/vault.rs) — предпочтительная точка вызова `.nfc().collect()` для всех path→slug преобразований. При добавлении новой path boundary — переиспользовать helper, не дублировать `.nfc().collect()`. Для slug-генерации из произвольной user-строки (body H1, readable seed, url) доступен второй канал — `domain::element::sanitize_for_filename` (вызывает `.nfc()` внутри и дополнительно фильтрует fs-unsafe символы).

**Точки применения** (boundary, где path/slug впервые попадает в runtime):

1. [`watcher/handler.rs::path_to_slug`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/watcher/handler.rs) — превращение path в slug в watcher events и `full_scan` (включая iCloud conflict detection через `detect_icloud_conflict`). Покрывает результат `scan_md_files` и notify-события.
2. [`storage/files.rs::read_element_file`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/storage/files.rs) — NFC при извлечении slug из `file_stem()` перед возвратом содержимого.
3. [`commands/elements.rs`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/commands/elements.rs) rename target — NFC при rename операции.
4. [`domain/vault.rs::validate_slug`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/domain/vault.rs) — NFC при валидации slug перед записью.
5. [`domain/element.rs::sanitize_for_filename`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/domain/element.rs) — NFC внутри `suggest_slug`. Покрывает весь slug-generation path: clipper native host (`bin/native_host.rs`), Are.na import, IPC команды создания элементов.
6. [`asset_protocol::decode_request_path`](file:///Users/i_iii/Проекты/Личные%20проекты/Mine/src-tauri/src/asset_protocol.rs) — NFC при декодировании WebView asset URL (защита от NFD путей с HFS+ или wikilink с кириллицей до нормализации).

**Верификация** полноты списка:

```
Grep "normalize_filename_stem|\.nfc\(\)" src-tauri/src/
```

Каждое срабатывание соответствует одной из точек выше, тесту этого helper'а, или внутренним вызовам внутри `normalize_filename_stem` / `sanitize_for_filename`.

**Зависимость:** `unicode-normalization = "0.1"` объявлена в `src-tauri/Cargo.toml` как explicit dependency.

### Slug collision UX

**Текущее поведение** (после Phase 16 human-readable filenames): при collision `sunset-tokyo.md` → генерится `sunset-tokyo (2).md`.

**Новое поведение:**

1. Расширение при повторном сохранении того же URL (detected via `element.url` DB match) **не создаёт** новый элемент, показывает: `Already saved: [Open in Mine]`.
2. Расширение при разных URL but identical H1/readable slug seed — суффикс ` — YYYY-MM-DD` вместо `(2)`:
   - `sunset-tokyo.md` (первый)
   - `sunset-tokyo — 2026-04-22.md` (второй)
   - filename остаётся осмысленным, пользователь видит дату сохранения как differentiator.
3. Manual create в UI — при collision модаль `Name taken`: пользователь вводит своё имя, нет автоматического `-2`.

## Failure modes

| Situation | Behaviour |
|---|---|
| Rename + edit в одном debounce окне | Content hash не совпадает → rename не детектится → treated as delete + create. Acceptable: rare case, user может вручную восстановить |
| Два одинаковых элемента с одинаковым body (clipboard duplicate) | Content hashes совпадают, rename detection может ошибочно link'нуть. Mitigation: require `file_stem` также не совпадающим в pending queue — true rename всегда меняет stem |
| In-app rename на уже занятое имя | Команда не делает silent ` (2)`, а возвращает typed `NameTaken`; UI просит ввести другое имя |
| External rename оставил старые wikilinks в других заметках | Acceptable boundary: identity и derived state сохраняются, но другие `.md` не переписываются автоматически |
| Conflict file detected но user ignored | Badge остаётся в sidebar, элемент не создаётся. На следующем open — re-detection, badge не исчезает до явного решения |
| Rename в subfolder | Create в subfolder не обнаруживается (scan non-recursive), pending remove висит 500ms и commit как delete. Acceptable: subfolder move документирован как unsupported |
| NFC/NFD двойная запись | Первый scan нормализует, элемент видится одним. Second device с другой normalization — при следующем iCloud sync filename переписывается, watcher видит как rename, content hash сохраняет identity |
| Clipper native host в stale state | Compatibility gate Phase 17 уже блокирует — этот spec не добавляет новых failure paths |

## Migration

**Существующие `-2`, `-3` файлы:** остаются как есть. Это валидные имена, collision уже разрешён. Backfill tool для массового переименования — отдельный follow-up в backlog.

**Существующие iCloud conflict files:** при первом scan после deploy этой фазы — записываются в `vault_conflicts`, пользователь видит badge. Ранее созданные дубликаты остаются в DB как отдельные элементы до явного разрешения.

**DB schema migration:**

1. `ALTER TABLE elements ADD COLUMN body_hash TEXT` — nullable, backfill при первом scan через `UPDATE elements SET body_hash = ? WHERE slug = ?` для каждого existing элемента.
2. `CREATE TABLE vault_conflicts` — idempotent `IF NOT EXISTS`.

**Legacy frontmatter:** никаких изменений. Файлы vault не трогаются.

## Testing plan

### Unit tests

- `src-tauri/src/commands/elements.rs`:
  - `rename_element_file_rewrites_links_and_inline_media`
  - `rename_element_file_does_not_rewrite_frontmatter_title_or_body_h1`
  - `rename_element_file_leaves_custom_media_filenames_untouched`
  - `rename_element_file_rejects_taken_name`
- `src-tauri/src/watcher/handler.rs`:
  - `rename_detection_preserves_identity_on_matching_hash`
  - `rename_detection_ignores_unmatched_removes_after_timeout`
  - `rename_detection_ignores_content_change_without_rename`
  - `rename_detection_works_with_unicode_filenames`
  - `external_rename_does_not_rewrite_other_markdown_files`

- `src-tauri/src/storage/files.rs`:
  - `rename_derived_artifacts_moves_thumb`
  - `conflict_filename_detection_matches_icloud_variants`

- `src-tauri/src/storage/article_audio.rs`:
  - `rename_all_artifacts_updates_sidecar_and_audio_file_name`

- `src-tauri/src/domain/vault.rs`:
  - `nfc_normalization_idempotent`
  - `nfc_normalization_canonicalizes_cyrillic_stems`

- `src-tauri/src/domain/markdown.rs`:
  - `rename_wikilink_targets_updates_text_and_embed_forms`
  - `rename_inline_media_references_updates_wikilinks_and_legacy_markdown`

### Integration tests

- end-to-end in-app rename в test vault: create element, rename via command, verify `.md` renamed, DB slug updated, Mine-owned media rewritten, `frontmatter.title` and body H1 unchanged, thumb moved, stale article-audio unchanged unless speakable body text changed by a separate edit;
- external rename в test vault: rename `.md` вручную, verify DB slug updated, derived artifacts preserved, no duplicate element;
- iCloud conflict simulation: create `foo.md` + `foo (conflict).md` with different bodies, verify `vault_conflicts` entry, verify second element NOT created in `elements`;
- NFC roundtrip: write filename в NFD, read back, verify matched как NFC в DB.

### Manual QA

- реальный Mine vault: переименовать 3-5 элементов внутри Mine и убедиться что `.md`, Mine-owned media, wikilinks и derived artifacts обновились;
- реальный Mine vault: переименовать 3-5 элементов в Obsidian/Finder, убедиться что thumb и audio переносятся, но другие заметки не переписываются;
- реальный iCloud Drive конфликт: синхронизировать vault между двумя Mac, спровоцировать sync conflict, убедиться что Mine показывает banner, не создаёт дубликат элемента.

## Acceptance criteria

1. In-app rename внутри Mine: `.md` файл переименован, Mine-owned rename-family переименован, wikilinks и file references обновлены, `frontmatter.title` and body H1 are not rewritten, thumb перенесён; если отдельный body/H1 edit меняет speakable article text, stale article-audio инвалидируется.
2. Rename `.md` файла в Obsidian/Finder: identity сохраняется, thumb cache не становится orphan, audio position сохраняется, другие `.md` файлы не переписываются silently.
3. iCloud conflict file: появляется в `vault_conflicts`, не создаёт второй элемент в `elements`, UI показывает banner с вариантами разрешения.
4. Rename с одновременным edit body (same debounce window): content hash не совпадает, treated как delete + create — documented edge case, acceptable.
5. NFC/NFD mismatch между устройствами: при первом scan после sync filename нормализуется в NFC, identity сохраняется.
6. Повторное сохранение того же URL: расширение детектит via DB match, показывает `Already saved`, не создаёт дубликат.
7. Повторный clip разных URL с одинаковым H1/readable slug seed: filename получает `— YYYY-MM-DD` suffix вместо `-2`.

## Known residuals

- `move в subfolder` остаётся unsupported. Acceptable: Mine контракт — flat vault structure.
- `rename + edit в одном debounce окне` теряет identity. Acceptable: rare, documented.
- External rename не переписывает wikilinks и custom file references в других заметках. Acceptable: canonical smart path — in-app rename.
- Existing `-2`, `-3` файлы остаются как есть. Migration опциональна, не входит в scope.
- Cross-vault move (из одного Mine vault в другой) остаётся unsupported. Acceptable: Mine работает с одним active vault одновременно.

## Assumptions

- `notify` crate debounce 500ms достаточно для типичного rename через Obsidian / Finder: оба инструмента emit delete+create в пределах 50-200ms.
- Content hash SHA-256 первых 8 bytes достаточен для практической уникальности — коллизия требует либо identical body (legitimate duplicate), либо deliberate collision attack (out of scope).
- User, обнаруживший `vault_conflicts` banner, разрешает его в течение сессии — длительное игнорирование приемлемо, элементы не создаются.
- Obsidian не пишет служебные поля в frontmatter существующих `.md` файлов Mine — это уже предположение Markdown First, не ослабляется.
