# fwcd Kotlin Language Server #2297 repro

The hosted Windows job checks the replacement itself and runs the tagged fwcd 1.3.13 dependency-discovery init script against a small flavored Android project (AGP 9.2.1, Gradle 9.5.1, JDK 17). The legacy Android DSL and disabled configuration cache isolate the Windows path replacement from the other failures reported in the issue. An additional direct-protocol test starts the patched fwcd release in an isolated directory and checks initialize and publishDiagnostics with a deliberate unresolved reference as a positive control. It does not test Pi's wrapper or fix all Gradle configurations.

The upstream patch candidate is one line in `shared/src/main/resources/projectClassPathFinder.gradle`:

```diff
- def variantBase = variant.baseName.replaceAll("-", File.separator)
+ def variantBase = variant.baseName.replace("-", File.separator)
```

Nothing is installed into user settings. The protocol test modifies only a disposable copy of the official release JAR.
