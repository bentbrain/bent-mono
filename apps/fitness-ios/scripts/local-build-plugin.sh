#!/bin/sh
# The local build plugin for the Deploy Fitness iOS workflow's `eas build --local`,
# which runs the path in EAS_LOCAL_BUILD_PLUGIN_PATH instead of fetching the plugin
# with npx. It starts the pinned plugin the workflow installed under $RUNNER_TEMP
# without the Expo token: the plugin needs only the job the EAS CLI passes it, so
# the install, prebuild, CocoaPods and Xcode steps it runs never receive the token.
set -eu
exec env -u EXPO_TOKEN node "$RUNNER_TEMP/eas-plugin/node_modules/eas-cli-local-build-plugin/bin/run"
