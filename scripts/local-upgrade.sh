# Sourced by test-local.sh for local signed-APK upgrade tests only.
PREVIOUS=${PREVIOUS:-}
export GITHUB_REPOSITORY=yintamaa/moki-xiaoci
export BUILD_TOOLS_VERSION=34.0.0
set -euo pipefail
current=$(awk -F '"' '/versionName = / {print $2}' android/app/build.gradle.kts)
versions=("$current")
if [[ -n "$PREVIOUS" ]]; then versions+=("$PREVIOUS"); fi
for version in "${versions[@]}"; do
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  tag="android-v$version"
  dir="$RUNNER_TEMP/$tag"
  gh release download "$tag" -R "$GITHUB_REPOSITORY" -D "$dir" -p life-agent.apk -p life-agent.apk.sha256 -p android.json
  cert=$(cat android/release-cert.sha256)
  scripts/android-verify.sh "$dir/life-agent.apk" "$version" "$cert"
  sha=$(sha256sum "$dir/life-agent.apk" | cut -d ' ' -f1)
  test "$(cat "$dir/life-agent.apk.sha256")" = "$sha  life-agent.apk"
  commit=$(gh api "repos/$GITHUB_REPOSITORY/commits/$tag" --jq .sha)
  # The signed 0.6.4 manifest predates the repository history rewrite.
  # Accept that exact source only after comparing both Git trees.
  if [[ "$version" == 0.6.4 && "$commit" == 00bb40a1d5d7317cc784d8819e133d78ada88fb3 ]]; then
    original=7387c161680c2ebb5aecd5c79edb5f15460895f2
    tree=$(gh api "repos/$GITHUB_REPOSITORY/git/commits/$commit" --jq .tree.sha)
    test "$tree" = e5f1d76a21c4e7d8033dafe6c279091438c6d2e5
    test "$tree" = "$(gh api "repos/$GITHUB_REPOSITORY/git/commits/$original" --jq .tree.sha)"
    commit=$original
  fi
  jq -e --arg v "$version" --arg c "$cert" --arg h "$sha" --arg ref "$commit" \
    '.name=="life-agent.apk" and .version==$v and .sha256==$h and .certificate_sha256==$c and .commit==$ref' "$dir/android.json"
done
if [[ -n "$PREVIOUS" ]]; then
  jq -e -s '.[0].version_code < .[1].version_code' "$RUNNER_TEMP/android-v$PREVIOUS/android.json" "$RUNNER_TEMP/android-v$current/android.json"
fi
export UPGRADE_FROM="$PREVIOUS" UPGRADE_TO="$current"
