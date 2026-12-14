# Packaging & Distribution Manifests

This folder holds ready-to-submit package manager manifests for SeedHost releases (currently targeting **`v0.9.6-beta`**) plus the free SignPath Foundation code-signing application kit.

All archive URLs and SHA-256 hashes match the official [`v0.9.6-beta`](https://github.com/seedhost/seedhost/releases/tag/v0.9.6-beta) release `SHA256SUMS.txt`.

## 1. Windows Package Manager (`winget`)

Files: `packaging/winget/manifests/s/SeedHost/SeedHost/0.9.6-beta/`

- Validate locally on Windows:
  ```powershell
  winget validate --manifest packaging\winget\manifests\s\SeedHost\SeedHost\0.9.6-beta
  ```
- Submit to `microsoft/winget-pkgs`:
  1. Fork https://github.com/microsoft/winget-pkgs
  2. Copy `packaging/winget/manifests/s/SeedHost/SeedHost/0.9.6-beta/` into `manifests/s/SeedHost/SeedHost/0.9.6-beta/` in your fork
  3. Open a pull request titled `New package: SeedHost.SeedHost version 0.9.6-beta`
  - Or run `wingetcreate submit packaging\winget\manifests\s\SeedHost\SeedHost\0.9.6-beta` if `wingetcreate` is installed.

Once merged, Windows users can install SeedHost with:
```powershell
winget install SeedHost.SeedHost
```

## 2. Scoop (Windows)

File: `packaging/scoop/seedhost.json`

- Users can install directly from a Scoop bucket repo (e.g. `github.com/seedhost/scoop-bucket` with `bucket/seedhost.json`) OR directly from the manifest URL:
  ```powershell
  scoop install https://raw.githubusercontent.com/seedhost/seedhost/main/packaging/scoop/seedhost.json
  ```
- To publish to the community `extras` bucket (`ScoopInstaller/Extras`), open a PR adding `bucket/seedhost.json` once the repo meets Extras notoriety requirements (or host `seedhost/scoop-bucket` right away: `scoop bucket add seedhost https://github.com/seedhost/scoop-bucket && scoop install seedhost`).

## 3. Arch User Repository (`seedhost-bin`)

Files: `packaging/aur/PKGBUILD` and `packaging/aur/.SRCINFO`

- Push to AUR from a Linux machine with an AUR SSH key:
  ```bash
  git clone ssh://aur@aur.archlinux.org/seedhost-bin.git
  cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO seedhost-bin/
  cd seedhost-bin
  makepkg --printsrcinfo > .SRCINFO
  git add PKGBUILD .SRCINFO
  git commit -m "seedhost-bin 0.9.6_beta-1"
  git push
  ```
- Once live, Arch / CachyOS / Manjaro / EndeavourOS / Omarchy users install with:
  ```bash
  yay -S seedhost-bin
  # or
  paru -S seedhost-bin
  ```

## 4. Windows Code Signing (SignPath Foundation)

See:
- Public policy page (required for SignPath review): [`docs/code-signing.md`](../docs/code-signing.md)
- Ready-to-submit application form guide: [`packaging/signpath-application.md`](./signpath-application.md)
