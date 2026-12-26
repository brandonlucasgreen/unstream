#!/usr/bin/env bash
#
# Compile the Apple app for macOS and iOS and run its tests: `npm run verify:mac`.
#
# This is the only check that compiles Swift, and nothing runs it for you. It replaced a
# GitHub Actions job (mac-build.yml) that kept failing because GitHub had no Mac runner free.
# It isn't a self-hosted runner because this repo is public: a stranger's pull request could
# then run code on the Mac.
#
# It never archives, signs, notarizes or uploads. Releases stay manual.

set -euo pipefail

cd "$(dirname "$0")/../apps/mac"

for tool in xcodebuild xcodegen; do
  if ! command -v "$tool" >/dev/null; then
    echo "verify:mac needs $tool. It runs on a Mac with Xcode 26+ and XcodeGen (brew install xcodegen)." >&2
    exit 2
  fi
done

# The app uses Swift 6.2 features (nonisolated deinit in GlobalHotkeyManager.swift). An older
# Xcode fails with hundreds of lines that don't say so.
xcode_version=$(xcodebuild -version)
xcode_major=$(sed -nE 's/^Xcode ([0-9]+).*/\1/p' <<<"$xcode_version")
if [ "${xcode_major:-0}" -lt 26 ]; then
  echo "verify:mac needs Xcode 26 or newer; found: $xcode_version" >&2
  exit 2
fi

# project.yml is the source of truth and the committed .xcodeproj is generated from it, so
# build what project.yml says even if nobody regenerated the project.
xcodegen generate

# Build output stays in this checkout (gitignored), so worktrees don't share or clobber it.
build() {
  xcodebuild -quiet \
    -project Unstream.xcodeproj \
    -scheme Unstream \
    -configuration Debug \
    -derivedDataPath build/verify \
    CODE_SIGNING_ALLOWED=NO \
    "$@"
}

echo "==> Build and test (macOS)"
build -destination 'platform=macOS' test

# The platforms diverge through `#if os(...)` and XcodeGen destinationFilters, so a macOS
# build proves nothing about iOS.
echo "==> Build (iOS Simulator)"
build -destination 'generic/platform=iOS Simulator' build

if ! git diff --quiet -- Unstream.xcodeproj; then
  echo "Note: Unstream.xcodeproj has uncommitted changes. If XcodeGen just made them, commit them with your change."
fi

echo "verify:mac passed"
