---
status: done
done: 2026-12-16
pr: 228
depends: [unit-path-gate]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-host.md
---

# Plan: a bootstrapped host installs its units with no path_prepend

## Why

On a fresh user the host bootstrap had set up (asdf 0.20, node), `infra install` refused with
`PATH_LOSS` and suggested putting `~/.asdf/installs/nodejs/<version>/bin` in
`host.path_prepend`. The setup agent did; the units would lose `node` at the next Node upgrade.

The cause is not the bootstrap. It writes its `PATH` block at the top of `~/.bashrc`, above the
guard, so the login `PATH` the units get has `~/.asdf/shims`; it writes nothing to `~/.profile`
or `environment.d`, and the units carry their own `PATH`, so neither matters. The cause is a
reference the check compares with: the `PATH` of the process running `install`. The core's
shim runs `node`; when that is asdf's shim, `asdf exec` puts the plugin's shims and
`installs/nodejs/<version>/bin` in front of the core's `PATH`. There `node` and every global npm
tool resolve in the versioned directory; on the rendered `PATH` they resolve to the shims. A
different file, from a directory the render lacks: `lost`. And the fix named the directory it
came from.

A second case showed the rule itself was too strict: with `host.path_prepend: ["~/.asdf/shims"]`
and a shell that had the versioned directory first, `node` still resolved on the rendered `PATH`,
to the shim, and was still called lost. So the bootstrap stays as it is, and the rule changes:
only a command that would not resolve at all is lost and refuses; one that resolves to another
file is a note (`now …, was …`); a system copy in place of a managed install is a loud
`DOWNGRADE` warning, not a refusal. No help or warning names a versioned directory.

## Scope

In: `lost` only for a command that would not resolve; `changed` as a note; the downgrade
warning; the refusal naming the shims
directory (and `asdf reshim` when a shim is missing), never the versioned one; a warning in
`settings validate` and `infra status` for a versioned entry in `host.path_prepend`; specs, docs.

Out: changing the bootstrap (it is right); reading `environment.d`.

## Implements

- `specs/skills/opsbot-core.md`: *The units' PATH* (a version manager's shims, a versioned
  directory in `host.path_prepend`).
- `specs/skills/opsbot-host.md`: the `path_prepend` key and its validation.

## Approach

1. `unitpath.ts`: `shimFor(file)` (`<D>/installs/<tool>/<version>/…/<cmd>` or
   `<D>/plugins/<p>/shims/<cmd>` with `<D>/shims` a directory); `judgeNeeds`: `lost` only when
   the render does not resolve the command, `changed` otherwise, `downgrade` when a system copy
   replaces a managed install (`managed()`); `verdictLine` and `lossFixes` name `<D>/shims` and
   the reshim;
   `versionedEntry` and `prependWarnings` for settings.
2. `infra status`, the dry run and `settings validate`: a `warnings` field (`DOWNGRADE` lines,
   versioned `host.path_prepend` entries).
3. Tests: the real `bootstrap.sh` run in a fake home with stand-ins for what it downloads, then
   the asdf layout, and `infra install` run with the `PATH` asdf exec gives the core.
4. Docs: getting-started host section, troubleshooting, operations, the core's SKILL.md.

## Validation

- [x] The real bootstrap writes its block above the guard, in `~/.bashrc` only; the login
      `PATH` has the shims.
- [x] Under asdf exec's `PATH`, `infra install` on that host passes with no `host.path_prepend`
      (and fails under the old rule).
- [x] The shims below the guard still refuse, and the help names `~/.asdf/shims`, never
      `installs/`.
- [x] A tool with no shim is lost with `asdf reshim` in the fix.
- [x] `host.path_prepend: [shims]` with the versioned directory first on the shell's `PATH`:
      `changed: node … now <shims>/node, was <installs>/node`, no refusal, no help.
- [x] A system copy in place of a managed install: installs, with `DOWNGRADE` in the dry run and
      in `status`, naming the shims directory.
- [x] A versioned `host.path_prepend` entry: a warning in `settings validate` and `infra status`
      naming the shims directory; no refusal.
- [x] Full suite, `bun run check`, `bun run type-check`.
