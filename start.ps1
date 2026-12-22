[CmdletBinding()]
param(
    [switch]$NoBuild,
    [switch]$OpenDocs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$BackendUrl = "http://127.0.0.1:8787"
$HealthUrl = "$BackendUrl/healthz"
$MaxAttempts = 30

function Write-Step {
    param([string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "The docker command was not found. Start Docker Desktop and reopen PowerShell."
}

Push-Location $PSScriptRoot
try {
    Write-Step "Checking Docker Desktop"
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Desktop is not running. Start it, wait until it is ready, and retry."
    }

    Write-Step "Starting the HackyBonobo backend"
    $ComposeArguments = @("compose", "up", "-d")
    if (-not $NoBuild) {
        $ComposeArguments += "--build"
    }
    & docker @ComposeArguments
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose failed with exit code $LASTEXITCODE."
    }

    Write-Step "Waiting for $HealthUrl"
    $Healthy = $false
    for ($Attempt = 1; $Attempt -le $MaxAttempts; $Attempt++) {
        try {
            $Response = Invoke-RestMethod -Uri $HealthUrl -Method Get -TimeoutSec 2
            if ($Response.status -eq "ok") {
                $Healthy = $true
                break
            }
        }
        catch {
            # The container may still be starting.
        }
        Write-Host "." -NoNewline
        Start-Sleep -Seconds 1
    }
    Write-Host

    if (-not $Healthy) {
        Write-Host "Backend logs:" -ForegroundColor Yellow
        & docker compose logs --tail 50 backend
        throw "The backend did not become healthy within $MaxAttempts seconds."
    }

    Write-Host "HackyBonobo is ready." -ForegroundColor Green
    Write-Host "Backend:    $BackendUrl"
    Write-Host "Swagger UI: $BackendUrl/docs"
    Write-Host "API token:  hackybonobo-poc-token"
    Write-Host ""
    Write-Host "Next: open brave://extensions, load the extension directory, then press Reload scripts."

    if ($OpenDocs) {
        Start-Process "$BackendUrl/docs"
    }
}
finally {
    Pop-Location
}
