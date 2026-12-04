#!/bin/sh
# The local build plugin path for the Deploy Fitness iOS workflow's `eas build --local`,
# which runs the path in EAS_LOCAL_BUILD_PLUGIN_PATH instead of fetching the plugin
# with npx. It records the version, build number and commit the EAS CLI's job names,
# which the archive must match, and saves the job and the variables the EAS CLI
# passes, without the Expo token, to a private handoff file. It then exits, so the
# EAS CLI and its token exit too. The workflow's next step starts the locked plugin
# from that handoff: the install, prebuild, CocoaPods and Xcode steps it runs start
# after every process holding the token has ended.
set -eu
exec env -u EXPO_TOKEN node "$(dirname "$0")/release-ios.mjs" record-build-job --sha "$RELEASE_SHA" \
  --out "$RUNNER_TEMP/build-job.json" --handoff "$RUNNER_TEMP/build-handoff.json"
