import { describe, expect, test } from "bun:test";
import { separateSharedBuildFiles } from "../modules/workout-activity/build-files";

describe("shared Swift sources", () => {
  test("each target's build phase gets its own build file for a shared source", () => {
    const buildFiles: Record<string, unknown> = {
      shared: { isa: "PBXBuildFile", fileRef: "palette" },
      shared_comment: "FitnessPalette.swift in Sources",
      own: { isa: "PBXBuildFile", fileRef: "app" },
      own_comment: "FitnessWatchApp.swift in Sources",
    };
    const extension = { files: [{ value: "shared", comment: "FitnessPalette.swift in Sources" }] };
    const watch = {
      files: [
        { value: "own", comment: "FitnessWatchApp.swift in Sources" },
        { value: "shared", comment: "FitnessPalette.swift in Sources" },
      ],
    };
    let next = 0;
    const project = {
      hash: { project: { objects: { PBXSourcesBuildPhase: { extension, extension_comment: "Sources", watch } } } },
      pbxBuildFileSection: () => buildFiles,
      generateUuid: () => `new${(next += 1)}`,
    };
    separateSharedBuildFiles(project, watch);
    expect(watch.files.map((item) => item.value)).toEqual(["own", "new1"]);
    expect(extension.files.map((item) => item.value)).toEqual(["shared"]);
    expect(buildFiles.new1).toEqual({ isa: "PBXBuildFile", fileRef: "palette" });
    expect(buildFiles.new1_comment).toBe("FitnessPalette.swift in Sources");
  });
});
