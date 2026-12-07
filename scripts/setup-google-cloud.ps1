param(
  [string]$ProjectId = "hishob-4b548",
  [string]$Region = "us-central1"
)

$ErrorActionPreference = "Continue"

Write-Host "=====================================================================" -ForegroundColor Cyan
Write-Host "  Firebase + Google Drive + Google Cloud Unified Setup ($ProjectId)" -ForegroundColor Cyan
Write-Host "=====================================================================" -ForegroundColor Cyan
Write-Host ""

if (Get-Command gcloud -ErrorAction SilentlyContinue) {
  Write-Host "[1/4] Setting active Google Cloud Project: $ProjectId" -ForegroundColor Yellow
  gcloud config set project $ProjectId

  Write-Host "[2/4] Enabling Google Drive API, Cloud Functions, Cloud Build, Firestore, App Check, Secret Manager..." -ForegroundColor Yellow
  gcloud services enable `
    drive.googleapis.com `
    cloudfunctions.googleapis.com `
    cloudbuild.googleapis.com `
    run.googleapis.com `
    firestore.googleapis.com `
    firebaseappcheck.googleapis.com `
    secretmanager.googleapis.com
  Write-Host "  [OK] Required Google Cloud and Google Drive APIs enabled!" -ForegroundColor Green
} else {
  Write-Host "[INFO] gcloud CLI not found. Enable these APIs manually in Google Cloud Console:" -ForegroundColor Yellow
  Write-Host "  https://console.cloud.google.com/apis/library/drive.googleapis.com?project=$ProjectId"
  Write-Host "  https://console.cloud.google.com/apis/credentials?project=$ProjectId"
}

if (Get-Command firebase -ErrorAction SilentlyContinue) {
  Write-Host "[3/4] Deploying Firestore Rules (Spark + Blaze compatible)..." -ForegroundColor Yellow
  firebase use $ProjectId
  firebase deploy --only firestore:rules
  Write-Host "  [OK] Firestore Rules deployed!" -ForegroundColor Green

  $depFn = Read-Host "[4/4] Deploy Google Cloud Functions v2 (Blaze plan required)? (Y/N)"
  if ($depFn -match "^[Yy]$") {
    firebase deploy --only functions
    Write-Host "  [OK] Cloud Functions deployed!" -ForegroundColor Green
  } else {
    Write-Host "  [SKIP] Functions deploy skipped (App runs 100% on Spark free plan too!)." -ForegroundColor Yellow
  }
} else {
  Write-Host "[INFO] Firebase CLI not installed. Install with: npm install -g firebase-tools" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "NEXT: Create OAuth 2.0 Web Client ID for Google Drive Backup at:" -ForegroundColor Cyan
Write-Host "  https://console.cloud.google.com/apis/credentials?project=$ProjectId" -ForegroundColor White
Write-Host "Add your live app URL to 'Authorized JavaScript origins', copy the Client ID, and paste it inside the app -> Cloud Setup!" -ForegroundColor Green
