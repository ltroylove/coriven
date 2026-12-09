# coriven — design system

**Status:** authored 2026-12-05 with the `author-a-design-system` skill, for Coriven's local app
(`apps/local` in `ltroylove/coriven`) only. The operator approved the specimen on 2026-12-05.
It is delivered into `apps/local/src/app/design/`.

## The idea

**Time is the spine, and only what is the person's now raises its voice.** Coriven is a planner
kept by an assistant that talks to you beside it. The day runs down a margin of times; Coriven
writes in its own voice; everything that is not due now is quiet, warm and legible. It must never
read as an admin dashboard.

## Roles, and who owns them

Components use roles only (`tokens/roles.tokens.json`). A role is the law's when changing it
would change what the app *says*; it is a look's when changing it changes only how the app
*feels*.

| Role | Owner | Why |
|---|---|---|
| `color.ground`, `color.surface`, `color.sunken` | look | The page's tone is feel: a warm or a cool page says the same thing |
| `radius.control`, `radius.panel`, `radius.tag` | look | Corner softness is feel |
| `font.display` | look | The page head may be the serif or the sans; its size and weight are law |
| `color.ink`, `ink-quiet`, `ink-faint`, `line`, `line-strong`, `line-field` | law | Legibility, and finding a field, are not matters of taste |
| `color.action`, `action-strong`, `action-ground`, `on-action`, `link` | law | One colour means "do this", everywhere |
| `color.focus` | law | Focus must be found at a glance in every mode and look, and never read as a state |
| `color.due`, `working`, `done`, `held`, `failed`, `resting`, each with `-ground` and `-ink` | law | The state vocabulary: changing one changes what the app says |
| `color.mark-ring`, `mark-dot` | law | The mark is the app's name |
| `font.prose`, `font.voice`, `font.mono` | law | Who is speaking is meaning (rule 6) |
| `space.*`, `width.*`, `text.*`, `weight.*`, `motion.*` | law | The margin, the rhythm and the type scale are architecture |

## Modes

Light is the default; dark follows the OS, and `data-mode` on `<html>` overrides it (decision
007). The dark mode is a desk at night: warm charcoal, not blue-black. Its file swaps the palette
and sets no role, so a role means the same thing in both modes. The law keeps these true in each:

- **text** (`ink` on `ground` and `surface`) is at least 12:1, `ink-quiet` at least 5.5:1;
- **every state's ink on its ground** is at least 7:1, and its solid against the surface at least
  3:1, so an edge or dot reads as a graphic;
- **a field's border** (`line-field`) is at least 3:1 against the surface;
- **the action and the focus stay distinct** from each other and from every state. Focus is the
  ink itself, so it is the most contrasting colour on any page.

Checked when authored (WCAG 2.1, every mode and look): ink 13.9:1 or more, ink-quiet 5.7:1 or more,
state inks 7.1:1 or more, the due solid 3.2:1 in light, `line-field` 3.15:1 or more.

## The state vocabulary

From the UX foundations (`reference/ux-foundations.md`, pass 5). Every surface that shows the
state of something uses these six, the same way:

| State | Word shown | Means | Applies to |
|---|---|---|---|
| **due** | "Overdue", "Due now", "Needs a key" | it is the person's now | an overdue task, a reminder due within the hour, a missing AI key |
| **working** | "Writing…", "Running" | Coriven is doing it now | a streaming reply, a running tool |
| **done** | "Done", "Ran", "Set" | finished well | a done task, an achieved goal, a tool that ran, a key that is set |
| **held** | "Held by your rule" | the person's own rule stopped it | a write blocked by a constraint |
| **failed** | "Didn't work" | something broke, with a reason | a failed write, a tool error, a failed send, an error page |
| **resting** | "Snoozed until 3:15 pm", "Paused", "Cancelled" | not live and not the person's now | snoozed, paused, cancelled, abandoned |

