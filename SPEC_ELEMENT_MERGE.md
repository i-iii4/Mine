# Element Merge Specification

**Состояние:** реализовано. Источник: строка «Status» ниже. **Сверка с кодом:** 15.11.2026, существование названных файлов; 01.12.2026, раздел «Video Covers» и обе формы заметки-источника по коду и тестам (`commands/elements.rs`, `commands/elements_body_media_tests.rs`).

Related documents: [PRINCIPLES.md](PRINCIPLES.md) | [ARCHITECTURE.md](ARCHITECTURE.md) | [PLAN.md](PLAN.md) | [SPEC_ELEMENT.md](SPEC_ELEMENT.md) | [SPEC_GROUP_SELECTION.md](SPEC_GROUP_SELECTION.md) | [SPEC_FRONTEND.md](SPEC_FRONTEND.md) | [SPEC_STORAGE.md](SPEC_STORAGE.md) | [SPEC_OBSIDIAN_WIKILINKS.md](SPEC_OBSIDIAN_WIKILINKS.md) | [SPEC_COLLECTIONS_OBSIDIAN_LINKS.md](SPEC_COLLECTIONS_OBSIDIAN_LINKS.md) | [SPEC_TEXT_SELECTION_EXTRACTION.md](SPEC_TEXT_SELECTION_EXTRACTION.md) | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)

Status: implemented.

## Goal

Add a batch `Merge` action for Grid group selection. The user can select two
or more elements, choose the order, and replace them with one new Markdown element
that preserves all selected content, media references, collection membership
and note relationships.

The operation is destructive to the source element `.md` files but non-destructive
to media files. Merge must feel like a local Markdown operation, not like an
opaque database mutation.

## Product Contract

### User Scenario

1. User enters Grid group selection and selects two or more elements.
2. The bottom batch action island shows `Merge` between collection actions and
   `Delete`.
3. User presses `Merge`.
4. Mine opens a modal dialog with the selected elements in their current merge
   order.
5. User can drag rows by a handle to reorder the elements.
6. User confirms `Merge`.
7. Mine creates one new element, removes the original selected elements, clears
   group selection and keeps the user near the same Grid viewport.

### Action Availability

`Merge` is available only when `selectedSlugs.size >= 2`.

Surfaces:

| Surface | Contract |
|---|---|
| Bottom batch action island | Shows `Merge` between `Connect`/`Disconnect` and `Delete`. |
| Focused-element batch `Cmd+K` menu | Shows the same `Merge` command when at least two elements are selected. |
| Single-element menu | Does not show `Merge`. One element is not a merge set. |
| Detail | Out of scope. Merge is a Grid group-selection action. |

Bottom island order:

```text
<count>  Connect  Disconnect?  Merge  Delete  X
```

Focused-element batch menu order:

```text
<count header>
Connect
Disconnect?   // only inside a concrete collection route
Merge         // only when selected count >= 2
Delete
```

Icon policy follows the current batch menu contract:

- `Connect` keeps the `Plus` icon;
- `Disconnect`, `Merge` and `Delete` keep empty leading slots for text
  alignment and do not render decorative icons;
- destructive color is used only for `Delete`.

## Merge Dialog

### Copy

All visible text is English.

Recommended copy:

| Element | Text |
|---|---|
| Title | `Merge 2 elements`, `Merge 36 elements` |
| Helper | `Drag elements to set the merge order.` |
| Cancel button | `Cancel` |
| Confirm button | `Merge` |

The helper is intentionally instructional but short. It explains why the list
is reorderable without adding a second heading.

### Layout

The dialog uses the existing application dialog shell and animation. It must
not introduce a new modal style.

Structure:

1. Header:
   - title `Merge N elements`;
   - helper text.
2. Reorderable element list.
3. Footer with `Cancel` and `Merge`.

The selected-element list scrolls when it does not fit. Header and footer stay
fixed. Only the repeated row list scrolls.

### Element Row Reuse

Rows reuse the shared element-reference row `ElementReferenceRow`: compact shell,
`MicroPreviewThumbnail`, thumbnail on the left, and filename/display label on
the right. The Detail media delete confirmation lists its connected elements with
the same row. Detail `RELATED NOTES` used it until 07.10.2026; it now shows the
search's row (`ElementRow`, SPEC_FRONTEND.md).

