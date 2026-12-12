import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import { Material } from "@babylonjs/core/Materials/material";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { MorphTarget } from "@babylonjs/core/Morph/morphTarget";
import { MorphTargetManager } from "@babylonjs/core/Morph/morphTargetManager";
import type { Scene } from "@babylonjs/core/scene";

const GLB_MAGIC = 0x46546c67;
const GLB_JSON_CHUNK = 0x4e4f534a;
const GLB_BIN_CHUNK = 0x004e4942;

const DYNAMIC_MATERIAL_TOKENS = [
  "finish-primary",
  "bedding-",
  "seat-pad",
  "mirror-silver",
  "mirror-back",
  "shower-glass",
  "screen-lit",
  "lamp-diffuser-",
  "lamp-bulb",
  "diffuser",
  "surface-#fff5d6",
  "textile-thread-",
  "#d6a36b",
] satisfies readonly string[];

const MUTABLE_INSTANCE_TOKENS = [
  "finish-primary",
  "bedding-",
  "mirror-silver",
  "screen-lit",
  "lamp-diffuser-",
  "lamp-bulb",
  "diffuser",
  "surface-#fff5d6",
] satisfies readonly string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function asNumberArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) return undefined;
    out.push(item);
  }
  return out;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

interface ParsedAccessor {
  bufferView?: number;
  byteOffset: number;
  componentType: number;
  count: number;
  type: string;
  sparse?: {
    count: number;
    indicesBufferView: number;
    indicesByteOffset: number;
    indicesComponentType: number;
    valuesBufferView: number;
    valuesByteOffset: number;
  };
}

interface ParsedBufferView {
  byteOffset: number;
  byteLength: number;
  byteStride: number;
}

interface ParsedMaterial {
  name: string;
  r: number;
  g: number;
  b: number;
  alpha: number;
  doubleSided: boolean;
}

interface ParsedPrimitive {
  positionAccessor: number;
  normalAccessor?: number;
  indicesAccessor?: number;
  materialIndex?: number;
  targets: Array<{ position?: number; normal?: number }>;
}

interface ParsedMesh {
  name: string;
  primitives: ParsedPrimitive[];
  targetNames: string[];
}

interface ParsedNode {
  name: string;
  mesh?: number;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  matrix?: number[];
  children: number[];
}

function componentCount(type: string): number {
  switch (type) {
    case "SCALAR":
      return 1;
    case "VEC2":
      return 2;
    case "VEC3":
      return 3;
    case "VEC4":
      return 4;
    default:
      throw new Error(`Unsupported glTF accessor type: ${type}`);
  }
}

