$ErrorActionPreference = 'Stop'
$spec = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'system.spec.md') -Raw
$readme = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Raw
function Assert-Content([string]$Name, [bool]$Condition) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Output "PASS: $Name"
}
foreach ($route in @('POST /api/shorten', 'GET /:code', 'GET /api/links/:code', 'GET /api/links/:code/analytics')) {
    Assert-Content "API $route" ($spec.Contains($route))
}
foreach ($term in @('Client', 'Load balancer', 'App server', 'Database', 'VARCHAR(32)', 'TEXT', 'TIMESTAMP', 'PRIMARY KEY', '302 Found', 'Location:', '400 Bad Request', '409 Conflict', '404 Not Found', '503 Service Unavailable', '## Out of scope', '## Write flow', '## Read flow', '## Stretch APIs')) {
    Assert-Content "Required detail: $term" ($spec.Contains($term))
}
Assert-Content 'Architecture, two sequences and data model' (([regex]::Matches($spec, '```mermaid')).Count -eq 4)
Assert-Content 'Eleven acceptance scenarios' (([regex]::Matches($spec, '\| AC\d{2} \|')).Count -eq 11)
foreach ($file in @('README.md', 'system.spec.md', 'verification.md')) {
    $path = Join-Path $PSScriptRoot $file
    $content = Get-Content -LiteralPath $path -Raw
    Assert-Content "$file has one H1" (([regex]::Matches($content, '(?m)^# ')).Count -eq 1)
    Assert-Content "$file has paired fences" ((([regex]::Matches($content, '(?m)^```')).Count % 2) -eq 0)
    foreach ($link in [regex]::Matches($content, '\]\(([^)]+)\)')) {
        $target = $link.Groups[1].Value
        if ($target -match '^https?://') { continue }
        $resolved = Join-Path $PSScriptRoot ([Uri]::UnescapeDataString($target))
        Assert-Content "Local link $target" (Test-Path -LiteralPath $resolved)
    }
}
Assert-Content 'README reproduction command' ($readme.Contains('verify.ps1'))
Write-Output 'Structural verification passed.'
