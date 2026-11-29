#!/bin/sh
# The local build plugin for the Deploy Fitness iOS workflow's `eas build --local`,
# which runs the path in EAS_LOCAL_BUILD_PLUGIN_PATH instead of fetching the plugin
# with npx. Before any build code runs, it records the version, build number and
# commit the EAS CLI's job names, which the archive must match. It then starts the
# pinned plugin the workflow installed under $RUNNER_TEMP without the Expo token:
# the plugin needs only the job the EAS CLI passes it, so the install, prebuild,
# CocoaPods and Xcode steps it runs don't receive the token in their environment.
set -eu
env -u EXPO_TOKEN node "$(dirname "$0")/release-ios.mjs" record-build-job --sha "$RELEASE_SHA" \
  --out "$RUNNER_TEMP/build-job.json"
exec env -u EXPO_TOKEN node "$RUNNER_TEMP/eas-plugin/node_modules/eas-cli-local-build-plugin/bin/run"