Implementation requirement:

- use `ElementReferenceRow` from `MergeElementsDialog`;
- do not duplicate row classes or rebuild a lookalike row in the merge dialog.

Merge-specific additions:

- a drag handle is placed to the left of the reused row content;
- the handle is the only drag activation surface;
- dragging the row must not open an element and must not conflict with dialog
  scroll;
- the row still truncates long titles exactly like the Detail related-note row.

### Reordering

The initial order is deterministic:

1. current Grid visual order for selected elements;
2. if opened from keyboard batch menu, the focused element may be moved to the
   first position only if it is already the first selected visual element under
   Grid order. Keyboard focus itself must not secretly reorder the merge set.

The dialog order is the only source of truth for backend merge order. The
backend must not reorder `ordered_slugs` by slug, id, saved date or current
collection order.

The dialog takes the selection when it opens and keeps its rows and their
order while it is open: a feed reload under the open dialog (a new list of
the selected elements, often in another order) does not reset the order the
person set. The next opening takes the selection as it is then
([SPEC_DEEP_AUDIT.md](SPEC_DEEP_AUDIT.md), Е1.7).

Keyboard support:

- `Escape` closes the dialog without merging;
- `Tab` follows normal dialog focus order;
- sortable keyboard reordering may use the existing dnd-kit keyboard sensor if
  already available in the project, but pointer reordering is the required
  first-class path.

## Output Markdown Contract

Merge creates one new `article` element. It does not create a media element even if
all selected elements are media elements, because the result has a multi-section body.

### New Frontmatter

The new element frontmatter is canonical Mine Markdown:

```markdown
---
type: article
url: https://example.com/source
author: Author Name
Mine Collections:
  - "[[Collection A]]"
  - "[[Collection B]]"
Mine Related Notes:
  - "[[Related Note]]"
saved_at: 2026-05-27T12:00:00Z
source: element-merge
---
```

Rules:

| Field                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
|----------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `type`               | Always `article`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `url`                | First safe `http://` or `https://` `url` in merge order. Empty, relative or non-openable values are ignored so the merge can fall through to the next element.                                                                                                                                                                                                                                                                                                                                                  |
| `author`             | First non-empty `author` in merge order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `description`        | First non-empty `description` in merge order, only if present.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Mine Collections`   | Ordered union of every selected source element's `Mine Collections`, deduped by collection ref.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `Mine Related Notes` | Ordered union of every selected source element's related-note refs, after relationship rewrite rules below.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `saved_at`           | Merge time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `source`             | Literal `element-merge`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `file`               | Omitted. Media references live in the body sections.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `thumbnail`          | First non-empty `thumbnail` in merge order: the cover of the first element that has one is the merged element's cover. A reference written as a path from the note (`./`, `../`) is written again from the merged element's folder; any other form is copied as written. The covers of the other elements are embedded in their sections (Source Element Content Mapping), except the cover of a YouTube video, which goes to `Mine Video Covers` (Video Covers).                                               |
| `Mine Video Covers`  | The covers of the YouTube videos of the merged text: the entries of every source and the covers of the sources saved from a YouTube page, one entry for a video, the first in merge order (Video Covers). Omitted when there is none.                                                                                                                                                                                                                                                                           |
| `Mine Source Media`  | First non-empty value in merge order. Provenance only, as on the source element.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| User properties      | Every key Mine does not own (`MINE_FRONTMATTER_KEYS`), from every source, after Mine's keys: Obsidian `tags`, `aliases`, `rating`, any other. A key one source has keeps its value. A key several sources have takes the first value in merge order; when any of the values is a list, the merged value is the ordered union of all of them, each value once, a single value counting as one item. The merged note is read back before it is written: Mine's fields and these properties must read as composed. |
| `title`              | Not synthesized. Legacy `title` is not copied into new writes.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `width` / `height`   | Omitted. A merged article is not one primary media asset.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`source: element-merge` records operation provenance. It must not be confused with
the user's source URL, which lives in `url`.

### Filename / Slug

The backend generates a readable unique filename.

Seed priority:

1. first selected element display label;
2. first selected element fallback label;
3. `Merged elements`.

The merged element takes the seed as its name, with nothing added (user's
decision of 12.12.2026). Until then the name ended in ` — merged`. The suffix
said nothing about the content, and it stood in the title of the tile:
`XT-6 SHADOW (2) — merged`.

The merge removes its source notes, so their names are free for the merged
element (`unique_new_element_slug_once_gone`). A first element named by its
file gives the merged element that very name. A name held by a note outside
the merge stays with that note, and the merged element takes the next free
name by the rule of every save (`select_unique_file_stem`).

Example, a merge of `Braun Design.md` with `Dieter Rams.md`:

```text
Braun Design.md        the name of the first element, free after the merge
Braun Design (2).md    another `Braun Design.md` stands in another folder
```

Elements merged before 12.12.2026 keep their names. The tile still reads
` — merged` as a suffix of the app when it looks for a name repeated in the
text (`src/lib/repeatedName.ts`).

The filename is identity. The merge path must not write a synthetic `title:`
just to control the visible label.

### Body Sections

The body is composed in the user-defined order. Every source element contributes
one section. Sections are separated by a horizontal rule.

Template:

```markdown
<element content>

