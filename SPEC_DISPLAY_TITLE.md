# Display Title and Heading Model

**Состояние:** реализовано; имя файла на месте заголовка плитки ленты 05.12.2026 (пункт 6 «Element title slot»). Источник: раздел «Status» ниже. **Сверка с кодом:** 05.12.2026, «Element title slot» и «Search».

Related documents: [SPEC_ELEMENT.md](SPEC_ELEMENT.md) | [SPEC_OBSIDIAN_MARKDOWN_COMPAT.md](SPEC_OBSIDIAN_MARKDOWN_COMPAT.md) | [SPEC_CLIPPER.md](SPEC_CLIPPER.md) | [SPEC_FRONTEND.md](SPEC_FRONTEND.md) | [SPEC_TEXT_SELECTION_EXTRACTION.md](SPEC_TEXT_SELECTION_EXTRACTION.md) | [SPEC_INLINE_MEDIA_EXTRACTION.md](SPEC_INLINE_MEDIA_EXTRACTION.md)

## Status

Implemented. This document defines the shipped contract for removing
synthetic `frontmatter.title` from new Mine-authored writes while preserving
read compatibility with existing vault files.

## Goal

Mine should not persist artificial titles just to satisfy the data model. A
title is content when it is real, and content belongs in Markdown.

The target model:

1. New Mine-authored elements do not write `title:` to frontmatter.
2. A real visible heading is written as the first Markdown H1 in body.
3. UI derives its title slot from the first H1.
4. Existing `frontmatter.title` remains a legacy read fallback.
5. Filename/slug remains the durable identity and final fallback label.
6. Tweets, quotes, image clips, local/anonymous videos, and files do not get
   synthetic titles.

## Terms

`content heading`

The first level-1 Markdown heading in the element body, for example
`# Stripe - Financial Infrastructure`. It is user-visible content and should be
editable in Obsidian like any other Markdown.

`legacy title`

Existing `frontmatter.title`. Mine reads it for older files but new write paths
must not create it automatically.

`display title`

An indexed/read-model value used by the UI. It is derived, not persisted as
source metadata.

`fallback label`

A human-readable label derived from the filename stem. It is used only when a
surface requires a navigation label and the element has no content heading or
legacy title.

## Derivation

For any element, Mine derives UI title data in this order:

1. First H1 in body.
2. Existing `frontmatter.title` as legacy fallback.
3. Filename stem as fallback label.

The source Markdown is not rewritten on read. Derived values live in the local
index/cache and can be rebuilt from files.

## UX Contract

Element title slot:

1. If a content heading exists, show it as the title slot.
2. If no content heading exists but a legacy title exists, show the legacy
   title as a compatibility fallback.
3. The title slot is one line only and truncates with ellipsis.
4. If the element is a social/tweet element or a text-selection quote with no H1,
   do not create a title slot from the body. Show the normal preview/body
   content instead.
5. Медиаэлемент (картинка или видео) показывает в слоте заголовка только
   настоящий заголовок: первый H1 тела (`content_heading`, функция
   `getMediaOwnTitle` в `src/lib/displayTitle.ts`). Старый
   `frontmatter.title` (клиппер раньше писал на картинку заголовок страницы)
   и имя файла в этом слоте не показываются, как их не показывает над
   содержимым развёрнутый элемент (решение пользователя 02.10.2026). Правило
   действует в положении ленты `Always` и в подписи, которая выезжает при подъёме
   (SPEC_ELEMENT_STATES.md, С8.7). Без H1 слота нет. Доступным именем элемента
   остаётся `getNavigationLabel`, с прежней цепочкой запасных вариантов.
6. С 05.12.2026 первую строку плитки ленты занимает имя файла (`getFileName`),
   когда включён флажок `Name` (решение пользователя: «я бы в карточке
   показывал в виде заголовка название файла, сокращая его точно так же, как
   в результатах поисковой выдачи»; SPEC_ELEMENT_UNIFIED.md, Е17;
   SPEC_FEED_DISPLAY.md, Д32). Заголовок из пунктов 1–5 стоит тогда второй
   строкой и не показывается, если целиком укладывается в начало имени;
   заголовок, который начинается с имени и идёт дальше, показывается с
   первого нового слова. Без `Name` заголовок стоит первой строкой по
   пунктам 1–5. Имя у картинки, видео и файла показывается, как у любого
   элемента: пункт 5 говорит о заголовке, а не об имени. Строка заголовка
   и строка имени до двух строк, не одна, как в пункте 3: так их рисует
   плитка с 06.10.2026 (SPEC_ELEMENT_UNIFIED.md, Е5). Имя открытого
   элемента, вкладки и графа не меняется.

Detail:

1. Do not render a separate metadata H2 above body.
2. Render the Markdown body, including its H1 when present.
3. Avoid duplicate headings: if the body already has H1, the old metadata H2
   must not also appear.
