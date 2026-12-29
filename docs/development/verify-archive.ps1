param(
  [string]$RepoRoot = '',
  [switch]$WriteManifest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $RepoRoot) {
  $RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
}
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$manifestRel = 'docs/development/archive-manifest.json'
$manifestPath = Join-Path $RepoRoot $manifestRel
$gitMeta = Join-Path $RepoRoot '.git'
# This is the last commit that changed the shipped runtime. It is pinned here so
# regenerating the archive manifest after documentation commits does not
# accidentally label a docs-only commit as the runtime baseline.
$RuntimeCodeBaselineCommit = '64a67df176eaf2e8c5fee629741f31ec5355bfee'
$RuntimeCodeBaselineShort = '64a67df'
if (-not (Test-Path -LiteralPath $gitMeta)) {
  throw "Not a git worktree: $RepoRoot"
}

function Invoke-Git {
  param([Parameter(Mandatory = $true)][string[]]$GitArgs)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & git -C $RepoRoot -c core.quotepath=false @GitArgs 2>&1
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($code -ne 0) {
    throw ("git {0} failed ({1}): {2}" -f ($GitArgs -join ' '), $code, ($output -join "`n"))
  }
  return @($output | ForEach-Object { $_.ToString() })
}

function Get-ArchivePaths {
  $paths = Invoke-Git @('ls-files', '--cached', '--others', '--exclude-standard')
  return @($paths | Where-Object { $_ -and $_ -ne $manifestRel } | Sort-Object)
}

function Get-FileRecord {
  param([Parameter(Mandatory = $true)][string]$RelativePath)
  if ([System.IO.Path]::IsPathRooted($RelativePath) -or $RelativePath -match '(^|[\\/])\.\.([\\/]|$)') {
    throw "Unsafe path in manifest: $RelativePath"
  }
  $full = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $RelativePath))
  $prefix = $RepoRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
  if (-not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Path escapes repository: $RelativePath"
  }
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    throw "Listed file is missing or not a regular file: $RelativePath"
  }
  $file = Get-Item -LiteralPath $full
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $full).Hash.ToLowerInvariant()
  return [ordered]@{
    path = $RelativePath.Replace('\', '/')
    bytes = [int64]$file.Length
    sha256 = $hash
  }
}

function New-Manifest {
  $files = @(Get-ArchivePaths | ForEach-Object { Get-FileRecord $_ })
  $fileBytes = 0L
  foreach ($file in $files) { $fileBytes += [int64]$file.bytes }
  $null = Invoke-Git @('cat-file', '-e', "$RuntimeCodeBaselineCommit^{commit}")
  $remote = (Invoke-Git @('remote', 'get-url', 'origin') | Select-Object -First 1).Trim()
  return [ordered]@{
    schemaVersion = 1
    generatedAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    repository = [ordered]@{
      name = '@alephzhao/dsh-session-delete'
      version = '1.0.0'
      origin = $remote
      runtimeCodeBaselineCommit = $RuntimeCodeBaselineCommit
      runtimeCodeBaselineShort = $RuntimeCodeBaselineShort
      verifiedDsh = '0.3.0-rc.4'
      verifiedPlatform = 'Windows'
      license = 'CC-BY-NC-SA-4.0'
      packageNameNotIncluded = $true
    }
    notes = @(
      'Public handoff snapshot generated from the effective git file list (tracked plus non-ignored untracked files).',
      'This manifest describes files present at generation time; the manifest file itself is excluded to avoid self-hashing.',
      'Runtime behavior is unchanged from the baseline commit; this archive adds documentation, evidence and local research helpers only.',
      'The package files allowlist in package.json does not include HANDOFF.md or docs/.',
      'Original project documentation, screenshot crops and research helpers are provided under the repository license. Third-party software, names and documentation remain the property of their respective owners; excluded third-party materials are not redistributed.'
    )
    totals = [ordered]@{
      fileCount = $files.Count
      bytes = [int64]$fileBytes
    }
    files = $files
    excludedLocalMaterials = @(
      [ordered]@{
        localPath = '.research/ds/'
        category = 'Extracted reference packages from installed third-party DSH application'
        topLevelPackageDirectories = 31
        recursiveDirectories = 141
        files = 760
        bytes = [int64]12123782
        included = $false
        reason = 'Third-party program source; redistribution rights are not held by this project. Not covered by this repository license.'
      },
      [ordered]@{
        localPath = '.research/dsh-doc-references/'
        category = 'Copies of third-party/official DSH documentation references'
        files = 17
        bytes = [int64]113835
        included = $false
        reason = 'Reference documentation is not redistributed here; distilled original notes are in docs/development/05-dsh-api-notes.md.'
      },
      [ordered]@{
        localPath = 'DSH host session JSONL, raw tool traces and local profile/runtime state'
        category = 'Private raw conversation and machine-specific data'
        included = $false
        reason = 'Contains user conversations, local paths and private runtime state. Not part of the public engineering handoff; curated sanitized records replace it.'
      },
      [ordered]@{
        localPath = 'Original uncropped screenshots and larger local crops'
        category = 'Unredacted desktop captures'
        included = $false
        reason = 'May show unrelated personal sessions or panel data. Public evidence contains only plugin-focused sanitized crops.'
      },
      [ordered]@{
        localPath = '.research/pkg-list.err'
        category = 'Transient shell stderr output'
        bytes = [int64]712
        included = $false
        reason = 'Shell formatting noise; no handoff information. The useful package listing is archived under research-tools.'
      }
    )
    provenance = [ordered]@{
      copiedIdenticallyFromLocalResearch = @(
        [ordered]@{ source = '.research/asar-probe.js'; archivedAs = 'docs/development/research-tools/asar-probe.js' },
        [ordered]@{ source = '.research/pkg-list.txt'; archivedAs = 'docs/development/research-tools/pkg-list.txt' }
      )
      screenshotEvidence = 'Derived locally from DSH Desktop screenshots; cropped to plugin-related UI and upscaled for readability. Source originals are intentionally not committed.'
      staticCheckSnapshot = 'docs/development/evidence/checks-2026-12-30.txt'
    }
  }
}