Source: [example.com](https://example.com/article)
Author: Author Name

---

<next element content>
```

Section rules:

1. Preserve body Markdown bytes as much as possible.
2. Trim only outer blank lines around each section.
3. Keep existing headings, inline media wikilinks, Markdown links and Obsidian
   block ids.
4. Do not rewrite image syntax to another format. Existing canonical
   `![[media.ext]]` stays canonical.
5. Do not add a section heading unless it already exists in the source body.
6. Append `Source:` only when that source element has a safe `http://` or
   `https://` `url`; relative placeholders such as `/` are treated as missing
   source metadata.
7. Append `Author:` only when that source element has `author`.
8. Escape Markdown-special characters in appended author text.
9. If a source section has no body and no renderable media/url fallback, write
   the element display label as plain text so the section is not empty.

### Source Element Content Mapping

| Source element shape                                                     | Section content                                                                                                                                                                                                                                                               |
|--------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Bodyful article/element                                                  | Source body as-is, trimmed at section boundary only.                                                                                                                                                                                                                          |
| Empty-body media element with `media_file`                               | `![[<media_file>]]`. A note that names the file in its `file` property gets the embed; a note in the current form holds the same embed as its text already ([SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md), МТ1). Both give one section, with the file embedded once. |
| Element saved from a YouTube page whose text lacks the line of its video | Source body with the line `![](https://www.youtube.com/watch?v=<id>)` placed as in a new note: under the first-level heading, else first (МТ1.2, МТ11.6).                                                                                                                     |
| Empty-body link element with `url` and no media                          | Markdown link using display label as text.                                                                                                                                                                                                                                    |
| Empty-body file/video element with `media_file`                          | `![[<media_file>]]`.                                                                                                                                                                                                                                                          |
| Empty-body element with neither media nor url                            | Display/fallback label as plain text.                                                                                                                                                                                                                                         |

Media-element sections may also append `Source:` and `Author:` if those fields are
present on the source element.

A source element's `thumbnail` that is not the merged element's cover is embedded
in its section after the element's own `file` embed, unless the section already
names it: `![[<thumbnail>]]`, or `![](<path>)` for a path from the note and
for a remote picture. Every cover stays referenced by the merged element, so
merge leaves no media file without a reference (decision of 13.10.2026,
[SPEC_DEEP_AUDIT.md](SPEC_DEEP_AUDIT.md), Е1.8).

The cover of a YouTube video is the exception: it is never embedded as a
picture, or the cover of the video would stand under its own player. It goes
to `Mine Video Covers` (Video Covers).

### Video Covers

Rules of [SPEC_NOTE_BODY_CONTENT.md](SPEC_NOTE_BODY_CONTENT.md), МТ11.5,
«Слияние», decided 30.11.2026 and implemented 01.12.2026
(`plan_merged_video_covers`).

1. The entries of `Mine Video Covers` of every source are joined in merge
   order. One video has one entry, the first; an entry whose file name names no
   video is kept as it is. The files keep their names.
2. A source saved from a YouTube page (its `url` is a YouTube video) holds the
   cover of that video in `thumbnail`. The cover joins the list as the entry of
   its video. A cover is paired with its video by the identifier in its file
   name, and a cover from `thumbnail` is named after its note, so the merge
   renames the file to `<merged note> (poster <video id>).<ext>`; the name is
   unique in the space (`select_unique_file_stem`). The rename is one write of
   the same atomic mutation as the merge.
3. The cover keeps its name when a note outside the merge names the file, when
   the text of a merged element names it, or when the file is not in the space.
   Its entry then stands in the list without a video, the file stays a file of
   the merged element, and the player of that video draws its cover from its
   address on YouTube. The index answers who names the file; no note is read.
4. One cover stays out of the list: the cover that becomes the merged
   element's `thumbnail` while the merged element's `url` is its video. The two
   are paired by the address, as in a note saved from YouTube, and the file
   keeps its name.
5. When the first cover in merge order is the cover of a YouTube video and the
   merged element's `url` is another address, the cover is both the merged
   element's `thumbnail` (the tile of the feed) and an entry of the list (the
   cover of its video); `thumbnail` holds the new name of the file.
