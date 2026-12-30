# MCP Catalog UI

## Decision

The MCP screen is a catalog first and a connector editor second.

Call it **MCP catalog**, not marketplace, while Vaak only ships reviewed local
connectors. Marketplace implies arbitrary third-party discovery and installation,
which the current trust and provisioning model does not support.

The first catalog entry is **Windows Desktop (FlaUI)**. Adding more entries must
not make the catalog screen grow into one long permissions form.

Discovery metadata for future entries is maintained in
`apps/desktop/src-tauri/resources/mcp/registry.json`. The catalog is now
registry-driven: every non-deferred, Windows-compatible entry renders as a card.
Only entries marked `available` by Vaak policy offer Install. The catalog groups
preview cards under **Under review** until their runtime adapters and tool
policies are implemented.

## User flow

```text
MCP catalog
  -> connector card
    -> connector details
      -> install or uninstall
      -> enable or disable
      -> attach or detach from Voice Agent
      -> test connection
      -> edit each tool grant
  -> Back to MCP catalog
```

The catalog is the default view. Voice Agent also lists installed connectors
and their configured permissions. Outside a session, **Manage MCPs** opens
the catalog. This summary describes saved settings. The runtime still decides
which tools can run in a particular session.

## Catalog card

Search filters the loaded names, summaries and registry descriptions locally.
Installed and available connectors appear first with their version, local
transport, tool count and Manage or View action. Preview cards show a short
summary and open with a chevron. Each card has one keyboard-accessible button
whose click target covers the card.

Preview details show the registry description, version, transport and review
status. They omit installation, permission and skill controls.

The catalog header is plain page content, not another card. This avoids a nested
card hierarchy: one returned connector produces exactly one visible card.

## Connector details

The details view retains the existing security boundaries:

- installation does not enable the connector;
- enabling does not attach it to an agent;
- attaching does not grant any tool;
- each tool remains Not granted, Always allow, Ask every time, or Deny;
- tools blocked by Vaak policy cannot be granted;
- Skills remain a separate section because instructions do not grant authority.

The Back to MCP catalog action clears transient connection health so status from
one connector cannot appear on another connector's details. Opening details moves
keyboard focus to its heading; returning moves focus back to the originating card.

The configuration view separates Connection, Tool permissions and Skills.
Each tool shows a plain-language action alongside its exact identifier and
risk. Uninstall asks for confirmation because it clears saved tool grants and
detaches the connector. Back restores the search and returns keyboard focus
to the originating card.

## Current implementation

The frontend entry point is
`apps/desktop/src/features/mcp/McpPanel.tsx`.

Reusable presentation components are intentionally small:

- `components/app/PageHeader.tsx` provides a boundary-free page title,
  description, and optional actions;
- `features/mcp/McpConnectorCard.tsx` owns icons, summaries and the Manage/View
  action. Unknown IDs use the registry description and a generic plug icon.

`McpPanel`:

1. loads the connector array and skills in parallel;
2. distinguishes initial loading from a successfully loaded empty catalog;
3. renders every returned connector as a card;
4. keeps search, selection and return focus local to the panel;
5. resolves the selected connector from the latest loaded array;
6. reloads catalog state after every mutation;
7. renders the existing lifecycle and tool controls for the selected connector.

The focused behavior checks live in
`apps/desktop/src/features/mcp/McpPanel.test.tsx`. They prove that controls are
hidden in the catalog, each card opens the matching detail view, Back restores the
catalog and keyboard focus, empty and failed loads remain distinct, and the covered
enable, attach, grant, and health commands retain their previous arguments.

No router or global store is needed for this first slice. The MCP screen already
owns the data, and catalog/detail navigation is temporary screen state.

## Adding the second connector

The catalog is registry-driven: `McpStateStore::list_connectors` iterates every
non-deferred Windows registry entry and merges per-connector SQLite state
(installed, enabled, bound, grants) into the returned cards. The Rust backend
still executes FlaUI as the only installable runtime. Before a second connector
can be installed, complete these backend changes:

1. ~~Promote the candidate from the reviewed registry and replace
   `McpStateStore::list_connectors` construction of one hard-coded
   `DEFAULT_CONNECTOR_ID` result with catalog-backed iteration.~~ Done: the
   catalog lists every reviewed entry; only `available` entries show Install.
2. Route install, uninstall, runtime start/stop, tool discovery, and tool calls
   through the selected connector's runtime rather than the single FlaUI runtime.
3. Add `connectorId` to `test_mcp_connector`; the current command tests the
   global FlaUI runtime and cannot safely test a selected second connector.
4. Add an optional icon and summary in `McpConnectorCard`. Keep availability,
   installation and permissions driven by the Rust response.
5. Keep binding and grant records connector-scoped. Never infer grants from
   installation or copy grants between connectors.
6. One Rust catalog test and one frontend multi-connector interaction test
   already cover the registry-driven list.

Do not add remote search, categories, ratings, or arbitrary URL installation
until Vaak has a reviewed-source policy, signature/digest verification, update
ownership, and a quarantine path. Those are marketplace features, not required
for the local catalog.

## Acceptance checks

- Opening MCPs initially shows cards, not the FlaUI permissions editor.
- The catalog page has no surrounding card or panel boundary.
- An installable connector has a page-level heading followed by Connection,
  Tool permissions and any available Skills. A preview has no active controls
  for configuring the agent.
- Windows Desktop shows Installed/Available, version, and tool count.
- Manage/View opens only that connector's details.
- Back returns to the catalog without changing connector state.
- Existing install, enable, attach, health, grant, and skill commands still work.
- A connector array with two entries renders two cards.
- An empty connector array renders a completed empty state, not an endless loader.
- A failed load reports its error without also claiming that the catalog is empty.
- Preview cards use one column on narrow windows and two from `sm` upward.

This document complements `MCP_PLATFORM_ARCHITECTURE.md`, which remains the
authority for runtime supervision, trust, storage, bindings, and tool snapshots.