if ($WriteManifest) {
  $manifest = New-Manifest
  # ConvertTo-Json on Windows PowerShell emits CRLF. Normalize to LF so the
  # committed manifest matches the text eol=lf policy and clones byte-for-byte.
  $json = (($manifest | ConvertTo-Json -Depth 12) -replace "`r`n", "`n") + "`n"
  [System.IO.File]::WriteAllText($manifestPath, $json, [System.Text.UTF8Encoding]::new($false))
  Write-Output ("Wrote {0} ({1} files, {2} bytes)" -f $manifestRel, $manifest.totals.fileCount, $manifest.totals.bytes)
}

if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  throw "Manifest not found: $manifestRel. Run with -WriteManifest first."
}

$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ([int]$manifest.schemaVersion -ne 1) { throw "Unsupported manifest schemaVersion: $($manifest.schemaVersion)" }
$actualPaths = @(Get-ArchivePaths)
$recordedPaths = @($manifest.files | ForEach-Object { $_.path })

$errors = [System.Collections.Generic.List[string]]::new()
if (([string]$manifest.repository.runtimeCodeBaselineCommit) -notmatch '^[0-9a-f]{40}$') {
  $errors.Add('Manifest runtimeCodeBaselineCommit is not a full lowercase commit SHA.')
} else {
  try { $null = Invoke-Git @('cat-file', '-e', "$($manifest.repository.runtimeCodeBaselineCommit)^{commit}") } catch {
    $errors.Add("Manifest runtime baseline commit is not available in this repository: $($manifest.repository.runtimeCodeBaselineCommit)")
  }
}
if ([int]$manifest.totals.fileCount -ne $recordedPaths.Count) {
  $errors.Add("Manifest totals.fileCount mismatch: recorded=$($manifest.totals.fileCount) actualEntries=$($recordedPaths.Count)")
}
$declaredBytes = 0L
foreach ($entry in @($manifest.files)) { $declaredBytes += [int64]$entry.bytes }
if ([int64]$manifest.totals.bytes -ne $declaredBytes) {
  $errors.Add("Manifest totals.bytes mismatch: recorded=$($manifest.totals.bytes) actualEntrySum=$declaredBytes")
}
$missingFromManifest = @($actualPaths | Where-Object { $recordedPaths -notcontains $_ })
$missingOnDisk = @($recordedPaths | Where-Object { $actualPaths -notcontains $_ })
foreach ($item in $missingFromManifest) { $errors.Add("File exists in worktree but not in manifest: $item") }
foreach ($item in $missingOnDisk) { $errors.Add("Manifest entry no longer in worktree file set: $item") }

$totalBytes = [int64]0
foreach ($entry in @($manifest.files)) {
  try {
    $record = Get-FileRecord ([string]$entry.path)
    $totalBytes += [int64]$record.bytes
    if ([int64]$entry.bytes -ne $record.bytes) {
      $errors.Add("Size mismatch: $($entry.path) manifest=$($entry.bytes) actual=$($record.bytes)")
    }
    if (([string]$entry.sha256).ToLowerInvariant() -ne $record.sha256) {
      $errors.Add("SHA-256 mismatch: $($entry.path)")
    }
  } catch {
    $errors.Add("Cannot check $($entry.path): $($_.Exception.Message)")
  }
}

if ($errors.Count -gt 0) {
  $errors | ForEach-Object { Write-Error $_ -ErrorAction Continue }
  exit 1
}

Write-Output ("Archive manifest verified: schema={0}, files={1}, bytes={2}" -f $manifest.schemaVersion, $recordedPaths.Count, $totalBytes)
Write-Output 'All listed files exist with matching byte sizes and SHA-256 hashes; no non-ignored worktree files are unlisted.'