6. A second source of a video already covered adds no entry. Its cover file is
   left as it is and is listed by Orphans once nothing names it: merge deletes
   no media.
7. Every source saved from a YouTube page shows its video in its section by
   the line of that video. A source of the earlier form, without the line, gets
   it (`note_format::missing_youtube_line`). The merged element holds one
   address, so the video of any other source would otherwise be lost with its
   `url`.

### Example

Input A:

```markdown
---
type: article
url: https://example.com/a
author: Ada
Mine Collections:
  - "[[Research]]"
saved_at: 2026-05-20T10:00:00Z
source: browser-extension
---

# First Article

Text A.
```

Input B:

```markdown
---
type: image
file: "[[diagram.png]]"
Mine Collections:
  - "[[Research]]"
  - "[[Diagrams]]"
saved_at: 2026-05-21T10:00:00Z
source: media-asset-action
---
```

Output:

```markdown
---
type: article
url: https://example.com/a
author: Ada
Mine Collections:
  - "[[Research]]"
  - "[[Diagrams]]"
saved_at: 2026-05-27T12:00:00Z
source: element-merge
---

# First Article

Text A.

Source: [example.com](https://example.com/a)
Author: Ada

---

![[diagram.png]]
```

### Preview Tiles

Merged-элемент — это `article` с multi-section body, поэтому его preview-манифест
(social/article tiles) собирается из **всех** `---`-секций body, а не только из
первой. Element merge склеивает секции через `\n\n---\n\n`, и реальное медиа часто
живёт в поздних секциях; сбор только по первой секции терял бы эти тайлы и их
постеры (`extract_social_preview_tiles`, `src-tauri/src/storage/index.rs`).
`PREVIEW_TILE_LIMIT = 4` действует глобально по всему body, порядок тайлов —
порядок медиа в документе.

Правило действует для любого слитого элемента, какой бы адрес ему ни дал первый
из слитых (10.11.2026). Слитый элемент узнаёт `source: element-merge`
(`plans_every_part`, `src-tauri/src/storage/index.rs`). До этого план по всем
частям строился только для адреса поста X или Instagram. Слитый элемент с
адресом обычной страницы брал одни картинки: видео второй части не
становилось плиткой, и элемент рисовался одной плиткой первой картинки,
байт в байт как первый из слитых. Так было в слиянии 10.11.2026 картинки
страницы и поста с видео.

Видео, постер которого Rust не декодирует, остаётся плиткой: постер делает
браузер (`save_tile_poster`, SPEC_THUMBNAILS.md, Phase 2), а пока его нет,
превью элемента не готово. Уже слитые элементы получают новый план при
открытии пространства: версия схемы превью 4 строит план заново только им,
остальные элементы сохраняют готовые превью
(`backfill_missing_preview_manifest`).

Проверки: `a_merged_element_takes_a_tile_from_every_part_its_video_included`,
`preview_recipe_four_plans_merged_elements_again_and_keeps_the_rest`
(`storage/index.rs`) и
`a_merge_of_a_picture_and_a_video_post_draws_both_and_keeps_no_picture_of_its_elements`
(`commands/elements.rs`, настоящий ролик H.264 из
`src-tauri/src/storage/fixtures/tiny-h264.mp4`). Все три падали до
исправления.

