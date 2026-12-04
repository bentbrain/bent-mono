// Native settings for the workout Live Activity and the Today widget: the
// app's Live Activities Info.plist key, and a widget extension target that
// compiles the Swift in this module's ios/Extension and ios/Shared folders
// where they are, so the generated project holds only the extension's
// Info.plist and entitlements. ActivityKit passes the activity's content to
// the extension directly. The Today widget reads the snapshot the app writes
// to their shared App Group, `group.` followed by the app's bundle ID, which
// both Info.plists name under `FitnessAppGroup`.
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");
const { separateSharedSources } = require("./build-files");
const { withWatchTarget } = require("./watch-target");

const targetName = "WorkoutActivityExtension";
const sources = [
  "Extension/WorkoutActivityWidget.swift",
  "Extension/TodayWidget.swift",
  "Extension/WidgetKet.swift",
  "Shared/WorkoutActivityAttributes.swift",
  "Shared/TodaySnapshot.swift",
  "Shared/FitnessPalette.swift",
];
const ketExpressions = ["default", "nudge", "focus", "rest", "wink", "celebrate"];
const ketResources = ketExpressions.flatMap((expression) => [
  `ket-${expression}.png`,
  `ket-${expression}-dark.png`,
  `ket-${expression}-template.png`,
]);
const deploymentTarget = "16.4";
const appGroupsKey = "com.apple.security.application-groups";
const entitlementsFile = `${targetName}.entitlements`;

/** The extension's bundle ID: the app's, followed by `.workout-activity`. */
function extensionBundleId(config) {
  const app = config.ios?.bundleIdentifier;
  if (!app) throw new Error("workout-activity needs ios.bundleIdentifier.");
  return `${app}.workout-activity`;
}

/** The App Group the app and the extension share: `group.` followed by the app's bundle ID. */
function appGroup(config) {
  const app = config.ios?.bundleIdentifier;
  if (!app) throw new Error("workout-activity needs ios.bundleIdentifier.");
  return `group.${app}`;
}

/** The extension's entitlements: the shared App Group only. */
function entitlementsPlist(group) {
  const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>${appGroupsKey}</key>
  <array>
    <string>${escape(group)}</string>
  </array>
</dict>
</plist>
`;
}

/** The extension's Info.plist, with the app's version and build number and the App Group. */
function infoPlist(version, buildNumber, group) {
  const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>Workout</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>${escape(version)}</string>
  <key>CFBundleVersion</key>
  <string>${escape(buildNumber)}</string>
  <key>FitnessAppGroup</key>
  <string>${escape(group)}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.widgetkit-extension</string>
  </dict>
</dict>
</plist>
`;
}

/** The build phase of `type` on the target, if it has one. */
function buildPhase(project, type, targetUuid, comment) {
  const section = project.hash.project.objects[type];
  const target = project.pbxNativeTargetSection()[targetUuid];
  const phase = target?.buildPhases?.find((item) => (!comment || item.comment === comment) && section?.[item.value]);
  return phase ? section[phase.value] : undefined;
}

/** Removes unset "undefined" entries that the xcode package emits on file references. */
function cleanFileRef(references, ref) {
  const entry = references[ref];
  if (entry && typeof entry === "object")
    for (const key of Object.keys(entry)) if (entry[key] === undefined || entry[key] === "undefined") delete entry[key];
}

