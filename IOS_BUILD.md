# Building LNReader for iOS Without a Mac

This project includes an automated GitHub Actions workflow ([`.github/workflows/build-ios.yml`](.github/workflows/build-ios.yml)) that compiles LNReader for iOS on GitHub's `macos-latest` runners and produces an unsigned `.ipa` (`LNReader-iOS.ipa`).

## Build the `.ipa` via GitHub Actions

1. Push this directory to a GitHub repository (private or public).
2. Open the repository on GitHub and go to **Actions → iOS Build**.
3. Click **Run workflow** (or push to `main` / `master` / tag `v*`).
4. Once complete, download the **`LNReader-iOS-unsigned-ipa`** artifact and unzip it to get **`LNReader-iOS.ipa`**.

## Sideload onto iPhone / iPad

Install `LNReader-iOS.ipa` using any standard sideloading tool:
- **SideStore / AltStore** (on-device refresh without a PC after initial Windows AltServer / pairing setup)
- **Sideloadly** (Windows USB/Wi-Fi sideloading with Apple ID)
- **TrollStore** (if on a supported iOS version, permanent signing without 7-day expiry)

> **Note:** Sideloaded apps use your personal Apple signing certificate. On first launch on iOS, go to **Settings → General → VPN & Device Management** and trust your developer certificate.

## Reading EPUBs Directly From the Files App (In-Place)

1. Open **LNReader → Browse → Files Folders** (or **More → Files Folders**, or **Files Folders** on an empty Library screen).
2. Tap **Link Folder** and choose any folder in the iOS **Files** app (**On My iPhone**, **iCloud Drive**, USB drive, etc.).
3. Tap any `.epub` in that folder to open its metadata, table of contents, and chapters directly inside LNReader's reader **without importing or copying the `.epub` file into app storage**.
