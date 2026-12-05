param(
    [switch]$TestFailure
)

$ErrorActionPreference = 'Stop'
$script:PassCount = 0

function Assert-Check {
    param(
        [string]$Name,
        [bool]$Condition
    )
    if (-not $Condition) {
        throw "FAIL: $Name"
    }
    $script:PassCount++
    Write-Output "PASS: $Name"
}

function Strip-CodeFences {
    param([string]$Text)
    $lines = $Text -split "`r?`n"
    $out = New-Object System.Collections.Generic.List[string]
    $inFence = $false
    foreach ($line in $lines) {
        if ($line -match '^\s*```') {
            $inFence = -not $inFence
            continue
        }
        if (-not $inFence) {
            $out.Add($line)
        }
    }
    return ($out -join "`n")
}

function Get-MermaidBlocks {
    param([string]$Text)
    $lines = $Text -split "`r?`n"
    $blocks = New-Object System.Collections.Generic.List[string]
    $inMermaid = $false
    $current = New-Object System.Collections.Generic.List[string]
    foreach ($line in $lines) {
        if (-not $inMermaid -and $line -match '^\s*```mermaid\s*$') {
            $inMermaid = $true
            $current = New-Object System.Collections.Generic.List[string]
            continue
        }
        if ($inMermaid) {
            if ($line -match '^\s*```\s*$') {
                $blocks.Add(($current -join "`n"))
                $inMermaid = $false
                continue
            }
            $current.Add($line)
        }
    }
    return $blocks
}

function Invoke-LabChecks {
    param(
        [string]$RootDir,
        [string]$LinkBaseDir = $RootDir
    )

    $requiredFiles = @('README.md', 'decision-record.md', 'verify.ps1', 'verification.md')
    foreach ($file in $requiredFiles) {
        $fullPath = Join-Path $RootDir $file
        Assert-Check "Required file exists: $file" (Test-Path -LiteralPath $fullPath)
    }

    $record = Get-Content -LiteralPath (Join-Path $RootDir 'decision-record.md') -Raw -Encoding UTF8
    $readme = Get-Content -LiteralPath (Join-Path $RootDir 'README.md') -Raw -Encoding UTF8
    $verification = Get-Content -LiteralPath (Join-Path $RootDir 'verification.md') -Raw -Encoding UTF8

    # 1. Protocol choice table (source reference + Repo Lab 5 reconciliation)
    $table1Terms = @(
        '## 1. Protocol choice',
        'Service-to-service, high RPS, latency-sensitive',
        '59.12%', '112 B', '274 B', '3,458', '2,955', '55 ms', '469 ms',
        '41.41%', '150 B', '256 B', '45.26%', '26,223.05', '11,795.19', '6.32 ms', '10.29 ms',
        'Browser client, third-party users',
        'Services in many languages',
        '.proto', 'proto3',
        'cache at the HTTP layer',
        'service mesh', 'public edge',
        'keepCase: true'
    )
    foreach ($term in $table1Terms) {
        Assert-Check "Table 1 coverage: $term" ($record.Contains($term))
    }

    # 2. Failure mode -> retry policy table (source + Repo Lab 7 + caveats)
    $table2Terms = @(
        '## 2. Failure mode',
        '**Crash**', 'err=ECONNRESET', '1.5 s x 3', '~10.6 s', '1,528.0 ms',
        '**Omission**', 'err=ECONNREFUSED', 'Fast retry, no backoff', '91.7%', '600 ms',
        '**Temporal**', 'err=timeout', '~1500 ms', 'Retry with a longer timeout', '5 s x 3', '3,523.5 ms',
        'Source graphic vs. Table 2 discrepancy',
        'Toxiproxy artifact vs. direct TCP sockets'
    )
    foreach ($term in $table2Terms) {
        Assert-Check "Table 2 coverage: $term" ($record.Contains($term))
    }

    # 3. Consistency level -> staleness table (source + Repo Lab 6 + caveats)
    $table3Terms = @(
        '## 3. Consistency level',
        '**Eventual**', 'View counts, likes, product reviews, recommendation feeds',
        '**Strong / read-your-writes**', 'Bank balances, inventory counts, seat reservations',
        'Strong consistency reduces staleness but costs more latency; eventual consistency is faster but may show stale data.',
        'WAIT 1 1000', '124', '0.22', '15.42', 'staleness = 0', 'acks = 0',
        'Chart geometry vs. schematic graphic',
        'Read-your-writes vs. multi-user strong consistency'
    )
    foreach ($term in $table3Terms) {
        Assert-Check "Table 3 coverage: $term" ($record.Contains($term))
    }

    # 4. Combined 7-situation decision cheat-sheet + 4-step workflow + conclusion
    $table4Terms = @(
        '## 4. Combined decision cheat-sheet',
        'Internal RPC, critical write (e.g. payment)',
        'Internal RPC, read-heavy telemetry',
        'Public API, cacheable read',
        'Public API, user-facing write',
        'Flaky mobile network (omission)',
        'Server known to be down (crash)',
        'Server consistently slow (temporal)',
        'idempotency key',
        'circuit-breaker open',
        'health check passes',
        '503',
        '## 5. How to use this record later',
        'Worked example:',
        '## 6. Conclusion'
    )
    foreach ($term in $table4Terms) {
        Assert-Check "Table 4 & workflow coverage: $term" ($record.Contains($term))
    }

    # 5. Provenance honesty: live Docker for Labs 6 & 7 explicitly marked pending
    Assert-Check 'decision-record.md marks Lab 6/7 live Docker pending' ($record.Contains('live Docker + Toxiproxy pending') -and $record.Contains('live Docker Redis pending'))
    Assert-Check 'README.md references verify.ps1 and prior labs 5-7' ($readme.Contains('verify.ps1') -and $readme.Contains('Lab 5') -and $readme.Contains('Lab 6') -and $readme.Contains('Lab 7'))
    Assert-Check 'verification.md records pending live Docker status' ($verification.Contains('Docker Engine'))

    # 6. Markdown headings, balanced fences, Mermaid syntax, and relative links
    $supportedMermaidHeaders = '^(flowchart|graph|sequenceDiagram|stateDiagram-v2|stateDiagram|classDiagram|erDiagram|xychart-beta)\b'
    $mdFiles = @('README.md', 'decision-record.md', 'verification.md')
    foreach ($file in $mdFiles) {
        $path = Join-Path $RootDir $file
        $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
        $fenceCount = ([regex]::Matches($raw, '(?m)^\s*```')).Count
        Assert-Check "$file has balanced code fences ($fenceCount)" (($fenceCount % 2) -eq 0)

        $plain = Strip-CodeFences -Text $raw
        $h1Count = ([regex]::Matches($plain, '(?m)^# ')).Count
        Assert-Check "$file has exactly one H1 outside code blocks" ($h1Count -eq 1)

        $mermaidBlocks = Get-MermaidBlocks -Text $raw
        if ($file -eq 'decision-record.md') {
            Assert-Check 'decision-record.md has >= 4 Mermaid diagrams' ($mermaidBlocks.Count -ge 4)
        }
        if ($file -eq 'README.md') {
            Assert-Check 'README.md has >= 4 Mermaid diagrams' ($mermaidBlocks.Count -ge 4)
        }

        $idx = 0
        foreach ($block in $mermaidBlocks) {
            $idx++
            $firstNonEmpty = ($block -split "`n" | Where-Object { $_.Trim().Length -gt 0 } | Select-Object -First 1)
            $validHeader = ($null -ne $firstNonEmpty) -and ($firstNonEmpty.Trim() -match $supportedMermaidHeaders)
            Assert-Check "$file Mermaid block #$idx has supported diagram type" $validHeader
            Assert-Check "$file Mermaid block #$idx avoids HTML tags" (-not ($block -match '<[a-zA-Z/][^>]*>'))
        }

        foreach ($match in [regex]::Matches($plain, '\]\(([^)]+)\)')) {
            $target = $match.Groups[1].Value.Trim()
            if ($target -match '^(https?://|mailto:|#)') { continue }
            $pathOnly = ($target -split '#')[0]
            if ([string]::IsNullOrWhiteSpace($pathOnly)) { continue }
            $decoded = [Uri]::UnescapeDataString($pathOnly)
            $baseForLink = if ($decoded.StartsWith('..')) { $LinkBaseDir } else { $RootDir }
            $resolved = Join-Path $baseForLink $decoded
            Assert-Check "$file local link resolves: $target" (Test-Path -LiteralPath $resolved)
        }
    }
}