function componentSize(componentType: number): number {
  switch (componentType) {
    case 5120:
    case 5121:
      return 1;
    case 5122:
    case 5123:
      return 2;
    case 5125:
    case 5126:
      return 4;
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`);
  }
}

function readFloatBuffer(
  bin: Uint8Array,
  byteOffset: number,
  componentType: number,
  count: number,
  stride: number,
  comps: number,
): Float32Array {
  const cSize = componentSize(componentType);
  const elemBytes = cSize * comps;
  const step = stride || elemBytes;
  if (
    componentType === 5126 &&
    step === elemBytes &&
    (bin.byteOffset + byteOffset) % 4 === 0
  ) {
    const slice = new Float32Array(
      bin.buffer,
      bin.byteOffset + byteOffset,
      count * comps,
    );
    return new Float32Array(slice);
  }
  const out = new Float32Array(count * comps);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < count; i++) {
    const base = byteOffset + i * step;
    for (let c = 0; c < comps; c++) {
      const p = base + c * cSize;
      let val = 0;
      if (componentType === 5126) val = view.getFloat32(p, true);
      else if (componentType === 5125) val = view.getUint32(p, true);
      else if (componentType === 5123) val = view.getUint16(p, true);
      else if (componentType === 5122) val = view.getInt16(p, true);
      else if (componentType === 5121) val = view.getUint8(p);
      else if (componentType === 5120) val = view.getInt8(p);
      out[i * comps + c] = val;
    }
  }
  return out;
}

function readAccessorFloats(
  accessors: readonly ParsedAccessor[],
  bufferViews: readonly ParsedBufferView[],
  bin: Uint8Array,
  index: number,
): Float32Array {
  const acc = accessors[index];
  if (!acc) throw new Error(`Missing glTF accessor ${index}`);
  const comps = componentCount(acc.type);
  let data: Float32Array;
  if (acc.bufferView !== undefined) {
    const bv = bufferViews[acc.bufferView];
    if (!bv) throw new Error(`Missing glTF bufferView ${acc.bufferView}`);
    data = readFloatBuffer(
      bin,
      bv.byteOffset + acc.byteOffset,
      acc.componentType,
      acc.count,
      bv.byteStride,
      comps,
    );
  } else {
    data = new Float32Array(acc.count * comps);
  }
  if (acc.sparse) {
    const sp = acc.sparse;
    const ibv = bufferViews[sp.indicesBufferView];
    const vbv = bufferViews[sp.valuesBufferView];
    if (!ibv || !vbv) throw new Error("Missing sparse accessor bufferView");
    const indices = readFloatBuffer(
      bin,
      ibv.byteOffset + sp.indicesByteOffset,
      sp.indicesComponentType,
      sp.count,
      ibv.byteStride,
      1,
    );
    const values = readFloatBuffer(
      bin,
      vbv.byteOffset + sp.valuesByteOffset,
      acc.componentType,
      sp.count,
      vbv.byteStride,
      comps,
    );
    for (let i = 0; i < sp.count; i++) {
      const target = indices[i] ?? 0;
      for (let c = 0; c < comps; c++) {
        data[target * comps + c] = values[i * comps + c] ?? 0;
      }
    }
  }
  return data;
}

function readIndices(
  accessors: readonly ParsedAccessor[],
  bufferViews: readonly ParsedBufferView[],
  bin: Uint8Array,
  index: number,
): Uint16Array | Uint32Array {
  const acc = accessors[index];
  if (!acc || acc.bufferView === undefined) {
    throw new Error(`Missing indices accessor ${index}`);
  }
  const bv = bufferViews[acc.bufferView];
  if (!bv) throw new Error(`Missing indices bufferView ${acc.bufferView}`);
  const offset = bv.byteOffset + acc.byteOffset;
  if (
    acc.componentType === 5123 &&
    (!bv.byteStride || bv.byteStride === 2) &&
    (bin.byteOffset + offset) % 2 === 0
  ) {
    return new Uint16Array(
      new Uint16Array(bin.buffer, bin.byteOffset + offset, acc.count),
    );
  }
  if (
    acc.componentType === 5125 &&
    (!bv.byteStride || bv.byteStride === 4) &&
    (bin.byteOffset + offset) % 4 === 0
  ) {
    return new Uint32Array(
      new Uint32Array(bin.buffer, bin.byteOffset + offset, acc.count),
    );
  }
  const raw = readAccessorFloats(accessors, bufferViews, bin, index);
  const out = new Uint32Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i] ?? 0;
  return out;
}

function parseGltfJson(raw: unknown): {
  accessors: ParsedAccessor[];
  bufferViews: ParsedBufferView[];
  materials: ParsedMaterial[];
  meshes: ParsedMesh[];
  nodes: ParsedNode[];
  rootIndices: number[];
} {
  if (!isRecord(raw)) throw new Error("Invalid glTF JSON root");

  const bufferViews: ParsedBufferView[] = [];
  if (Array.isArray(raw.bufferViews)) {
    for (const entry of raw.bufferViews) {
      if (!isRecord(entry)) continue;
      bufferViews.push({
        byteOffset: asNumber(entry.byteOffset) ?? 0,
        byteLength: asNumber(entry.byteLength) ?? 0,
        byteStride: asNumber(entry.byteStride) ?? 0,
      });
    }
  }

  const accessors: ParsedAccessor[] = [];
  if (Array.isArray(raw.accessors)) {
    for (const entry of raw.accessors) {
      if (!isRecord(entry)) continue;
      const componentType = asNumber(entry.componentType);
      const count = asNumber(entry.count);
      const type = asString(entry.type);
      if (componentType === undefined || count === undefined || !type) {
        throw new Error("Invalid glTF accessor");
      }
      const bv = asNumber(entry.bufferView);
      let sparse: ParsedAccessor["sparse"];
      if (isRecord(entry.sparse)) {
        const spCount = asNumber(entry.sparse.count);
        const spIdx = isRecord(entry.sparse.indices)
          ? entry.sparse.indices
          : undefined;
        const spVal = isRecord(entry.sparse.values)
          ? entry.sparse.values
          : undefined;
        const ibv = spIdx ? asNumber(spIdx.bufferView) : undefined;
        const ict = spIdx ? asNumber(spIdx.componentType) : undefined;
        const vbv = spVal ? asNumber(spVal.bufferView) : undefined;
        if (
          spCount !== undefined &&
          ibv !== undefined &&
          ict !== undefined &&
          vbv !== undefined
        ) {
          sparse = {
            count: spCount,
            indicesBufferView: ibv,
            indicesByteOffset: (spIdx && asNumber(spIdx.byteOffset)) ?? 0,
            indicesComponentType: ict,
            valuesBufferView: vbv,
            valuesByteOffset: (spVal && asNumber(spVal.byteOffset)) ?? 0,
          };
        }
      }
      accessors.push({
        ...(bv !== undefined ? { bufferView: bv } : {}),
        byteOffset: asNumber(entry.byteOffset) ?? 0,
        componentType,
        count,
        type,
        ...(sparse ? { sparse } : {}),
      });
    }
  }

  const materials: ParsedMaterial[] = [];
  if (Array.isArray(raw.materials)) {
    for (let i = 0; i < raw.materials.length; i++) {
      const entry = raw.materials[i];
      if (!isRecord(entry)) continue;
      const pbr = isRecord(entry.pbrMetallicRoughness)
        ? entry.pbrMetallicRoughness
        : undefined;
      const baseColor = pbr ? asNumberArray(pbr.baseColorFactor) : undefined;
      materials.push({
        name: asString(entry.name) ?? `material-${i}`,
        r: baseColor?.[0] ?? 1,
        g: baseColor?.[1] ?? 1,
        b: baseColor?.[2] ?? 1,
        alpha: baseColor?.[3] ?? 1,
        doubleSided: asBoolean(entry.doubleSided) ?? false,
      });
    }
  }

  const meshes: ParsedMesh[] = [];
  if (Array.isArray(raw.meshes)) {
    for (let i = 0; i < raw.meshes.length; i++) {
      const entry = raw.meshes[i];
      if (!isRecord(entry)) continue;
      const primitives: ParsedPrimitive[] = [];
      if (Array.isArray(entry.primitives)) {
        for (const prim of entry.primitives) {
          if (!isRecord(prim) || !isRecord(prim.attributes)) continue;
          const posAcc = asNumber(prim.attributes.POSITION);
          if (posAcc === undefined) continue;
          const nrmAcc = asNumber(prim.attributes.NORMAL);
          const idxAcc = asNumber(prim.indices);
          const matIdx = asNumber(prim.material);
          const targets: Array<{ position?: number; normal?: number }> = [];
          if (Array.isArray(prim.targets)) {
            for (const t of prim.targets) {
              if (!isRecord(t)) continue;
              const tp = asNumber(t.POSITION);
              const tn = asNumber(t.NORMAL);
              targets.push({
                ...(tp !== undefined ? { position: tp } : {}),
                ...(tn !== undefined ? { normal: tn } : {}),
              });
            }
          }
          primitives.push({
            positionAccessor: posAcc,
            ...(nrmAcc !== undefined ? { normalAccessor: nrmAcc } : {}),
            ...(idxAcc !== undefined ? { indicesAccessor: idxAcc } : {}),
            ...(matIdx !== undefined ? { materialIndex: matIdx } : {}),
            targets,
          });
        }
      }
      const targetNames: string[] = [];
      if (isRecord(entry.extras) && Array.isArray(entry.extras.targetNames)) {
        for (const tn of entry.extras.targetNames) {
          targetNames.push(asString(tn) ?? `target_${targetNames.length}`);
        }
      }
      meshes.push({
        name: asString(entry.name) ?? `mesh-${i}`,
        primitives,
        targetNames,
      });
    }
  }

  const nodes: ParsedNode[] = [];
  if (Array.isArray(raw.nodes)) {
    for (let i = 0; i < raw.nodes.length; i++) {
      const entry = raw.nodes[i];
      if (!isRecord(entry)) continue;
      const meshIdx = asNumber(entry.mesh);
      const translation = asNumberArray(entry.translation);
      const rotation = asNumberArray(entry.rotation);
      const scale = asNumberArray(entry.scale);
      const matrix = asNumberArray(entry.matrix);
      const children = asNumberArray(entry.children) ?? [];
      nodes.push({
        name: asString(entry.name) ?? `node-${i}`,
        ...(meshIdx !== undefined ? { mesh: meshIdx } : {}),
        ...(translation ? { translation } : {}),
        ...(rotation ? { rotation } : {}),
        ...(scale ? { scale } : {}),
        ...(matrix ? { matrix } : {}),
        children,
      });
    }
  }

  let rootIndices: number[] = [];
  const sceneIdx = asNumber(raw.scene) ?? 0;
  if (Array.isArray(raw.scenes)) {
    const active = raw.scenes[sceneIdx];
    if (isRecord(active)) {
      rootIndices = asNumberArray(active.nodes) ?? [];
    }
  }
  if (!rootIndices.length && nodes.length) {
    rootIndices = nodes.map((_, i) => i);
  }

  return { accessors, bufferViews, materials, meshes, nodes, rootIndices };
}

function isDynamicMaterialName(name: string): boolean {
  for (const token of DYNAMIC_MATERIAL_TOKENS) {
    if (name.includes(token)) return true;
  }
  return false;
}

function isMutableInstanceMaterial(name: string): boolean {
  for (const token of MUTABLE_INSTANCE_TOKENS) {
    if (name.includes(token)) return true;
  }
  return false;
}

/**
 * Multiply vertex colours into diffuseColor before StandardMaterial's LDR lighting clamp
 * so merged multi-colour meshes match separate per-material diffuseColor bit-for-bit.
 */
class VertexDiffuseColorPlugin extends MaterialPluginBase {
  constructor(material: StandardMaterial) {
    super(material, "VertexDiffuseColor", 200, undefined, true, true);
  }
  override getClassName(): string {
    return "VertexDiffuseColorPlugin";
  }
  override getCustomCode(
    shaderType: string,
  ): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return {
      "!baseColor\\.rgb\\s*\\*=\\s*vColor\\.rgb;":
        "diffuseColor *= vColor.rgb;",
    };
  }
}

function createStandardMaterial(
  name: string,
  r: number,
  g: number,
  b: number,
  alpha: number,
  doubleSided: boolean,
  scene: Scene,
): StandardMaterial {
  const mat = new StandardMaterial(name, scene);
  mat.diffuseColor = new Color3(r, g, b).toGammaSpace();
  mat.specularColor = Color3.Black();
  mat.maxSimultaneousLights = 12;
  mat.alpha = alpha;
  mat.backFaceCulling = !doubleSided;
  mat.allowShaderHotSwapping = false;
  return mat;
}

export interface InstantiatedModel {
  rootNodes: TransformNode[];
  meshes: Mesh[];
  ownedMaterials: StandardMaterial[];
  ownedMorphManagers: MorphTargetManager[];
  dispose: () => void;
}

interface TemplateMeshEntry {
  mesh: Mesh;
  nodeIndex: number;
  mutableMaterial: boolean;
  templateMaterial: StandardMaterial;
  morphTargets: Array<{
    name: string;
    positions: Float32Array;
    normals?: Float32Array;
  }>;
}

export class GlbModelTemplate {
  constructor(
    private readonly scene: Scene,
    private readonly nodes: readonly ParsedNode[],
    private readonly rootIndices: readonly number[],
    private readonly meshEntries: readonly TemplateMeshEntry[],
    private readonly templateMaterials: readonly StandardMaterial[],
  ) {}

  instantiate(id: string): InstantiatedModel {
    const nodeMap = new Map<number, TransformNode>();
    const rootNodes: TransformNode[] = [];

    const buildNode = (
      nodeIndex: number,
      parent: TransformNode | null,
    ): TransformNode | null => {
      const def = this.nodes[nodeIndex];
      if (!def) return null;
      const node = new TransformNode(`${id}/${def.name}`, this.scene);
      if (def.matrix && def.matrix.length === 16) {
        const m = Matrix.FromArray(def.matrix);
        const s = new Vector3();
        const r = new Quaternion();
        const t = new Vector3();
        m.decompose(s, r, t);
        node.position.copyFrom(t);
        node.rotationQuaternion = r;
        node.scaling.copyFrom(s);
      } else {
        if (def.translation && def.translation.length >= 3) {
          node.position.set(
            def.translation[0] ?? 0,
            def.translation[1] ?? 0,
            def.translation[2] ?? 0,
          );
        }
        if (def.rotation && def.rotation.length >= 4) {
          node.rotationQuaternion = new Quaternion(
            def.rotation[0] ?? 0,
            def.rotation[1] ?? 0,
            def.rotation[2] ?? 0,
            def.rotation[3] ?? 1,
          );
        }
        if (def.scale && def.scale.length >= 3) {
          node.scaling.set(
            def.scale[0] ?? 1,
            def.scale[1] ?? 1,
            def.scale[2] ?? 1,
          );
        }
      }
      if (parent) node.parent = parent;
      nodeMap.set(nodeIndex, node);
      for (const childIndex of def.children) {
        buildNode(childIndex, node);
      }
      return node;
    };

    for (const rootIdx of this.rootIndices) {
      const built = buildNode(rootIdx, null);
      if (built) rootNodes.push(built);
    }

    const meshes: Mesh[] = [];
    const ownedMaterials: StandardMaterial[] = [];
    const ownedMorphManagers: MorphTargetManager[] = [];
    const clonedMaterialMap = new Map<StandardMaterial, StandardMaterial>();

    for (const entry of this.meshEntries) {
      const parentNode = nodeMap.get(entry.nodeIndex) ?? rootNodes[0] ?? null;
      const cloned = entry.mesh.clone(
        `${id}/${entry.mesh.name}`,
        parentNode,
        true,
      );
      cloned.setEnabled(true);
      cloned.sideOrientation = Material.CounterClockWiseSideOrientation;
      cloned.receiveShadows = true;

      if (entry.mutableMaterial) {
        let mat = clonedMaterialMap.get(entry.templateMaterial);
        if (!mat) {
          mat = entry.templateMaterial.clone(
            `${id}/${entry.templateMaterial.name}`,
          );
          mat.maxSimultaneousLights =
            entry.templateMaterial.maxSimultaneousLights;
          mat.allowShaderHotSwapping = false;
          clonedMaterialMap.set(entry.templateMaterial, mat);
          ownedMaterials.push(mat);
        }
        cloned.material = mat;
      } else {
        cloned.material = entry.templateMaterial;
      }

      if (entry.morphTargets.length > 0) {
        const manager = new MorphTargetManager(this.scene);
        for (const t of entry.morphTargets) {
          const target = new MorphTarget(t.name, 0, this.scene);
          target.setPositions(t.positions);
          if (t.normals) target.setNormals(t.normals);
          manager.addTarget(target);
        }
        cloned.morphTargetManager = manager;
        ownedMorphManagers.push(manager);
      }

      meshes.push(cloned);
    }

    return {
      rootNodes,
      meshes,
      ownedMaterials,
      ownedMorphManagers,
      dispose: () => {
        for (const manager of ownedMorphManagers) manager.dispose();
        for (const mesh of meshes) mesh.dispose(true, false);
        for (const mat of ownedMaterials) mat.dispose();
        for (const node of nodeMap.values()) node.dispose();
      },
    };
  }

  dispose(): void {
    for (const entry of this.meshEntries) {
      entry.mesh.dispose(false, false);
    }
    for (const mat of this.templateMaterials) {
      mat.dispose();
    }
  }
}

export function loadGlbTemplate(
  bytes: Uint8Array,
  modelName: string,
  scene: Scene,
): GlbModelTemplate {
  if (bytes.byteLength < 20) {
    throw new Error(`GLB too short (${bytes.byteLength} bytes)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error(
      `Unsupported GLB header: magic=${magic}, version=${version}`,
    );
  }
  const jsonLength = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== GLB_JSON_CHUNK || 20 + jsonLength > bytes.byteLength) {
    throw new Error("Invalid GLB JSON chunk");
  }
  const jsonText = new TextDecoder().decode(
    bytes.subarray(20, 20 + jsonLength),
  );
  const parsed = parseGltfJson(JSON.parse(jsonText));

  const binHeaderStart = 20 + jsonLength;
  let bin: Uint8Array = new Uint8Array(0);
  if (binHeaderStart + 8 <= bytes.byteLength) {
    const binLength = view.getUint32(binHeaderStart, true);
    const binType = view.getUint32(binHeaderStart + 4, true);
    if (binType === GLB_BIN_CHUNK) {
      bin = bytes.subarray(
        binHeaderStart + 8,
        Math.min(bytes.byteLength, binHeaderStart + 8 + binLength),
      );
    }
  }

  const meshEntries: TemplateMeshEntry[] = [];
  const templateMaterials: StandardMaterial[] = [];
  const sharedSourceMaterials = new Map<number, StandardMaterial>();

  const getOrCreateMaterial = (
    matIndex: number | undefined,
  ): StandardMaterial => {
    const key = matIndex ?? -1;
    const existing = sharedSourceMaterials.get(key);
    if (existing) return existing;
    const def = matIndex !== undefined ? parsed.materials[matIndex] : undefined;
    const mat = createStandardMaterial(
      `${def?.name ?? `${modelName}-default`}-lit`,
      def?.r ?? 0.8,
      def?.g ?? 0.8,
      def?.b ?? 0.8,
      def?.alpha ?? 1,
      def?.doubleSided ?? false,
      scene,
    );
    sharedSourceMaterials.set(key, mat);
    templateMaterials.push(mat);
    return mat;
  };

  interface MergeCandidate {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint16Array | Uint32Array;
    gammaR: number;
    gammaG: number;
    gammaB: number;
    matName: string;
  }

  for (let nodeIndex = 0; nodeIndex < parsed.nodes.length; nodeIndex++) {
    const nodeDef = parsed.nodes[nodeIndex];
    if (!nodeDef || nodeDef.mesh === undefined) continue;
    const meshDef = parsed.meshes[nodeDef.mesh];
    if (!meshDef) continue;

    const singleSidedBatch: MergeCandidate[] = [];
    const doubleSidedBatch: MergeCandidate[] = [];

    for (
      let primIndex = 0;
      primIndex < meshDef.primitives.length;
      primIndex++
    ) {
      const prim = meshDef.primitives[primIndex];
      if (!prim) continue;

      const positions = readAccessorFloats(
        parsed.accessors,
        parsed.bufferViews,
        bin,
        prim.positionAccessor,
      );
      const normals =
        prim.normalAccessor !== undefined
          ? readAccessorFloats(
              parsed.accessors,
              parsed.bufferViews,
              bin,
              prim.normalAccessor,
            )
          : new Float32Array(positions.length);
      const indices =
        prim.indicesAccessor !== undefined
          ? readIndices(
              parsed.accessors,
              parsed.bufferViews,
              bin,
              prim.indicesAccessor,
            )
          : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);

      // Evaluate morph targets; skip attaching a MorphTargetManager when all deltas are zero.
      const morphTargets: TemplateMeshEntry["morphTargets"] = [];
      let hasActiveMorph = false;
      if (prim.targets.length > 0) {
        const rawTargets: Array<{
          name: string;
          posDelta: Float32Array;
          nrmDelta?: Float32Array;
        }> = [];
        for (let ti = 0; ti < prim.targets.length; ti++) {
          const t = prim.targets[ti];
          if (!t || t.position === undefined) continue;
          const posDelta = readAccessorFloats(
            parsed.accessors,
            parsed.bufferViews,
            bin,
            t.position,
          );
          for (let i = 0; i < posDelta.length; i++) {
            if (Math.abs(posDelta[i] ?? 0) > 1e-6) {
              hasActiveMorph = true;
              break;
            }
          }
          const nrmDelta =
            t.normal !== undefined
              ? readAccessorFloats(
                  parsed.accessors,
                  parsed.bufferViews,
                  bin,
                  t.normal,
                )
              : undefined;
          rawTargets.push({
            name: meshDef.targetNames[ti] ?? `target_${ti}`,
            posDelta,
            ...(nrmDelta ? { nrmDelta } : {}),
          });
        }
        if (hasActiveMorph) {
          for (const rt of rawTargets) {
            const absPos = new Float32Array(positions.length);
            for (let i = 0; i < positions.length; i++) {
              absPos[i] = (positions[i] ?? 0) + (rt.posDelta[i] ?? 0);
            }
            let absNrm: Float32Array | undefined;
            if (rt.nrmDelta) {
              absNrm = new Float32Array(normals.length);
              for (let i = 0; i < normals.length; i++) {
                absNrm[i] = (normals[i] ?? 0) + (rt.nrmDelta[i] ?? 0);
              }
            }
            morphTargets.push({
              name: rt.name,
              positions: absPos,
              ...(absNrm ? { normals: absNrm } : {}),
            });
          }
        }
      }

      const matDef =
        prim.materialIndex !== undefined
          ? parsed.materials[prim.materialIndex]
          : undefined;
      const matName = matDef?.name ?? `${modelName}-default`;
      const canMerge =
        !hasActiveMorph &&
        (matDef?.alpha ?? 1) >= 0.99 &&
        !isDynamicMaterialName(matName);

      if (canMerge) {
        const gamma = new Color3(
          matDef?.r ?? 0.8,
          matDef?.g ?? 0.8,
          matDef?.b ?? 0.8,
        ).toGammaSpace();
        const batch = matDef?.doubleSided ? doubleSidedBatch : singleSidedBatch;
        batch.push({
          positions,
          normals,
          indices,
          gammaR: gamma.r,
          gammaG: gamma.g,
          gammaB: gamma.b,
          matName,
        });
        continue;
      }

      const mat = getOrCreateMaterial(prim.materialIndex);
      const mesh = new Mesh(`${meshDef.name}_primitive${primIndex}`, scene);
      mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
      const vertexData = new VertexData();
      vertexData.positions = positions;
      vertexData.normals = normals;
      vertexData.indices = indices;
      vertexData.applyToMesh(mesh, false);
      mesh.material = mat;
      mesh.setEnabled(false);
      scene.removeMesh(mesh);

      const mutable = isMutableInstanceMaterial(mat.name);
      if (mutable) {
        scene.removeMaterial(mat);
      }

      meshEntries.push({
        mesh,
        nodeIndex,
        mutableMaterial: mutable,
        templateMaterial: mat,
        morphTargets,
      });
    }

    const flushBatch = (
      batch: readonly MergeCandidate[],
      doubleSided: boolean,
    ): void => {
      if (batch.length === 0) return;
      const suffix = doubleSided ? "ds" : "ss";
      if (batch.length === 1) {
        const single = batch[0];
        if (!single) return;
        const mat = createStandardMaterial(
          `${single.matName}-lit`,
          0,
          0,
          0,
          1,
          doubleSided,
          scene,
        );
        mat.diffuseColor = new Color3(
          single.gammaR,
          single.gammaG,
          single.gammaB,
        );
        templateMaterials.push(mat);
        const mesh = new Mesh(`${meshDef.name}_static_${suffix}`, scene);
        mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
        const vertexData = new VertexData();
        vertexData.positions = single.positions;
        vertexData.normals = single.normals;
        vertexData.indices = single.indices;
        vertexData.applyToMesh(mesh, false);
        mesh.material = mat;
        mesh.setEnabled(false);
        scene.removeMesh(mesh);
        meshEntries.push({
          mesh,
          nodeIndex,
          mutableMaterial: false,
          templateMaterial: mat,
          morphTargets: [],
        });
        return;
      }
      let totalVerts = 0;
      let totalIndices = 0;
      let hasMagazineCover = false;
      for (const item of batch) {
        totalVerts += item.positions.length / 3;
        totalIndices += item.indices.length;
        if (item.matName.includes("magazine-cover")) hasMagazineCover = true;
      }
      const mergedPos = new Float32Array(totalVerts * 3);
      const mergedNrm = new Float32Array(totalVerts * 3);
      const mergedCol = new Float32Array(totalVerts * 4);
      const mergedIdx =
        totalVerts <= 65535
          ? new Uint16Array(totalIndices)
          : new Uint32Array(totalIndices);

      let vOffset = 0;
      let iOffset = 0;
      for (const item of batch) {
        const vCount = item.positions.length / 3;
        mergedPos.set(item.positions, vOffset * 3);
        mergedNrm.set(item.normals, vOffset * 3);
        for (let v = 0; v < vCount; v++) {
          const cBase = (vOffset + v) * 4;
          mergedCol[cBase] = item.gammaR;
          mergedCol[cBase + 1] = item.gammaG;
          mergedCol[cBase + 2] = item.gammaB;
          mergedCol[cBase + 3] = 1;
        }
        for (let i = 0; i < item.indices.length; i++) {
          mergedIdx[iOffset + i] = (item.indices[i] ?? 0) + vOffset;
        }
        vOffset += vCount;
        iOffset += item.indices.length;
      }

      const mergedName = hasMagazineCover
        ? `${modelName}-magazine-cover-merged-${suffix}-lit`
        : `${modelName}-merged-${suffix}-lit`;
      const mat = new StandardMaterial(mergedName, scene);
      mat.diffuseColor = Color3.White();
      mat.specularColor = Color3.Black();
      mat.maxSimultaneousLights = 12;
      mat.alpha = 1;
      mat.backFaceCulling = !doubleSided;
      mat.allowShaderHotSwapping = false;
      new VertexDiffuseColorPlugin(mat);
      templateMaterials.push(mat);

      const mesh = new Mesh(`${meshDef.name}_merged_${suffix}`, scene);
      mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
      const vertexData = new VertexData();
      vertexData.positions = mergedPos;
      vertexData.normals = mergedNrm;
      vertexData.colors = mergedCol;
      vertexData.indices = mergedIdx;
      vertexData.applyToMesh(mesh, false);
      mesh.material = mat;
      mesh.setEnabled(false);
      scene.removeMesh(mesh);

      meshEntries.push({
        mesh,
        nodeIndex,
        mutableMaterial: false,
        templateMaterial: mat,
        morphTargets: [],
      });
    };

    flushBatch(singleSidedBatch, false);
    flushBatch(doubleSidedBatch, true);
  }

  return new GlbModelTemplate(
    scene,
    parsed.nodes,
    parsed.rootIndices,
    meshEntries,
    templateMaterials,
  );
}
