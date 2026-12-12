#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 2 || ! "$1" =~ ^[A-Z0-9]{10}$ || ! "$2" =~ ^[A-Za-z0-9][A-Za-z0-9.-]+$ ]]; then
  printf 'Uso: %s ID_DA_EQUIPE IDENTIFICADOR_DO_APP\n' "$0" >&2
  exit 2
fi
command -v xcodebuild >/dev/null || { printf 'Execute em um Mac com Xcode.\n' >&2; exit 1; }
team="$1"
bundle="$2"
project_dir="$(cd "$(dirname "$0")" && pwd)"
output="$project_dir/Build"
mkdir -p "$output"
options="$(mktemp)"
trap 'rm -f "$options"' EXIT
cat > "$options" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>method</key><string>release-testing</string>
  <key>teamID</key><string>$team</string>
  <key>signingStyle</key><string>automatic</string>
  <key>destination</key><string>export</string>
</dict></plist>
PLIST
xcodebuild -project "$project_dir/Confere.xcodeproj" -scheme Confere -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$output/Confere.xcarchive" \
  -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle" archive
xcodebuild -exportArchive -archivePath "$output/Confere.xcarchive" -exportPath "$output/IPA" \
  -exportOptionsPlist "$options" -allowProvisioningUpdates
printf '\nArquivo exportado em %s/IPA\n' "$output"
