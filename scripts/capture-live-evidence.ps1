param(
  [string]$BaseUrl = "http://127.0.0.1:4173",
  [string]$EvidenceDir = (Join-Path $PSScriptRoot "..\docs\evidence\live\2026-12-17")
)

$ErrorActionPreference = "Stop"
$EvidenceDir = [IO.Path]::GetFullPath($EvidenceDir)
New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null

function Write-Raw($Name, [string]$Content) {
  $path = Join-Path $EvidenceDir $Name
  [IO.File]::WriteAllText($path, $Content, [Text.UTF8Encoding]::new($false))
  return $path
}

function Invoke-Api {
  param(
    [string]$Name,
    [string]$Method = "GET",
    [string]$Path,
    $Body = $null,
    [int]$TimeoutSec = 180
  )

  $params = @{
    Uri = "$BaseUrl$Path"
    Method = $Method
    TimeoutSec = $TimeoutSec
    UseBasicParsing = $true
  }
  if ($null -ne $Body) {
    $params.Body = $Body | ConvertTo-Json -Depth 12 -Compress
    $params.ContentType = "application/json"
  }

  $entry = [ordered]@{
    name = $Name
    method = $Method
    path = $Path
    startedAt = (Get-Date).ToUniversalTime().ToString("o")
    status = $null
    ok = $false
    file = "$Name.json"
  }

  try {
    $response = Invoke-WebRequest @params
    Write-Raw "$Name.json" $response.Content | Out-Null
    $entry.status = [int]$response.StatusCode
    $entry.ok = $entry.status -ge 200 -and $entry.status -lt 300
  } catch {
    $response = $_.Exception.Response
    if ($response) {
      $entry.status = [int]$response.StatusCode
      $stream = $response.GetResponseStream()
      if ($stream) {
        $reader = [IO.StreamReader]::new($stream)
        Write-Raw "$Name.json" $reader.ReadToEnd() | Out-Null
        $reader.Dispose()
      } else {
        Write-Raw "$Name.json" ('{"error":"' + $_.Exception.Message + '"}') | Out-Null
      }
    } else {
      $entry.status = 0
      Write-Raw "$Name.json" ('{"error":"' + $_.Exception.Message + '"}') | Out-Null
    }
  }

  $entry.completedAt = (Get-Date).ToUniversalTime().ToString("o")
  return $entry
}

