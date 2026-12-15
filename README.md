# AppMusicAmp

A compact retro Apple Music player for Windows 11 x64. It uses MusicKit and WebView2 and supports playlist search, favorites, volume, repeat, and shuffle.

![AppMusicAmp showing a demo playlist](docs/screenshot.png)

## Run

Download `appmusicamp-direct.exe` from [Releases](https://github.com/advolkov/app-music-amp/releases/latest). Install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) if needed. Full-track playback requires an Apple Music subscription.

## Build

Run the following in Developer PowerShell for Visual Studio with the Windows SDK and Rust installed.

```powershell
Push-Location assets
rc.exe /nologo /fo appmusicamp.res appmusicamp.rc
Pop-Location
cargo build --release --locked --target x86_64-pc-windows-msvc
```

After a merge into `main`, GitHub Actions builds the EXE and publishes a release using the version in `Cargo.toml`. Update the version in `Cargo.toml` and `Cargo.lock` for the next release.