## Media Ownership

Merge must never copy, rewrite or delete media files. The one file it renames
is the cover of a YouTube video that joins `Mine Video Covers` (Video Covers,
rule 2).

Rules:

1. Existing media filenames remain unchanged, except that cover.
2. Source body media embeds are copied as references into the merged body.
3. Empty-body media elements become body wikilinks to their existing media file.
4. No new media binary is created.
5. No media binary is deleted as part of merge.
6. After merge, media lifecycle belongs to the new merged element and any other
   remaining references in the vault.

This is stricter than delete behavior. Merge removes source `.md` elements, but
it does not perform unused-media cleanup. Deleting media remains an explicit
delete operation.

## Relationship Preservation

Merge is a many-to-one graph operation. It must preserve both outgoing
relationships from selected source elements and incoming relationships from other
notes/elements.

### Outgoing Relationships

The merged element keeps the union of:

1. source elements' `Mine Related Notes` values;
2. source bodies' existing Obsidian wikilinks and Markdown links, because body
   content is copied into the merged body;
3. fragments of block references such as `[[Source#^block-id]]`.

Rules:

- remove references that point to any selected source slug, because those
  elements are deleted;
- dedupe by normalized target while preserving first occurrence order;
- preserve fragments of block references and aliases when the target remains
  outside the selected set.

### Incoming Relationships

Any parseable Markdown file outside the selected source set that links to a
selected source slug must be rewritten to the new merged slug.

This includes:

- body wikilinks: `[[Old Element]]`, `[[Old Element|alias]]`,
  `[[Old Element#^block-id]]`;
- frontmatter `Mine Related Notes`;
- frontmatter `Mine Collections` is not rewritten, because selected elements are
  not collection pages.

Many-to-one rewrite rules:

| Old target | New target |
|---|---|
| `[[Old Element]]` | `[[Merged Element]]` |
| `[[Old Element|alias]]` | `[[Merged Element|alias]]` |
| `[[Old Element#^block-id]]` | `[[Merged Element#^block-id]]` |
| `[[Old Element#^block-id|alias]]` | `[[Merged Element#^block-id|alias]]` |

Preserving `#^block-id` is valid because merge copies source body content,
including existing Obsidian block ids, into the merged body.

### Text-Selection Extraction Scenario

When a user previously created an excerpt element from article `A`, that excerpt
stores `Mine Related Notes: [[A#^block-id]]`. If article `A` is later merged
with other selected elements into `M`, the excerpt element must be rewritten to
`[[M#^block-id]]`. This keeps the excerpt visible as a related note of the new
merged element.

This behavior is required. Without it, merge would silently break one of the
core relationship use cases.

## Backend Command Contract

The frontend must not compose merge from independent `createElementFile`,
`deleteElement` and rename calls. Merge is one backend command.

### Tauri Command

```rust
#[tauri::command(rename_all = "snake_case")]
fn merge_elements(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_slugs: Vec<String>,
) -> Result<MergeElementsResult, MergeElementsError>
```

### TypeScript Wrapper

```ts
type MergeElementsResult = {
  element: IndexedElement;
  merged_slug: string;
  removed_slugs: string[];
};

function mergeElements(orderedSlugs: string[]): Promise<MergeElementsResult>;
```

`removed_slugs` lists the source slugs that name no element after the merge. A
source slug the merged element took («Filename / Slug») is `merged_slug` and is
not in the list.

### Validation

The backend validates before writing:

1. vault is open;
2. `ordered_slugs.length >= 2`;
3. slugs are unique after normalization;
4. every source `.md` exists;
5. every source element is parseable;
6. no source element is a `channel` collection page;
7. the generated output slug does not collide with an existing `.md`;
8. all media refs copied into the merged body are local safe refs or existing
   remote URLs already present in source Markdown.

### Error Shape

```rust
#[derive(Debug, Error, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum MergeElementsError {
    NoVault,
    TooFewElements,
    DuplicateSlug { slug: String },
    ElementNotFound { slug: String },
    ElementNotMergeable { slug: String },
    InvalidSlug { slug: String, reason: String },
    ReferenceRewriteFailed { path: String, message: String },
    Internal { message: String },
}
```

