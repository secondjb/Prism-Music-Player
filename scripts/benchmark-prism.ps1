<#
.SYNOPSIS
    Measures real-world RAM, CPU, GPU, and disk usage for a running Prism Music Player instance.

.DESCRIPTION
    Samples the full Prism process tree (Rust backend + all child WebView2 processes)
    over a steady-state window and prints hardware, storage footprint, and a Markdown summary row.

.EXAMPLE
    .\scripts\benchmark-prism.ps1 -Label "Foreground - Library (Playing)" -Samples 15
#>
param(
    [string]$Label = "Foreground (Playing)",
    [int]$Samples = 15,
    [int]$IntervalSeconds = 1
)

$ErrorActionPreference = "SilentlyContinue"

function Get-PrismProcessTree {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
    $roots = $all | Where-Object { $_.Name -match "^prism-music-player(\.exe)?$" }
    if (-not $roots) {
        return $null
    }

    $tree = New-Object System.Collections.Generic.HashSet[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    foreach ($r in $roots) {
        if ($tree.Add([int]$r.ProcessId)) { $queue.Enqueue([int]$r.ProcessId) }
    }

    while ($queue.Count -gt 0) {
        $parentId = $queue.Dequeue()
        foreach ($proc in ($all | Where-Object { [int]$_.ParentProcessId -eq $parentId })) {
            if ($tree.Add([int]$proc.ProcessId)) { $queue.Enqueue([int]$proc.ProcessId) }
        }
    }

    return [PSCustomObject]@{
        RootPids = @($roots | ForEach-Object { [int]$_.ProcessId })
        AllPids  = @($tree)
    }
}

function Get-FolderSizeMB([string]$Path) {
    if (-not (Test-Path $Path)) { return 0 }
    $bytes = (Get-ChildItem -Path $Path -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if (-not $bytes) { return 0 }
    return [math]::Round($bytes / 1MB, 2)
}

function Get-FileSizeMB([string]$Path) {
    if (-not (Test-Path $Path)) { return 0 }
    return [math]::Round((Get-Item $Path).Length / 1MB, 2)
}

$treeInfo = Get-PrismProcessTree
if (-not $treeInfo) {
    Write-Error "Prism Music Player (prism-music-player.exe) is not running. Launch the release build first."
    exit 1
}

$cpuInfo = Get-CimInstance Win32_Processor | Select-Object -First 1
$logicalCores = [int]$cpuInfo.NumberOfLogicalProcessors
$gpuInfo = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch "Basic|Microsoft" } | Select-Object -First 1
$osInfo = Get-CimInstance Win32_OperatingSystem
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)

Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$resolution = "$($screen.Width)x$($screen.Height)"

Write-Host "=== Hardware & Environment ===" -ForegroundColor Cyan
Write-Host "CPU        : $($cpuInfo.Name) ($($cpuInfo.NumberOfCores)C / $logicalCores T)"
Write-Host "GPU        : $($gpuInfo.Name)"
Write-Host "RAM        : $ramGB GB"
Write-Host "OS         : $($osInfo.Caption) (Build $($osInfo.BuildNumber))"
Write-Host "Display    : $resolution"
Write-Host "Processes  : $($treeInfo.AllPids.Count) total (Root PIDs: $($treeInfo.RootPids -join ', '))"
Write-Host ""

$roamingDir = Join-Path $env:APPDATA "com.prism.musicplayer"
$localDir = Join-Path $env:LOCALAPPDATA "com.prism.musicplayer"

