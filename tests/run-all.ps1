# Runs every stealth-speaking check.
#   powershell -File stealth-speaking/tests/run-all.ps1
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$build = Join-Path $PSScriptRoot "build"
New-Item -ItemType Directory -Force -Path $build | Out-Null

function Step($name) { Write-Host ""; Write-Host "== $name" -ForegroundColor Cyan }

Step "build browser test page"
& (Join-Path $PSScriptRoot "build-page.ps1")

Step "core harness"
& node (Join-Path $PSScriptRoot "harness.js")
if ($LASTEXITCODE -ne 0) { throw "core harness failed" }

Step "userscript harness"
& node (Join-Path $PSScriptRoot "userscript-harness.mjs")
if ($LASTEXITCODE -ne 0) { throw "userscript harness failed" }

Step "betterdiscord harness"
& node (Join-Path $PSScriptRoot "betterdiscord-harness.js")
if ($LASTEXITCODE -ne 0) { throw "betterdiscord harness failed" }

Step "bundle vencord plugin"
$esbuild = Get-ChildItem "$env:LOCALAPPDATA\npm-cache\_npx" -Recurse -Filter "esbuild.exe" -ErrorAction SilentlyContinue |
    Select-Object -First 1

if (-not $esbuild) {
    Write-Host "  skip  esbuild not found in the npm cache" -ForegroundColor Yellow
    exit 0
}

$stub = Join-Path $env:TEMP "vencord-stubs"
New-Item -ItemType Directory -Force -Path (Join-Path $stub "api"), (Join-Path $stub "utils") | Out-Null

@'
export default function definePlugin(p) { return p; }
export const OptionType = { BOOLEAN: "BOOLEAN", STRING: "STRING", NUMBER: "NUMBER" };
'@ | Set-Content (Join-Path $stub "utils\types.ts") -Encoding utf8

@'
export function definePluginSettings(s) { return s; }
'@ | Set-Content (Join-Path $stub "api\Settings.ts") -Encoding utf8

$out = Join-Path $build "vencord-bundle.mjs"
$apiStub = Join-Path $stub "api"
$utilsStub = Join-Path $stub "utils"

$esbuildArgs = @(
    (Join-Path $root "vencord\stealthSpeaking\index.ts")
    "--bundle"
    "--format=esm"
    "--outfile=$out"
    "--alias:@api=$apiStub"
    "--alias:@utils=$utilsStub"
    "--log-level=warning"
)

& $esbuild.FullName $esbuildArgs

if ($LASTEXITCODE -ne 0) { throw "esbuild failed" }
Write-Host ("  ok    bundle " + (Get-Item $out).Length + " bytes")

Step "vencord harness"
& node (Join-Path $PSScriptRoot "vencord-harness.mjs")
if ($LASTEXITCODE -ne 0) { throw "vencord harness failed" }

Write-Host ""
Write-Host "all stealth-speaking checks passed" -ForegroundColor Green