/** Ensures every Ket resource is registered on an already-created extension target. */
function ensureExtensionResources(project, targetUuid) {
  const groupKey = project.findPBXGroupKey({ name: targetName });
  const group = groupKey ? project.getPBXGroupByKey(groupKey) : undefined;
  const resources = buildPhase(project, "PBXResourcesBuildPhase", targetUuid, "Resources");
  if (!group || !resources) return;
  const references = project.pbxFileReferenceSection();
  const buildFiles = project.pbxBuildFileSection();
  const normalize = (value) => (typeof value === "string" ? value.replace(/^"|"$/g, "") : "");
  const groupRefsByPath = new Map();
  for (const child of group.children ?? []) {
    const ref = references[child.value];
    const filePath = normalize(ref?.path ?? ref?.name ?? child.comment);
    if (filePath) groupRefsByPath.set(filePath, child.value);
  }
  const bundledRefs = new Set((resources.files ?? []).map((item) => buildFiles[item.value]?.fileRef).filter(Boolean));
  for (const resource of ketResources) {
    let fileRef = groupRefsByPath.get(resource);
    if (!fileRef) {
      const added = project.addFile(resource, groupKey);
      if (!added) continue;
      fileRef = added.fileRef;
      cleanFileRef(references, fileRef);
    }
    if (!bundledRefs.has(fileRef)) {
      const buildFile = {
        uuid: project.generateUuid(),
        fileRef,
        basename: path.basename(resource),
        group: "Resources",
      };
      project.addToPbxBuildFileSection(buildFile);
      resources.files.push({ value: buildFile.uuid, comment: `${buildFile.basename} in Resources` });
      bundledRefs.add(fileRef);
    }
  }
}

