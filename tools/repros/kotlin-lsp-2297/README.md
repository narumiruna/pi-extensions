# fwcd Kotlin Language Server #2297 repro

The hosted Windows job checks the replacement itself and runs the tagged fwcd 1.3.13 dependency-discovery init script against a small flavored Android project (AGP 9.2.1, Gradle 9.5.1, JDK 17). The legacy Android DSL and disabled configuration cache isolate the Windows path replacement from the other failures reported in the issue. This fixture is not a Pi/LSP protocol test or a fix for all Gradle configurations.

The upstream patch candidate is one line in `shared/src/main/resources/projectClassPathFinder.gradle`:

```diff
- def variantBase = variant.baseName.replaceAll("-", File.separator)
+ def variantBase = variant.baseName.replace("-", File.separator)
```

Nothing is installed into user settings or written to any existing language-server JAR.
