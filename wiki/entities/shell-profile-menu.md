# Shell profile menu

One menu in the rail, replacing three separate approximations of the same idea.

## What it replaces

Before this, the signed-in surface had a hand-rolled `DropdownMenu` in the rail
header (`aria-label="Workspace menu"`: plan, importer-client filter, new client,
switch workspace, sign out), a second profile dropdown in the rail footer, and a
plain `Sign Out` row in the Workspace nav group. Three doors to one room, and the
clerk had to know which door showed which fact.

Now the rail header hosts `AccountMenu` →
`components/kokonutui/profile-dropdown.tsx` (Kokonut UI `profile-dropdown`
v2.0.0, MIT, adapted in place — the trigger-to-panel clip-path morph, the
shared-layout identity that travels from trigger to panel, the two pages, the
status and theme rows, the agency switcher and the held sign-out are upstream).
The footer menu and the nav's `Sign Out` row are deleted, not hidden.

## Data, all of it from the server

`AccountMenu` maps one `Account` per workspace in the session:

| Field | Source |
| --- | --- |
| `id` | `workspace.id` (activation target) |
| `name`, `email` | `session.user.username`, `session.user.email` |
| `agencyName` | `workspace.name` |
| `kraPin` | `workspace.kra_pin`; blank or non-`^[A-Z][0-9]{9}[A-Z]$` renders "PIN not set" in amber |
| `role` | `workspace.role` |
| `plan` | `me.plan`: the real tier, or "Not configured" when `plan.configured` is false — never a guess |

There is no `SAMPLE_ACCOUNTS`, no sample items and no remote avatar: the upstream
`face`/DiceBear URL builder is gone, because a customs agency cannot send a clerk's
name to a third party for a picture. Initials, geometric tones, no `<img>`.

`onAccountChange` calls the same `POST /api/accounts/workspaces/{id}/activate/` the
rail always used, then clears the client filter and refreshes the triage counts,
`/me` and the client list. The dropdown's own "Switch agency" page is the
affordance for a clerk with more than one tenant; with exactly one workspace the
row becomes "Add agency" and opens the live `NewClientDialog`
(`POST /api/accounts/importer-clients/`).

## Rows

| Row | Destination |
| --- | --- |
| Control Tower | `/shipments` |
| Importer Clients | `/clients` |
| Agency Settings & KRA PIN | `/settings`, hint `⌘,` |
| Filter by importer client / Clear "…" | the rail's importer-client dialog (live `GET /api/accounts/importer-clients/`) |
| Add agency | `NewClientDialog` |
| Sign out | held for 1000 ms → `POST /api/accounts/auth/logout/` → session cleared → `/login` |

`href` rows are pushed with React Router's `useNavigate` when the host is inside a
router, so choosing a route never causes a document load; outside a router (the
component's own tests, or a future host without one) the same row stays a real
anchor. `useInRouterContext` decides, because `useNavigate` throws where there is
no router and the mount is conditional inside a child component.

The keyboard shortcuts row is gone from this menu on purpose: `?` is bound
globally by `SHORTCUT_BINDINGS`, so the menu row was a second door to a room
already open. The `⌘,` hint the menu prints is wired in `app-sidebar.tsx`
(`metaKey || ctrlKey` + `","` → `/settings`), because a menu that promises a
shortcut has to keep it.

## Collapsed rail

`collapsed` is the rail-shaped trigger: at `58px` the header shows one centred
`size-10` avatar, `title`d with the user and workspace, which still opens the full
`288px` panel. Panel anchor and clip corner have to name the same point, so the
narrow shape is `top-0 left-0` with the clip's trigger-sized rect in the panel's
top-left: the morph starts from the avatar and grows down and to the right rather
than out of a corner 300px above the button. (Upstream's non-narrow case is
`top-0 right-0` for the same reason, mirrored.) With the rail open the same
trigger carries the avatar, the workspace name and `Plan: … · role`; the phone
sheet is always full width, so it never takes the avatar-only shape.

## Presence and theme are device preferences

There is no presence service and no per-user theme column, so neither is faked as
an account setting. `src/lib/preferences.ts` keeps both in `localStorage`
(`ai-import-ops.profile.status`, `ai-import-ops.profile.theme`) behind
`useSyncExternalStore`, because two menus are mounted at once (rail and global
header) and choosing Dark in one has to repaint the other immediately.

The theme is the `dark` class on `<html>` plus `color-scheme`; `light` is the
default and `system` follows `prefers-color-scheme` only while selected.
`installPreferences()` runs in `mountTerminal` before the first render, so a
stored dark theme never flashes white, and a `storage` listener keeps a second tab
honest.

The palette itself is one remap block at the bottom of `src/styles.css`, scoped to
`.dark`, with `darkMode: "class"` in `tailwind.config.ts`. The components are
written against the stone scale on white, and there are hundreds of them: rather
than fork each panel, `.dark .bg-white` (specificity 0,2,0) overrides the utility
(0,1,0) for the surfaces, text, borders, hovers, accent tints, form controls and
scrollbars the terminal actually uses. Hover states are mapped one level deeper so
they still win inside the dark scope. `darkMode` is deliberately `class` and not
`media`: the OS changing at dusk is not a choice the clerk made here.

## Tests and gates

- `components/kokonutui/profile-dropdown.test.tsx` (13): identity/agency/PIN,
  blank-and-malformed PIN, initials instead of DiceBear, agency switch, single
  agency, held sign-out, disabled sign-out reason, keyboard walk with focus
  restore, item action, the collapsed `size-10` trigger with its title and the
  still-`288px` panel, an in-app `href` pushed through the router, a plain anchor
  without one.
- `components/layout/app-shell.test.tsx` (14): the rail's menu shows the real
  workspace and `Plan: Agency`, the three routes and the client-scope row;
  sign-out needs the hold; collapse yields one avatar trigger that still opens
  the menu; a menu route navigates in place; `⌘,` opens Settings; Dark and Away
  persist and repaint the document.
- `lib/preferences.test.ts` (7): defaults, dark application, corrupt values,
  two mounted menus agreeing, install-before-render, `system` resolution.

Gate: `tsc --noEmit`, `eslint --max-warnings=0`, **168 vitest across 22 files**,
`vite build` 12.37 s. The built CSS compiles the remap block (154 `.dark` rules
with their vendor-prefixed twins) and the built bundle contains the menu's labels
and the preference keys, checked against the bundle the preview server actually
serves rather than assumed.

## Deliberate limits

- No browser automation exists in this sandbox, so the menu is verified at the
  React level (jsdom, real event sequence) and by inspecting the built CSS and
  bundle; the visual result is a judgement call, not a screenshot.
- The dark palette remaps the utilities in use, not every Tailwind colour; a
  future screen that invents a new surface token will need one more line.
- Status is presence theatre on this device: it colours the avatar dot and
  nothing else, and the row says so rather than implying a shared roster.
