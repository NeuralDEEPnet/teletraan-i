# Teletraan I for Android

A companion for the app on your computer. It shows your agents and what they changed, and lets you approve or refuse what they ask, write to them and stop them. The agents stay on the computer. No login or key of a provider ever gets to the phone.

## Pair it

1. Install the APK on the phone. Android asks you to allow installs from the app that you open it with.
2. In Teletraan I on the computer, press **Phone**, then **Turn on and pair a phone**.
3. In the app on the phone, press **Scan the code**.

Both have to be on the same network. With [Tailscale](https://tailscale.com) on both, it also works from elsewhere: turn it on before you pair.

## What keeps it safe

- It is off until you turn it on, and answers only addresses of private networks.
- The line is encrypted with TLS 1.3. The phone trusts only the certificate whose fingerprint was in the code.
- The code works once, for 5 minutes. The computer keeps only a hash of what lets a phone in, and locks its key with the system's keychain. The phone locks its part with Android's keystore.
- A phone can't run commands. What can't be undone takes a second yes.
- What phones did is in `~/.teletraan/phone.jsonl`. **Forget all phones** shuts them out.

## Not yet

- No notifications. The app looks only while it is open.
- It shows the projects that are open in windows on the computer. A session in a terminal is not among them.
- No merging from the phone.

## Build it

With JDK 17 or later, Gradle 8.14 and the Android SDK (platform 35):

```sh
ANDROID_HOME=/path/to/sdk gradle assembleRelease
```

The APK is in `app/build/outputs/apk/release/`. It is signed with the debug key of the computer that builds it. So to put a build from another computer on a phone, uninstall the old one first. No key is in this repository.
