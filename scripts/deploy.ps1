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
  $api = ([uri](terraform output -raw api_url)).GetLeftPart([UriPartial]::Authority)
} finally { Pop-Location }

if (-not $SkipSite) {
  # Deploy a copy of the site with the API origin in config.js and in the
  # Content-Security-Policy, so the committed files stay environment-free.
  $out = Join-Path $root "dist"
  $copy = Join-Path $out "site"
  if (Test-Path $copy) { Remove-Item -Recurse -Force $copy }
  New-Item -ItemType Directory -Force $out | Out-Null
  Copy-Item -Recurse (Join-Path $root "site") $copy
  $config = Join-Path $copy "config.js"
  (Get-Content -Raw $config).Replace("__API_ORIGIN__", $api) | Set-Content -NoNewline -Encoding utf8 $config
  $hosting = Get-Content -Raw (Join-Path $root "firebase.json") | ConvertFrom-Json
  $hosting.hosting | Add-Member -NotePropertyName site -NotePropertyValue $site -Force
  $json = ($hosting | ConvertTo-Json -Depth 20).Replace("__API_ORIGIN__", $api)
  $json | Set-Content -Encoding utf8 (Join-Path $out "firebase.json")
  Push-Location $out
  try {
    npx --yes firebase-tools@14 deploy --only "hosting:$site" --project $Project --config firebase.json
    if ($LASTEXITCODE -ne 0) { throw "site deploy failed" }
  } finally { Pop-Location }
}
Write-Host "Deployed $image"
