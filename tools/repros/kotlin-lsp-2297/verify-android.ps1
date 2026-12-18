$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'kotlin-lsp-2297'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$gradleZip = Join-Path $root 'gradle.zip'
$dist = 'https://services.gradle.org/distributions/gradle-9.5.1-bin.zip'
curl.exe --fail --location --retry 2 --output $gradleZip $dist
if ($LASTEXITCODE -ne 0) { throw 'Gradle download failed' }
$checksum = (Invoke-RestMethod "$dist.sha256").Trim()
if ((Get-FileHash $gradleZip -Algorithm SHA256).Hash -ne $checksum) { throw 'Gradle checksum mismatch' }
Expand-Archive $gradleZip -DestinationPath $root -Force
$gradle = Join-Path $root 'gradle-9.5.1/bin/gradle.bat'
$env:JAVA_HOME = $env:JAVA_HOME_17_X64
if (!(Test-Path (Join-Path $env:ANDROID_HOME 'platforms/android-36/android.jar'))) {
  $sdkmanager = Join-Path $env:ANDROID_HOME 'cmdline-tools/latest/bin/sdkmanager.bat'
  & $sdkmanager 'platforms;android-36'
  if ($LASTEXITCODE -ne 0) { throw 'Android SDK install failed' }
}
$before = Join-Path $root 'original.gradle'
$after = Join-Path $root 'literal.gradle'
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/fwcd/kotlin-language-server/f532bcc9c6578f5a35009a8b5f281f93d4d131ba/shared/src/main/resources/projectClassPathFinder.gradle' -OutFile $before
$text = Get-Content -Raw $before
$old = 'variant.baseName.replaceAll("-", File.separator)'
$new = 'variant.baseName.replace("-", File.separator)'
if (!$text.Contains($old)) { throw 'Expected fwcd source line not found' }
Set-Content -Encoding utf8 -Path $after -Value $text.Replace($old, $new)
$project = Join-Path $PSScriptRoot 'android'
$argsBase = @('--console=plain','--no-configuration-cache','-p',$project,'-Pandroid.newDsl=false',':app:kotlinLSPProjectDeps')
$beforeOutput = & $gradle @argsBase '-I' $before 2>&1
$beforeCode = $LASTEXITCODE
$beforeOutput | Out-Host
if ($beforeCode -eq 0 -or ($beforeOutput -join "`n") -notmatch 'character to be escaped is missing') {
  throw 'Original did not fail with the reported Windows escaping error'
}
$afterOutput = & $gradle @argsBase '-I' $after 2>&1
$afterCode = $LASTEXITCODE
$afterOutput | Out-Host
$afterText = $afterOutput -join "`n"
if ($afterCode -ne 0 -or $afterText -notmatch 'kotlin-lsp-gradle .*android[.]jar' -or
    $afterText -notmatch 'kotlin-lsp-gradle .*kotlinx-coroutines') {
  throw 'Patched discovery did not resolve both Android SDK and coroutine dependencies'
}

$env:GRADLE_OPTS = '-Dorg.gradle.project.android.newDsl=false -Dorg.gradle.configuration-cache=false'
& $gradle --console=plain --no-configuration-cache -p $project wrapper --gradle-version 9.5.1
if ($LASTEXITCODE -ne 0) { throw 'Could not build the disposable Gradle wrapper' }
$serverZip = Join-Path $root 'server.zip'
curl.exe --fail --location --retry 2 --output $serverZip 'https://github.com/fwcd/kotlin-language-server/releases/download/1.3.13/server.zip'
if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the official fwcd release' }
$server = Join-Path $root 'server'
Expand-Archive $serverZip -DestinationPath $server -Force
$jar = @(Get-ChildItem $server -Recurse -Filter 'shared-1.3.13.jar')
if ($jar.Count -ne 1) { throw 'Expected exactly one fwcd shared JAR' }
Copy-Item $after (Join-Path $root 'projectClassPathFinder.gradle') -Force
& (Join-Path $env:JAVA_HOME 'bin/jar.exe') uf $jar[0].FullName -C $root projectClassPathFinder.gradle
if ($LASTEXITCODE -ne 0) { throw 'Could not patch the throwaway JAR' }
node (Join-Path $PSScriptRoot 'probe-lsp.mjs') (Join-Path $env:JAVA_HOME 'bin/java.exe') $jar[0].DirectoryName $project
exit $LASTEXITCODE
