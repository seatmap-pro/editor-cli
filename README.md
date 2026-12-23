# @seatmap.pro/editor-cli

`seatmap` — a command-line client for the [Seatmap.pro](https://seatmap.pro) editor service. It builds seating schemas from a declarative spec file and pushes them through the same API the editor UI uses, and it can serve those operations to an AI assistant over the Model Context Protocol, as a command or as a Claude Desktop extension.

The point of the tool is `seatmap build`: describe a venue layout as JSON, and the CLI generates sections, rows and seats (row/seat numbering, coordinates, GUID linkage, view box) and saves them to a schema. Everything the editor canvas would have produced by hand, produced from a file instead.

It is an API client and ships no server of its own. Point it at an editor instance you already have credentials for.

## Install

```bash
npm install -g @seatmap.pro/editor-cli
```

Node 22 or newer. The package has no runtime dependencies.

Run it once without installing:

```bash
npx @seatmap.pro/editor-cli help
```

To work on the CLI itself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Authenticate

```bash
seatmap login --url https://editor.example.com
```

The command opens the editor in your browser. Sign in there as you always do, with a password or through single sign-on, check the instance and the account the page names, and choose **Allow**. The browser returns to the command, which never sees your password. The page asks you to sign in even when the editor is open in another tab, because every tab has a sign-in of its own.

If the browser does not open, or the command runs on another computer, open the link it prints in any browser, choose **Allow** and paste the code the page shows. The code works once, within five minutes, and only for the command that printed the link. Keep it to yourself all the same. `--no-browser` prints the link and opens nothing. The command waits ten minutes for an answer.

An older editor does not offer this, and neither does an address that serves the API without the editor's pages, such as a local editor service. There the command asks for an email and a password, which it masks, uses for the sign-in only and never stores. In a script, pass both `--email` and `--password`, or set `SEATMAP_EMAIL` and `SEATMAP_PASSWORD`: the command then opens no browser and asks for nothing. With no credentials, no terminal and no browser it could open, it stops at once instead of waiting.

On an instance that offers [personal access tokens](#personal-access-tokens), the sign-in creates one for this profile, and the profile stays signed in until that token expires. Elsewhere, or with `--no-token`, the profile holds an ordinary session. It ends when it goes unused for longer than the instance's refresh lifetime, and `seatmap login` starts a new one; a running MCP server can [keep it alive](#staying-signed-in).

The sign-in is stored in `~/.config/seatmap/cli.json` with mode `0600`. Expired access tokens are refreshed automatically and written back. `seatmap whoami` shows until when the profile is signed in, and `seatmap logout` ends the sign-in and removes the profile.

A stored sign-in is used only for the instance it was created on. When `--url` or `SEATMAP_API_URL` names another one, sign in there under a profile of its own. Passwords, sign-in codes and tokens are never sent on to another address: when the instance answers a sign-in with a redirect, the command stops and names the address it points to.

Multiple environments live side by side as named profiles:

```bash
seatmap login --profile dev --url https://editor.example.com
seatmap login --profile local --url http://localhost:8080
seatmap profiles
seatmap profiles use dev
```

Signing in makes that profile the current one, the target of every command that names no profile. A sign-in to a [production host](#safety) is the exception: it leaves another current profile in place, so commands and scripts that rely on the current profile never move to production on their own. `seatmap profiles use <name>` switches explicitly.

### Personal access tokens

```bash
seatmap login --profile dev --url https://editor.example.com --token-days 30
seatmap tokens
seatmap tokens revoke 12
seatmap logout --profile dev
```

The instance decides whether it offers personal access tokens and how long one may stay valid, 90 days unless it is set otherwise. `seatmap login` asks for that longest time; `--token-days` asks for less. Signing in again replaces the profile's token and revokes the earlier one.

`seatmap tokens` lists the active tokens of the account with their expiry and last use, and marks the one the profile holds. Each is named after the computer and the profile it was created for. `seatmap tokens revoke` ends the ones you name, for example those of a computer you no longer use, and signs out whatever used them. The token itself is never printed.

A token stops working when it expires or is revoked, when the password of its account changes, and when the account is disabled. Signing out of the editor in a browser does not end it, and neither does the end of a single sign-on session. `seatmap logout` revokes the token of the profile and leaves the browser sessions alone. When the instance cannot be reached, it keeps the profile, so that the token can still be revoked later; `--force` removes the profile anyway.

In a CI job that signs in on every run, pass `--no-token`. Each run would otherwise leave a token behind until it expires, and an account can hold only a limited number of them. When no further token can be created, `seatmap login` says so and stores an ordinary session.

## Build a schema

```bash
seatmap build examples/theatre.json --dry-run
seatmap build examples/theatre.json
seatmap build examples/theatre.json --venue 42 --name "Auditorium v2"
seatmap build examples/theatre.json --schema 108 --replace
```

`--dry-run` compiles and reports without touching the API — use it to check counts before writing anything. `--out payload.json` writes the exact request body for inspection or diffing.

```
Compiled "Main Auditorium" from examples/theatre.json
SECTION       TYPE  ROWS  SEATS
Stalls        grid  12    288
Dress Circle  arc   6     180
Standing Pit  ga    -     -
Total: 3 sections (1 GA), 18 rows, 468 seats
```

Without `--schema`, a new schema is created (and a new venue too, if the spec carries a `venue` block and no venue of that name exists). With `--schema`, the compiled sections are added to that schema; add `--replace` to remove its existing sections and seats first, and its underlay too when the spec has none.

### Bundled examples

| File                     | Shows                                                               |
| ------------------------ | ------------------------------------------------------------------- |
| `examples/theatre.json`  | Grid stalls, an arc circle, a GA pit, auto outlines, seat flags     |
| `examples/arena.json`    | Four blocks around a floor, roman row numbering, reversed numbering |
| `examples/smoke.json`    | A stage, three GA zones and two grid blocks — 254 seats             |
| `examples/underlay.json` | Two blocks traced over `examples/floorplan.svg`                     |

`smoke.json` is the end-to-end check: small enough to eyeball, but it exercises every shape kind the compiler emits (seated sector, GA sector plus its linked shape, and a standalone stage).

## Spec format

A spec is a JSON file (`.json`), a JS module exporting the object as `default` (`.mjs`/`.js`, useful for generating layouts programmatically), or `-` to read JSON from stdin.

```json
{
  "venue": { "name": "Example Theatre", "address": "1 Example Street" },
  "schema": { "name": "Main Auditorium", "draft": true },
  "sections": [ ... ]
}
```

`venue` is optional — omit it and pass `--venue <id>`. When present, the CLI reuses a venue with the same name if one exists, and creates it otherwise.

### Common section fields

| Field                    | Default        | Meaning                                      |
| ------------------------ | -------------- | -------------------------------------------- |
| `name`                   | required       | Section name, must be unique within the spec |
| `type`                   | `grid`         | `grid`, `arc` or `ga`                        |
| `position`               | `{x: 0, y: 0}` | Section origin in schema coordinates         |
| `rowLabels`              | all false      | `{left, right, center}` row-label rendering  |
| `title`                  | editor default | `{position: NONE\|TOP\|BOTTOM, fontScale}`   |
| `outline`                | editor default | `{mode: NONE\|AUTO\|SVG, path, padding}`     |
| `rowLabel` / `seatLabel` | `Row` / `Seat` | The noun stored on each row                  |
| `numbering`              | `1..n`         | Row and seat numbering, see below            |

### Section placement and aisles

Set each section's `position` explicitly. CLI builds, dry runs and MCP spec validation compile those positions; they do not snap sections or check the rendered aisle clearance.

In the editor, **Section snapping** in the **Schema / Seat Map** panel controls mouse-drag snapping for straight, curved and path-based transformation (PBT) sections. The default gap is **36 map pixels**, measured between rendered outline boundaries. Automatic outlines account for row numbers, section titles and outline padding, so seat centres or bounding boxes alone do not determine the aisle. This gap is separate from the grid's **default seat-centre spacing of 28 pixels**.

The gap is configurable; `0` lets outlines touch. Compatible sides can snap together, including corners and opposing neighbours, while a selected group moves with one shared correction. Hold **Alt** while dragging to bypass snapping. The toggle and gap are browser preferences, not fields in a build spec or saved schema. Inspect the rendered outlines in the editor when finalizing exact aisles.

### `grid` sections

| Field         | Default          | Meaning                               |
| ------------- | ---------------- | ------------------------------------- |
| `rows`        | required         | Number of rows                        |
| `seatsPerRow` | required         | Seats in each row                     |
| `spacing`     | `{x: 28, y: 28}` | Distance between seat centres         |
| `skip`        | `[]`             | Seats to leave out                    |
| `flags`       | `[]`             | Per-seat accessible / hidden / marked |

The default spacing of 28 and the 19-unit inset from the section origin mirror `GRID_STEP` and `INITIAL_SHIFT_FROM_SECTOR_BORDER` in the editor's renderer settings, so a generated grid lands on the same lattice the editor uses when you draw a section by hand.

### `arc` sections

| Field         | Default  | Meaning                                                  |
| ------------- | -------- | -------------------------------------------------------- |
| `rows`        | required | Number of concentric rows                                |
| `seatsPerRow` | required | Seats per row                                            |
| `radius`      | required | Distance from the section origin to the first row        |
| `arcDegrees`  | `90`     | Total sweep, centred below the origin                    |
| `rowSpacing`  | `28`     | Radial distance between rows                             |
| `facing`      | `in`     | `in` rotates seats toward the origin, `out` away from it |

The section origin is the focal point (think stage centre); rows curve below it and each successive row sits further away. Seats are spread at equal angles across the sweep, so outer rows are physically wider apart than inner ones.

An `arc` spec generates explicit seat coordinates and angles. It does not create an editor PBT transformation.

### `ga` sections

| Field                | Default | Meaning                               |
| -------------------- | ------- | ------------------------------------- |
| `shape`              | `RECT`  | `RECT`, `CIRCLE`, `POLYGON` or `LINE` |
| `width` / `height`   | `250`   | Box size                              |
| `points`             | —       | Vertices for `POLYGON`                |
| `fill` / `textColor` | —       | Shape styling                         |

A GA section is stored as a sector with `ga: true` plus a linked shape carrying `purpose: GA`, which is the same pair the editor persists when you convert a shape into a GA section. GA capacity is an event-level concept, not a section field — set `schema.gaCapacity` for the schema default.

### Stage and other decorations

A stage is not a section — it holds no seats and is not a sector — so it goes in a top-level `shapes` array alongside `sections`:

```json
"shapes": [
  { "type": "stage", "position": { "x": 0, "y": -280 }, "width": 620, "height": 120 },
  { "type": "shape", "shape": "CIRCLE", "position": { "x": 700, "y": 0 }, "text": "Bar" },
  { "type": "shape", "shape": "EXIT", "position": { "x": 800, "y": 100 } },
  { "type": "shape", "shape": "STAIRS", "position": { "x": 900, "y": 100 } },
  { "type": "label", "position": { "x": 0, "y": 500 }, "text": "Main entrance" }
]
```

| Type    | Emits                        | Defaults                      |
| ------- | ---------------------------- | ----------------------------- |
| `stage` | Shape with `purpose: OBJECT` | `RECT`, 620x120, text `STAGE` |
| `shape` | Shape with `purpose: OBJECT` | `RECT`, 250x250, no text      |
| `label` | Label shape                  | 200x200; `text` is required   |

`EXIT` defaults to 74 × 131 and `STAIRS` to 14 × 74. Set `width` and `height` to resize them.

`stage` is just `shape` with stage-shaped defaults. These carry no `groupOfSeatsGuid`, which is what separates them from the shape backing a GA section, and they are included in the computed view box.

### SVG underlay

An `underlay` block attaches a vector background — a floorplan, an architectural drawing, an exported venue map — that the editor and the renderer draw beneath the seats.

```json
"underlay": {
  "file": "floorplan.svg",
  "position": { "x": -120, "y": -420 },
  "width": 1040,
  "height": 840
}
```

| Field      | Default               | Meaning                                        |
| ---------- | --------------------- | ---------------------------------------------- |
| `file`     | —                     | Path to an SVG, resolved against the spec file |
| `svg`      | —                     | Inline SVG source instead of `file`            |
| `position` | The document's origin | Top-left corner in schema coordinates          |
| `width`    | The document's width  | Drawn width; the artwork scales to fit         |
| `height`   | The document's height | Drawn height                                   |
| `scale`    | See below             | The editor's zoom hint for the background      |

Exactly one of `file` or `svg` is required. The source document must declare a `viewBox` (or a `width` and `height`) on its root `<svg>` element — the CLI has no renderer, so an unmeasurable document is rejected rather than guessed at.

Placement maps the source `viewBox` onto the `position`/`width`/`height` rect, so leaving all four out draws the artwork at its own coordinates, one unit per seat-space unit. The default `scale` mirrors the editor's import: documents narrower than 1920 units are scaled up to that width, wider ones are left at `1`.

The underlay is included in the computed `clientViewBox`, so the saved view frames the drawing as well as the seats.

Two things the editor does on upload that the CLI does not: it strips elements with `class="sector"` and any `#sm-row-labels` group left over from a previous export. The CLI passes the file through unchanged and warns when it sees either, since removing nodes from arbitrary SVG without a DOM is not something to do silently. Export a clean drawing, or open it in the editor once.

### Numbering

```json
"numbering": {
  "rows":  { "format": "letters", "from": "A", "step": 1, "direction": "toBottom" },
  "seats": { "from": "101", "step": 2, "direction": "toRight" }
}
```

- `format` (rows only): `arabic` (default), `letters` (A, B, … Z, AA), `roman` (I, II, III).
- `from`: starting label. A prefix and zero padding are preserved — `A01` yields `A01, A02, A03`. For `letters`, a number from 1 to 26 is read as its letter.
- `step`: increment between labels.
- `direction`: `toBottom`/`toTop` for rows, `toRight`/`toLeft` for seats. The reversed direction reverses the generated sequence.

These generators are ports of the editor's own `patternRenamer`, `letterRenamer` and `romanNumeralRenamer`, so labels match what the editor produces for the same settings.

### Skipping seats and flagging them

Both select by generated label, so they read the same way as the finished map:

```json
"skip":  [{ "row": "A", "seats": ["13"] }, { "row": "M" }],
"flags": [{ "row": "A", "seats": ["1", "2"], "accessible": true }]
```

Omitting `seats` selects the whole row — in `skip` that drops the row entirely. Supported flags are `accessible`, `hidden` and `marked`.

## Other commands

```bash
seatmap venues list --search arena
seatmap venues create --name "Example Arena" --address "10 Arena Way"
seatmap venues rename 42 --name "Example Arena" --address "10 Arena Way"
seatmap schemas list --venue 42
seatmap schemas rename 108 --venue 42 --name "Main bowl" --publish
seatmap schemas export 108 --out seatmap.json
seatmap events list --schema 108
seatmap whoami
```

`--json` switches every command to machine-readable output for scripting.

## Schema reference files

Attach drawings and documents to a saved schema, then open **References** in the
editor to view them with local pan and zoom:

```bash
seatmap schemas references upload 108 floorplan.svg seating.png photo.jpeg plan.pdf
seatmap schemas references list 108 --json
seatmap schemas references download 108 11111111-1111-4111-8111-111111111111 --out downloaded-plan.pdf
seatmap schemas references delete 108 11111111-1111-4111-8111-111111111111 --yes
```

Use an ID returned by `list` in place of the example UUID for download and deletion.

SVG, PNG, JPG/JPEG, and PDF files are accepted, up to 20 MB each. Upload accepts
multiple paths and reports each result; any failed upload makes the command exit
with a nonzero status. Files are saved automatically and remain separate from the
schema artwork. Downloads use the authenticated editor API and require a new
output path; existing files are never overwritten. `--org`, `--profile`, and
`--json` work with these commands. Uploads and deletions honor the production
guard, and deletion requires confirmation or `--yes`.

These commands require an editor service that supports schema references with
S3 storage configured.

## Binding underlay shapes to sections

An imported underlay often draws each section as a shape of its own. Binding a
shape to a section makes it that section's outline: the renderer highlights it on
hover, and a click on it selects the section. The editor's Binding tool binds one
shape at a time; `schemas bind` binds a whole list and saves once.

```bash
seatmap schemas map 108 --out bindings.json
seatmap schemas bind 108 bindings.json --dry-run
seatmap schemas bind 108 bindings.json
```

### Matching shapes to sections

`schemas map` reads the underlay and matches its shapes to the schema's sections.
It changes nothing on the server. A shape matches a section on two counts:

- a label inside the shape reads as the section's name. A label is a `<text>`
  whose estimated centre or anchor falls inside the shape, or the shape's own
  `data-name`, `inkscape:label`, `aria-label` or `<title>`;
- the section's seats all lie inside the shape, and no other section's seats do.

Names match exactly first. Failing that, they match when they differ only in
case, spacing, or Cyrillic letters that look like Latin ones (`С` and `C`), and
the row says so. Each shape gets a status:

| Status       | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `ok`         | The label names the section and the seats agree                           |
| `name-only`  | The label names a section that has no seats                               |
| `seats-only` | No label names a section, but the shape holds exactly one section's seats |
| `check`      | The label and the seats disagree, or two shapes claim a section equally   |
| `none`       | No section: a shape around several sections, a decoration, a walkway      |

When several shapes match the same section, the better status wins (`ok` before
`name-only` and `seats-only`), and between equal statuses the shape whose group
holds more matches wins, so a copy of a stand in a decorative layer gives way to
the stand in the layer of sections. When both are equal, every claimant becomes
`check`. `--out` writes the `ok` rows as a bindings file for
`schemas bind`; `--loose` adds the `name-only` and `seats-only` rows. `--json`
prints every row with its seat counts.

Read the `check` rows and the list of sections without a shape before you bind.
Binding a few stands first and looking at them in the editor and the booking
widget costs little. The label's centre is estimated from its font size and text
length, and a font size set by a CSS class is not read, so a long label that
overhangs a narrow shape can miss it. Circles, ellipses and `<use>` references
cannot be bound and are not listed.

### The bindings file

`bindings.json` maps the `id` of each shape in the underlay to a section, by name
or by guid:

```json
{
  "area-1": "North stand",
  "area-2": "Box 4",
  "area-3": "11111111-1111-4111-8111-111111111111"
}
```

A list of `{ "element": "area-1", "section": "North stand" }` objects works too.
A name must belong to exactly one section; give the guid when two sections share
a name. A section takes one shape, so binding a section that is already bound
moves it to the new shape. Only `path`, `rect`, `polygon` and `polyline` elements
can be bound, and each id must occur once in the underlay.

The command changes the underlay and nothing else: sections, rows, seats, shapes
and the saved view stay as they are. It makes the same changes as the Binding tool
followed by a save in the editor. It sets `data-section-id` on each shape, removes
`pointer-events="none"` from the shape and the groups around it so the outline
can be hovered, and rebuilds the outline layer that the renderer reads.

The command prints the plan per shape (`bind`, `rebind`, `keep`, or `unbind` for
a shape whose section moves to another one), then asks for confirmation; `--yes`
skips the question. Before it saves, it writes the schema as it was to a backup
file (`--backup <file>` names it), and after the save it reads the schema back and
checks every binding. `--out <file>` writes the request body to a file, and with
`--dry-run` nothing is sent. When the save goes unanswered, the command exits with
code 5 and names the backup: read the schema back before you run it again. To
undo a bind:

```bash
seatmap schemas bind 108 --restore schema-108-2026-01-01T00-00-00-000Z.json
```

`--restore` puts back the underlay from a backup of the same schema and refuses a
backup whose sections differ from the schema's. When the schema's view box has
changed since the backup, the restored underlay takes the current one, as an
editor save would. It writes a backup of its own first.

Keep the schema closed in the editor while a command runs: the command saves what
it read before it asked for confirmation, so a save made in the editor in between
is overwritten. Reload any editor tab that is open on the schema before you edit
it there. A save from a tab opened before the bind writes the old underlay back.

### Section labels

The booking renderer draws its own name label on a GA section, and it does so for
a GA section bound to an underlay shape too. When the underlay already prints the
name, the name shows twice. `schemas labels` hides or shows that label for a list
of sections, or for every GA section with `--ga`. It writes the same setting as
the label checkbox in the editor's section panel:

```bash
seatmap schemas labels 108 --ga --hide --dry-run
seatmap schemas labels 108 --ga --hide
seatmap schemas labels 108 sections.json --show
```

`sections.json` is a JSON array of section names or guids:

```json
["Box 4", "11111111-1111-4111-8111-111111111111"]
```

The command changes the label setting of the listed sections and nothing else. It
keeps the section's other label style settings and sends only the sections whose
setting changes. The underlay, rows and seats stay as they are. As with
`schemas bind`, it asks for confirmation (`--yes` skips it), writes a backup
before it saves (`--backup <file>` names it), and reads the schema back to check
that only the listed label settings changed. `--out <file>` writes the request
body. To undo, run the same command with `--show` in place of `--hide`, or the
other way round.

## Administering organizations

These commands need an administrator session, and the required role differs per command.
`orgs list`, `orgs show` and `orgs create` need `ROLE_SUPER_ADMIN`; `orgs publisher`,
`orgs publish-venues`, `orgs move-tenant` and the `move` subcommands need `ROLE_GLOBAL_ADMIN`;
`orgs regenerate-images` and `orgs image-jobs` accept either, and list only the organizations
the caller can see; `orgs members` and `orgs add-user` need rights to manage the target
organization. `orgs add-user` also needs rights to manage one of the organizations the user
already belongs to, unless the caller holds `ROLE_GLOBAL_ADMIN`; otherwise the editor reports
that the user was not found. Its `--role` takes `ROLE_ADMIN` (the default) or `ROLE_USER`, and
the editor rejects any other value. `ROLE_SUPER_ADMIN` and `ROLE_GLOBAL_ADMIN` do not imply one another. `--org <id>` makes any other
command act on behalf of that organization, which is how an administrator reaches another
org's venues.

```bash
seatmap orgs list --search example
seatmap orgs create --name "Example Org" --email admin@example.com
seatmap orgs members 12
seatmap orgs add-user 12 1 --role ROLE_ADMIN
seatmap orgs move-tenant 12 1
seatmap orgs inventory 12 --out inventory.json --viewbox
seatmap orgs regenerate-images 12
```

`orgs create` reuses an existing account when the email already belongs to one the caller
can manage: the caller's own account, an account in an organization the caller manages, or
any account when the caller holds `ROLE_GLOBAL_ADMIN`. It then adds that account as an admin
rather than creating a second login for the same person, and the account keeps its own
password: a `--password` value or a generated one is not applied. The command then says that
the account already existed and prints no password, and with `--json` the output carries
`"existingAccount": true` and no `password` field. For any other existing
account the editor answers that an account with this email already exists and creates no
organization. The caller is added as an admin too. `orgs inventory` walks every venue and
schema of an organization into one JSON file. With `--viewbox` it also records the bounding box of the seats and the
bounding box of the background, which is how you spot a schema whose background image sits
off the map.

## Moving things between venues and organizations

`move` re-parents the rows in place. Ids survive, events keep pointing at the same schema,
and nothing is duplicated. It needs a global-admin session because it crosses organization
boundaries.

```bash
seatmap schemas move 108 --to-venue 42
seatmap venues move 42 --to-org 12
```

Moving a schema into a venue that belongs to another organization carries the schema's
organization, its background, its preview image and its events across with it. Moving a
venue does the same for every schema under it.

`transfer` is the older route and does something different: it exports each schema and
imports the bytes into a venue that already exists elsewhere, which produces **new**
schemas and leaves the originals in place. Use it against an instance that predates the
move endpoints, or when you deliberately want a copy.

```bash
seatmap schemas transfer 108 109 --to-venue 55 --source-org 7 --target-org 12
```

## The venue library

The library is how a venue reaches another organization on an instance without the move
endpoints. The source organization needs the publisher flag, and each venue has to be
listed before it can be copied.

```bash
seatmap orgs publisher 7 --enable
seatmap orgs publish-venues 7 --enable
seatmap library list --search arena
seatmap library copy 71 72 73 --to 12
seatmap library copy 71 --schema 108 --to 12
seatmap orgs publish-venues 7 --disable
seatmap orgs publisher 7 --disable
```

`library copy` accepts several venue ids and reports one row per venue, so a partial
failure does not lose the ids that succeeded. Copying a venue with many large schemas can
run for several minutes; the copy request is sent over Node's http client rather than
`fetch` so it is not cut short by the 300-second header timeout `fetch` imposes.

## Model Context Protocol server

`seatmap mcp` serves the CLI's operations to an MCP client over stdio, so an assistant can inspect organizations, venues, schemas and events, and validate a build spec before anyone writes anything. The same server is packaged as a [Claude Desktop extension](#claude-desktop).

```bash
seatmap mcp
```

It speaks JSON-RPC 2.0 on stdin and stdout and implements `initialize`, `ping`, `tools/list` and `tools/call`. Nothing else is written to stdout, so the stream stays clean for the client; warnings go to stderr.

Register it by pointing an MCP client at the installed binary:

```json
{
  "mcpServers": {
    "seatmap": {
      "command": "seatmap",
      "args": ["mcp", "--profile", "dev"]
    }
  }
}
```

The server takes its target and credentials from the stored profile and reads the profile again on every call. Signing in again, or pointing the profile at another instance, takes effect without restarting the server or the client. `--url` and `--org` work here too; with either of them, or with `SEATMAP_API_URL` or `SEATMAP_TOKEN` set, the target is fixed when the server starts instead.

### Several instances at once

One server can serve several stored profiles, so a single connection reaches a staging and a production instance side by side:

```bash
seatmap login --profile staging --url https://editor.staging.example.com
seatmap login --profile live --url https://editor.example.com
seatmap mcp --profile staging --profile live
```

`--profile staging,live` means the same. Every tool that talks to an editor then takes a required `profile` argument, and the server tells the assistant to ask which environment is meant rather than guess. There is no default instance, each call uses only the credentials of the profile it names, and `seatmap_session` without a `profile` reports them all.

`--url`, `--org`, `SEATMAP_API_URL` and `SEATMAP_TOKEN` each name a single target, so the server refuses to start with one of them and several profiles. A profile that is named but not stored yet does not stop the server: its tools answer with the `seatmap login` command that creates it.

### Staying signed in

A profile that holds a [personal access token](#personal-access-tokens) stays signed in until the token expires. The server does not have to run in between, and nothing has to renew the token. `seatmap_session` shows until when the sign-in lasts and, during its last seven days, gives the command that starts a new one.

An ordinary session lasts as long as the instance's refresh lifetime, counted from the last time it was renewed; a few hours is typical. Using a session that is still alive renews it, but a session left idle for longer than that ends, and the next call says so. The server can renew such sessions while it runs:

```bash
seatmap mcp --profile staging,live --keep-alive
```

With `--keep-alive` the server checks once a minute and renews each ordinary session when a quarter of its lifetime has passed. The renewed tokens are written to the profile, so the `seatmap` command and any other server reading the same profile store stay signed in as well. An instance that does not answer within 15 seconds is tried again at the next check and does not hold up the others.

A token in `SEATMAP_TOKEN` cannot be renewed; it lasts until it expires.

The server can only renew a session while it runs. An ordinary session still ends when:

- the server is not running, or the computer sleeps, for longer than the refresh lifetime;
- the account signs out. Signing out of the editor in a browser ends every ordinary session of that account, and so does `seatmap logout` for a profile that holds one;
- the account signed in through single sign-on, and its identity provider ends that sign-in or no longer confirms it. That can be sooner than the refresh lifetime.

The server never handles a password and has no tool that takes one. When a sign-in has ended, the failing tool names the command that restores it, for example `seatmap login --profile live --url https://editor.example.com`. Run it in a terminal, allow the sign-in in your browser and repeat the request: the server picks the new sign-in up without a restart. An assistant that can run commands, such as Claude Code, can start the command itself, and then only the browser step is yours. `seatmap_session` shows what each profile is signed in with, until when, and whether the server renews it.

### Claude Desktop

The server also comes as a Claude Desktop extension, a `.mcpb` bundle with the same tools and the same limits.

1. Sign in from a terminal, one profile per instance, as shown above. Without a global install, `npx @seatmap.pro/editor-cli login --profile live --url https://editor.example.com` does the same.
2. Download `seatmap-editor-<version>.mcpb` from the [latest release](https://github.com/seatmap-pro/editor-cli/releases/latest), or write it from an installed CLI:

   ```bash
   seatmap mcp bundle
   ```

3. Open the file with Claude Desktop and review its settings before installing.

| Setting        | Default | Meaning                                                                              |
| -------------- | ------- | ------------------------------------------------------------------------------------ |
| Profiles       | empty   | Stored profiles to connect, separated by commas. Empty means the current profile     |
| Stay signed in | on      | `--keep-alive`, for profiles that hold an ordinary session                           |
| Allow builds   | off     | `--allow-write`                                                                      |
| Spec folder    | empty   | `--root`: where spec and underlay files are read from. Empty means inline specs only |

The bundle holds the compiled CLI and its documentation, and has no dependencies to install. It reads the same profile store as the `seatmap` command; a tool that cannot find a profile names the file it looked in.

### Claude Code

```bash
claude mcp add seatmap -- seatmap mcp --profile staging,live --keep-alive
```

[examples/mcp-client-config.json](examples/mcp-client-config.json) holds the same registrations for clients that read a JSON file.

### Tools

| Tool                         | Writes | Purpose                                                                |
| ---------------------------- | ------ | ---------------------------------------------------------------------- |
| `seatmap_session`            | no     | Each instance and profile: production, signed in as whom and how long  |
| `seatmap_list_venues`        | no     | Page through venues                                                    |
| `seatmap_list_schemas`       | no     | Schemas belonging to one venue                                         |
| `seatmap_get_schema`         | no     | Metadata for one schema                                                |
| `seatmap_schema_summary`     | no     | Section, row, seat and shape counts for a persisted seatmap            |
| `seatmap_list_events`        | no     | Page through events                                                    |
| `seatmap_list_organizations` | no     | Page through organizations with their tenant and counts                |
| `seatmap_validate_spec`      | no     | Compile a spec offline and report per-section counts                   |
| `seatmap_build`              | yes    | Compile a spec and push it, creating the venue and schema if necessary |

`seatmap_schema_summary` returns counts rather than the seatmap itself, which runs to megabytes on a large venue.

`seatmap_list_organizations` needs a user that holds `ROLE_SUPER_ADMIN`, as `seatmap orgs list` does, and says so when the instance refuses. It returns each organization's id, name, type, tenant, venue, schema and user counts, library publisher flag and last activity date. Keys, tokens and settings are never part of its answer.

### What the server will not do

- **Write without being asked.** `seatmap_build` is absent from `tools/list` and refused by `tools/call` unless the server was started with `--allow-write`.
- **Touch production.** A build against a production host is refused outright; there is no protocol equivalent of `--force`.
- **Overwrite a seatmap.** Building into a schema that already holds one is refused. The service matches rows and seats by numeric id, so a second build would duplicate them rather than replace them, and duplicate rows cannot be deleted afterwards. Build into a new schema, or use `seatmap build --schema <id> --replace` from a terminal where a human confirms it.
- **Read outside its file directory.** Spec and underlay paths are resolved against the directory the server was started in, or the one given with `--root`. Their resolved filesystem locations must stay inside that directory, including when a path uses symbolic links. The Claude Desktop bundle has no such directory until its Spec folder is set, and takes inline specs only until then.
- **Run a JavaScript spec.** `seatmap build` accepts a module spec; the MCP path takes JSON only, because here the client chooses the path rather than the operator.
- **Take a password.** Signing in happens in your browser, started by `seatmap login`. No tool accepts credentials, and the server tells the assistant never to ask for them.
- **Hand over a secret.** Personal access tokens, API tokens, private keys and passwords are left out of every answer. `seatmap_session` names the signed-in account, its roles and its organizations, and nothing that could sign in as any of them.
- **Choose an instance for you.** When several profiles are served, a call that names none is refused.

Every tool except `seatmap_session`, `seatmap_validate_spec` and a dry-run build needs a stored session, and says so plainly rather than passing an unauthenticated request to the API.

### Turning writes on

```bash
seatmap mcp --allow-write
```

That is the only switch; the Claude Desktop bundle shows it as Allow builds. It applies to every profile the server serves. The production and overwrite refusals above still apply, on the reasoning that a guard a model can talk its way past is not a guard.

## Stability

The CLI drives the editor service's own REST endpoints — the same ones the editor UI calls. Those endpoints are first-party: they carry no version guarantee, and they can change between editor releases without notice.

What that means in practice: pin a CLI version, and expect that a newer editor instance may need a newer CLI. If you are building a product integration rather than tooling, use the Booking API instead; it is the versioned, supported surface.

## Safety

Deleting, replacing and revoking tokens prompt for confirmation; `--yes` skips the prompt for automation.

Any host under `seatmap.pro` counts as production, and mutations against it are refused unless `--force` is also passed. Signing in and out works there without it. Add more hosts through `SEATMAP_CLI_PRODUCTION_HOSTS` (comma-separated, `*.example.com` allowed) or a `productionHosts` array in the config file — do that for any self-hosted customer production instance you connect to.

`--force-delete` maps to the service's `forceDelete` flag, which permits removing seats that have already been sold. It requires typing the phrase `force-delete` to confirm. It does not override your organization's deletion settings: while deleting sold seats is prohibited they are still refused, and while deleting sections is prohibited, a push that would remove existing sections or shapes, `--replace` included, is refused.

## Environment variables

| Variable                             | Purpose                                                      |
| ------------------------------------ | ------------------------------------------------------------ |
| `SEATMAP_API_URL`                    | Base URL, overrides the one the profile stores               |
| `SEATMAP_PROFILE`                    | Default profile name                                         |
| `SEATMAP_TOKEN`                      | Bearer token, used instead of a stored session and not saved |
| `SEATMAP_EMAIL` / `SEATMAP_PASSWORD` | Sign-in with a password, without a browser                   |
| `SEATMAP_CLI_CONFIG`                 | Config file path                                             |
| `SEATMAP_CLI_PRODUCTION_HOSTS`       | Extra production hosts                                       |

## Exit codes

| Code | Meaning                                                               |
| ---- | --------------------------------------------------------------------- |
| 0    | Success                                                               |
| 1    | Runtime or API failure                                                |
| 2    | Usage or spec validation error                                        |
| 3    | Not authenticated                                                     |
| 4    | Refused by a safety guard or by the operator                          |
| 5    | Sent but never confirmed -- verify server state, do NOT retry blindly |

## Development

```bash
yarn test
yarn type-check
yarn lint
yarn build
```

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
