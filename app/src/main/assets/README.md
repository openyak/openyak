# OpenYak desktop icons

The [brandkit](../../../../brandkit/README.md) holds the source artwork.
Keep the PNG copies here in sync when the originals change. They originate
from `desktop-tauri/src-tauri/icons/` in v1 commit
`8ecb61f80c351402182340be3790dd03fb016f2a`.

[desktop-shell.ts](../desktop-shell.ts) imports runtime assets with `?asset`
so electron-vite includes them in development and production builds.

- `macos-icon-1024.png` is the Dock and window icon. It matches
  [app-icon-1024.png](../../../../brandkit/logos/app-icon-1024.png), the
  source for the packaged macOS app's ICNS icon.
- `tray-template@2x.png` supplies both menu bar representations at a height
  of 18 logical pixels. macOS handles light and dark tinting.
  `tray-template.png` preserves the original 1× artwork for reference.

On an Apple silicon Mac, run `npm run package:mac` from the repository root
to build the app, then `npm run test:package` to smoke-test it. The packager
works on a copy of Electron.app. See the [packaging guide](../../../../docs/packaging.md).
