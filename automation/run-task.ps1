param([switch]$RealTest, [switch]$CheckOnly, [string]$RuntimeFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$taskRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRoot
$logDir = Join-Path $PSScriptRoot 'logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$configFile = if ($RealTest) { 'config.test.json' } else { 'config.json' }
$taskExit = 1
$stage = if ($CheckOnly) { '无副作用自检' } else { '启动检查' }

function Write-DailyLog([string]$level, [string]$stage, [string]$message) {
    $now = Get-Date
    $dailyLog = Join-Path $logDir ($now.ToString('yyyy-MM-dd') + '.log')
    $line = '[{0}] [{1}] {2}：{3}' -f $now.ToString('yyyy-MM-dd HH:mm:ss'), $level, $stage, $message
    Add-Content -LiteralPath $dailyLog -Value $line -Encoding UTF8
}

try {
    Write-DailyLog '进行中' $stage '检查 Node、Playwright、Chrome 和任务配置。'
    $runtimeFile = if ($RuntimeFile) { $RuntimeFile } else { Join-Path $PSScriptRoot 'runtime.local.json' }
    if (-not (Test-Path -LiteralPath $runtimeFile -PathType Leaf)) { throw "运行时配置不存在：$runtimeFile" }
    $runtime = Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json
    foreach ($name in @('nodeExecutable', 'chromeExecutable')) {
        $value = $runtime.$name
        if (-not $value -or -not (Test-Path -LiteralPath $value -PathType Leaf)) { throw "$name 文件不存在：$value" }
    }
    if (-not $runtime.playwrightModule -or -not (Test-Path -LiteralPath (Join-Path $runtime.playwrightModule 'package.json') -PathType Leaf)) {
        throw "Playwright 模块不存在：$($runtime.playwrightModule)"
    }
    $selectedConfig = Join-Path $PSScriptRoot $configFile
    if (-not (Test-Path -LiteralPath $selectedConfig -PathType Leaf)) { throw "任务配置不存在：$selectedConfig" }
    Get-Content -LiteralPath $selectedConfig -Raw | ConvertFrom-Json | Out-Null
    & $runtime.nodeExecutable -e 'const p = require(process.argv[1]); if (!p.chromium) process.exit(2)' $runtime.playwrightModule 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Playwright 模块无法加载，退出码 $LASTEXITCODE：$($runtime.playwrightModule)" }
    Write-DailyLog '成功' $stage '运行环境和任务配置可用。'
    if ($CheckOnly) {
        Write-DailyLog '成功' $stage '检查完成，未启动浏览器或执行业务操作。'
        $taskExit = 0
    } else {
        $stage = '自动化进程'
        $env:PLAYWRIGHT_MODULE = $runtime.playwrightModule
        $env:CHROME_EXECUTABLE = $runtime.chromeExecutable
        $consoleLog = Join-Path $logDir "$stamp-console.log"
        & $runtime.nodeExecutable (Join-Path $PSScriptRoot 'daily-live-task.cjs') $selectedConfig *> $consoleLog
        $taskExit = $LASTEXITCODE
        if ($taskExit -eq 0) {
            Write-DailyLog '成功' '自动化进程' "正常退出，控制台日志：$consoleLog"
        } else {
            Write-DailyLog '失败' '自动化进程' "退出码 $taskExit，具体原因见控制台日志：$consoleLog"
        }
    }
} catch {
    Write-DailyLog '失败' $stage $_.Exception.Message
    $taskExit = 1
} finally {
    if ($RealTest -and -not $CheckOnly) {
        try {
            # Restore both action and trigger even when the browser test fails.
            & (Join-Path $PSScriptRoot 'register-task.ps1')
            @{ at = (Get-Date -Format o); exitCode = $taskExit; scheduleRestored = $true } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $logDir "$stamp-test-result.json") -Encoding UTF8
        } catch {
            @{ at = (Get-Date -Format o); exitCode = $taskExit; scheduleRestored = $false; error = $_.Exception.Message } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $logDir "$stamp-test-result.json") -Encoding UTF8
            $taskExit = 2
        }
    }
}
exit $taskExit
