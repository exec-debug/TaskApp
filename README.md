# TaskApp

**Live: https://taskapp-board.vercel.app**

A shared, Trello-style task board for a small team. Drag-and-drop lists and
cards, live updates between everyone's browsers, and Supabase as the database.

**No login, on purpose.** Everyone who has the link uses the same boards.
"Who are you?" (the avatar in the header) only picks the name your comments
are signed with on that device; it is not an account.

## Previews

| Board | Card details |
|---|---|
| ![Board](previews/1-board.png) | ![Card](previews/2-card.png) |
| **Table** | **Calendar** |
| ![Table](previews/3-table.png) | ![Calendar](previews/4-calendar.png) |
| **Filters** | **Team settings** |
| ![Filters](previews/5-filters.png) | ![Settings](previews/6-settings-team.png) |

Phone: ![Mobile](previews/7-mobile.png)

## Features

- **Boards**: as many as you like, each with its own emoji, background and labels.
  Reorder them by dragging in the sidebar.
- **Lists**: add, rename (click the title), colour, sort, drag to reorder, delete.
- **Cards**: drag between lists. Click a card to edit its title, description,
  members, labels, priority, start/due dates, checklist, cover colour and comments.
  Duplicate, archive (with undo), delete, move to another board, or copy a link to it.
- **Views**: Board, Table (sortable columns, inline list change, quick add) and
  Calendar (drag cards between days to reschedule; drag from "No due date" to schedule).
- **Filters and search**: by member, label, due date, hide completed. Press `/` to search.
- **Live**: changes from teammates appear instantly (Supabase Realtime). The
  pill in the header shows Live / Saving… / Reconnecting.
- **Customisable**: rename the team, pick colours, edit labels, board backgrounds
  and icons in ⚙ Settings.

## How it is built

No framework and no build step:

```
public/
  index.html      page shell
  style.css       all styles
  app.js          the whole app
  config.js       Supabase URL + publishable key
  vendor/         supabase-js and SortableJS, vendored
supabase/schema.sql   the database schema (kb_* tables)
vercel.json           serves public/ as a static site
```

The browser talks to Supabase directly with the publishable key. Row-level
security allows the anonymous role to read and write the `kb_*` tables only.

## Deploying

Vercel project `taskapp-board` (team Paulyne) is linked to this repo and serves `public/` as static files. Pushes to `main` deploy to production;
pushes to any other branch get their own preview URL.

To run locally: `cd public && python3 -m http.server 8000`, then open
http://localhost:8000.
