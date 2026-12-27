# Interface Design

## Idea

QuickRec behaves like a camera. The main window shows a **viewfinder** ("Sucher") with corner marks, thirds and a status line. Below it, the **deck** reads from left to right: scene, sources, record.

- **Tally red** means recording or start, and nothing else.
- Selection is shown by **inversion** (light field, dark text), not by a second accent colour.
- Green means ready or local, amber means paused or warning, cool blue is reserved for keyboard focus.
- Dark is the default theme. `:root[data-theme=light]` in `design-system.css` only overrides tokens. Do not use fixed colours for text or surfaces. The camera bubble and toolbar always stay dark because they sit on top of screen content.

## Views

| View | Layout | Main action |
|---|---|---|
| Record (**Aufnehmen**) | Viewfinder, deck, latest recordings | **Aufnahme starten** |
| While recording | `REC` and timecode in the viewfinder, red corners | **Stoppen & speichern** |
| Result | Video replaces the viewfinder; transcript and analysis below | **Neue Aufnahme** |
| Library (**Mediathek**) | Grid; an open entry switches to list and detail | Open |
| **Meeting** | Separate room: title and timecode, setup, live transcript; notes and analysis at the side | **Meeting starten** / **Beenden** |
| Settings (**Einstellungen**) | Separate window with category navigation and the same controls as the main window | **Fertig** |

Rules that apply across views:

- Rarely used options sit in a disclosure (**Feinschliff**, **Modelle und Sprechertrennung**).
- Questions appear on the right, answers on the left. Each answer names its model and backend.
- Without a transcript, or during a meeting, the question area shows one sentence instead of disabled controls.
- Editing replaces the transcript text; there is no second view beside it.
- Work that takes time shows a progress bar and one line of text. When no percentage is known, the bar is indeterminate. Helper processes never open a console window.

![Main window](screenshots/main-window.png)

![Meeting](screenshots/meeting.png)

## Components

- `ui/design-system.css`: tokens (`--ink-*`, `--bone`, `--tally`, state colours, 4 px spacing, radii, motion), buttons, fields, switches, status, toast, dialogs, high contrast, reduced motion, forced colours.
- `ui/app.css`: top bar, viewfinder, deck, result, library, settings window, meeting room, breakpoints.
- `ui/studio.js`: views and body state (`data-view`, `data-phase`, `data-scene`, `data-shape`), viewfinder text, deck transport, meeting modal.
- `ui/icons.js`: local SVG line icons.
- `ui/toolbar.html`, `ui/bubble.html`: floating toolbar and camera bubble.

## Window sizes

| Width | Layout |
|---|---|
| From 1081 px | Deck in three columns |
| 761–1080 px | Scene on top, sources and recording side by side |
| Up to 760 px | One column; the start button stays at the bottom of the window |
| Library from 901 px | List and detail side by side, stacked below that |

Check 720 × 620 at 100 %, 640 × 540 at 125 % and 1280 × 860 at 150 % for horizontal overflow.

## Accessibility

Visible focus, labelled icon buttons, `aria-pressed` for scene and shape, status messages through `role=status`, a keyboard-trapped meeting view with `Esc`, and real `<dialog>` elements. Reduced motion (Windows setting or own switch) and higher contrast apply to all four windows.
