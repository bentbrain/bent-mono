import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import {
  WALLS,
  ZONES,
  ENTRY_RECESS,
  wallBounds,
  type Wall,
  type Rect,
} from "./plan";
export const HEIGHT_SCALE = 60.72 / (48 * Math.sqrt(1.5));
export const CAMERA_LAYER = 1,
  SHADOW_LAYER = 2;
export interface WallPart {
  mesh: Mesh;
  wall: Wall;
  low: number;
  high: number;
}
export interface Shell {
  walls: WallPart[];
  casters: Mesh[];
  grids: Mesh[];
  meshes: Mesh[];
}
export function makeShell(scene: Scene): Shell {
  const materials = new Map<string, StandardMaterial>(),
    walls: WallPart[] = [],
    casters: Mesh[] = [],
    grids: Mesh[] = [],
    meshes: Mesh[] = [];
  function material(color: string): StandardMaterial {
    const existing = materials.get(color);
    if (existing) return existing;
    const m = new StandardMaterial(color, scene);
    m.diffuseColor = Color3.FromHexString(color);
    m.specularColor = Color3.Black();
    m.maxSimultaneousLights = 12;
    m.allowShaderHotSwapping = false;
    materials.set(color, m);
    return m;
  }
  function box(
    name: string,
    r: Rect,
    bottom: number,
    top: number,
    color: string,
  ): Mesh {
    const mesh = CreateBox(
      name,
      { width: r.w, depth: r.d, height: (top - bottom) * HEIGHT_SCALE },
      scene,
    );
    mesh.position.set(
      r.x + r.w / 2,
      ((top + bottom) * HEIGHT_SCALE) / 2,
      r.z + r.d / 2,
    );
    mesh.material = material(color);
    mesh.receiveShadows = true;
    mesh.layerMask = CAMERA_LAYER;
    meshes.push(mesh);
    return mesh;
  }
  const floors = new Map<string, Mesh[]>();
  const frameShadows: Mesh[] = [];
  for (const zone of ZONES) {
    box(`slab-${zone.id}`, zone, -0.12, -0.015, "#8b958c");
    const step =
      zone.material === "oak"
        ? 0.18
        : zone.material === "tile"
          ? 0.3
          : zone.material === "carpet"
            ? 0.5
            : 0.6;
    const width = zone.material === "oak" ? 1.8 : step;
    const gap = zone.material === "carpet" ? 0 : 0.006;
    for (let z = 0, row = 0; z < zone.d - 0.001; z += step, row++)
      for (let x = 0, col = 0; x < zone.w - 0.001; x += width, col++) {
        const colors =
          zone.material === "oak"
            ? ["#ac805d", "#b68a64", "#bd946f"]
            : zone.material === "tile"
              ? ["#515954", "#626865"]
              : zone.material === "carpet"
                ? ["#7d8479", "#7f857b", "#7c8278", "#7e847a"]
                : ["#b2b5a5", "#c7c8be"];
        const color = colors[(row * 7 + col * 3) % colors.length] ?? "#89908b";
        const mesh = box(
          "floor",
          {
            x: zone.x + x + gap,
            z: zone.z + z + gap,
            w: Math.min(width, zone.w - x) - gap * 2,
            d: Math.min(step, zone.d - z) - gap * 2,
          },
          -0.02,
          0,
          color,
        );
        const group = floors.get(color) ?? [];
        group.push(mesh);
        floors.set(color, group);
      }
    // The covered balcony uses the same estimated 2.7 m soffit as the interior.
    // All roofs remain shadow-only, including in full-wall view.
    {
      const roof = box(`ceiling-shadow-${zone.id}`, zone, 2.7, 2.78, "#ffffff");
      roof.layerMask = SHADOW_LAYER;
      casters.push(roof);
    }
    const lines: Vector3[][] = [];
    for (let x = 0.25; x < zone.w; x += 0.25)
      lines.push([
        new Vector3(zone.x + x, 0.006, zone.z),
        new Vector3(zone.x + x, 0.006, zone.z + zone.d),
      ]);
    for (let z = 0.25; z < zone.d; z += 0.25)
      lines.push([
        new Vector3(zone.x, 0.006, zone.z + z),
        new Vector3(zone.x + zone.w, 0.006, zone.z + z),
      ]);
    const grid = CreateLineSystem("grid", { lines }, scene);
    grid.color = Color3.FromHexString("#ead39d");
    grids.push(grid);
    grid.setEnabled(false);
  }
  for (const [color, list] of floors) {
    const merged = Mesh.MergeMeshes(list, true, true);
    if (merged) {
      merged.name = "floor-" + color;
      merged.receiveShadows = true;
      meshes.push(merged);
    }
  }
  const glassMaterial = new StandardMaterial("glass", scene);
  glassMaterial.diffuseColor = Color3.FromHexString("#a8d6dd");
  glassMaterial.alpha = 0.12;
  glassMaterial.specularColor = new Color3(0.3, 0.3, 0.3);
  glassMaterial.backFaceCulling = false;
  glassMaterial.maxSimultaneousLights = 12;
  glassMaterial.allowShaderHotSwapping = false;
  for (const [index, w] of WALLS.entries()) {
    if (w.kind === "robe") continue;
    const vertical = Math.abs(w.b.x - w.a.x) < 0.01;
    const r = wallBounds(w);
    function part(low: number, high: number, color: string, cast = true) {
      const mesh = box(`wall-${index}`, r, low, high, color);
      walls.push({ mesh, wall: w, low, high });
      if (cast) {
        const shadow = mesh.clone(`wall-shadow-${index}`);
        shadow.layerMask = SHADOW_LAYER;
        casters.push(shadow);
      }
    }
    if (w.kind === "glass" || w.kind === "rail" || w.kind === "window") {
      const window = w.kind === "window",
        low = window ? 1.65 : 0,
        high = window ? 2.16 : w.kind === "rail" ? 1.05 : 2.42;
      if (window) {
        part(0, 1.65, "#e5e3dc");
        part(2.16, 2.7, "#f6f5ee");
      }
      const divisions = window ? 4 : w.kind === "glass" ? 3 : 4;
      const wallFrames: Mesh[] = [];
      for (let i = 0; i <= divisions; i++) {
        const p = {
          x: w.a.x + ((w.b.x - w.a.x) * i) / divisions,
          z: w.a.z + ((w.b.z - w.a.z) * i) / divisions,
        };
        const post = box(
          `frame-${index}`,
          { x: p.x - 0.018, z: p.z - 0.018, w: 0.036, d: 0.036 },
          low,
          high,
          "#303c3d",
        );
        wallFrames.push(post);
      }
      for (const height of [low, high]) {
        const rail = box(
          `rail-${index}`,
          { ...r, w: vertical ? 0.035 : r.w, d: vertical ? r.d : 0.035 },
          height - 0.015,
          height + 0.015,
          "#303c3d",
        );
        wallFrames.push(rail);
      }
      const frameLow = low - 0.015;
      const frameHigh = high + 0.015;
      const frameCenterY = ((frameLow + frameHigh) * HEIGHT_SCALE) / 2;
      for (const piece of wallFrames) piece.position.y -= frameCenterY;
      const mergedFrames = Mesh.MergeMeshes(wallFrames, true, true);
      if (mergedFrames) {
        mergedFrames.name = `frame-${index}`;
        mergedFrames.position.y = frameCenterY;
        mergedFrames.receiveShadows = true;
        mergedFrames.layerMask = CAMERA_LAYER;
        meshes.push(mergedFrames);
        walls.push({
          mesh: mergedFrames,
          wall: w,
          low: frameLow,
          high: frameHigh,
        });
        const shadow = mergedFrames.clone(`frame-shadow-${index}`);
        shadow.layerMask = SHADOW_LAYER;
        frameShadows.push(shadow);
      }
      const pane = box(
        `glass-${index}`,
        { ...r, w: vertical ? 0.008 : r.w, d: vertical ? r.d : 0.008 },
        low + 0.02,
        high - 0.02,
        "#a8d6dd",
      );
      pane.material = glassMaterial;
      walls.push({ mesh: pane, wall: w, low, high });
      continue;
    }
    if (w.kind === "closed-door") {
      part(0, 2.7, "#f6f5ee");
      const length = vertical ? r.d : r.w,
        leaves = w.leaves ?? 1;
      const faceX = r.x + r.w / 2 - w.normal.x * 0.069,
        faceZ = r.z + r.d / 2 - w.normal.z * 0.069;
      function detail(
        name: string,
        along: number,
        width: number,
        low: number,
        high: number,
        color: string,
        offset = 0,
      ) {
        const x = faceX + (vertical ? 0 : along) - w.normal.x * offset,
          z = faceZ + (vertical ? along : 0) - w.normal.z * offset;
        const panel = box(
          name,
          {
            x: x - (vertical ? 0.008 : width / 2),
            z: z - (vertical ? width / 2 : 0.008),
            w: vertical ? 0.016 : width,
            d: vertical ? width : 0.016,
          },
          low,
          high,
          color,
        );
        walls.push({ mesh: panel, wall: w, low, high });
      }
      for (let leaf = 0; leaf < leaves; leaf++) {
        const center = -length / 2 + ((leaf + 0.5) * length) / leaves;
        detail(
          `closed-door-${index}-${leaf}`,
          center,
          length / leaves - 0.025,
          0.04,
          2.35,
          "#303635",
        );
        const handle =
          leaves === 2
            ? leaf === 0
              ? length / leaves / 2 - 0.055
              : -length / leaves / 2 + 0.055
            : length / leaves / 2 - 0.075;
        detail(
          `door-handle-${index}-${leaf}`,
          center + handle,
          0.018,
          0.98,
          1.14,
          "#d9ddd4",
          0.025,
        );
      }
      continue;
    }
    const bath = w.a.z === 5.65 && w.a.x >= 6.3;
    part(0, 2.7, bath ? "#626865" : "#f6f5ee");
    if (bath) {
      const grouts: Mesh[] = [];
      for (let h = 0.3; h < 2.7; h += 0.3) {
        grouts.push(
          box(
            "bath-grout",
            { ...r, z: r.z - 0.009, d: 0.015 },
            h,
            h + 0.008,
            "#89908b",
          ),
        );
      }
      const groutLow = 0.3;
      const groutHigh = 2.7;
      const groutCenterY = ((groutLow + groutHigh) * HEIGHT_SCALE) / 2;
      for (const piece of grouts) piece.position.y -= groutCenterY;
      const mergedGrout = Mesh.MergeMeshes(grouts, true, true);
      if (mergedGrout) {
        mergedGrout.name = `bath-grout-${index}`;
        mergedGrout.position.y = groutCenterY;
        mergedGrout.receiveShadows = true;
        mergedGrout.layerMask = CAMERA_LAYER;
        meshes.push(mergedGrout);
        walls.push({
          mesh: mergedGrout,
          wall: w,
          low: groutLow,
          high: groutHigh,
        });
      }
    }
  }
  const doorZ = 7.075 + ENTRY_RECESS;
  const entryWall: Wall = {
    a: { x: 3.65, z: doorZ },
    b: { x: 4.6, z: doorZ },
    kind: "outer",
    normal: { x: 0, z: 1 },
  };
  function entryPart(
    name: string,
    r: Rect,
    low: number,
    high: number,
    color: string,
  ) {
    const mesh = box(name, r, low, high, color);
    walls.push({ mesh, wall: entryWall, low, high });
  }
  entryPart(
    "entry-door-rack-backing",
    { x: 3.66, z: doorZ - 0.0175, w: 0.93, d: 0.035 },
    0,
    2.05,
    "#e5e3d9",
  );
  entryPart(
    "entry-lintel",
    { x: 3.65, z: 7.1, w: 0.95, d: ENTRY_RECESS },
    2.05,
    2.7,
    "#f6f5ee",
  );
  for (const x of [3.65, 4.57])
    entryPart(
      "entry-jamb",
      { x, z: doorZ - 0.025, w: 0.03, d: 0.055 },
      0,
      2.1,
      "#e5e3dc",
    );
  entryPart(
    "entry-frame-top",
    { x: 3.65, z: doorZ - 0.025, w: 0.95, d: 0.055 },
    2.05,
    2.1,
    "#e5e3dc",
  );
  entryPart(
    "entry-handle",
    { x: 4.39, z: doorZ - 0.066, w: 0.13, d: 0.025 },
    0.97,
    1.0,
    "#a8b4b7",
  );
  entryPart(
    "entry-closer",
    { x: 3.79, z: doorZ - 0.07, w: 0.22, d: 0.035 },
    1.93,
    1.98,
    "#89908b",
  );
  if (frameShadows.length > 0) {
    const mergedFrameShadow = Mesh.MergeMeshes(frameShadows, true, true);
    if (mergedFrameShadow) {
      mergedFrameShadow.name = "frame-shadow-merged";
      mergedFrameShadow.layerMask = SHADOW_LAYER;
      casters.push(mergedFrameShadow);
    }
  }
  return { walls, casters, grids, meshes };
}