Write-Host "=== Disk / Storage Footprint ===" -ForegroundColor Cyan
Write-Host ("Roaming AppData : {0,8:N2} MB  ({1})" -f (Get-FolderSizeMB $roamingDir), $roamingDir)
Write-Host ("Local AppData   : {0,8:N2} MB  ({1})" -f (Get-FolderSizeMB $localDir), $localDir)
foreach ($db in @("library.db", "listening_history.db", "playback_state.db", "romanization_cache.db")) {
    foreach ($base in @($roamingDir, $localDir)) {
        $p = Join-Path $base $db
        if (Test-Path $p) {
            Write-Host ("  {0,-22}: {1,7:N2} MB" -f $db, (Get-FileSizeMB $p))
        }
    }
}
foreach ($sub in @("art_thumbs", "EBWebView")) {
    foreach ($base in @($roamingDir, $localDir)) {
        $p = Join-Path $base $sub
        if (Test-Path $p) {
            Write-Host ("  {0,-22}: {1,7:N2} MB" -f "$sub/", (Get-FolderSizeMB $p))
        }
    }
}
Write-Host ""

Write-Host "=== Sampling '$Label' ($Samples samples, ${IntervalSeconds}s interval) ===" -ForegroundColor Cyan

$rustPrivSamples = @()
$webPrivSamples  = @()
$totPrivSamples  = @()
$totWsSamples    = @()
$cpuSamples      = @()
$gpuSamples      = @()

for ($i = 1; $i -le $Samples; $i++) {
    $currentTree = Get-PrismProcessTree
    if (-not $currentTree) { break }
    $pidSet = $currentTree.AllPids
    $rootSet = $currentTree.RootPids

    $perfProcs = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $pidSet -contains [int]$_.IDProcess }

    $rustPriv = 0.0
    $webPriv  = 0.0
    $totWs    = 0.0
    $cpuPct   = 0.0

    foreach ($p in $perfProcs) {
        $privMb = [double]$p.WorkingSetPrivate / 1MB
        $wsMb   = [double]$p.WorkingSet / 1MB
        if ($rootSet -contains [int]$p.IDProcess) {
            $rustPriv += $privMb
        } else {
            $webPriv += $privMb
        }
        $totWs  += $wsMb
        $cpuPct += ([double]$p.PercentProcessorTime / $logicalCores)
    }

    $gpuPct = 0.0
    $gpuCounter = Get-Counter "\GPU Engine(*)\Utilization Percentage" -ErrorAction SilentlyContinue
    if ($gpuCounter) {
        foreach ($s in $gpuCounter.CounterSamples) {
            foreach ($pidVal in $pidSet) {
                if ($s.InstanceName -like "pid_${pidVal}_*") {
                    $gpuPct += [double]$s.CookedValue
                    break
                }
            }
        }
    }

    $totPriv = $rustPriv + $webPriv
    $rustPrivSamples += $rustPriv
    $webPrivSamples  += $webPriv
    $totPrivSamples  += $totPriv
    $totWsSamples    += $totWs
    $cpuSamples      += $cpuPct
    $gpuSamples      += $gpuPct

    Write-Host ("  [{0,2}/{1}] Private: {2,6:N1} MB (Rust: {3,5:N1} | WV2: {4,5:N1}) | WorkingSet: {5,6:N1} MB | CPU: {6,4:N1}% | GPU: {7,4:N1}%" -f $i, $Samples, $totPriv, $rustPriv, $webPriv, $totWs, $cpuPct, $gpuPct)
    if ($i -lt $Samples) { Start-Sleep -Seconds $IntervalSeconds }
}

$avgRustPriv = [math]::Round(($rustPrivSamples | Measure-Object -Average).Average, 1)
$avgWebPriv  = [math]::Round(($webPrivSamples  | Measure-Object -Average).Average, 1)
$avgTotPriv  = [math]::Round(($totPrivSamples  | Measure-Object -Average).Average, 1)
$avgTotWs    = [math]::Round(($totWsSamples    | Measure-Object -Average).Average, 1)
$avgCpu      = [math]::Round(($cpuSamples      | Measure-Object -Average).Average, 1)
$avgGpu      = [math]::Round(($gpuSamples      | Measure-Object -Average).Average, 1)

Write-Host ""
Write-Host "=== Markdown Summary Row ===" -ForegroundColor Green
Write-Output "| $Label | $avgTotPriv MB (Rust $avgRustPriv MB + WebView2 $avgWebPriv MB) | $avgTotWs MB | $avgCpu% | $avgGpu% |"
