# Android TWA APK & AAB Build Guide (`व्याज हिशोब वही`)

हा प्रोजेक्ट [`@bubblewrap/cli`](https://github.com/GoogleChromeLabs/bubblewrap) आणि GitHub Actions वापरून थेट **Android Trusted Web Activity (TWA)** स्वरूपात **Signed Release APK** (`app-release-signed.apk`) आणि **Play Store AAB** (`app-release-bundle.aab`) तयार करण्यासाठी सेट केला आहे.

- **Android Package ID:** `io.github.sandeepgadge78_blip.twa`
- **Live PWA URL:** `https://sandeepgadge78-blip.github.io/vyaj-aap/index.html`
- **TWA Manifest:** [`twa-manifest.json`](../twa-manifest.json)
- **CI Workflow:** [`.github/workflows/android-apk.yml`](../.github/workflows/android-apk.yml)
- **Digital Asset Links:** [`.well-known/assetlinks.json`](../.well-known/assetlinks.json)

---

## १. लगेच Preview APK तयार करून डाउनलोड कसे करायचे?

तुमची GitHub Secrets सेट नसली तरी तुम्ही आता तात्काळ टेस्ट APK बनवू शकता:

1. GitHub वर तुमच्या `vyaj-aap` repository मध्ये **Actions** टॅब उघडा.
2. डाव्या बाजूला **Build Android APK & AAB** हा workflow निवडा.
3. **Run workflow** बटण दाबा (Branch: `main`) आणि हिरवे **Run workflow** दाबून रन सुरू करा.
4. बिन-एरर पूर्ण झाल्यावर खाली **Artifacts** विभागात `vyaj-hishob-android-preview` दिसेल.
5. ती `.zip` फाईल डाउनलोड करून extract करा — त्यातून `app-release-signed.apk` फोनमध्ये Install करता येईल.

> **टीप:** Secrets सेट नसताना बनवलेली APK तात्पुरत्या (`preview`) keystore ने sign केलेली असते. पुढील updates त्याच अ‍ॅपवर install व्हाव्यात व Play Store वर अपलोड करता यावे यासाठी खालील विभाग २ मधील कायमस्वरूपी Keystore सेट करा.

---

## २. कायमस्वरूपी Release Keystore व GitHub Secrets सेटअप (Permanent Signing)

### पायरी A — Windows PowerShell मध्ये Keystore तयार करणे

सुरक्षित फोल्डरमध्ये (repository च्या बाहेर, जसे की `%USERPROFILE%\vyaj-keys\`) पुढील कमांड चालवा. **ही `.keystore` फाईल व पासवर्ड कधीही Git मध्ये commit करू नका आणि सुरक्षित ठिकाणी बॅकअप ठेवा:**

```powershell
mkdir "$HOME\vyaj-keys" -Force
keytool -genkeypair -v `
  -keystore "$HOME\vyaj-keys\vyaj-release.keystore" `
  -alias android `
  -keyalg RSA -keysize 2048 -validity 10000
```

ही कमांड तुमचे नाव व पासवर्ड विचारेल आणि `SHA256` fingerprint दाखवेल. ती `SHA256` लाईन नोंदवून ठेवा.

### पायरी B — Keystore Base64 मध्ये रूपांतरित करणे

PowerShell मध्ये खालील कमांड चालवून `.keystore` चा Base64 मजकूर clipboard वर कॉपी करा:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\vyaj-keys\vyaj-release.keystore")) | Set-Clipboard
```

### पायरी C — GitHub Secrets जोडणे

GitHub Repository मध्ये **Settings → Secrets and variables → Actions → New repository secret** येथे जाऊन ही चारही Secrets जोडा:

| Secret Name | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | पायरी B मधून कॉपी केलेला Base64 string |
| `ANDROID_KEY_ALIAS` | `android` (किंवा तुम्ही दिलेला alias) |
| `ANDROID_KEYSTORE_PASSWORD` | तुमचा Keystore password |
| `ANDROID_KEY_PASSWORD` | तुमचा Key password |

आता पुन्हा **Actions → Build Android APK & AAB → Run workflow** चालवल्यास `vyaj-hishob-android-release` नावाचे कायमस्वरूपी signed `app-release-signed.apk` आणि `app-release-bundle.aab` तयार होतील. (तसेच नवीन release tag `v*` push केल्यावरही build आपोआप तयार होईल.)

---

## ३. Chrome चा Address Bar काढण्यासाठी Digital Asset Links (`assetlinks.json`)

अ‍ॅप उघडल्यावर वरचा ब्राउझर URL bar पूर्णपणे लपवून Native App सारखा full-screen अनुभव येण्यासाठी:

1. Workflow पूर्ण झाल्यावर त्याच्या **Summary** मध्ये छापलेला `Certificate SHA-256` कॉपी करा (किंवा Google Play Console वर Upload केल्यास **App integrity → App signing → SHA-256 certificate fingerprint** घ्या).
2. [`.well-known/assetlinks.json`](../.well-known/assetlinks.json) मधील `"REPLACE_WITH_PLAY_CONSOLE_APP_SIGNING_SHA256_FINGERPRINT"` ऐवजी तो `SHA-256` टाका:

```json
[
  {
    "relation": [
      "delegate_permission/common.handle_all_urls"
    ],
    "target": {
      "namespace": "android_app",
      "package_name": "io.github.sandeepgadge78_blip.twa",
      "sha256_cert_fingerprints": [
        "AA:BB:CC:..."
      ]
    }
  }
]
```

3. हा बदल `main` वर push केल्यानंतर GitHub Pages deploy झाल्यावर TWA app पूर्णपणे Address Bar शिवाय उघडेल.