if ($TestFailure) {
    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("lab8_neg_test_" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
    try {
        foreach ($f in @('README.md', 'decision-record.md', 'verify.ps1', 'verification.md')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $tempDir $f)
        }

        $origRecord = Get-Content -LiteralPath (Join-Path $tempDir 'decision-record.md') -Raw -Encoding UTF8

        # Case A: Missing required Table 4 section
        Set-Content -LiteralPath (Join-Path $tempDir 'decision-record.md') -Value ($origRecord.Replace('## 4. Combined decision cheat-sheet', '## 4. REMOVED')) -Encoding UTF8
        $caughtSection = $false
        $errA = ''
        try {
            Invoke-LabChecks -RootDir $tempDir -LinkBaseDir $PSScriptRoot | Out-Null
        } catch {
            $caughtSection = $true
            $errA = $_.Exception.Message
        }
        Assert-Check "Negative test A caught missing section ($errA)" $caughtSection

        # Case B: Broken relative Markdown link
        Set-Content -LiteralPath (Join-Path $tempDir 'decision-record.md') -Value ($origRecord + "`n[Broken](does-not-exist.md)`n") -Encoding UTF8
        $caughtLink = $false
        $errB = ''
        try {
            Invoke-LabChecks -RootDir $tempDir -LinkBaseDir $PSScriptRoot | Out-Null
        } catch {
            $caughtLink = $true
            $errB = $_.Exception.Message
        }
        Assert-Check "Negative test B caught broken link ($errB)" ($caughtLink -and $errB.Contains('does-not-exist.md'))

        Write-Output 'Negative self-test passed (expected failure detected cleanly).'
    } finally {
        if (Test-Path -LiteralPath $tempDir) {
            Remove-Item -LiteralPath $tempDir -Recurse -Force
        }
    }
} else {
    $script:PassCount = 0
    Invoke-LabChecks -RootDir $PSScriptRoot
    Write-Output "All $($script:PassCount) structural verification checks passed."
}