Errors are recoverable: the dialog stays open, selection stays intact, and the
user can cancel or retry.

## Backend Algorithm

Merge is staged and transaction-like. Because the source of truth is the
filesystem, the command cannot rely only on SQLite transaction semantics.

Algorithm:

1. Read every source `.md` in `ordered_slugs`.
2. Parse every source element and build a pure `MergePlan`.
3. Generate output slug and output Markdown bytes with create-new collision
   protection.
4. Build many-to-one rewrite specs for every parseable non-selected `.md` file
   that references selected source slugs.
5. Suppress watcher paths for the new element, removed source elements and rewritten
   files.
6. Write the new merged `.md` using create-new semantics.
7. Apply external relationship rewrites.
8. Delete selected source `.md` files: each goes to the Trash.

   When the merged note takes the name of a source («Filename / Slug»), the
   order of that one file differs: the external rewrites come first, then the
   source goes to the Trash, then the merged note is written under its name
   with the same create-new semantics, then the other sources go. The source
   mutation gives the name of a file it sends to the Trash to one new file
   written after it (`take_freed_name` in `source_mutation.rs`). The row of
   that source in the index becomes the row of the merged element, and its
   pictures are removed before the pictures of the merged element are made.
9. Delete only source-element derived artifacts such as stale thumbnails/index
   rows. Do not delete media binaries. Every derived picture of a source element
   goes: its thumbnail, the thumbnail's levels and its feed tiles, through
   the one function every removal of elements uses
   (`thumbnails::remove_element_pictures`, SPEC_THUMBNAILS.md, «Свои записи
   Mine»). Until 10.11.2026 only the thumbnail went, and the levels and
   tiles of merged elements stayed in the cache.
10. Project the new element and every rewritten file from their committed
    Markdown bytes, including `source_index_state`; remove the selected source
    rows and their source-state rows in the same SQLite transaction.
11. Reconcile the merged element and every rewritten external element through the
    canonical `derived_preview` pipeline before publishing the mutation. For
    Rust-decodable local media, the returned element and rewritten route rows must
    already have `Ready` previews whose `preview_source_stamp` matches their
    committed source stamps. Browser-decode-required formats may remain typed
    non-ready and continue through the existing browser upgrade path.
12. Emit events:
    - `element:added` for the merged element;
    - `element:removed` for each removed source slug;
    - `thumb:updated` for the merged slug only after the synchronous preview
      reconciliation attempt;
    - refresh events for rewritten related-note targets as needed.
13. Return `MergeElementsResult` hydrated after preview reconciliation, never the
    stale row captured before derived preview publication.

Rollback/repair contract:

- If planning fails, no file is written.
- If writing the new file fails, no source file is deleted.
- If a write/delete/index step fails after mutation has started, the backend
  runs best-effort rollback: remove the new merged `.md`, restore original
  rewritten file bytes, restore source `.md` bytes if needed, and repair index
  rows from restored files.
- Source files are deleted only after the new merged file and external rewrites
  have succeeded. The source whose name the merged note takes is deleted after
  the external rewrites and right before the merged note is written. A failure
  after that removes the merged note and brings the source back from the Trash
  under its own name
  (`a_failed_merge_gives_the_first_element_its_name_and_text_back`).
- A later recovery pass may rebuild index/thumbnail state from files; no hidden
  sidecar is required for correctness.

## Замер слияния

Решение пользователя 15.11.2026: слияние у пользователя занимает от 20 до 30
секунд, и неизвестно, какой шаг съедает время. Каждое слияние пишет в журнал
приложения `Mine.log` (папка журналов приложения, `~/Library/Logs/com.mine.app/`)
одну строку уровня info с длительностью каждого шага. Это только замер:
порядок шагов, кнопка `Merge` и поведение слияния не меняются. В строке
только числа и названия шагов: ни путей, ни названий элементов, ни текста.

