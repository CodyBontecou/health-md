# Licensing

Health.md is a monorepo containing independently built products.

| Path | License |
| --- | --- |
| `apps/apple/` | GNU Affero General Public License v3.0 only |
| `apps/android/` | GNU Affero General Public License v3.0 only |
| `apps/cli/` | GNU Affero General Public License v3.0 only |
| `apps/practice/` | GNU Affero General Public License v3.0 only |
| `apps/wake/` | GNU Affero General Public License v3.0 only |
| `apps/website/` | MIT License |
| `packages/contracts/` | GNU Affero General Public License v3.0 only |
| `packages/healthmd-core-rust/` | GNU Affero General Public License v3.0 only |

The root [`LICENSE`](LICENSE) contains the AGPL-3.0 text used by the Apple application, Android application, CLI, Practice component, wake Worker, shared contracts, shared Rust core, and AGPL-scoped root tooling. The contracts package also carries its authoritative copy at [`packages/contracts/LICENSE`](packages/contracts/LICENSE). The website's MIT terms are in [`apps/website/LICENSE`](apps/website/LICENSE). Component-level license files remain authoritative for their directories. Third-party dependencies and bundled assets retain their own license and attribution terms.

The Shared Setup v2 default case-fold table and its generated platform copies
derive from the [Unicode 16.0.0 CaseFolding data](https://www.unicode.org/Public/16.0.0/ucd/CaseFolding.txt)
and are distributed under the [Unicode License V3](packages/contracts/shared-setup/v2/UNICODE-LICENSE.txt).