4. If there is no H1, Detail should not invent one from filename or selected
   text.
5. Body H1 follows Mine typography tokens, not raw typography-plugin defaults:
   `text-lg` / 18px / 24px with `font-semibold`.
6. Body H2-H6 use `text-base` / 14px / 20px with `font-semibold`.

Search:

1. Результат поиска назван именем файла элемента без папки и без `.md`, а не
   видимым заголовком (решение пользователя от 05.10.2026, SPEC_SEARCH.md,
   Match Metadata). Поле `title` в поиске и есть это имя; H1 находится через
   тело заметки.
2. Search may index all three names, but search indexing must not create
   source frontmatter.
3. Текст строки результата не повторяет имя, в том числе через заголовок:
   `excerpt` совпадения в теле начинается с заголовка, и заголовок, целиком
   уложившийся в начало имени, срезается (решение пользователя 05.12.2026,
   SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»).

Drag preview:

Use the same element rendering contract as the grid. It must not reintroduce a
synthetic title for quotes or social elements.

## Write Contract

### Link Clips

If the page has a real document title, write it as the first H1 in body:

```md
---
type: link
url: https://stripe.com
Mine Collections:
  - "[[Web Design]]"
saved_at: 2026-05-01T14:30:00Z
source: web-clipper
---

# Stripe - Financial Infrastructure
```

`frontmatter.url` remains the canonical URL. The H1 is display/content text,
not identity.

### Article Clips

If the article has a real title, body starts with one H1, followed by article
content:

```md
---
type: article
url: https://example.com/article
author: Author Name
Mine Collections:
  - "[[Reading]]"
saved_at: 2026-05-01T14:30:00Z
source: web-clipper
---

# Article Title

Article text...
```

If the extracted article body already starts with the same H1, do not duplicate
it.

### Text Selection And Quote Elements

Do not generate H1 from the selected text. A one-word quote remains a one-word
body, not a one-word title.

Filename/slug may still use a readable seed derived from the selection for file
creation, but that seed must not be persisted as `title:` or inserted as H1.

### Social/Tweet Clips

Do not generate H1 from tweet text. A tweet is displayed as social content:
body/preview plus author/source context. The first 80 characters of a tweet may
be used as a filename seed, but not as a visible title.

### Image, Video, And File Elements

Do not write `title:` automatically for media/file imports. A real video page
heading may be written as body H1, but local/anonymous videos do not get a
synthetic title from filename. If a user later adds a caption or heading, that
belongs in Markdown body, not in generated frontmatter.

## Backward Compatibility

Existing files with `frontmatter.title` continue to read.

No automatic vault-wide migration is required for phase 1. The first
implementation should change new write paths and UI derivation only. A later
optional migration can move legacy title values into H1 when that is safe and
human-reviewable.

Unsafe migration cases:

1. Body already has a different H1.
2. Social/tweet elements where the legacy title is synthetic.
3. Quote elements where the legacy title was generated from selected text.
4. Media/file elements where the legacy title merely mirrors filename.

## Implemented Notes

1. Derived title parser exists in the backend read model.
   - It extracts first body H1 without mutating source Markdown.
   - It derives `content_heading`, `display_title`, and `fallback_label`.

2. Storage/read model exposes derived title fields.
   - `IndexedElement` and `LightElement` carry `content_heading`,
     `display_title`, and `fallback_label`.
   - Physical `elements.title` remains legacy metadata only.

3. Frontend title surfaces consume derived titles.
   - Element title slot reads `display_title`; слот медиаэлемента читает только
     `content_heading` (пункт 5 выше).
   - Строка результата поиска показывает имя файла (с 05.10.2026), не
     `display_title`.
   - Detail renders body H1 through Markdown and does not create a duplicate
     metadata heading.

4. New write paths no longer synthesize `title:`.
   - Link/article/video page clips write real page title as body H1.
   - Text-selection extraction, inline-media extraction, and
     image/video/file/media-only paths do not generate `title:` or H1.
   - In-app rename changes filename only and does not rewrite
     `frontmatter.title` or body H1.

5. Backward compatibility remains intact.
   - Existing `frontmatter.title` is still visible as a fallback.
   - No read path writes H1 or removes legacy title metadata.

## Acceptance Criteria

1. A newly saved normal article has no `title:` in frontmatter and has one H1
   in body.
2. A newly saved link has no `title:` in frontmatter and can show its page title
   from body H1.
3. A saved tweet does not show an artificial heading made from tweet text.
4. A one-word quote does not show that word as a title.
5. Element title rendering for H1 is one line with ellipsis.
6. Detail does not duplicate heading above body.
7. Existing old files with `frontmatter.title` still display correctly.
8. In-app rename no longer rewrites `frontmatter.title`.
