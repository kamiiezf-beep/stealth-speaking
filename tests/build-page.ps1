# Builds tests/browser.html from the template plus the shipped userscript,
# so the browser test always runs the real file rather than a copy.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

$template = Get-Content (Join-Path $root "tests\browser-template.html") -Raw
$userscript = Get-Content (Join-Path $root "userscript\stealth-speaking.user.js") -Raw

$page = $template.Replace("__USERSCRIPT__", $userscript)
Set-Content (Join-Path $root "tests\browser.html") -Value $page -NoNewline -Encoding utf8

Write-Output ("wrote tests/browser.html  " + (Get-Item (Join-Path $root "tests\browser.html")).Length + " bytes")