Команда `merge_elements` замеряет свои шаги (`MergeTiming` в
`src-tauri/src/commands/merge_timing.rs`) и возвращает их в
`MergeElementsResult.timing`. Страница (`handleMergeSelectedElements` в
`App.tsx`) добавляет своё и пишет строку (`src/lib/mergeTiming.ts`, `logInfo`
в `src/lib/appLog.ts`) после первого кадра с перечитанной лентой, не задерживая
закрытие окна.

Шаги команды по порядку:

| Шаг | Что идёт |
|---|---|
| `flush_edits` | открытые правки заметок пространства записываются до слияния (SPEC_EDITING.md, Л4.7), ожидание до 3 с |
| `space_lock` | ожидание замка пространства: его держит любая другая работа с индексом этого пространства |
| `layout` | папки новых файлов |
| `index_up_to_files` | индекс сверяется со всеми заметками пространства (`reconcile_vault_for_action`) |
| `read_sources` | заметки сливаемых элементов читаются и разбираются |
| `merged_name` | свободное имя нового элемента |
| `scan_space_files` | обход всех файлов пространства для ссылок, которые переезжают (`scan_vault_file_paths`) |
| `compose` | текст нового элемента |
| `reference_writes` | заметки, которые могут ссылаться на сливаемые элементы, и все страницы коллекций читаются и переписываются в памяти |
| `suppress_paths` | наблюдатель пропускает пути, которые пишет слияние |
| `stage` | записи готовятся рядом с файлами |
| `commit_writes` | новая заметка и переписанные заметки записаны, их папки сброшены на диск |
| `commit_trash` | заметки сливаемых элементов ушли в Корзину |
| `commit_index` | строки индекса и транзакция |
| `commit_finalize` | уборка копий для отката |
| `merged_preview` | картинки нового элемента: план, миниатюра, уровни, плитки |
| `reference_previews` | картинки переписанных заметок заново |
| `source_pictures` | картинки и аудио сливаемых элементов удалены |
| `read_merged` | новый элемент прочитан из индекса |
| `announce` | вкладки пространства узнают о слиянии |

Когда новый элемент берёт имя сливаемого элемента (раздел «Filename / Slug»),
заметка этого элемента уходит в Корзину до записи новой заметки. В строке
журнала `commit_trash` тогда может стоять раньше `commit_writes`.

Страница добавляет: `command_ms` от нажатия до ответа команды,
`transport_ms` как разницу между ним и суммой шагов команды (путь вызова и
ответа и ожидание в очереди), `reload_ms` (лента, коллекции и превью
бокового меню читаются заново, `reloadAllSnapshots`), `paint_ms` до
следующего кадра и `total_ms` от нажатия до этого кадра. Вид строки:

```
merge timing: done elements=3 pictures=5 total_ms=812.4 command_ms=640.2 transport_ms=3.1 reload_ms=150.1 paint_ms=12.0 steps: flush_edits=0.1 space_lock=0.0 … announce=0.3
```

Неудачное слияние пишет `merge timing: failed` с числом элементов и временем
страницы, без шагов команды. Проверки: `merge_timing.rs` (сумма шагов и
имена), `a_merge_times_each_of_its_steps_and_counts_elements_and_pictures` в
`commands/elements.rs` (все шаги по порядку, число элементов и картинок),
`src/lib/mergeTiming.test.ts` (строка содержит все шаги в порядке команды,
список сверен с `MergeStep::ALL`, запись одна, уровень info).

## Frontend Integration

### State Flow

1. `Grid` owns selected slugs and visual order.
2. `App` opens `MergeElementsDialog` with the selected `LightElement`/`IndexedElement`
   snapshots needed for row rendering.
3. Dialog owns temporary row order.
4. Confirm calls `mergeElements(orderedSlugs)`.
5. On success:
   - close dialog;
   - clear group selection;
   - remove deleted slugs from optimistic element state;
   - insert or refresh the returned merged element through existing App refresh
     path;
   - preserve Grid viewport using the existing delete/replace scroll-anchor
     contract.

### Viewport Preservation

Merge removes multiple elements and inserts one element, so it must use the same
anchor principle as batch delete:

- capture a surviving element near the viewport top before the source element list
  changes;
- after the new layout generation commits, restore that anchor offset;
- if no surviving anchor exists, keep the merged element near the previous
  viewport rather than jumping to the top of the collection;