function Wait-Job {
  param(
    [string]$Name,
    [string]$Path,
    [string]$Property,
    [string[]]$Expected,
    [int]$TimeoutSec = 240
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $last = $null
  while ((Get-Date) -lt $deadline) {
    $response = Invoke-WebRequest -Uri "$BaseUrl$Path" -Method GET -TimeoutSec 30 -UseBasicParsing
    $last = $response.Content | ConvertFrom-Json
    $value = $last.$Property.status
    if ($Expected -contains $value) {
      Write-Raw "$Name.json" $response.Content | Out-Null
      return [ordered]@{
        name = $Name
        waitedFor = ($Expected -join " | ")
        observedStatus = $value
        completedAt = (Get-Date).ToUniversalTime().ToString("o")
        ok = $true
        file = "$Name.json"
      }
    }
    Start-Sleep -Milliseconds 750
  }

  Write-Raw "$Name.json" ($last | ConvertTo-Json -Depth 20) | Out-Null
  return [ordered]@{
    name = $Name
    waitedFor = ($Expected -join " | ")
    observedStatus = if ($last) { $last.$Property.status } else { $null }
    completedAt = (Get-Date).ToUniversalTime().ToString("o")
    ok = $false
    file = "$Name.json"
  }
}

function Hash-File {
  param([string]$Path)
  if (-not $Path -or -not (Test-Path $Path)) { return $null }
  return (Get-FileHash -Algorithm SHA256 -Path $Path).Hash
}

$results = [System.Collections.Generic.List[object]]::new()
$startedAt = (Get-Date).ToUniversalTime().ToString("o")

$results.Add((Invoke-Api -Name "00-health" -Path "/api/health"))
$results.Add((Invoke-Api -Name "01-reset-demo" -Method POST -Path "/api/demo/reset" -Body @{ }))
$results.Add((Invoke-Api -Name "02-integrations" -Path "/api/integrations?refresh=1"))
$results.Add((Invoke-Api -Name "03-tirion-verify" -Method POST -Path "/api/integrations/tirion/verify" -Body @{ prompt = "Reply with exactly: NIGHT_SHIFT_TIRION_OK" }))
$results.Add((Invoke-Api -Name "04-agents" -Path "/api/agents?refresh=1"))
$results.Add((Invoke-Api -Name "05-sonar" -Method POST -Path "/api/sonar" -Body @{ }))
$results.Add((Invoke-Api -Name "06-repository" -Path "/api/repository"))
$results.Add((Invoke-Api -Name "07-repository-scan" -Method POST -Path "/api/repository/scan" -Body @{ }))
$results.Add((Invoke-Api -Name "08-security" -Path "/api/security"))
$results.Add((Invoke-Api -Name "09-repairs-before" -Path "/api/repairs"))
$results.Add((Invoke-Api -Name "10-live-before" -Path "/api/live"))

$repoRaw = [IO.File]::ReadAllText((Join-Path $EvidenceDir "06-repository.json")) | ConvertFrom-Json
$workspace = [string]$repoRaw.workspace.path
$fixture = [string]$repoRaw.workspace.label
$sourceFile = Join-Path $workspace "src\index.js"
$hashBefore = Hash-File $sourceFile

$results.Add((Invoke-Api -Name "11-audit-start" -Method POST -Path "/api/audit/start" -Body @{ useTirion = $true; resetWorkspace = $false }))
$results.Add((Wait-Job -Name "12-audit-awaiting" -Path "/api/audit/status" -Property "job" -Expected @("awaiting_approval", "completed", "failed")))

$statusRaw = [IO.File]::ReadAllText((Join-Path $EvidenceDir "12-audit-awaiting.json")) | ConvertFrom-Json
$hashAfterScan = Hash-File $sourceFile
$results.Add((Invoke-Api -Name "13-audit-events" -Path "/api/audit/events"))

$repairId = $null
$repairsRaw = [IO.File]::ReadAllText((Join-Path $EvidenceDir "09-repairs-before.json")) | ConvertFrom-Json
foreach ($proposal in $repairsRaw.proposals) {
  if ($proposal.preconditionMet) { $repairId = [string]$proposal.id; break }
}

if ($repairId -and $statusRaw.job.status -eq "awaiting_approval") {
  $results.Add((Invoke-Api -Name "14-repair-apply" -Method POST -Path "/api/repairs/apply" -Body @{ repairId = $repairId; approved = $true }))
  $results.Add((Invoke-Api -Name "15-audit-completed" -Path "/api/audit/status"))
} else {
  Write-Raw "14-repair-apply.json" ('{"ok":false,"skipped":true,"reason":"No approved repair opportunity reached the human gate."}') | Out-Null
  $results.Add([ordered]@{ name = "14-repair-apply"; ok = $false; skipped = $true; file = "14-repair-apply.json" })
}

$results.Add((Invoke-Api -Name "16-recovery-start" -Method POST -Path "/api/recovery/start" -Body @{ crashAfter = 2 }))
$results.Add((Wait-Job -Name "17-recovery-status" -Path "/api/recovery/status" -Property "job" -Expected @("completed", "verification_failed", "failed")))
$results.Add((Invoke-Api -Name "18-recovery-history" -Path "/api/recovery/history"))
$results.Add((Invoke-Api -Name "19-replay" -Path "/api/replay"))
$results.Add((Invoke-Api -Name "20-report" -Path "/api/report"))

try {
  $download = Invoke-WebRequest -Uri "$BaseUrl/api/report/download" -Method GET -TimeoutSec 60 -UseBasicParsing
  Write-Raw "21-report.md" $download.Content | Out-Null
  $results.Add([ordered]@{ name = "21-report-download"; status = [int]$download.StatusCode; ok = $true; file = "21-report.md" })
} catch {
  $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
  Write-Raw "21-report.md" ('Report download failed: ' + $_.Exception.Message) | Out-Null
  $results.Add([ordered]@{ name = "21-report-download"; status = $status; ok = $false; file = "21-report.md" })
}

$apiLogPath = Join-Path $PSScriptRoot "..\state\audit\api.jsonl"
if (Test-Path $apiLogPath) {
  Copy-Item -Path $apiLogPath -Destination (Join-Path $EvidenceDir "22-api-audit.jsonl") -Force
}

$summary = [ordered]@{
  capturedAt = (Get-Date).ToUniversalTime().ToString("o")
  startedAt = $startedAt
  baseUrl = $BaseUrl
  evidenceDir = $EvidenceDir
  steps = $results
  protectedArtifacts = [ordered]@{
    trackedFixture = $fixture
    workspaceSourceBefore = $hashBefore
    workspaceSourceAfterScan = $hashAfterScan
    unchangedBeforeApproval = ($hashBefore -eq $hashAfterScan)
    note = "The tracked sample-repo fixture and protected 6-hour run files were never written by this script."
  }
}
Write-Raw "00-verification-run.json" ($summary | ConvertTo-Json -Depth 30) | Out-Null

$summary | ConvertTo-Json -Depth 30
