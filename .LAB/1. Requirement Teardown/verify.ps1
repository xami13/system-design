$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$lines = @(Get-Content -LiteralPath (Join-Path $root 'requirements.md'))
$content = $lines -join "`n"
function Assert-Lab($condition, $message) {
    if (-not $condition) { throw "FAIL: $message" }
}
Assert-Lab ($lines.Count -lt 80) 'Requirements must be under 80 source lines.'
foreach ($heading in @('Problem', 'Functional Requirements', 'Scope', 'Non-Functional Requirements', 'Open Questions')) {
    Assert-Lab ($lines -contains "## $heading") "Missing heading: $heading"
}
$fr = @($lines | Where-Object { $_ -match '^\| FR-\d+ \|' })
$nfr = @($lines | Where-Object { $_ -match '^\| NFR-\d+ /' })
$out = @($lines | Where-Object { $_ -match '\| Out \(v1\) \|' })
$scope = @($lines | Where-Object { $_ -match '\| (In|Out \(v1\)|Stretch) \|' })
$questions = @($lines | Where-Object { $_ -match '^- .*\?' })
Assert-Lab ($fr.Count -eq 6) 'Expected six FRs.'
Assert-Lab ($nfr.Count -eq 3) 'Expected exactly three NFRs.'
Assert-Lab ($out.Count -ge 3) 'Need at least three Out scope rows.'
Assert-Lab ($scope.Count -ge 5 -and $scope.Count -le 8) 'Expected five to eight scope rows.'
Assert-Lab ($questions.Count -ge 3) 'Need at least three open questions.'
foreach ($row in $fr) {
    $cells = $row.Split('|')
    Assert-Lab ($cells.Count -eq 5) 'Each FR needs ID, requirement, and acceptance check.'
    Assert-Lab ($cells[2].Trim() -match '^(The system shall|Users can) [^.]+\.$') 'FR must be one short sentence.'
    Assert-Lab ($cells[3].Trim().Length -gt 20) 'Acceptance check is missing or too vague.'
}
foreach ($row in $nfr) {
    $cells = $row.Split('|')
    Assert-Lab ($cells.Count -eq 7) 'Each NFR needs driver, metric, target, load, and measurement.'
    foreach ($cell in $cells[1..5]) { Assert-Lab ($cell.Trim().Length -gt 0) 'Empty NFR field.' }
    Assert-Lab ($cells[3] -match '\d') 'NFR target needs a number.'
    Assert-Lab ($cells[4] -match '\d') 'NFR load needs a number.'
}
Assert-Lab (Test-Path -LiteralPath (Join-Path $root '..\src\1. Requirement Teardown.png')) 'Source image missing.'
foreach ($name in @('README.md', 'requirements.md', 'verify.ps1', 'verification.md')) {
    Assert-Lab (Test-Path -LiteralPath (Join-Path $root $name)) "Missing file: $name"
}
Write-Output "PASS: $($lines.Count) lines; $($fr.Count) FRs; $($scope.Count) scope rows ($($out.Count) Out); $($nfr.Count) NFRs; $($questions.Count) open questions."
