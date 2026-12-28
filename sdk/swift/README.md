# Lupa for Apple platforms

A Swift 6 package without dependencies, for iOS 16, macOS 13, watchOS 9, tvOS 16 and visionOS 1 or later.

Add it by repository address, `https://github.com/nomukaiki/lupa-observer`. While there is no release tag, follow `main`. With XcodeGen:

```yaml
packages:
  Lupa:
    url: https://github.com/nomukaiki/lupa-observer.git
    branch: main
targets:
  MyApp:
    dependencies:
      - package: Lupa
```

Start it when the app starts:

```swift
import Lupa

init() {
    #if !DEBUG
    Lupa.start(writeKey: "lw_…", endpoint: URL(string: "https://lupa.observer")!)
    #endif
}
```

Without `start`, every other call does nothing, so debug builds, previews and tests stay out of the numbers.

```swift
TripsView().lupaScreen("Trips")
Lupa.track("trip_added", ["from": "LST", "stops": 3])
```

| Call | What it does |
|------|--------------|
| `track(_:_:)` | Records an event. Properties are `String`, `Int`, `Double` or `Bool` |
| `screen(_:_:)`, `.lupaScreen(_:)` | Records a screen view |
| `identify(_:)` | Ties this device to a signed-in person. An internal id, never an email address |
| `reset()` | Forgets the person. Call it on sign-out |
| `optOut()`, `optIn()` | The person's choice, remembered. `start(requiresConsent: true)` waits for `optIn()` |
| `flush()` | Sends now instead of within 5 seconds |

`app_open` is recorded by itself, at launch and on each return from the background (on a Mac, once per launch).

## Heatmaps

`Lupa.start(…, recordsTaps: true)` records where people tap on iPhone and iPad, and the dashboard draws it over a screenshot of the screen. It covers screens that have a name, so put `.lupaScreen` on each. Only the position and the size of the window go out, without the person or what was tapped. Screen views carry the size as well. The keyboard is left out, and so is an iPhone held sideways.

Events wait on disk until Lupa has them, up to 1,000, and go out in batches of 20, also when the app goes to the background.

## Before you ship

- The package carries a privacy manifest: product interaction and user id, linked, for analytics, not for tracking. Give the same answers under App Privacy in App Store Connect, and say it in the app's privacy policy.
- Call it from the app, not from widgets: an extension has storage of its own and would count as another person. A Watch app does too, until both call `identify` with the same id.
