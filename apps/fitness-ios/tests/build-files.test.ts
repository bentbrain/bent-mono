import { describe, expect, test } from "bun:test";
import { separateSharedSources } from "../modules/workout-activity/build-files";

describe("shared Swift sources", () => {
  test("a second target compiles a shared source from the first target's group with its own build file", () => {
    const buildFiles: Record<string, unknown> = {
      shared: { isa: "PBXBuildFile", fileRef: "palette" },
      shared_comment: "FitnessPalette.swift in Sources",
      own: { isa: "PBXBuildFile", fileRef: "app" },
      own_comment: "FitnessWatchApp.swift in Sources",
    };
    const extensionGroup = { children: [{ value: "palette", comment: "FitnessPalette.swift" }] };
    const watchGroup = {
      children: [
        { value: "app", comment: "FitnessWatchApp.swift" },
        { value: "palette", comment: "FitnessPalette.swift" },
      ],
    };
    const extensionSources = { files: [{ value: "shared", comment: "FitnessPalette.swift in Sources" }] };
    const watchSources = {
      files: [
        { value: "own", comment: "FitnessWatchApp.swift in Sources" },
        { value: "shared", comment: "FitnessPalette.swift in Sources" },
      ],
    };
    let next = 0;
    const project = {
      hash: {
        project: {
          objects: {
            PBXGroup: { extension: extensionGroup, extension_comment: "Extension", watch: watchGroup },
            PBXSourcesBuildPhase: { extension: extensionSources, extension_comment: "Sources", watch: watchSources },
          },
        },
      },
      pbxBuildFileSection: () => buildFiles,
      generateUuid: () => `new${(next += 1)}`,
    };
    separateSharedSources(project, watchGroup, watchSources);
    expect(watchGroup.children.map((child) => child.value)).toEqual(["app"]);
    expect(extensionGroup.children.map((child) => child.value)).toEqual(["palette"]);
    expect(watchSources.files.map((item) => item.value)).toEqual(["own", "new1"]);
    expect(extensionSources.files.map((item) => item.value)).toEqual(["shared"]);
    expect(buildFiles.new1).toEqual({ isa: "PBXBuildFile", fileRef: "palette" });
    expect(buildFiles.new1_comment).toBe("FitnessPalette.swift in Sources");
  });
});
