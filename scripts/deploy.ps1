# Builds the API image, applies Terraform, and deploys the website.
# Usage: ./scripts/deploy.ps1 -Project applytally-prod [-Region us-central1] [-SkipSite]
param(
  [Parameter(Mandatory = $true)][string]$Project,
  [string]$Region = "us-central1",
  [switch]$SkipSite
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$sha = (git -C $root rev-parse --short=12 HEAD).Trim()
if ((git -C $root status --porcelain) -ne $null) { throw "Commit your changes first; images are tagged by commit." }
$image = "$Region-docker.pkg.dev/$Project/applytally/api:$sha"

gcloud auth configure-docker "$Region-docker.pkg.dev" --quiet
docker build -t $image $root
if ($LASTEXITCODE -ne 0) { throw "docker build failed" }
docker push $image
if ($LASTEXITCODE -ne 0) { throw "docker push failed" }

Push-Location (Join-Path $root "infra/terraform")
try {
  terraform apply -var "image=$image"
  if ($LASTEXITCODE -ne 0) { throw "terraform apply failed" }
  $site = terraform output -raw hosting_site
} finally { Pop-Location }

if (-not $SkipSite) {
  Push-Location $root
  try {
    npx --yes firebase-tools@14 deploy --only "hosting:$site" --project $Project
    if ($LASTEXITCODE -ne 0) { throw "site deploy failed" }
  } finally { Pop-Location }
}
Write-Host "Deployed $image"
