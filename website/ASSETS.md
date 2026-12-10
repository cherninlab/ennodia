# Website assets

The website uses the Ennodia wordmark and agent logos from `docs/assets`.
Their use identifies supported tools, not endorsements.
The wordmark is inlined so it follows the text color in both themes.

Interface icons come from `@lucide/astro`. Each imported icon renders as static
SVG without a client-side icon runtime. The package's ISC and Feather MIT
notices are in `public/third-party-notices.txt`.

- [Lucide Astro documentation](https://lucide.dev/guide/astro/getting-started)
- [Lucide license](https://lucide.dev/license)

## Type, spacing, and color

The site uses Geist across the interface, prose, headings, and labels,
and uses monospace for code and command snippets. Its SIL Open Font License
file is in `public/fonts`.

`src/styles/site.css` defines the design tokens:

- Type: 13 for captions and notes, 16 for body text, 19 for articles, 25 for
  section titles, 52 for page titles, and 78 for the opening headline.
- Spacing: steps of 8px on a 4px baseline (16px text on 24px lines, 13px text
  on 20px lines).
- Grid: a title column and a content column in a 1 to 1.7 ratio with a 72px
  gap.
- Color: cool slate-white ground (`#f5f7fa`), elevated white card surfaces
  (`#ffffff` to `#f8fafd`), cool slate ink (`#0f172a`), cobalt blue
  (`#0052d4`) for links and returned-finding accents, and golden yellow
  (`#ffe24a` to `#ffc41f`) for returned status, active docs pages, and
  primary actions. `src/styles/starlight.css` uses the same palette.
- Surfaces and logos: rounded cards (`14px` to `24px`) paired with pill
  controls (`999px`). Visual explanations use the real chat interface and
  official agent logos from `docs/assets/agents/`.

## Articles and generated visuals

`src/content/articles` holds long-form write-ups. Each article cites its
receipts or development records. The controlled-English check covers them.
Only add a recorded run with a receipt, a development record, or a run ID,
and only add a date that the record states.

To cross-post an article to DEV Community, export it as Markdown:

```sh
bun run --cwd website export:devto can-gemini-hear-this-file > post.md
```

The export sets `canonical_url` to the website article and keeps
`published: false`. Figures become Markdown tables and lists. Render its
1000 by 420 cover first:

```sh
bun run --cwd website make:cover can-gemini-hear-this-file
```

To regenerate the 1200 by 630 OpenGraph image (`public/og.png`) and the light
and dark README chat-to-agent visuals (`docs/assets/handoff-*.png`) from the
wordmark and agent logos in `docs/assets/`:

```sh
bun run --cwd website make:og
```

Pass `--github <path>` to render a 1280 by 640 GitHub repository social
preview PNG.
