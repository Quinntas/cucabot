<#
.SYNOPSIS
  Standalone cucabot CLI binary installer for Windows.
  Downloads only the compiled native binary (no Bun or Node runtime required).
#>
param(
  [string]$Version = $(if ($env:CUCABOT_VERSION) { $env:CUCABOT_VERSION } else { "latest" }),
  [string]$InstallDir = $(if ($env:CUCABOT_INSTALL_DIR) { $env:CUCABOT_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "cucabot\bin" }),
  [string]$ReleaseBaseUrl = $env:CUCABOT_RELEASE_BASE_URL,
  [switch]$NoPathUpdate
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$CliName = if ($env:CUCABOT_CLI_NAME) { $env:CUCABOT_CLI_NAME } else { "cucabot" }
$GitHubRepo = if ($env:CUCABOT_GITHUB_REPO) { $env:CUCABOT_GITHUB_REPO } else { "Quinntas/cucabot" }
$Asset = "$CliName-windows-x64.exe"

if ($ReleaseBaseUrl) {
  $BaseUrl = $ReleaseBaseUrl.TrimEnd("/")
} elseif ($Version -eq "latest") {
  $BaseUrl = "https://github.com/$GitHubRepo/releases/latest/download"
} else {
  $BaseUrl = "https://github.com/$GitHubRepo/releases/download/$Version"
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("cucabot-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
$StagedBin = Join-Path $InstallDir (".$CliName.tmp." + [System.Guid]::NewGuid().ToString("N") + ".exe")

try {
  $SumsTmp = Join-Path $TmpDir "SHA256SUMS.txt"

  Write-Host "Downloading $Asset from $BaseUrl..."
  Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $StagedBin -UseBasicParsing
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsTmp -UseBasicParsing

  $ExpectedLine = Get-Content -Path $SumsTmp | Where-Object { $_ -match ("^\s*([0-9a-fA-F]{64})\s+" + [regex]::Escape($Asset) + "\s*$") } | Select-Object -First 1
  if (-not $ExpectedLine) {
    throw "Checksum entry for $Asset not found in SHA256SUMS.txt"
  }
  $ExpectedSha = ($ExpectedLine -split "\s+")[0].ToLowerInvariant()
  $ActualSha = (Get-FileHash -Path $StagedBin -Algorithm SHA256).Hash.ToLowerInvariant()

  if ($ActualSha -ne $ExpectedSha) {
    throw "Checksum mismatch for $Asset (expected $ExpectedSha, got $ActualSha)"
  }

  $VersionOut = (& $StagedBin --version).Trim()
  if ($LASTEXITCODE -ne 0) {
    throw "Downloaded binary failed verification (--version exited $LASTEXITCODE)"
  }

  $Target = Join-Path $InstallDir "$CliName.exe"
  if (Test-Path -LiteralPath $Target) {
    [System.IO.File]::Replace($StagedBin, $Target, [NullString]::Value)
  } else {
    [System.IO.File]::Move($StagedBin, $Target)
  }

  if (-not $NoPathUpdate) {
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $Segments = if ($UserPath) { $UserPath.Split(";") } else { @() }
    if ($Segments -notcontains $InstallDir) {
      $NewPath = if ($UserPath) { "$UserPath;$InstallDir" } else { $InstallDir }
      [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
      if ($env:Path -notlike "*$InstallDir*") {
        $env:Path = "$InstallDir;$env:Path"
      }
      Write-Host "Added $InstallDir to user PATH."
    }
  }

  Write-Host "Installed $VersionOut at $Target"
  Write-Host "Next: run `"$CliName login --server https://cucabot.com`" or `"$CliName docs`"."
} finally {
  Remove-Item -Force -Path $StagedBin -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force -Path $TmpDir -ErrorAction SilentlyContinue
}