Everything else carries no state: a task later today, a successful write in the activity log, a
goal's momentum. They are ink with their word.

## Rules

1. **Only working moves.** The working dot pulses on `motion.pulse`; nothing else animates beyond
   a control's `motion.fast` response, and the pulse stops under `prefers-reduced-motion`.
   *Why:* motion is the one signal a person sees without looking, and it must mean "Coriven is
   doing it now" and nothing else.
2. **`color.due` appears only on what is the person's now.** Coming-up items, upcoming reminders
   and slipping goals never use it. *Why:* the due colour is the only raised voice on the page; if
   anything else borrows it, the person learns to ignore it.
3. **Held is never shown as failed.** A write blocked by a constraint uses `held`, its word, and
   the rule's own text; `failed` is only for something broken. *Why:* a refusal that looks like a
   fault makes the person retry against their own rule, or distrust the app.
4. **A source is a word, never a colour.** `chat`, `claude-code`, `web`, `tray` are `tag`s in
   `ink-quiet` on `sunken`, all alike. *Why:* colour is reserved for state; a colour per source is
   the first step to a dashboard.
5. **A state is never shown by colour alone.** A state carries its word, and a row in a state
   carries an edge or dot as well. *Why:* colour fails for some readers and in some light; the
   word does not.
6. **Coriven's words and the person's never share a voice.** Coriven's replies and its own lines
   (an empty state's sentence, the first-run notice) are `font.voice`; the interface and the
   person's own messages are `font.prose`; raw data in a tool card is `font.mono`. *Why:* the person
   should know who is speaking before reading a word, and a reply should read as written to them.
7. **Times hang in the margin.** Every row of a list that has a time puts it in the `width.margin`
   column at its left, in tabular figures, in `font.prose`. Times are never `font.mono`.
   *Why:* the eye runs down the times like a planner's hour column; that margin is the system's
   recurring shape.
8. **One solid action per view region.** The chat has one (Send), each settings form has one
   (Save); a row's actions (Done, Snooze) are quiet buttons. *Why:* the solid button is a
   decision; a board of solid buttons is a control panel, not a planner.
9. **A row's actions are always visible on the row they act on,** never revealed only by hover.
   *Why:* hover hides affordances from a glance and from the keyboard.
10. **The page head is the one large type.** `text.display` at `weight.display`, once per page.
    Section titles are `text.title`; nothing else is larger than `text.voice`. *Why:* calm comes
    from one deliberate jump, not from many loud headings.
11. **The chat never takes the page.** It is `width.chat` wide on a desktop screen and becomes a
    drawer, not a full-width column, below that. *Why:* the chat is a companion beside the page,
    and the page stays primary (U-1b).
12. **Focus is a `color.focus` ring at `width.focus`,** offset from the control, in every mode
    and look. *Why:* keyboard users must find focus at a glance, and it must never be read as a
    state or an action.
13. **A disabled control says why** beside it ("Waiting for the reply", "Add a key first").
    *Why:* a greyed button with no reason looks broken.

## Declines

- **No dashboard furniture:** no KPI tiles, no charts on Today, no zebra-striped tables, no icon
  sidebar. *Why:* the brief; Coriven is a planner, not an admin console.
- **No second accent.** `action` is the only saturated colour outside the state vocabulary.
- **No gradients, glows or drop shadows for emphasis.** Panels sit on the ground by tone and a
  line. Emphasis is the margin, the edge, the weight and the state colours.
- **No perpetual motion** beyond the working pulse: no shimmer on skeletons, no typing dots that
  bounce, no floating.
- **No pure black and no pure white** in either mode: the page is paper and the ink is ink.
- **No HTML from the model.** Coriven's text is styled as plain text with line breaks; the system
  provides no class that renders markup from a reply.
- **No emoji as state.** The state is its word and its colour.

## The mark

**A ring with an opening, and a dot held in it:** the day, and the one moment in it Coriven keeps
for you. It also reads as a C. Drawn on a 24-unit grid, filled shapes only:

- the ring, a 300° band between radius 10 and 6.5 around (12, 12), open at the upper right:
  `M21.66 9.41A10 10 0 1 1 14.59 2.34L13.68 5.72A6.5 6.5 0 1 0 18.28 10.32Z`;
- the dot, a circle of radius 2 at (17.83, 6.17), in the opening.

Rules for the mark:
- The ring is `color.mark-ring`, the dot `color.mark-dot`.
- **One colour must work.** In the Windows tray, at 16 px, the mark is a single colour (white on the
  taskbar's dark, ink on its light), so the shapes stand on their own without the dot's colour.
  That is why it is filled shapes, with no stroke and no detail under 1.5 units.
- Minimum size 16 px. Never outlined, rotated, recoloured outside these roles, or set without
  clear space of a quarter of its size.
- The wordmark sets "Coriven" in `font.display` at `text.title` beside it.

## Fonts

- `font.prose` is **Instrument Sans**: a warm, open grotesque with tabular figures, for the
  interface, the person's words and every time. Then Segoe UI Variable, which ships with Windows.
- `font.voice` is **Newsreader**: a reading serif made for screens, for Coriven's own words. Then
  Georgia.
- `font.mono` is **Cascadia Mono**, which ships with Windows; it is not shipped.

**The system ships the two faces** (decision 009), so the app works offline with no font service.
- **The files:** `fonts/InstrumentSans-Variable.woff2` (weights 400 to 700) and
  `fonts/Newsreader-Variable.woff2` (200 to 800), the Latin subsets, copied unchanged from the
  `@fontsource-variable/instrument-sans` 5.3.0 and `@fontsource-variable/newsreader` 5.3.0 npm
  packages. Their sha256 is in `fonts.css`.
- **The licences:** both are the SIL Open Font License 1.1, in `fonts/OFL-InstrumentSans.txt` and
  `fonts/OFL-Newsreader.txt`, each delivered with the fonts. The OFL allows bundling them in a
  public repository and with any software. They are never sold on their own and never modified
  under their names.
- **`fonts.css`** declares the faces with `font-display: swap`.

## Looks

- **paper** (default): a warm page, soft corners, pill tags, the serif for the page head. A planner
  kept by hand. It changes nothing the roles file does not already set.
- **stone**: a cool grey page, tighter corners, square tags, the sans for the page head. Plainer.
  The action, every state, the ink and Coriven's voice are unchanged.

## Contracts

Each is styled in `components.css` (decision 008):
- **the shell:** `shell`, `appbar`, `wordmark`, `nav`, `dock`;
- **a page:** `pagehead`, `section`, `notice`;
- **the board:** `row`, `state`, `tag`;
- **the chat:** `message`, `toolcard`, `composer`;
- **controls:** `button`, `field`, `segmented`;
- **states:** `empty`, `skeleton`, `problem`.

Together they cover every screen in issues U-4, U-1b, U-2, U-3 and B-2.
`reference/adoption-map.md` maps each role name and utility `apps/local` uses today (U-5's
`theme.css`) to its place here, for delivery.

## Provenance

- **Brief:** the operator, 2026-12-05. Coriven's local app only; light and dark, following the OS;
  calm and personal, like a paper notebook or planner, and not a SaaS admin dashboard; a new mark
  for the app and the tray.
- **Foundations:** `reference/ux-foundations.md`, from ADR-017, the screen issues and the app's code.
- **Visual direction:** Studio's `taste-design` and `frontend-design` skills, held to this law where
  they conflict. Their perpetual micro-motion gives way to rule 1.
- **Rejected:** U-5's placeholder palette in `apps/local/src/app/theme.css` (neutral greys with a
  stock blue). It was a stand-in, and no value was taken from it; its role names are mapped in the
  adoption map. Nothing was taken from the `doctrine-developer` system but its format.
