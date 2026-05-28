# Build the xiaozhi-esp32 firmware with OpenCode BLE Buddy module enabled.
#
# Usage (PowerShell):
#   .\scripts\build.ps1 [-Target esp32c5] [-Board movecall-moji2-esp32c5] [-Action build]
#
# Actions: build (default) | flash | monitor | fullclean | menuconfig
#
# Requirements:
#   - ESP-IDF v5.3+ activated. On Windows install from
#     https://dl.espressif.com/dl/esp-idf/ and run "ESP-IDF X.X PowerShell".

[CmdletBinding()]
param(
    [string]$Target = "esp32c5",
    [string]$Board = "movecall-moji2-esp32c5",
    [string]$Action = "build",
    [string]$Port = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$FirmwareDir = Resolve-Path (Join-Path $ScriptDir "..")
$ProjectDir = Join-Path $FirmwareDir "xiaozhi-esp32"

if (-not (Test-Path $ProjectDir)) {
    Write-Error "[build] $ProjectDir not found. Run 'git clone --depth 1 https://github.com/78/xiaozhi-esp32.git $ProjectDir' first."
    exit 1
}

if (-not (Get-Command idf.py -ErrorAction SilentlyContinue)) {
    Write-Error "[build] idf.py not on PATH. Open the ESP-IDF PowerShell or run 'export.ps1'."
    exit 1
}

Write-Host "[build] target=$Target board=$Board action=$Action"
Write-Host "[build] project=$ProjectDir"

Push-Location $ProjectDir
try {
    $sdkconfig = Join-Path $ProjectDir "sdkconfig"
    $needsTargetChange = $true
    if (Test-Path $sdkconfig) {
        $current = Select-String -LiteralPath $sdkconfig -Pattern "^CONFIG_IDF_TARGET=`"$Target`""
        if ($null -ne $current) { $needsTargetChange = $false }
    }
    if ($needsTargetChange) {
        Write-Host "[build] setting target to $Target"
        & idf.py set-target $Target
        if ($LASTEXITCODE -ne 0) { throw "idf.py set-target failed" }
    }

    $boardKconfig = switch ($Board) {
        "movecall-moji2-esp32c5" { "CONFIG_BOARD_TYPE_MOVECALL_MOJI2_ESP32C5" }
        default { "" }
    }
    if ($boardKconfig -ne "") {
        $current = Select-String -LiteralPath $sdkconfig -Pattern "^$boardKconfig=y"
        if ($null -eq $current) {
            Write-Host "[build] enabling $boardKconfig in sdkconfig"
            Add-Content -LiteralPath $sdkconfig -Value "$boardKconfig=y"
        }
    } else {
        Write-Host "[build] warning: unknown board '$Board', skipping board injection"
    }

    $portArgs = @()
    if ($Port -ne "") { $portArgs = @("-p", $Port) }

    switch ($Action) {
        "build"      { & idf.py build }
        "flash"      { & idf.py @portArgs flash }
        "monitor"    { & idf.py @portArgs monitor }
        "fullclean"  { & idf.py fullclean }
        "menuconfig" { & idf.py menuconfig }
        default {
            Write-Error "[build] unknown action '$Action'. Valid: build | flash | monitor | fullclean | menuconfig"
            exit 1
        }
    }
    if ($LASTEXITCODE -ne 0) { throw "idf.py $Action failed" }

    Write-Host "[build] done"
}
finally {
    Pop-Location
}
