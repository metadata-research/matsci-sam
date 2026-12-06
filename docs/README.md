# Documentation

| Reader                 | Start here                                     | Source        | Website           |
| ---------------------- | ---------------------------------------------- | ------------- | ----------------- |
| New contributor        | [Quick start](quickstart/index.md)             | `quickstart/` | `/docs`           |
| Contributor or steward | [User guide](guide/index.md)                   | `guide/`      | `/docs/guide`     |
| Metadata consumer      | [Technical reference](reference/index.md)      | `reference/`  | `/docs/reference` |
| Developer              | [Technical documentation](technical/README.md) | `technical/`  | Repository only   |

The application renders the Markdown in `quickstart/`, `guide/` and `reference/`
with `lib/docs.ts` and lists the pages in grouped navigation from
`app/docs/shell.tsx`. Guide articles are at `/docs/{slug}` and reference
articles at `/docs/reference/{slug}`. The website labels this area
**Help & Guides**. The technical documentation is not published on the website.

## Editing

The guide contains task instructions, the reference describes metadata
semantics, and the technical documentation describes code, data and maintenance
procedures. Explain a topic once and link to that explanation from other pages.
Instructions for a particular study belong on the page of that study.

Documentation and interface text, including labels, helper text, notifications
and error messages, follow these rules.

- Describe what the application does and what the reader needs to do, with the
  action first and the exact labels of controls.
- Use straight quotes and apostrophes and write complete sentences. Prose
  contains no em dashes or semicolons, and colons appear only in labels,
  definitions and lists.
- Use established terms in place of invented compounds, and literal verbs for
  what the software does.
- Check statements about behavior against the code, schema and configuration,
  and distinguish implemented behavior from proposed work.
- Preserve published paths and heading anchors, and check local links, images
  and heading IDs after reorganizing a page.

Seven sections of `guide/studies.md` also appear inside the study activity.
`lib/study-help.ts` selects them by heading ID. Run `pnpm test:surveys` after
editing that page to check the rendered excerpts and links.

## Screenshots

Capture the interface with a representative example. Crop to the controls of
the task and exclude private account details. Screenshots are static RGB or
RGBA PNG files in `public/images/docs/`, each with descriptive alternative text.
A replacement image takes a new filename so that browsers do not show a cached
copy. The text of a guide contains the full instructions, so a reader can
follow the task without the screenshots.

Keep the quick start to about 500 words and most task guides to 400 to 800
words. Split a longer guide when its tasks can be read separately.
