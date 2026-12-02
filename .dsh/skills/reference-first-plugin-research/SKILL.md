---
name: reference-first-plugin-research
description: Use when a feature request names a reference project or existing plugin to imitate (for example "follow how dsh-remote does it", "port the WSL plugin's design", "same as <repo>"). Before designing or writing any code, produce a complete investigation of how that reference implements the requested feature, especially its UI wiring, and show a comparison table against your plan. Loading it grants no permission to change files or the profile.
---

# Reference-first plugin research

When a request names a reference project, the reference is the specification. Your job
is to reproduce its mechanism, not to invent an equivalent one. Every round spent
re-deriving a mechanism the reference already implements is a failure of this skill,
not a judgement call.

## The rule

**No design, code, or claim about feasibility may precede a complete investigation of
the reference's implementation of that exact feature.**

"Do we have the APIs for this?" is answered from the reference and the host docs, never
from your memory of an API's shape. "This can't be done" is a claim that requires the
same evidence as any other: the subsystem doc and the implementation that decide it.

## Steps, in order

1. **Get the reference.** Clone it into a scratch directory outside the deliverable
   (`git clone --depth 1`). Record its version/commit. Do not work from GitHub snippets
   or from a sparse checkout unless the needed paths are included.
2. **Read its manifest first.** `package.json`: `dsh` block (bundle/client/patch),
   `exports`, `peerDependencies`, `dependencies`, `files`. Peer dependencies name the
   harness seams the reference actually uses; a seam absent there is probably not used.
3. **Inventory the feature with a script, not by eye.** Grep only as a starting point;
   then run an extractor that prints every extension-point call with surrounding lines:
   `tabs.register(`, `slots.register(` with `name`/`key`/`id`, `openTab(`/`openTabIn(`/
   `openResource(`, `ctx.get(`/`inject(`, `provide(`, address literals
   (`dsh-resource://…`), `patterns:`, `canOpen`, `priority`, `keepMounted`,
   `tools.register`, `webServer.register`. Keep the script in the workspace.
4. **Read the host contract for each seam the reference touches**, from the installed
   version's docs (`docs/subsystems/*.md`) and the owning package's README/source —
   the reference shows what works, the docs say what is guaranteed.
5. **Write a comparison table before writing code**, one row per mechanism
   (entry point, tab/panel registration, data path, addressing, open/preview flow,
   error handling). Columns: reference (with `file:line`), your plan, difference and
   why. A deviation is allowed only with a stated reason, and "the API looked closed"
   is not one — check the doc's extension rules first (bands, coexistence, slots).
6. **Implement to match.** Copy the reference's structure and naming where it is
   user-visible (tab title, position, address scheme, interaction), even when a
   different mechanism is technically available to you.
7. **Verify with a DOM harness that asserts the reference's shape** (real React + jsdom
   if the host is a web UI): the exact type ids, titles, address scheme, open calls and
   rendered content. A passing unit test of your own design proves nothing.

## UI features specifically

- Enumerate the host's view layers before choosing one: global `main` panels, the
  session-scoped right sidebar (tab types + keyed bodies), frame-wide `shell.overlay`,
  and the package-declared child slots. Name which layer the reference used.
- A reference that "shows files in the existing Files control" usually registers **its
  own** tab type and labels it like the host's (`title: () => tr('workspace.files')`),
  rather than taking a builtin kind over. Reproduce that; do not invent a takeover.
- Tab types declare `kind`, `patterns`, `canOpen`, `priority`, `keepMounted`, and
  `title(address)`, and their body registers under the type's `id` in
  `sidebar.right.pane.tab`. Read the registry's coexistence rules before assuming an
  override is possible or impossible.
- Private resource schemes (`dsh-resource://<plugin>/…`) are the normal way for a
  plugin's own files; the `file` protocol is single-provider and already owned.
- Read how the reference *opens* things: `openTab` vs `openTabIn(sessionId, kind)`.

## Never

- Treat a grep hit as "analysis complete".
- Infer a sealed API's semantics from its type signature alone.
- Substitute your own mechanism because the reference's looked unavailable, without
  reading the subsystem doc and the registry/decode logic that decide it.
- Claim "impossible" or "not supported" without a `file:line` from the host source or
  docs that says so.
- Ship a UI mechanism the reference does not use without saying so explicitly in the
  comparison table and getting the user's agreement.

## Report shape

Deliver: the reference's mechanism (with citations), the comparison table, what you
implemented to match, what deviates and why, and the tests that assert the reference's
shape.
