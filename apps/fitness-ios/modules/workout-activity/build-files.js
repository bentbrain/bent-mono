/**
 * Gives each target its own build file for a source it shares with another
 * target. node-xcode reuses the first target's build file for the same
 * path, and Xcode and CocoaPods reject a build file in two build phases.
 */
function separateSharedBuildFiles(project, phase) {
  const buildFiles = project.pbxBuildFileSection();
  const phases = project.hash.project.objects.PBXSourcesBuildPhase ?? {};
  const elsewhere = new Set(
    Object.entries(phases)
      .filter(([key, other]) => !key.endsWith("_comment") && other !== phase)
      .flatMap(([, other]) => (other.files ?? []).map((item) => item.value)),
  );
  phase.files = (phase.files ?? []).map((item) => {
    if (!elsewhere.has(item.value) || !buildFiles[item.value]) return item;
    const uuid = project.generateUuid();
    buildFiles[uuid] = { ...buildFiles[item.value] };
    buildFiles[`${uuid}_comment`] = buildFiles[`${item.value}_comment`];
    return { value: uuid, comment: item.comment };
  });
}

module.exports = { separateSharedBuildFiles };
