const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");
const { separateSharedSources } = require("./build-files");

const targetName = "FitnessWatch";
const assets = "Assets.xcassets";
const sourcePaths = [
  "FitnessWatchApp.swift",
  "WatchConnection.swift",
  "WorkoutSnapshot.swift",
  "RunAltimeter.swift",
  "RunCues.swift",
  "RunEffort.swift",
  "RunEffortView.swift",
  "RunElevation.swift",
  "RunProgress.swift",
  "RunRoute.swift",
  "RunSpeech.swift",
  "RunSplits.swift",
  "RunWeather.swift",
  "RunWorkout.swift",
  "RunWorkoutView.swift",
  "StrengthSessionState.swift",
  "StrengthWorkout.swift",
  "../Shared/FitnessPalette.swift",
];
const watchEntitlements = { "com.apple.developer.healthkit": true, "com.apple.developer.weatherkit": true };

function addWatchTarget(project, { appId, version, buildNumber, iosDir }) {
  if (project.pbxTargetByName(targetName)) return;
  const dir = path.join(iosDir, targetName);
  const sources = sourcePaths.map((file) => path.relative(dir, path.join(__dirname, "ios", "Watch", file)));
  const settings = {
    PRODUCT_NAME: '"$(TARGET_NAME)"',
    PRODUCT_BUNDLE_IDENTIFIER: `"${appId}.watchkitapp"`,
    CODE_SIGN_ENTITLEMENTS: `${targetName}/FitnessWatch.entitlements`,
    INFOPLIST_FILE: `${targetName}/Info.plist`,
    GENERATE_INFOPLIST_FILE: "NO",
    MARKETING_VERSION: `"${version}"`,
    CURRENT_PROJECT_VERSION: `"${buildNumber}"`,
    ASSETCATALOG_COMPILER_APPICON_NAME: "AppIcon",
    SDKROOT: "watchos",
    SUPPORTED_PLATFORMS: '"watchos watchsimulator"',
    WATCHOS_DEPLOYMENT_TARGET: "10.0",
    TARGETED_DEVICE_FAMILY: '"4"',
    SWIFT_VERSION: "5.0",
    SKIP_INSTALL: "YES",
    LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks"',
  };
  const configurations = project.addXCConfigurationList(
    ["Debug", "Release"].map((config) => ({
      name: config,
      isa: "XCBuildConfiguration",
      buildSettings: { ...settings },
    })),
    "Release",
    `Build configuration list for PBXNativeTarget "${targetName}"`,
  );
  const embed = "Embed Watch Content";
  const product = project.addProductFile(targetName, {
    group: embed,
    explicitFileType: "wrapper.application",
    settings: { ATTRIBUTES: ["RemoveHeadersOnCopy"] },
  });
  const target = {
    uuid: project.generateUuid(),
    pbxNativeTarget: {
      isa: "PBXNativeTarget",
      name: targetName,
      productName: targetName,
      productReference: product.fileRef,
      productType: '"com.apple.product-type.application"',
      buildConfigurationList: configurations.uuid,
      buildPhases: [],
      buildRules: [],
      dependencies: [],
    },
  };
  const root = project.getFirstProject().firstProject;
  const app = project.getFirstTarget().uuid;
  project.addToPbxNativeTargetSection(target);
  project.addToPbxProjectSection(target);
  root.attributes.TargetAttributes = {
    ...root.attributes.TargetAttributes,
    [target.uuid]: {
      CreatedOnToolsVersion: "26.6",
      SystemCapabilities: { "com.apple.HealthKit": { enabled: 1 } },
    },
  };
  // A fresh Expo project has neither of these sections. node-xcode
  // skips the dependency unless both exist, and Xcode cannot infer the
  // cross-platform dependency from the watch app's copy phase.
  project.hash.project.objects.PBXContainerItemProxy ??= {};
  project.hash.project.objects.PBXTargetDependency ??= {};
  project.addTargetDependency(app, [target.uuid]);

  const group = project.addPbxGroup([...sources, assets], targetName, targetName);
  project.addToPbxGroup(group.uuid, root.mainGroup);
  const refs = project.pbxFileReferenceSection();
  for (const ref of [product.fileRef, ...group.pbxGroup.children.map((child) => child.value)]) {
    const entry = refs[ref];
    for (const key of Object.keys(entry)) if (entry[key] === undefined || entry[key] === "undefined") delete entry[key];
  }
  const { buildPhase: compiled } = project.addBuildPhase(sources, "PBXSourcesBuildPhase", "Sources", target.uuid);
  separateSharedSources(project, group.pbxGroup, compiled);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  project.addBuildPhase([assets], "PBXResourcesBuildPhase", "Resources", target.uuid);

  const { buildPhase } = project.addBuildPhase(
    [],
    "PBXCopyFilesBuildPhase",
    embed,
    app,
    "watch2_app",
    '"$(CONTENTS_FOLDER_PATH)/Watch"',
  );
  project.addToPbxBuildFileSection(product);
  buildPhase.files.push({ value: product.uuid, comment: `${product.basename} in ${embed}` });
}

