# Windows 便携版 exe 打包：npm ci → electron-builder（portable）→ 收集 exe 到 out\。
# 前提：node 22，Windows（CI 的 windows job 或本机 PowerShell 都能跑）。
# 用法：pwsh -File ci/windows-portable-exe.ps1

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'youxuan-desktop'
Set-Location $app

npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm ci 失败（exit $LASTEXITCODE）" }

$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'   # 没配签名证书，别去找
npm run dist -- --publish never
if ($LASTEXITCODE -ne 0) { throw "electron-builder 失败（exit $LASTEXITCODE）" }

$pkg = Get-Content (Join-Path $app 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version
$productName = $pkg.build.productName
$out = Join-Path $root 'out'
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 1.3.7：按确切文件名取产物，不再随手取第一个 exe。
# electron-builder 的 portable 目标默认叫「<productName> <version>.exe」（实测：
# dist\在线优选桌面版 1.3.6.exe）；dist\win-unpacked\ 下面还有一个同名不带版本的
# 主程序，以前取第一个 exe 属于碰运气，选错了会把一个启动就找不到资源的裸 exe 发出去。
$dist = Join-Path $app 'dist'
$expectedName = "$productName $version.exe"
$expected = Join-Path $dist $expectedName
if (-not (Test-Path -LiteralPath $expected)) {
  $found = @(Get-ChildItem $dist -Filter *.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
  $listed = if ($found.Count -gt 0) { $found -join '、' } else { '（一个都没有）' }
  throw "打包结束但 dist\ 里没有预期文件「$expectedName」；实际有：$listed"
}
$exe = Get-Item -LiteralPath $expected

$target = Join-Path $out "youxuan-desktop-$version-portable.exe"
Copy-Item $exe.FullName $target -Force
Get-ChildItem $out | Format-Table Name, Length

# 发版要用的 SHA256：直接打在日志里（应用内更新清单 updates.json 的 windows.sha256
# 必须和 Release 上这个文件逐字节一致；每次 electron-builder 重新打包都可能变，
# 所以以这次构建打印出来的值为准，不要沿用旧值）。
$hash = (Get-FileHash $target -Algorithm SHA256).Hash.ToLower()
$len = (Get-Item $target).Length
Write-Host "SHA256 $hash  $($version)-portable.exe ($len bytes)"
Write-Host "UPDATES-JSON windows.sha256 = $hash"
