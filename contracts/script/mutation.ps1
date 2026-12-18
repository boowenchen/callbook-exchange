$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$env:Path = "$env:USERPROFILE\.foundry\bin;" + $env:Path
$utf8 = [Text.UTF8Encoding]::new($false)
$log = Join-Path $PSScriptRoot 'mutation.log'

function Write-MutationLog([string]$Line) {
    [IO.File]::AppendAllText($log, $Line + [Environment]::NewLine, $utf8)
    Write-Output $Line
}

function Invoke-MutationSuite {
    $oldPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $output = & forge test --match-contract '^(MarketTest|WrapperTest)$' --color never 2>&1
    $exit = $LASTEXITCODE
    $ErrorActionPreference = $oldPreference
    return @{ exitCode = $exit; report = ($output -join [Environment]::NewLine) }
}

# Five substantive mutants targeting I1 (conservation), I2/I3 (price & limit), I5 (max volume), and escrow funding safety.
$mutants = @(
    @('I1 independent floors (breaks lot conservation)', 'Orders', '_cum(quota, denominator, prefix)', 'FHE.asEuint64(0)', '_cum(quota, denominator, FHE.add(prefix, w))', '_cum(quota, denominator, w)'),
    @('I5 off-by-one clearing index k (breaks max volume & limit)', 'Clearing', 'FHE.sub(s.count, uint8(1))', 's.count'),
    @('I1/I2 wrong marginal denominator (breaks allocation conservation)', 'Orders', 'a.level - a.priority', 'a.level'),
    @('I4/I9 missing q>0 funding guard', 'Orders', 'FHE.and(FHE.gt(q, uint64(0)), FHE.gt(need, uint64(0)))', 'FHE.gt(need, uint64(0))'),
    @('I3/I4 refund from nominal need instead of actual escrow', 'Orders', 'FHE.sub(r.escrow, r.buy', 'FHE.sub(r.need, r.buy')
)

$clean = Invoke-MutationSuite
if ($clean.exitCode -ne 0) { throw $clean.report }
[IO.File]::WriteAllText($log, '', $utf8)
Write-MutationLog ('Baseline | ' + (($clean.report -split '\r?\n' | Where-Object { $_ -match '^Suite result:' }) -join ' ; '))

$killed = 0
foreach ($m in $mutants) {
    $path = (Resolve-Path -LiteralPath ('src/' + $m[1] + '.sol')).Path
    $original = [IO.File]::ReadAllBytes($path)
    $source = $utf8.GetString($original)
    for ($i = 2; $i -lt $m.Length; $i += 2) {
        if ([regex]::Matches($source, [regex]::Escape($m[$i])).Count -ne 1) {
            throw "Ambiguous mutant $($m[0])"
        }
        $source = $source.Replace($m[$i], $m[$i + 1])
    }
    try {
        [IO.File]::WriteAllText($path, $source, $utf8)
        $run = Invoke-MutationSuite
        $failures = @($run.report -split '\r?\n' | Where-Object { $_ -match '^\[FAIL' } | Select-Object -Unique)
        if ($run.exitCode -eq 0 -or !$failures.Count -or $run.report -notmatch 'Suite result: FAILED') {
            throw "Mutant survived: $($m[0])`n$($run.report)"
        }
        $killed++
        Write-MutationLog ("KILLED ($killed/$($mutants.Count)) | " + $m[0] + " | " + ($failures -join ' | '))
    } finally {
        [IO.File]::WriteAllBytes($path, $original)
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -ne [Convert]::ToBase64String($original)) {
            throw "Restore failed for $path"
        }
    }
}
Write-MutationLog "All $($mutants.Count)/$($mutants.Count) mutants killed and all source files restored byte-for-byte."