- stale keyboard focus must not autoscroll over the pending merge anchor.

### Optimistic UI

Do not optimistically delete source elements before the backend confirms success.

Allowed optimistic state:

- disable confirm button while merge is running;
- show a compact progress state inside the dialog;
- keep selected frames visible behind the modal.

Not allowed:

- remove selected elements before command success;
- create a fake merged element in Grid before backend returns the actual slug;
- run N frontend delete calls after create.

## Accessibility

Dialog:

- `role="dialog"` through the shared dialog primitive;
- accessible title `Merge N elements`;
- helper text is associated with the dialog description;
- confirm button has accessible name `Merge`;
- cancel button has accessible name `Cancel`.

Rows:

- drag handle has accessible name `Reorder element`;
- row label is the element display/fallback label;
- rows remain readable and truncatable at narrow dialog widths;
- focus ring follows the existing row/focus design-system contract.

## Out Of Scope

- Merging channels/collection pages.
- Partial merge that keeps original elements.
- Media cleanup during merge.
- Splitting a merged element back into source elements.
- Showing a rich preview of the final Markdown inside the merge dialog.
- Editing section text inside the merge dialog.
- Cross-vault merge.

## Testing Requirements

### Backend Unit Tests

- rejects fewer than two slugs;
- rejects duplicate slugs;
- rejects missing source element;
- rejects `channel` source;
- output frontmatter uses first non-empty `url` and `author`;
- output keeps the first `thumbnail` and `Mine Source Media`, embeds the
  other covers in their sections, and carries the sources' own properties
  with lists united (`merge_keeps_thumbnails_source_media_and_the_users_properties`);
- output `Mine Collections` is ordered union and deduped;
- output `Mine Related Notes` is ordered union and deduped;
- bodyful articles preserve body Markdown;
- empty-body media elements become `![[media]]` body sections, the file
  embedded once in either form of the source note
  (`a_merge_embeds_the_file_of_each_source_once_in_both_forms`);
- the covers of YouTube videos are joined in `Mine Video Covers`, a cover from
  `thumbnail` is renamed after its video, and each such source shows its video
  by a line
  (`a_merge_of_an_article_with_videos_and_two_youtube_notes_keeps_every_cover_with_its_video`,
  `the_cover_of_the_video_the_merged_element_is_addressed_by_stays_its_thumbnail`,
  `a_merge_lists_one_cover_for_a_video_and_leaves_a_shared_cover_its_name`);
- empty-body link elements become Markdown link sections;
- sections are separated by `---`;
- per-section `Source:` and `Author:` append only when present;
- media files are not copied or deleted;
- selected source `.md` files are deleted only after merged `.md` exists;
- external `Mine Related Notes` refs to selected source slugs rewrite to the
  merged slug;
- external body wikilinks to selected source slugs rewrite to the merged slug;
- fragments of block references survive many-to-one rewrite;
- malformed external file fails recoverably before deleting sources;
- index rows for removed, rewritten and new files are refreshed.

### Frontend Tests

- bottom action island shows `Merge` only for two or more selected elements;
- action order is `Connect`, optional `Disconnect`, `Merge`, `Delete`;
- focused-element batch menu shows `Merge` only for two or more selected elements;
- dialog opens with selected elements in Grid visual order;
- dialog rows reuse the shared element-reference row component markers;
- drag handle reorders rows without opening elements;
- confirm sends exactly the visible row order to `mergeElements`;
- a feed reload under the open dialog keeps its order
  (`keeps its order while the feed changes under the open window`);
- command failure keeps dialog open and selection intact;
- success closes dialog, clears selection and removes selected frames;
- success preserves viewport anchor after masonry reflow;
- media thumbnails in dialog use `MicroPreviewThumbnail` cache-bust contract.

### Manual QA

- merge mixed article, image, video/file and link elements;
- merge elements from multiple collections and verify resulting membership;
- merge elements where an external excerpt element points to one selected source via
  `Mine Related Notes`;
- inspect raw `.md` in Obsidian and verify readable body, wikilinks and
  frontmatter;
- verify no new media files appear in the vault;
- verify no media files disappear from the vault;
- verify light/dark dialog visuals and bottom island layout;
- verify large selected set scrolling and reorder behavior.
