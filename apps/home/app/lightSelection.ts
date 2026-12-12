import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Material } from "@babylonjs/core/Materials/material";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Light } from "@babylonjs/core/Lights/light";
import type { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";

export function enforceLightBudget(scene: Scene): void {
  const available = scene.getEngine().getCaps().maxTexturesImageUnits;
  const budget = Math.max(1, Math.min(12, (available || 16) - 4));
  for (const material of scene.materials) {
    if (material instanceof StandardMaterial) {
      if (material.maxSimultaneousLights > budget) {
        material.maxSimultaneousLights = budget;
      }
      // An old program can have incompatible morph/clip-plane inputs after a view
      // change. WebKit rejects that draw; wait for the matching program instead.
      material.allowShaderHotSwapping = false;
    }
  }
}

interface LightInfo {
  light: Light;
  order: number;
  typeRank: number;
  intensity: number;
  isLocal: boolean;
  isSpot: boolean;
  px: number;
  py: number;
  pz: number;
  range: number;
  dx: number;
  dy: number;
  dz: number;
  cosHalfAngle: number;
  invConeSpan: number;
}

function lightTypeRank(light: Light): number {
  if (light instanceof HemisphericLight) return 0;
  if (light instanceof DirectionalLight) return 1;
  if (light instanceof SpotLight) return 2;
  if (light instanceof PointLight) return 3;
  return 4;
}

/**
 * Spend each mesh's shader slots on nearby lights, not creation order.
 * Within the selected top-budget lights, sort canonically by light type so meshes
 * with the same (spotCount, pointCount) share compiled GLSL shader programs.
 */
export function prioritizeRoomLights(
  scene: Scene,
  nominalIntensity?: ReadonlyMap<Light, number>,
): void {
  const lightInfoMap = new Map<Light, LightInfo>();
  for (let i = 0; i < scene.lights.length; i++) {
    const light = scene.lights[i];
    if (!light) continue;
    const intensity = nominalIntensity?.get(light) ?? light.intensity;
    const isPoint = light instanceof PointLight;
    const isSpot = light instanceof SpotLight;
    let dx = 0,
      dy = -1,
      dz = 0,
      cosHalfAngle = 0,
      invConeSpan = 1;
    if (isSpot) {
      const len = light.direction.length() || 1;
      dx = light.direction.x / len;
      dy = light.direction.y / len;
      dz = light.direction.z / len;
      cosHalfAngle = Math.cos(light.angle / 2);
      invConeSpan = 1 / Math.max(1e-6, 1 - cosHalfAngle);
    }
    lightInfoMap.set(light, {
      light,
      order: i,
      typeRank: lightTypeRank(light),
      intensity,
      isLocal: isPoint || isSpot,
      isSpot,
      px: isPoint || isSpot ? light.position.x : 0,
      py: isPoint || isSpot ? light.position.y : 0,
      pz: isPoint || isSpot ? light.position.z : 0,
      range: isPoint || isSpot ? light.range : 0,
      dx,
      dy,
      dz,
      cosHalfAngle,
      invConeSpan,
    });
  }

  const scoreFor = (
    info: LightInfo | undefined,
    cx: number,
    cy: number,
    cz: number,
    min: Vector3,
    max: Vector3,
  ): number => {
    if (!info || info.intensity <= 0) return -1;
    if (!info.isLocal) return 1e6;
    // Check conservative AABB distance so large floors/walls intersecting a light's
    // range still receive that light even if their centre is further away.
    const bx = Math.max(min.x - info.px, 0, info.px - max.x);
    const by = Math.max(min.y - info.py, 0, info.py - max.y);
    const bz = Math.max(min.z - info.pz, 0, info.pz - max.z);
    const boxDistSq = bx * bx + by * by + bz * bz;
    const paddedRange = info.range + 0.05;
    if (boxDistSq >= paddedRange * paddedRange) return -2;

    const vx = cx - info.px;
    const vy = cy - info.py;
    const vz = cz - info.pz;
    const distSq = vx * vx + vy * vy + vz * vz;
    const distance = Math.sqrt(distSq);
    if (distance >= info.range) {
      // Intersects the AABB near its edge: score by closest box distance.
      const edgeDist = Math.sqrt(boxDistSq);
      const ratio = Math.min(1, edgeDist / info.range);
      const ratio2 = ratio * ratio;
      return (
        (info.intensity * 0.25 * Math.max(0.001, 1 - ratio2 * ratio2)) /
        Math.max(0.04, boxDistSq)
      );
    }
    let cone = 1;
    if (info.isSpot && distance > 0.001) {
      const alignment = (vx * info.dx + vy * info.dy + vz * info.dz) / distance;
      cone = Math.max(0, (alignment - info.cosHalfAngle) * info.invConeSpan);
      // A large mesh (wall, wardrobe, floor) can intersect a spotlight's cone
      // even when its centre falls outside the cone. Keep a small positive score
      // so it stays available without crowding out direct hits.
      if (cone === 0) return 1e-4;
    }
    const ratio = distance / info.range;
    const ratio2 = ratio * ratio;
    return Math.max(
      1e-4,
      (info.intensity * cone * Math.max(0, 1 - ratio2 * ratio2)) /
        Math.max(0.04, distSq),
    );
  };

  const scores = new Map<Light, number>();
  const allEnabledLights = scene.lights.filter((l) => l.isEnabled());

  for (const mesh of scene.meshes) {
    if (mesh.getTotalVertices() === 0 || !mesh.material) continue;
    const budget =
      mesh.material instanceof StandardMaterial
        ? mesh.material.maxSimultaneousLights
        : 12;
    const isDynamicPet = mesh.name.startsWith("pet/");
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    const centre = box.centerWorld;
    const cx = centre.x;
    const cy = centre.y;
    const cz = centre.z;

    const candidates = allEnabledLights;
    scores.clear();
    const inRange: Light[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const light = candidates[i];
      if (!light) continue;
      const info = lightInfoMap.get(light);
      const s = scoreFor(info, cx, cy, cz, box.minimumWorld, box.maximumWorld);
      scores.set(light, s);
      if (isDynamicPet) {
        if (s > -1) inRange.push(light);
      } else if (s > 0) {
        inRange.push(light);
      }
    }

    inRange.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
    const selected = inRange.slice(0, budget);
    // Canonical order by light type minimizes shader permutations without changing lighting.
    selected.sort((a, b) => {
      const ia = lightInfoMap.get(a);
      const ib = lightInfoMap.get(b);
      const diff = (ia?.typeRank ?? 4) - (ib?.typeRank ?? 4);
      return diff !== 0 ? diff : (ia?.order ?? 0) - (ib?.order ?? 0);
    });

    const sources = mesh.lightSources;
    let changed = selected.length !== sources.length;
    if (!changed) {
      for (let i = 0; i < selected.length; i++) {
        if (selected[i] !== sources[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      sources.splice(0, sources.length, ...selected);
      mesh.material.markAsDirty(Material.LightDirtyFlag);
    }
  }
}

export function withinLightRangeBounds(
  min: Vector3,
  max: Vector3,
  light: PointLight | SpotLight,
): boolean {
  const p = light.position;
  const dx = Math.max(min.x - p.x, 0, p.x - max.x);
  const dy = Math.max(min.y - p.y, 0, p.y - max.y);
  const dz = Math.max(min.z - p.z, 0, p.z - max.z);
  return dx * dx + dy * dy + dz * dz <= light.range * light.range;
}

/** A caster outside a light's range cannot shadow a receiver inside that range. */
export function withinLightRange(
  mesh: AbstractMesh,
  light: PointLight | SpotLight,
): boolean {
  mesh.computeWorldMatrix(true);
  const box = mesh.getBoundingInfo().boundingBox;
  return withinLightRangeBounds(box.minimumWorld, box.maximumWorld, light);
}
