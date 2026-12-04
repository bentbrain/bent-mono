/**
 * Lets a target compile a source another target already compiles. node-xcode
 * finds the existing file by its path, so the new target's group would list
 * the same file reference again and its Sources phase would reuse the other
 * target's build file. Xcode rejects a file in two groups and CocoaPods a
 * build file in two phases, so the file stays in the first target's group
 * and this target gets its own build file for it.
 */
function separateSharedSources(project, group, phase) {
  const objects = project.hash.project.objects;
  const entries = (section) => Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment"));

  const grouped = new Set(
    entries(objects.PBXGroup)
      .filter(([, other]) => other !== group)
      .flatMap(([, other]) => (other.children ?? []).map((child) => child.value)),
  );
  group.children = (group.children ?? []).filter((child) => !grouped.has(child.value));

  const buildFiles = project.pbxBuildFileSection();
  const compiled = new Set(
    entries(objects.PBXSourcesBuildPhase)
      .filter(([, other]) => other !== phase)
      .flatMap(([, other]) => (other.files ?? []).map((item) => item.value)),
  );
  phase.files = (phase.files ?? []).map((item) => {
    if (!compiled.has(item.value) || !buildFiles[item.value]) return item;
    const uuid = project.generateUuid();
    buildFiles[uuid] = { ...buildFiles[item.value] };
    buildFiles[`${uuid}_comment`] = buildFiles[`${item.value}_comment`];
    return { value: uuid, comment: item.comment };
  });
}

module.exports = { separateSharedSources };
