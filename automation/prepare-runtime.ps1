param([string]$NodeExecutable, [string]$PlaywrightModule)
$ErrorActionPreference = 'Stop'

if (-not $NodeExecutable) { $NodeExecutable = (Get-Command node -ErrorAction Stop).Source }
$sourceBin = Split-Path -Parent $NodeExecutable
if (-not $PlaywrightModule) {
    $candidate = Join-Path (Split-Path -Parent $sourceBin) 'node_modules\playwright'
    if (Test-Path -LiteralPath $candidate -PathType Container) { $PlaywrightModule = $candidate }
}
if (-not (Test-Path -LiteralPath $NodeExecutable -PathType Leaf)) { throw "Node 不存在：$NodeExecutable" }
if (-not $PlaywrightModule -or -not (Test-Path -LiteralPath (Join-Path $PlaywrightModule 'package.json') -PathType Leaf)) {
    throw '未找到 Playwright，请用 -PlaywrightModule 指定已安装模块的目录。'
}
$sourceCore = Join-Path (Split-Path -Parent $PlaywrightModule) 'playwright-core'
if (-not (Test-Path -LiteralPath (Join-Path $sourceCore 'package.json') -PathType Leaf)) { throw "playwright-core 不存在：$sourceCore" }

$runtimeDir = Join-Path $PSScriptRoot 'runtime'
if (Test-Path -LiteralPath $runtimeDir) { throw "本地运行环境已存在，请先核对后再更新：$runtimeDir" }
$nodeDir = Join-Path $runtimeDir 'node'
$moduleDir = Join-Path $runtimeDir 'node_modules'
New-Item -ItemType Directory -Path $nodeDir, $moduleDir -Force | Out-Null
Copy-Item -LiteralPath $NodeExecutable -Destination (Join-Path $nodeDir 'node.exe')
Get-ChildItem -LiteralPath $sourceBin -Filter '*.dll' -File | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $nodeDir
}
Copy-Item -LiteralPath $PlaywrightModule -Destination $moduleDir -Recurse
Copy-Item -LiteralPath $sourceCore -Destination $moduleDir -Recurse

$localNode = Join-Path $nodeDir 'node.exe'
$localPlaywright = Join-Path $moduleDir 'playwright'
& $localNode -e 'const p = require(process.argv[1]); if (!p.chromium) process.exit(2)' $localPlaywright
if ($LASTEXITCODE -ne 0) { throw '本地 Playwright 加载验证失败。' }
$oldConfig = Join-Path $PSScriptRoot 'runtime.local.json'
$chrome = if (Test-Path -LiteralPath $oldConfig -PathType Leaf) {
    (Get-Content -LiteralPath $oldConfig -Raw | ConvertFrom-Json).chromeExecutable
} else {
    Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'
}
@{ nodeExecutable = $localNode; playwrightModule = $localPlaywright; chromeExecutable = $chrome } |
    ConvertTo-Json | Set-Content -LiteralPath $oldConfig -Encoding UTF8
Write-Output "已固定本地运行环境：$runtimeDir"