/** Adds the extension target to the app's Xcode project, once. */
function addExtensionTarget(project, { bundleId, version, buildNumber, moduleDir, iosDir }) {
  const existingTargetUuid = project.findTargetKey(targetName);
  if (existingTargetUuid) {
    ensureExtensionResources(project, existingTargetUuid);
    return;
  }
  const groupDir = path.join(iosDir, targetName);
  const files = sources.map((file) =>
    path
      .relative(groupDir, path.join(moduleDir, "ios", file))
      .split(path.sep)
      .join("/"),
  );

  const settings = {
    PRODUCT_NAME: '"$(TARGET_NAME)"',
    PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
    INFOPLIST_FILE: `${targetName}/Info.plist`,
    CODE_SIGN_ENTITLEMENTS: `${targetName}/${entitlementsFile}`,
    GENERATE_INFOPLIST_FILE: "NO",
    MARKETING_VERSION: `"${version}"`,
    CURRENT_PROJECT_VERSION: `"${buildNumber}"`,
    IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget,
    TARGETED_DEVICE_FAMILY: '"1"',
    SWIFT_VERSION: "5.0",
    SKIP_INSTALL: "YES",
    APPLICATION_EXTENSION_API_ONLY: "YES",
    LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
  };
  const configurations = project.addXCConfigurationList(
    ["Debug", "Release"].map((name) => ({ name, isa: "XCBuildConfiguration", buildSettings: { ...settings } })),
    "Release",
    `Build configuration list for PBXNativeTarget "${targetName}"`,
  );

  const product = project.addProductFile(targetName, {
    basename: `${targetName}.appex`,
    group: "Embed Foundation Extensions",
    explicitFileType: "wrapper.app-extension",
    settings: { ATTRIBUTES: ["RemoveHeadersOnCopy"] },
    includeInIndex: 0,
    path: `${targetName}.appex`,
    sourceTree: "BUILT_PRODUCTS_DIR",
  });
  const target = {
    uuid: project.generateUuid(),
    pbxNativeTarget: {
      isa: "PBXNativeTarget",
      name: targetName,
      productName: targetName,
      productReference: product.fileRef,
      productType: '"com.apple.product-type.app-extension"',
      buildConfigurationList: configurations.uuid,
      buildPhases: [],
      buildRules: [],
      dependencies: [],
    },
  };
  project.addToPbxNativeTargetSection(target);
  project.addToPbxProjectSection(target);
  const attributes = project.pbxProjectSection()[project.getFirstProject().uuid].attributes;
  attributes.TargetAttributes = {
    ...(attributes.TargetAttributes ?? {}),
    [target.uuid]: { CreatedOnToolsVersion: "16.0" },
  };
  const app = project.getFirstTarget().uuid;
  project.addTargetDependency(app, [target.uuid]);

  // The extension's sources, in a group that points at this module.
  const group = project.addPbxGroup(
    [...files, ...ketResources, "Info.plist", entitlementsFile],
    targetName,
    targetName,
  );
  const main = project.getFirstProject().firstProject.mainGroup;
  project.addToPbxGroup(group.uuid, main);
  // The xcode package writes unset file properties as "undefined"; leave them out.
  const references = project.pbxFileReferenceSection();
  for (const ref of [product.fileRef, ...group.pbxGroup.children.map((child) => child.value)]) {
    const entry = references[ref];
    if (entry && typeof entry === "object")
      for (const key of Object.keys(entry))
        if (entry[key] === undefined || entry[key] === "undefined") delete entry[key];
  }
  const { buildPhase: compiled } = project.addBuildPhase(files, "PBXSourcesBuildPhase", "Sources", target.uuid);
  separateSharedSources(project, group.pbxGroup, compiled);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  project.addBuildPhase(ketResources, "PBXResourcesBuildPhase", "Resources", target.uuid);

  // The app embeds the extension in PlugIns.
  const embed = "Embed Foundation Extensions";
  if (!buildPhase(project, "PBXCopyFilesBuildPhase", app, embed))
    project.addBuildPhase([], "PBXCopyFilesBuildPhase", embed, app, "app_extension");
  const copy = buildPhase(project, "PBXCopyFilesBuildPhase", app, embed);
  project.addToPbxBuildFileSection(product);
  copy.files.push({ value: product.uuid, comment: `${product.basename} in ${embed}` });
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withWorkoutActivity(config) {
  const bundleId = extensionBundleId(config);
  const version = config.ios?.version ?? config.version ?? "1.0.0";
  const buildNumber = config.ios?.buildNumber ?? "1";
  const group = appGroup(config);

  config = withInfoPlist(config, (mod) => {
    mod.modResults.NSSupportsLiveActivities = true;
    mod.modResults.UIBackgroundModes = [...new Set([...(mod.modResults.UIBackgroundModes ?? []), "audio"])];
    mod.modResults.FitnessAppGroup = group;
    return mod;
  });

  // The app writes the widget's snapshot to the App Group's container.
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[appGroupsKey] = [group];
    return mod;
  });

  // EAS Build signs the extension with its own App Store profile, which
  // carries the App Group.
  const ios = config.extra?.eas?.build?.experimental?.ios ?? {};
  const extensions = (ios.appExtensions ?? []).filter((item) => item.targetName !== targetName);
  config.extra = {
    ...config.extra,
    eas: {
      ...config.extra?.eas,
      build: {
        ...config.extra?.eas?.build,
        experimental: {
          ...config.extra?.eas?.build?.experimental,
          ios: {
            ...ios,
            appExtensions: [
              ...extensions,
              { targetName, bundleIdentifier: bundleId, entitlements: { [appGroupsKey]: [group] } },
            ],
          },
        },
      },
    },
  };

  config = withDangerousMod(config, [
    "ios",
    async (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, targetName);
      fs.mkdirSync(dir, { recursive: true });
      for (const resource of ketResources) {
        const source = require.resolve(`@bent/fitness-contracts/ket-assets/${resource}`);
        fs.copyFileSync(source, path.join(dir, resource));
      }
      fs.writeFileSync(path.join(dir, "Info.plist"), infoPlist(version, buildNumber, group));
      fs.writeFileSync(path.join(dir, entitlementsFile), entitlementsPlist(group));
      return mod;
    },
  ]);

  config = withXcodeProject(config, (mod) => {
    addExtensionTarget(mod.modResults, {
      bundleId,
      version,
      buildNumber,
      moduleDir: __dirname,
      iosDir: mod.modRequest.platformProjectRoot,
    });
    return mod;
  });
  return withWatchTarget(config, ketExpressions);
}

module.exports = withWorkoutActivity;
module.exports.extensionBundleId = extensionBundleId;
module.exports.appGroup = appGroup;
module.exports.targetName = targetName;