/** Adds the native companion and declares its bundle ID for EAS signing. */
function withWatchTarget(config, ketExpressions) {
  const appId = config.ios?.bundleIdentifier;
  if (!appId) throw new Error("Fitness Watch needs ios.bundleIdentifier.");
  const ios = config.extra.eas.build.experimental.ios;
  ios.appExtensions = [
    ...ios.appExtensions.filter((item) => item.targetName !== targetName),
    { targetName, bundleIdentifier: `${appId}.watchkitapp`, entitlements: watchEntitlements },
  ];
  config = withDangerousMod(config, [
    "ios",
    (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, targetName, assets);
      const icon = path.join(dir, "AppIcon.appiconset");
      const info = { author: "xcode", version: 1 };
      fs.mkdirSync(icon, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "..", "FitnessWatch.entitlements"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.developer.healthkit</key><true/><key>com.apple.developer.weatherkit</key><true/></dict></plist>
`,
      );
      // EAS writes the assigned App Store version and build number to this
      // file after prebuild, just as it does for the iPhone app.
      const escape = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      fs.writeFileSync(
        path.join(dir, "..", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>${escape(config.name)}</string>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key>
  <string>$(CURRENT_PROJECT_VERSION)</string>
  <key>NSHealthShareUsageDescription</key>
  <string>Fitness reads heart rate, energy, running distance, steps and running form during workouts, and accesses workouts, routes and effort scores to save your run.</string>
  <key>NSHealthUpdateUsageDescription</key>
  <string>Fitness saves strength workouts and runs to Apple Health, with their heart rate, energy, distance, steps, running power, speed and form, workout steps, recorded routes, weather and the effort you rate.</string>
  <key>NSMotionUsageDescription</key>
  <string>Fitness uses the barometer during a run to measure the height you climb.</string>
  <key>NSLocationWhenInUseUsageDescription</key>
  <string>Fitness uses your location during a run to record its route and the weather on Apple Watch.</string>
  <key>WKBackgroundModes</key>
  <array><string>workout-processing</string></array>
  <key>UIBackgroundModes</key>
  <array><string>audio</string><string>location</string></array>
  <key>WKApplication</key>
  <true/>
  <key>WKCompanionAppBundleIdentifier</key>
  <string>${escape(appId)}</string>
  <key>WKRunsIndependentlyOfCompanionApp</key>
  <false/>
  <key>WKSupportsLiveActivityLaunchAttributeTypes</key>
  <array/>
</dict>
</plist>
`,
      );
      fs.writeFileSync(path.join(dir, "Contents.json"), JSON.stringify({ info }));
      fs.writeFileSync(
        path.join(icon, "Contents.json"),
        JSON.stringify({
          info,
          images: [{ filename: "AppIcon.png", idiom: "universal", platform: "watchos", size: "1024x1024" }],
        }),
      );
      const watchIcon =
        typeof config.ios?.icon === "object" && config.ios.icon?.dark ? config.ios.icon.dark : config.icon;
      fs.copyFileSync(path.join(mod.modRequest.projectRoot, watchIcon), path.join(icon, "AppIcon.png"));
      const artwork = ketExpressions.flatMap((expression) => [
        { name: `ket-${expression}`, source: `ket-${expression}-dark.png` },
        { name: `ket-${expression}-watch`, source: `ket-${expression}-watch.png` },
      ]);
      for (const { name, source } of artwork) {
        const filename = `${name}.png`;
        const image = path.join(dir, `${name}.imageset`);
        fs.mkdirSync(image, { recursive: true });
        fs.writeFileSync(
          path.join(image, "Contents.json"),
          JSON.stringify({ info, images: [{ filename, idiom: "universal" }] }),
        );
        fs.copyFileSync(require.resolve(`@bent/fitness-contracts/ket-assets/${source}`), path.join(image, filename));
      }
      return mod;
    },
  ]);
  return withXcodeProject(config, (mod) => {
    addWatchTarget(mod.modResults, {
      appId,
      version: config.ios?.version ?? config.version ?? "1.0.0",
      buildNumber: config.ios?.buildNumber ?? "1",
      iosDir: mod.modRequest.platformProjectRoot,
    });
    return mod;
  });
}

module.exports = { withWatchTarget };
