// swift-tools-version: 6.0
import PackageDescription

/// KhaytCore — the shared heart of Khayt, on macOS and iOS.
///
/// Khayt's business logic is 29,121 lines of dependency-free JavaScript in
/// `lib/`: the tax engine, pricing, payment plans, split-order money, loyalty,
/// the estimator. It carries the corrections from twenty-two review passes and
/// is pinned by 3,598 tests.
///
/// This package does NOT reimplement any of it. Both systems ship JavaScriptCore
/// as a system framework, so that code runs here unchanged, with nothing bundled
/// and no Node — and a differential test suite proves Swift and Node agree to the
/// byte. Reimplementing `computeTax` in Swift would earn the right to be wrong
/// in a second, different way, and every future fix would have to be made twice.
///
/// TWO platforms for that same reason and no other. A phone that has to work
/// when the Mac is out of reach needs the shop's arithmetic in its pocket, and
/// the only copy of that arithmetic anybody should ever ship is this one.
///
/// What IS written in Swift: the store, the platform layer, and the interface.
let package = Package(
    name: "KhaytCore",
    // macOS 26, and NOT for the sake of the machine this is built on.
    //
    // Khayt's Mac build has always been arm64 only, so every Mac that can run
    // it is Apple Silicon and every Apple Silicon Mac is supported by macOS 26.
    // The floor therefore excludes no hardware at all — only somebody who has
    // not updated. And the native app is unreleased, so there is nobody on an
    // older one to strand: this is free today and expensive after the first
    // shop installs it.
    //
    // It was .v14, inherited rather than chosen, and it was charging for that
    // reach in availability workarounds — a conditional `TableColumn` needs
    // 14.4, so a column that should have been three lines was written around.
    // A STRING, because `.v26` does not exist in swift-tools-version 6.0 —
    // the enum only knows the versions its own toolchain shipped with. The
    // string initializer takes any version and means the same thing.
    //
    // ── AND iOS 26, FOR THE SAME REASON AND NOT A DIFFERENT ONE ───────────
    //
    // The phone is here because the alternative was a second implementation of
    // the same money. `ios/KhaytCompanion` computes nothing today — it asks the
    // desktop for every number and shows the answer — and the moment it is
    // asked to work without the desktop, somebody has to decide where its tax
    // comes from. Reimplementing `computeTax` in Swift would earn the right to
    // be wrong in a second, different way; the note at the top of this file
    // already refused that once, for macOS, and the phone does not get a
    // different answer.
    //
    // It costs one line, and that is not a figure of speech: every file in the
    // KhaytCore target compiles for iOS unchanged. There is no AppKit in it,
    // and Foundation, JavaScriptCore, CryptoKit, CommonCrypto, Compression and
    // CoreGraphics — the complete import list — are all iOS frameworks too.
    // JavaScriptCore especially: it is a system framework on iOS exactly as it
    // is on macOS, so a shop's business rules run on the phone with nothing
    // bundled, for the same reason they run on the Mac.
    //
    // 26.0, matching the floor above, and the argument is the one the Mac makes
    // rather than a weaker version of it. iOS 26 needs an A13 — iPhone 11 or
    // the second-generation SE — so it does drop the XR and the XS, which is a
    // real cost the macOS floor did not have to pay. What makes it cheap is the
    // same sentence: THE COMPANION HAS NOT SHIPPED. `ios/README.md` still calls
    // the App Store "a future path", so there is no shop on an iPhone XS to
    // strand, only a 2018 phone that will not be bought new. This is free today
    // and expensive after the first shop installs it, which is exactly why it
    // is being decided now and not later.
    //
    // Verified by building the KhaytCore product against the iOS SDK at this
    // floor — including with Sparkle still in `dependencies`, which is
    // macOS-only. SwiftPM does not hold that against a target that never names
    // it, so the update path for the Mac costs the phone nothing.
    platforms: [.macOS("26.0"), .iOS("26.0")],
    products: [
        .library(name: "KhaytCore", targets: ["KhaytCore"]),
        .executable(name: "Khayt", targets: ["KhaytApp"]),
        .executable(name: "khayt-mcp", targets: ["KhaytMcp"]),
        // The Quick Look thumbnail extension. Its own product because it is its
        // own binary inside its own bundle — see `make-app.sh`, which assembles
        // the .appex the way it already assembles the .app.
        .executable(name: "KhaytThumbnail", targets: ["KhaytThumbnail"]),
        // What the SPACE BAR shows for a .3mf: the plate render, and what the
        // slicer was told to do with it. Its own bundle for the same reason the
        // thumbnail is — one extension point per .appex.
        .executable(name: "KhaytPreview", targets: ["KhaytPreview"]),
        // The desktop widgets — Printing now, and Today. A third .appex, on
        // `com.apple.widgetkit-extension`, assembled by `make-app.sh`.
        .executable(name: "KhaytWidgets", targets: ["KhaytWidgets"]),
        // "Save to Khayt" in Safari: the web extension's native half, a
        // fourth .appex, on `com.apple.Safari.web-extension`.
        .executable(name: "KhaytSafari", targets: ["KhaytSafari"]),
        // "Save to Khayt" in Chrome, Edge, Brave, Vivaldi and Firefox: the
        // native-messaging host those browsers start, copied by `make-app.sh`
        // to Khayt.app/Contents/MacOS/khayt-browser-host.
        .executable(name: "khayt-browser-host", targets: ["KhaytBrowserHost"]),
    ],
    // ── SPARKLE, AND WHY A DEPENDENCY AT ALL ─────────────────────────────
    //
    // This package has had no dependencies, deliberately: the business rules
    // run in JavaScriptCore, which is a system framework, and everything else
    // is Swift and AppKit. Sparkle is the first, and it is here because the
    // alternative is worse — an app that cannot update itself is an app whose
    // shops stay on whatever build they first installed, and the Electron app
    // they are moving from has had auto-update since it shipped.
    //
    // Pinned to a minor range rather than `branch:` or `exact:`. Sparkle's
    // update path runs privileged code on a shop's Mac; a floating branch is
    // not something to take on trust, and an exact pin means never taking its
    // security fixes either.
    dependencies: [
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.9.0"),
    ],
    targets: [
        .target(name: "KhaytCore", dependencies: ["KhaytWebSave"], resources: [.copy("JS")]),
        // A model page saved from the browser: the message's checks and the
        // inbox both ends share (`WebSave`, `WebInbox`). Foundation only and
        // its own target, because the Safari extension and the browser host
        // need exactly this and none of KhaytCore — and KhaytCore depends on
        // it, so the library rule that files a save reads the same types.
        .target(name: "KhaytWebSave"),
        // The Safari web extension's native end. Shaped like the Quick Look
        // extensions — no Swift entry point, `NSExtensionMain` from
        // `Entry.swift`, the entry symbol named for the linker — and
        // sandboxed with the app group, which is the one place it may write.
        .executableTarget(name: "KhaytSafari", dependencies: ["KhaytWebSave"],
                          swiftSettings: [
                              .unsafeFlags(["-parse-as-library"]),
                          ],
                          linkerSettings: [
                              .linkedFramework("SafariServices"),
                              .unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_KhaytSafari_main"]),
                          ]),
        // The browser host: a plain command-line program the browser starts,
        // speaking native messaging on standard input and output. Not an
        // extension and not sandboxed — signed into the app group by
        // `make-app.sh`, which is the one place it writes.
        .executableTarget(name: "KhaytBrowserHost", dependencies: ["KhaytWebSave"]),
        // The interface. It writes now — jobs, customers, payments, moves —
        // through `StoreWriter`, which reads the book from disk inside every
        // write and swaps the file atomically. `Resources` carries the sample
        // shop and the invoice's stylesheet, synced from the renderer.
        .executableTarget(name: "KhaytApp",
                          dependencies: ["KhaytCore", "KhaytWidgetData", "KhaytWebSave",
                                         .product(name: "Sparkle", package: "Sparkle")],
                          resources: [
                              .process("Resources"),
                              // `.copy`, NOT `.process`, and in its own folder
                              // outside `Resources/` — because `.process`
                              // FLATTENS a directory tree into the bundle root,
                              // so `Help/en/jobs.md` and `Help/ar/jobs.md`
                              // become two resources both named `jobs.md` and
                              // the build refuses them as a collision. `.copy`
                              // keeps the folders, which is the whole point:
                              // the language IS the folder.
                              .copy("Help"),
                          ],
                          // AVKit, linked by name. `Timelapse.swift` imports it
                          // but uses only SwiftUI's `VideoPlayer`, so autolink
                          // pulled in `_AVKit_SwiftUI` and never AVKit itself:
                          // `VideoPlayer`'s view is an `AVPlayerView`, which the
                          // runtime could not resolve, and "Watch timelapse"
                          // quit the app on the spot ("failed to demangle
                          // superclass of VideoPlayerView", Turki's U1 test,
                          // Nov 29; latent since #2025). `make-app.sh` checks
                          // the built binary lists it.
                          linkerSettings: [
                              .linkedFramework("AVKit"),
                          ]),
        // What Finder shows for a .3mf. Depends on KhaytCore for the zip
        // reader and the rule about which member of a 3MF is the picture —
        // both moved there so the app and the extension read one copy.
        //
        // THE ENTRY POINT IS NOT `main`, AND THERE MUST NOT BE ONE.
        //
        // An app extension is started by the system calling `NSExtensionMain`,
        // so the linker is pointed at that symbol. That alone is not enough:
        // ExtensionKit, which is what actually launches a Quick Look thumbnail
        // extension on macOS 14+, looks for a Swift entry point in the binary
        // FIRST and only falls back to the principal class when it finds none.
        // A `main.swift` — even one whose only job is to refuse to run — emits
        // a `__swift5_entry` section, so ExtensionKit found it, ran it, and the
        // process exited before the provider was ever instantiated. The symptom
        // was a thumbnail request that came back QLThumbnailErrorDomain 102
        // with the extension having launched and quit in 38 ms.
        //
        // `-parse-as-library` with no `@main` type is how the section stays out
        // of the binary. `Entry.swift` supplies the entry SwiftPM links against
        // and hands straight to `NSExtensionMain`. Apple's own thumbnail
        // extensions have no `__swift5_entry` either — that is the check if this
        // ever regresses, and `EntryPointTests` makes it.
        .executableTarget(name: "KhaytThumbnail", dependencies: ["KhaytCore"],
                          swiftSettings: [
                              .unsafeFlags(["-parse-as-library"]),
                          ],
                          // THE ENTRY SYMBOL, NAMED OUT LOUD.
                          //
                          // SwiftPM's `native` engine linked an executable with
                          // `-e _<TargetName>_main` and `Entry.swift` supplied
                          // exactly that. Xcode 26.x makes `swiftbuild` the
                          // default — `native` is now deprecated — and it links
                          // with the ordinary `_main`, so both extensions died
                          // with `"_main", referenced from: <initial-undefines>`.
                          //
                          // Saying it here rather than adding a second
                          // `@_cdecl("main")`: that links the product and then
                          // collides with the XCTest runner's own `_main` when
                          // the testable object joins the test bundle.
                          linkerSettings: [
                              .unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_KhaytThumbnail_main"]),
                          ]),
        // The Quick Look PREVIEW. Same shape as the thumbnail extension and for
        // the same reasons — no Swift entry point, `NSExtensionMain` supplied by
        // `Entry.swift` — and it shows the facts through `PrintFactLines`, which
        // is the code the app's own inspector lays out with.
        .executableTarget(name: "KhaytPreview", dependencies: ["KhaytCore"],
                          swiftSettings: [
                              .unsafeFlags(["-parse-as-library"]),
                          ],
                          // THE ENTRY SYMBOL, NAMED OUT LOUD.
                          //
                          // SwiftPM's `native` engine linked an executable with
                          // `-e _<TargetName>_main` and `Entry.swift` supplied
                          // exactly that. Xcode 26.x makes `swiftbuild` the
                          // default — `native` is now deprecated — and it links
                          // with the ordinary `_main`, so both extensions died
                          // with `"_main", referenced from: <initial-undefines>`.
                          //
                          // Saying it here rather than adding a second
                          // `@_cdecl("main")`: that links the product and then
                          // collides with the XCTest runner's own `_main` when
                          // the testable object joins the test bundle.
                          linkerSettings: [
                              .unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_KhaytPreview_main"]),
                          ]),
        .testTarget(name: "KhaytPreviewTests",
                    dependencies: ["KhaytPreview", "KhaytCore"]),
        // The desktop widgets. NOT shaped like the two extensions above, and
        // the difference is the whole lesson of this target:
        //
        // A Quick Look extension must have no Swift entry point. A widget
        // extension must HAVE one — its extension point prohibits a principal
        // class, and the `WidgetBundle`'s `@main` is what WidgetKit starts.
        // Apple's own widgets carry `LC_MAIN` and `__swift5_entry`; so does
        // this, and `WidgetExtensionTests` checks the built binary both ways.
        //
        // `-parse-as-library` because `@main` may not sit beside top-level
        // code, and there is none. The linker's ordinary `_main` is right here,
        // so there is no `-e` to name.
        //
        // It reads one JSON file the app writes into the App Group container
        // (`ShopWidgetSnapshot`). It never opens the book, has no engine, and
        // needs none of KhaytCore — linked against KhaytCore it came out at
        // 10 MB for a process macOS keeps resident on the desktop, so the one
        // type both sides share is its own small target instead. The `.lproj`
        // folders are copied into the .appex by `make-app.sh`, which is why
        // they are excluded here rather than declared as resources: SwiftPM
        // would put them in a `Bundle.module` that `Text("key")` never reads.
        .target(name: "KhaytWidgetData"),
        // What the widgets draw, apart from the extension so the tests can
        // render it (`WidgetRenderTests`) — nothing else ever sees it.
        .target(name: "KhaytWidgetViews", dependencies: ["KhaytWidgetData"]),
        //
        // ── AND THE PROCESS STARTS IN `NSExtensionMain`, NOT IN THAT `main` ──
        //
        // The `@main` is needed (it is what `__swift5_entry` points at), but
        // it must not be the first thing run. Xcode links every extension
        // with `-e _NSExtensionMain` — Apple's Calculator widget imports
        // exactly that symbol — and `NSExtensionMain` → `EXExtensionMain`
        // records the launch arguments before handing over to the Swift entry.
        // Linked with the ordinary `_main`, WidgetKit's bootstrap found
        // `ExtensionMain.launchArguments` nil and trapped (EXC_BREAKPOINT in
        // `_EXRunningExtension._shared`) the moment chronod first asked the
        // gallery's question, every time (alpha.77 widget proof).
        .executableTarget(name: "KhaytWidgets", dependencies: ["KhaytWidgetData", "KhaytWidgetViews"],
                          exclude: ["Localization"],
                          swiftSettings: [
                              .unsafeFlags(["-parse-as-library"]),
                          ],
                          linkerSettings: [
                              .linkedFramework("Foundation"),
                              .unsafeFlags(["-Xlinker", "-e", "-Xlinker", "_NSExtensionMain"]),
                          ]),
        // ── THE LIBRARY, ANSWERABLE BY AN ASSISTANT ──────────────────────
        //
        // A Model Context Protocol server: Claude Desktop, Cursor and Codex
        // launch a command and speak JSON-RPC down a pipe, so this cannot be a
        // window and a shop should not have to leave Khayt open to ask about
        // its models. Same shape as the two extensions above — a small program
        // on `KhaytCore` — and it depends on KhaytCore only for
        // `ModelLicence`, because "may I sell a print of this" is the one
        // question about a library that has a rule behind it.
        //
        // It reads the book and never writes it, and it lifts ONLY the
        // library out — see `Library` for what that deliberately cannot see.
        .executableTarget(name: "KhaytMcp", dependencies: ["KhaytCore"]),
        .testTarget(name: "KhaytMcpTests", dependencies: ["KhaytMcp", "KhaytCore"]),
        // How many tests may be in flight at once, set as a test bundle
        // loads. C, because nothing in Swift runs at load; in `Tests/`,
        // because no product links it. The why is in `width.c`.
        .target(name: "KhaytTestWidth", path: "Tests/KhaytTestWidth"),
        .testTarget(name: "KhaytCoreTests", dependencies: ["KhaytCore", "KhaytWebSave", "KhaytTestWidth"]),
        // `Resources/fake-smtp.py` is run as a program by `SmtpWireTests`, which
        // finds it by `#filePath`, not as a bundled resource. Excluded rather
        // than declared, so SwiftPM stops calling it an unhandled file and the
        // shipping app does not carry a copy of a test server.
        .testTarget(name: "KhaytAppTests", dependencies: ["KhaytApp", "KhaytCore", "KhaytWidgetData", "KhaytWidgetViews",
                                                          "KhaytWebSave", "KhaytTestWidth"],
                    exclude: ["Resources/fake-smtp.py"]),
    ]
)
