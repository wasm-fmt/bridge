# Releasing Bridge

Publishing is a separate maintainer action; running the checks below does not
publish packages.

## Versions and compatibility

Use one coordinated package version across:

- `wasm-fmt-wit`, `wasm-fmt-fdk-macros`, `wasm-fmt-fdk` and `wasm-fmt-component`
  share the Cargo workspace version.
- `@wasm-fmt/runtime` and `@wasm-fmt/bindgen`: each `package.json` version.
- Go FDK: the tag `fdk-go/vX.Y.Z` (Go modules do not declare their own version
  in `go.mod`). The conformance Go requirement must match.

Pin `wasm-fmt-wit` in `[workspace.dependencies]` and the FDK's macro
dependency in `fdk-rust/Cargo.toml` to the coordinated release.
Keep the root and Rust FDK fixture lockfiles in sync. The private Wasmtime
test host has its own lockfile and version outside the coordinated release.

Version the interface in [bridge.wit](wit/bridge.wit) independently of package
releases. After updating the WIT, run `mise run generate:go` and commit the
regenerated TinyGo bindings. Review the FDK mappings and the hand-written
JavaScript host in `host-js/src/host.js` and `host-js/src/index.d.ts`.
Rebuild guests and run conformance against both worlds. Record breaking
changes in the changelog.

## Update versions

Use the repository task to keep all packages in sync. Avoid running
`npm version` in an individual package. Choose one update method below
and replace `X.Y.Z` with the target version in the explicit examples.

```sh
mise run version:check
# Preview and apply an explicit version
mise run version X.Y.Z --dry-run
mise run version X.Y.Z
# Or choose a stable version bump
mise run version patch
mise run version minor
mise run version major
# Example prerelease
mise run version X.Y.Z-rc.1
```

The version task updates the workspace version, both public npm packages,
bindgen's exact runtime dependency, the exact WIT and macro dependencies,
and the Go conformance requirement. It also updates `package-lock.json`,
`Cargo.lock` and `fdk-rust/tests/fixtures/Cargo.lock`. It preserves external dependency
resolutions and private fixture versions. The Rust conformance guest inherits
the workspace version. The private npm conformance package keeps its own version.

All version locations are checked before writing any files. An existing mismatch
is an error to resolve, rather than silently choosing one version. `--dry-run`
performs the same checks without writes. `version:check` also runs in the test
suite and CI. The task does not commit, tag, push, or publish.

Accepted explicit versions use `X.Y.Z` or `X.Y.Z-prerelease`, without a leading
`v` or build metadata. For a prerelease's successor, specify the version explicitly.
Coordinated major versions 2 and above require a separate Go module/import-path
migration and are rejected by this task until that design is updated.

Review the changelog and release-status paragraphs in the READMEs separately:
changing a number does not make a package published. When actually publishing,
move the relevant notes under a version/date heading, retain an `Unreleased`
section, and update installation examples and release status. For npm prereleases,
use an explicit non-`latest` distribution tag (for example `--tag next`).

## Prepare and check

1. Run `mise run version X.Y.Z` and review the diff. Run
   `mise run version:check` to verify the synchronized versions.
2. Confirm the support baselines, MIT OR Apache-2.0 metadata, and both license
   texts in every package. Keep the toolchain pins and documented baselines
   aligned. Rust minimum versions are inherited by package manifests.
3. Run `mise run test`, `cargo clippy --workspace --all-targets -- -D warnings`,
   and `cargo fmt --all -- --check`.
4. Run `mise run package:check`. The task runs a single `cargo publish --dry-run`
   for all four crates. Cargo uses a temporary local registry for the WIT
   and macro dependencies. Check that the component CLI archive includes
   `Cargo.lock`. The task also checks the npm package contents.
5. From each of `host-js/` and `bindgen/`, run `npm pack --dry-run` and verify
   that the declarations, JavaScript, README, and both licenses are included.
   Inspect the packed `package.json` for author, repository (including its
   monorepo directory), homepage, and issue tracker metadata; a successful dry
   run does not establish that these optional fields are complete.
6. Review the Go module's README, `go.mod`, package documentation, and both
   license files within `fdk-go/`. Do not rely on differently named licenses
   outside the module being copied into its distribution.
7. Commit the release state and push it to the repository so source and
   documentation links resolve. Record the actual release date in the
   changelog when publishing, not while preparing a release.

## Publish order

Use one reviewed release commit for the package set. After the maintainer
chooses to publish:

1. Publish `wasm-fmt-wit` and `wasm-fmt-fdk-macros`. Once both versions are
   available on crates.io, dry-run and publish `wasm-fmt-fdk` and `wasm-fmt-component`.
2. Publish `@wasm-fmt/runtime`, then `@wasm-fmt/bindgen`, with public access.
   Bindgen depends on the matching runtime for build-time instantiation.
   Generated formatter packages that import `@wasm-fmt/runtime` also need
   their own runtime dependency. Standalone loaders can bundle the host.
3. Create and push `fdk-go/vX.Y.Z` at the release commit for the Go module.
   A root `vX.Y.Z` tag may identify the coordinated repository release but
   does not substitute for the Go subdirectory tag.
4. Verify installs in fresh consumer projects using registry versions, and
   publish release notes linked to the commit and changelog.

Before releasing downstream formatters, replace development `path`, `file:`,
and Go `replace` dependencies with these released packages. A conformance-only
local `replace` remains appropriate inside this repository.

## Automated tag releases

The release commit contains only coordinated version updates on top of code
that has already passed CI. Complete code and changelog changes beforehand.
The release workflow relies on this convention and does not rerun the test suite.

Pushing a root `vX.Y.Z` tag triggers `.github/workflows/release.yml`:

1. Check synchronized package versions and lockfiles. The tag must match the
   coordinated package version.
2. Publish the macro and WIT crates in parallel. After both succeed, publish
   the Rust FDK and the component CLI in parallel.
3. Publish the npm runtime, then bindgen. Stable versions use `latest`;
   prereleases use `next` and become GitHub prereleases.
4. Once all four crates and both npm packages are published, push the Go
   submodule tag at the same commit and create the GitHub Release.

All publication commands live in the workflow YAML. There is no custom release
script or registry recovery layer. Push one release tag at a time. Use GitHub's
**Re-run failed jobs** for transient failures; do not rerun successful publishing
jobs. Each package has its own job, so an FDK failure does not rerun the macro
publication. If a registry accepted an upload but its job failed afterward,
verify that publication and complete the remaining release steps manually.
Published versions are immutable; do not move the tag or change package contents
to retry a partial release.

### One-time setup

Configure each crate and npm package for trusted publishing from
`wasm-fmt/bridge`, workflow `release.yml`, leaving the environment field empty.
No GitHub environment is required. If an existing trusted publisher specifies
`release`, remove that environment restriction as well. For npm, allow direct
`npm publish`. GitHub tag rules must allow the
workflow to push `fdk-go/v*` tags. New packages that require an initial manual
publication must be bootstrapped before enabling this normal release workflow.
See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and
[Cargo authentication](https://github.com/rust-lang/crates-io-auth-action).

### Release commands

Replace `X.Y.Z` with the package version confirmed on the tested `main` commit.

```sh
mise run version:check
git tag -a vX.Y.Z -m "Release X.Y.Z"
git push origin vX.Y.Z
```

The tag push publishes packages. Do not create a GitHub Release or push a separate
Go tag beforehand. `mise run check`, `mise run test`, and `mise run package:check`
run the checks locally without publishing.
