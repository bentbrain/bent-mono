import { ShadowCachePool, StaticShadowCache } from "./shadowCache";
import {
  CONTEXT_RECOVERY_TIMEOUT_MS,
  type GraphicsRuntimeOptions,
} from "./graphicsRecovery";
import { MirrorView } from "./mirrorView";
import { isWallCutAway } from "./wallVisibility";
import {
  prioritizeRoomLights,
  enforceLightBudget,
  withinLightRangeBounds,
} from "./lightSelection";
import {
  loadGlbTemplate,
  type GlbModelTemplate,
  type InstantiatedModel,
} from "./glbLoader";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { MirrorTexture } from "@babylonjs/core/Materials/Textures/mirrorTexture";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import {
  televisionMode,
  televisionPixels,
  TelevisionClock,
  TV_WIDTH,
  TV_HEIGHT,
} from "./television";
import modelManifest from "../public/models/manifest.json";
import photoObjects from "../data/photo-objects.json";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Engine } from "@babylonjs/core/Engines/engine";
import { type AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Scene } from "@babylonjs/core/scene";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Light } from "@babylonjs/core/Lights/light";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateLines } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import "@babylonjs/core/Rendering/outlineRenderer";
import "@babylonjs/core/Culling/ray";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import {
  rotateAroundOrigin,
  type CameraQuarter,
} from "@apartment-hotel/scene-engine";
import { CENTER, type Rect } from "./plan";
import { FIXED_FITTINGS, FIXED_MODEL_IDS } from "./fixedFittings";
import {
  BEDDING,
  CATALOG,
  baseHeight,
  productFor,
  bounds,
  placeable,
  type Item,
} from "./editorState";
import { HEIGHT, WIDTH, type RenderOptions } from "./scene";
import {
  makeShell,
  CAMERA_LAYER,
  SHADOW_LAYER,
  HEIGHT_SCALE,
  type Shell,
} from "./worldShell";
import {
  sceneLights,
  sunlight,
  type Environment,
  type SceneLight,
  type Sunlight,
  DEFAULT_ENVIRONMENT,
} from "./lighting";
export interface WorldOptions extends RenderOptions {
  environment: Environment;
  downlights?: boolean;
  sceneLights?: SceneLight[];
  sunlight?: Sunlight;
  background?: "light" | "dark";
}
interface CachedShade {
  material: StandardMaterial;
  gain: number;
  isDejsa: boolean;
}
interface PlacedModel {
  root: TransformNode;
  entries: InstantiatedModel;
  meshes: AbstractMesh[];
  model: string;
  shades: CachedShade[];
}
interface BoundLight {
  cache?: StaticShadowCache;
  ownerId?: string;
  shadowStale?: boolean;
  light: PointLight | SpotLight;
  shadow: ShadowGenerator;
  bulb: Mesh;
  material: StandardMaterial;
}
const modelHashes = new Map(Object.entries(modelManifest.hashes));
const photoModelIds = new Set(photoObjects.map((p) => p.id));
// Solid room-scale furniture/fittings capable of occluding elevated lampshades in the glow pass.
const GLOW_OCCLUDER_MODELS = new Set([
  "sofa",
  "fireside",
  "fireside-dressed",
  "dyvlinge",
  "dyvlinge-dressed",
  "kirribilli",
  "bedroom-robe",
  "kitchen-run",
  "kitchen-overheads",
  "byakorre",
  "teak-sideboard",
  "fiddle-leaf",
  "lg-g4",
  "numero-high",
  "numero-low",
  "componibili",
  "stoppino-large",
]);
const PIXELS_PER_METRE = 48 * Math.sqrt(2);
const OUTLINE_DARK = Color3.FromHexString("#303635");
const OUTLINE_CLEAR = Color3.FromHexString("#d2ece8");
const STRIP_DIFFUSE = Color3.FromHexString("#e5e3dc");
const TV_DIFFUSE = Color3.FromHexString("#111a1d");
const SKY_NIGHT = new Color3(0.38, 0.48, 0.78);
const SKY_DAY = new Color3(1, 0.96, 0.88);
const SUN_LOW = new Color3(1, 0.62, 0.32);
const SUN_HIGH = new Color3(1, 0.94, 0.83);
const CLEAR_NIGHT = new Color4(0.055, 0.075, 0.14, 1);
const CLEAR_DAY = new Color4(0.525, 0.831, 0.91, 1);
const CLEAR_LIGHT = new Color4(1, 1, 1, 1);
const CLEAR_DARK = new Color4(0, 0, 0, 1);

function rgbToRef(color: string, target: Color3): Color3 {
  if (color.startsWith("#")) {
    if (color.length === 7) {
      const hex = Number.parseInt(color.slice(1), 16);
      if (Number.isFinite(hex)) {
        target.set(
          ((hex >> 16) & 0xff) / 255,
          ((hex >> 8) & 0xff) / 255,
          (hex & 0xff) / 255,
        );
        return target;
      }
    }
    target.copyFrom(Color3.FromHexString(color));
    return target;
  }
  const match = /rgb\(([^)]+)\)/.exec(color);
  const values = match?.[1]?.split(",").map(Number);
  if (values?.length === 3) {
    target.set(
      (values[0] ?? 255) / 255,
      (values[1] ?? 224) / 255,
      (values[2] ?? 163) / 255,
    );
  } else {
    target.set(1, 0.88, 0.64);
  }
  return target;
}

function serializeLights(lights: readonly SceneLight[]): string {
  let out = "";
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    if (!l) continue;
    out += `${l.key}|${l.ownerId ?? ""}|${l.x}|${l.z}|${l.height}|${l.brightness}|${l.color}|${l.kind}|${l.power ?? 1}|${l.range ?? 6}|${l.stripLength ?? 0}|${l.screen ? 1 : 0}|${l.direction ? `${l.direction.x},${l.direction.y},${l.direction.z}` : ""};`;
  }
  return out;
}

function serializeLightsGeometry(lights: readonly SceneLight[]): string {
  let out = "";
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    if (!l) continue;
    out += `${l.key}|${l.ownerId ?? ""}|${l.x}|${l.z}|${l.height}|${l.range ?? 6}|${l.direction ? `${l.direction.x},${l.direction.y},${l.direction.z}` : ""};`;
  }
  return out;
}

function serializeCats(cats: WorldOptions["cats"]): string {
  let out = "";
  for (let i = 0; i < cats.length; i++) {
    const c = cats[i];
    if (!c) continue;
    out += `${c.id}|${c.x}|${c.z}|${c.height ?? 0}|${c.direction}|${c.animation}|${c.frame ?? 0};`;
  }
  return out;
}

/** World coordinates and saved layouts stay in metres. Only height has the original art correction. */
export function configureCamera(camera: FreeCamera, q: CameraQuarter): void {
  const inverse: CameraQuarter = q === 1 ? 3 : q === 3 ? 1 : q;
  const offset = rotateAroundOrigin({ x: 10, z: 10 }, inverse);
  camera.position.set(
    CENTER.x + offset.x,
    10 * Math.sqrt(2 / 3),
    CENTER.z + offset.z,
  );
  camera.setTarget(new Vector3(CENTER.x, 0, CENTER.z));
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -WIDTH / 2 / PIXELS_PER_METRE;
  camera.orthoRight = WIDTH / 2 / PIXELS_PER_METRE;
  camera.orthoTop = 365 / PIXELS_PER_METRE;
  camera.orthoBottom = -(HEIGHT - 365) / PIXELS_PER_METRE;
  camera.minZ = 0.05;
  camera.maxZ = 100;
  camera.layerMask = CAMERA_LAYER;
}
export class ApartmentWorld {
  readonly scene: Scene;
  readonly camera: FreeCamera;
  readonly shell: Shell;
  readonly sky: HemisphericLight;
  readonly sun: DirectionalLight;
  readonly sunShadow: ShadowGenerator;
  readonly lampGlow: GlowLayer;
  readonly sources = new Map<string, BoundLight>();
  private templates = new Map<string, GlbModelTemplate>();
  private loading = new Map<string, Promise<void>>();
  private packLoaded = false;
  private packPromise: Promise<void> | null = null;
  private readonly redShadowTextures: boolean;
  private shadowCachePool: ShadowCachePool | null = null;
  private mirrors = new Map<string, MirrorTexture>();
  private models = new Map<string, PlacedModel>();
  private clockModels: PlacedModel[] = [];
  private tvModels: PlacedModel[] = [];
  private mirrorViews = new Map<string, MirrorView>();
  private mirrorDirty = new Set<string>();
  private reflectedDynamic = new Map<string, Set<AbstractMesh>>();
  private selected: Mesh | null = null;
  private ghost: PlacedModel | null = null;
  private options: WorldOptions | null = null;
  private placements: readonly Item[] | null = null;
  private lastItemsRef: readonly Item[] | null = null;
  private lastItemsLen = -1;
  private cachedItemsKey = "";
  private lastQ: CameraQuarter | null = null;
  private lastWalls: WorldOptions["walls"] | null = null;
  private lastFittings: boolean | undefined = undefined;
  private lastGrid: boolean | null = null;
  private lastDownlights: boolean | undefined = undefined;
  private lastVacuumsKey = "";
  private lastCatsPoseKey = "";
  private selectedId: string | null = null;
  private ghostKey = "";
  private poses = new Map<string, string>();
  private petLightPos = new Map<string, string>();
  private disposed = false;
  private loadAbort = new AbortController();
  private presentationPaused = false;
  private lightingInteraction = false;
  private lightSelectionKey = "";
  private visualKey = "";
  private shadowKey = "";
  private mirrorDisplayKey = "";
  private catShadowKey = "";
  private lightingSettlesAt = 0;
  private deferredCatShadows = false;
  private shadowCats: WorldOptions["cats"] = [];
  private lightingKey = "";
  private casterGeometryKey = "";
  private lightBudgetDirty = true;
  private hasLampGlow = false;
  private hasTvGlow = false;
  private glowWarmed = false;
  private tvMaterialsDirty = true;
  private dirty = true;
  private settling = true;
  private televisionTexture: RawTexture | null = null;
  private televisionClock = new TelevisionClock();
  private televisionFrame = "";
  private readonly tempColor = new Color3();
  private readonly tempDejsa = new Color3();
  constructor(readonly engine: AbstractEngine) {
    const caps = engine.getCaps();
    this.redShadowTextures = Boolean(
      (caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering) ||
      (caps.textureFloatRender && caps.textureFloatLinearFiltering),
    );
    const scene = (this.scene = new Scene(engine));
    scene.useRightHandedSystem = true;
    scene.clearColor = new Color4(0.525, 0.831, 0.91, 1);
    scene.ambientColor = Color3.Black();
    // Compress the brightest highlights in the material pass, without another screen-sized pass.
    scene.imageProcessingConfiguration.toneMappingEnabled = true;
    scene.imageProcessingConfiguration.toneMappingType =
      ImageProcessingConfiguration.TONEMAPPING_STANDARD;
    this.camera = new FreeCamera(
      "isometric",
      new Vector3(14.5, 8.165, 13.5),
      scene,
    );
    configureCamera(this.camera, 0);
    scene.activeCamera = this.camera;
    this.shell = makeShell(scene);
    this.lampGlow = new GlowLayer("lamp-shades", scene, {
      mainTextureFixedSize: 512,
      blurKernelSize: 6,
      camera: this.camera,
    });
    this.lampGlow.intensity = 0.25;
    // Keep enabled during initial settle so glow shaders compile once on load, not mid-drag.
    this.lampGlow.isEnabled = true;
    this.lampGlow.customEmissiveColorSelector = (
      _mesh,
      _subMesh,
      material,
      result,
    ) => {
      const glow =
        material instanceof StandardMaterial &&
        (material.name.includes("surface-#fff5d6-lit") ||
          material.name.includes("lamp-diffuser-") ||
          material.name.includes("lamp-bulb") ||
          material.name.includes("diffuser-lit") ||
          material.name === "kitchen-strip-diffuser" ||
          material.name.includes("screen-lit"))
          ? material.emissiveColor
          : Color3.Black();
      result.set(glow.r, glow.g, glow.b, 1);
    };
    // Exclude shadow-only, floor, slab, grid, and transparent glass meshes from the
    // glow occlusion buffer: none of them can occlude elevated lampshades.
    for (const mesh of this.shell.casters) {
      this.lampGlow.addExcludedMesh(mesh);
      if (mesh.layerMask === SHADOW_LAYER) {
        mesh.computeWorldMatrix(true);
        mesh.freezeWorldMatrix();
        mesh.doNotSyncBoundingInfo = true;
      }
    }
    for (const grid of this.shell.grids) {
      this.lampGlow.addExcludedMesh(grid);
    }
    for (const mesh of this.shell.meshes) {
      if (
        mesh.name.startsWith("floor-") ||
        mesh.name.startsWith("slab-") ||
        mesh.name.startsWith("glass-")
      ) {
        this.lampGlow.addExcludedMesh(mesh);
      }
      if (mesh.name.startsWith("floor-") || mesh.name.startsWith("slab-")) {
        mesh.computeWorldMatrix(true);
        mesh.freezeWorldMatrix();
        mesh.doNotSyncBoundingInfo = true;
      }
    }
    this.sky = new HemisphericLight("sky", Vector3.Up(), scene);
    this.sky.intensity = 0.65;
    this.sky.groundColor = new Color3(0.22, 0.18, 0.16);
    this.sun = new DirectionalLight("sun", new Vector3(-0.5, -1, 0.5), scene);
    this.sun.position = new Vector3(10, 20, -5);
    this.sun.intensity = 1;
    this.sun.shadowMinZ = 1;
    this.sun.shadowMaxZ = 60;
    this.sun.autoCalcShadowZBounds = true;
    this.sun.shadowOrthoScale = 0.1;
    this.sunShadow = new ShadowGenerator(
      2048,
      this.sun,
      false,
      undefined,
      this.redShadowTextures,
    );
    this.sunShadow.forceBackFacesOnly = true;
    this.sunShadow.bias = 0.001;
    this.sunShadow.normalBias = 0;
    this.sunShadow.usePercentageCloserFiltering = true;
    this.sunShadow.filteringQuality = ShadowGenerator.QUALITY_LOW;
    const gl = engine.getRenderingCanvas()?.getContext("webgl2");
    if (
      typeof WebGL2RenderingContext !== "undefined" &&
      gl instanceof WebGL2RenderingContext
    )
      this.shadowCachePool = new ShadowCachePool(gl);
    this.refreshCasters();
    scene.skipPointerMovePicking = true;
  }
  async load(
    base: string,
    modelIds: readonly string[] = CATALOG.map((p) => p.id),
    compressed = false,
    usePack = false,
  ): Promise<void> {
    const names = [
      ...new Set([...modelIds, ...FIXED_MODEL_IDS, "pearl", "maree"]),
    ].filter((name) => !this.templates.has(name));
    if (!names.length || this.disposed) return;

    const cleanBase = base.replace(/\/$/, "");
    let firstError: unknown = null;
    const attempted = new Set<string>();
    if (this.packPromise) {
      await this.packPromise;
      if (this.disposed) return;
    }
    let remaining = names.filter((name) => !this.templates.has(name));
    if (
      usePack &&
      compressed &&
      !this.packLoaded &&
      remaining.length > 4 &&
      typeof DecompressionStream !== "undefined"
    ) {
      this.packLoaded = true;
      const packPromise = this.loadModelPack(cleanBase).finally(() => {
        this.packPromise = null;
      });
      this.packPromise = packPromise;
      // Fetch cats in parallel while the static furniture pack downloads.
      const catNames = remaining.filter((n) => n === "pearl" || n === "maree");
      for (const name of catNames) attempted.add(name);
      const packResults = await Promise.allSettled([
        packPromise,
        ...catNames.map((name) => this.loadSingleModel(cleanBase, name, true)),
      ]);
      for (const result of packResults) {
        if (result.status === "rejected" && firstError === null) {
          firstError = result.reason;
        }
      }
      if (this.disposed) return;
      remaining = names.filter(
        (name) => !this.templates.has(name) && !attempted.has(name),
      );
    }

    if (remaining.length > 0 && !this.disposed) {
      const results = await Promise.allSettled(
        remaining.map((name) =>
          this.loadSingleModel(cleanBase, name, compressed),
        ),
      );
      for (const result of results) {
        if (result.status === "rejected" && firstError === null) {
          firstError = result.reason;
        }
      }
    }
    if (
      this.options &&
      !this.disposed &&
      names.some((name) => this.templates.has(name))
    ) {
      this.update(this.options, true);
    }
    if (firstError !== null) throw firstError;
  }
  private loadSingleModel(
    base: string,
    name: string,
    compressed: boolean,
  ): Promise<void> {
    const pending = this.loading.get(name);
    if (pending) return pending;
    const promise = this.loadTemplate(base, name, compressed)
      .catch((error: unknown) => {
        throw new Error(
          `Model ${name}: ${error instanceof Error ? error.message : "load failed"}`,
          { cause: error },
        );
      })
      .finally(() => this.loading.delete(name));
    this.loading.set(name, promise);
    return promise;
  }
  private async loadModelPack(base: string): Promise<void> {
    const version = `${modelManifest.version}-${modelHashes.get("casalino") ?? "0"}`;
    let response: Response;
    try {
      response = await fetch(`${base}/public-pack.bin.gz?v=${version}`, {
        signal: this.loadAbort.signal,
      });
    } catch {
      return;
    }
    if (!response.ok || !response.body) return;
    let packBytes: Uint8Array;
    try {
      const decompressed = new Response(
        response.body.pipeThrough(new DecompressionStream("gzip")),
      );
      packBytes = new Uint8Array(await decompressed.arrayBuffer());
    } catch {
      return;
    }
    if (this.disposed || packBytes.byteLength < 4) return;
    const view = new DataView(
      packBytes.buffer,
      packBytes.byteOffset,
      packBytes.byteLength,
    );
    const indexLen = view.getUint32(0, true);
    if (4 + indexLen > packBytes.byteLength) return;
    let rawIndex: unknown;
    try {
      rawIndex = JSON.parse(
        new TextDecoder().decode(packBytes.subarray(4, 4 + indexLen)),
      );
    } catch {
      return;
    }
    if (
      typeof rawIndex !== "object" ||
      rawIndex === null ||
      Array.isArray(rawIndex)
    )
      return;
    const bodyStart = 4 + indexLen;
    const prevBlock = this.scene.blockMaterialDirtyMechanism;
    this.scene.blockMaterialDirtyMechanism = true;
    try {
      for (const [name, value] of Object.entries(rawIndex)) {
        if (this.disposed) return;
        if (this.templates.has(name)) continue;
        if (!Array.isArray(value) || value.length < 3) continue;
        const offset = value[0];
        const length = value[1];
        const hash = value[2];
        if (
          typeof offset !== "number" ||
          typeof length !== "number" ||
          typeof hash !== "string"
        )
          continue;
        const expectedHash = modelHashes.get(name);
        if (expectedHash && hash !== expectedHash) continue;
        const start = bodyStart + offset;
        const end = start + length;
        if (start < bodyStart || end > packBytes.byteLength) continue;
        const template = loadGlbTemplate(
          packBytes.subarray(start, end),
          name,
          this.scene,
        );
        this.templates.set(name, template);
        this.lightBudgetDirty = true;
      }
    } finally {
      this.scene.blockMaterialDirtyMechanism = prevBlock;
    }
  }
  private async loadTemplate(
    base: string,
    name: string,
    compressed: boolean,
  ): Promise<void> {
    const packed = compressed && typeof DecompressionStream !== "undefined";
    const url = `${base.replace(/\/$/, "")}/${name}.glb`;
    const version = modelHashes.get(name) ?? modelManifest.version;
    let encoded = packed,
      response = await fetch(`${url}${packed ? ".gz" : ""}?v=${version}`, {
        signal: this.loadAbort.signal,
      });
    // Development serves the source GLBs; production adds the packed copies.
    if (packed && response.status === 404) {
      response = await fetch(`${url}?v=${version}`, {
        signal: this.loadAbort.signal,
      });
      encoded = false;
    }
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const body =
      encoded && response.body
        ? new Response(
            response.body.pipeThrough(new DecompressionStream("gzip")),
          )
        : response;
    const bytes = new Uint8Array(await body.arrayBuffer());
    if (this.disposed) return;
    const prevBlock = this.scene.blockMaterialDirtyMechanism;
    this.scene.blockMaterialDirtyMechanism = true;
    try {
      const template = loadGlbTemplate(bytes, name, this.scene);
      if (this.disposed) {
        template.dispose();
        return;
      }
      this.templates.set(name, template);
      this.lightBudgetDirty = true;
    } finally {
      this.scene.blockMaterialDirtyMechanism = prevBlock;
    }
  }
  private instantiate(id: string, model: string): PlacedModel | null {
    const template = this.templates.get(model);
    if (!template) return null;
    const entries = template.instantiate(id);
    const root = new TransformNode(id, this.scene);
    for (const node of entries.rootNodes) {
      node.parent = root;
      if (model === "pearl" || model === "maree") node.position.z += 0.067;
    }
    if (model === "gullsudare") {
      const cord = CreateCylinder(
        "pendant-cord",
        { diameter: 0.007, height: 1, tessellation: 6 },
        this.scene,
      );
      cord.parent = root;
      const material = new StandardMaterial("pendant-cord", this.scene);
      material.diffuseColor = STRIP_DIFFUSE.clone();
      material.maxSimultaneousLights = 12;
      material.allowShaderHotSwapping = false;
      cord.material = material;
    }
    if (model === "lg-g4") {
      // The imported bevelled box has atlas UVs; a dedicated front plane keeps the picture undistorted.
      for (const mesh of root.getChildMeshes())
        if (mesh.material?.name.includes("screen-lit")) mesh.setEnabled(false);
      const screen = CreatePlane(
        "screen-face",
        { width: 1.207, height: 0.684 * HEIGHT_SCALE },
        this.scene,
      );
      screen.parent = root;
      screen.position.set(0, 0.3515 * HEIGHT_SCALE, 0.016);
      screen.rotation.y = Math.PI;
      const screenMat = new StandardMaterial("screen-lit", this.scene);
      screenMat.maxSimultaneousLights = 12;
      screenMat.allowShaderHotSwapping = false;
      screen.material = screenMat;
    }
    const meshes = root.getChildMeshes();
    // These animations select at most one authored pose. Keep a fixed shader
    // layout instead of recompiling while weights briefly pass through zero/two.
    if (model === "pearl" || model === "maree" || model === "orange-cat-clock")
      for (const mesh of meshes)
        if (mesh instanceof Mesh && mesh.morphTargetManager)
          mesh.morphTargetManager.numMaxInfluencers = 1;
    const shades: CachedShade[] = [];
    const seenShadeMaterials = new Set<StandardMaterial>();
    const product = productFor(model);
    const excludeFromGlow =
      product?.category !== "Lighting" && !GLOW_OCCLUDER_MODELS.has(model);
    for (const mesh of meshes) {
      mesh.receiveShadows = true;
      mesh.layerMask = CAMERA_LAYER;
      mesh.metadata = { itemId: id };
      if (mesh instanceof Mesh) {
        mesh.renderOutline =
          !mesh.material?.name.includes("diffuser") &&
          !mesh.material?.name.includes("textile-thread-");
        mesh.outlineColor = OUTLINE_DARK;
        mesh.outlineWidth = photoModelIds.has(model)
          ? 0.0015
          : model === "casalino" || model === "kd27"
            ? 0.003
            : 0.009;
        if (excludeFromGlow || mesh.material?.name.includes("shower-glass")) {
          this.lampGlow.addExcludedMesh(mesh);
        }
      }
      if (
        mesh.material instanceof StandardMaterial &&
        !seenShadeMaterials.has(mesh.material)
      ) {
        const m = mesh.material;
        const diffuser = /lamp-diffuser-(\d+)-(\d+)/.exec(m.name);
        const isDejsa = m.name.includes("dejsa-diffuser-lit");
        const isShade =
          Boolean(diffuser) ||
          m.name.includes("surface-#fff5d6-lit") ||
          m.name.includes("lamp-bulb") ||
          m.name.includes("diffuser-lit");
        if (isShade) {
          seenShadeMaterials.add(m);
          const band = Number(diffuser?.[1] ?? 0),
            fold = Number(diffuser?.[2] ?? 0),
            height = 0.27 + ((band + 0.5) * 1.27) / 12;
          const distance = Math.min(
            Math.abs(0.52 - height),
            Math.abs(0.9 - height),
            Math.abs(1.28 - height),
          );
          const gain = diffuser
            ? (0.68 + 0.27 * Math.exp(-((distance / 0.18) ** 2))) *
              (fold === 0 ? 1 : 0.79)
            : 0.95;
          m.disableLighting = false;
          shades.push({ material: m, gain, isDejsa });
        }
      }
    }
    this.lightBudgetDirty = true;
    return { root, entries, meshes, model, shades };
  }
  private remove(placed: PlacedModel): void {
    for (const mesh of placed.meshes) {
      if (mesh instanceof Mesh) this.lampGlow.removeExcludedMesh(mesh);
    }
    this.mirrors.get(placed.root.name)?.dispose();
    this.mirrors.delete(placed.root.name);
    this.mirrorViews.delete(placed.root.name);
    this.mirrorDirty.delete(placed.root.name);
    this.reflectedDynamic.delete(placed.root.name);
    placed.entries.dispose();
    placed.root.dispose();
  }
  private refreshCasters(): void {
    for (const source of this.sources.values()) source.cache?.invalidate();
    const casters: AbstractMesh[] = [...this.shell.casters];
    for (const model of this.models.values())
      for (const m of model.meshes) {
        if (m.getTotalVertices() > 0 && (m.material?.alpha ?? 1) > 0.2) {
          casters.push(m);
        }
      }
    const sunMap = this.sunShadow.getShadowMap();
    if (sunMap) {
      sunMap.renderList = casters;
      sunMap.refreshRate = 0;
      sunMap.resetRefreshCounter();
    }
    // Precompute world bounds once across all lights instead of N_lights * N_meshes.
    const casterBounds = casters.map((mesh) => {
      const isPet = mesh.name.startsWith("pet/");
      if (!isPet) mesh.computeWorldMatrix(true);
      const box = mesh.getBoundingInfo().boundingBox;
      return {
        mesh,
        isPet,
        min: box.minimumWorld,
        max: box.maximumWorld,
      };
    });
    for (const [key, source] of this.sources) {
      const excluded = new Set(
          this.models.get(source.ownerId ?? key)?.meshes ?? [],
        ),
        map = source.shadow.getShadowMap();
      if (map) {
        const list: AbstractMesh[] = [];
        for (const entry of casterBounds) {
          if (excluded.has(entry.mesh)) continue;
          if (
            entry.isPet ||
            withinLightRangeBounds(entry.min, entry.max, source.light)
          ) {
            list.push(entry.mesh);
          }
        }
        map.renderList = list;
        map.refreshRate = 0;
        map.resetRefreshCounter();
      }
    }
  }
  private invalidateMirrors(meshes?: AbstractMesh[]): void {
    for (const [id, view] of this.mirrorViews) {
      if (!meshes) {
        this.mirrorDirty.add(id);
        continue;
      }
      const previous = this.reflectedDynamic.get(id) ?? new Set<AbstractMesh>();
      for (const mesh of meshes) {
        const visible = view.sees(mesh);
        if (visible || previous.has(mesh)) this.mirrorDirty.add(id);
        if (visible) previous.add(mesh);
        else previous.delete(mesh);
      }
      this.reflectedDynamic.set(id, previous);
    }
  }
  private updatePlacements(items: readonly Item[], force = false): void {
    if (items === this.placements && !force) return;
    this.placements = items;
    const prevBlock = this.scene.blockMaterialDirtyMechanism;
    this.scene.blockMaterialDirtyMechanism = true;
    try {
      const itemById = new Map<string, Item>();
      for (const item of items) itemById.set(item.id, item);

      const definitions = [
        ...FIXED_FITTINGS.filter((f) => f.render !== false).map((f) => ({
          id: "fixed/" + f.id,
          model: f.model,
          x: f.x,
          z: f.z,
          rotation: f.rotation,
        })),
        ...items.map((i) => ({
          id: i.id,
          model: i.productId,
          x: i.x,
          z: i.z,
          rotation: i.rotation,
        })),
        { id: "pet/pearl", model: "pearl", x: 0, z: 0, rotation: 0 },
        { id: "pet/maree", model: "maree", x: 0, z: 0, rotation: 0 },
      ];
      const keys = new Set(definitions.map((d) => d.id));
      for (const [key, model] of this.models)
        if (!keys.has(key)) {
          this.remove(model);
          this.models.delete(key);
        }
      for (const item of definitions) {
        let model = this.models.get(item.id);
        if (model?.model !== item.model) {
          if (model) this.remove(model);
          model = this.instantiate(item.id, item.model) ?? undefined;
          if (model) this.models.set(item.id, model);
        }
        if (model) {
          const isStatic =
            model.model !== "pearl" &&
            model.model !== "maree" &&
            model.model !== "orange-cat-clock";
          if (isStatic) {
            model.root.unfreezeWorldMatrix();
            for (const mesh of model.meshes) {
              mesh.unfreezeWorldMatrix();
              mesh.doNotSyncBoundingInfo = false;
            }
          }
          const placed = itemById.get(item.id);
          model.root.position.set(
            item.x,
            placed ? baseHeight(placed) * HEIGHT_SCALE : 0,
            item.z,
          );
          model.root.rotation.y = (-item.rotation * Math.PI) / 2;
          if (placed) {
            for (const mesh of model.meshes)
              if (mesh.material?.name.includes("seat-pad"))
                mesh.setEnabled(placed.seatPad ?? false);
            const cord = model.meshes.find((m) => m.name === "pendant-cord");
            if (cord) {
              const top = productFor(placed.productId)?.h ?? 0.7,
                height = Math.max(0.001, 2.7 - baseHeight(placed) - top);
              cord.scaling.y = height * HEIGHT_SCALE;
              cord.position.y = (top + height / 2) * HEIGHT_SCALE;
            }
            const bedding =
              BEDDING.find((b) => b.id === placed.bedding) ?? BEDDING[0];
            if (placed.productId === "kirribilli" && bedding)
              for (const mesh of model.meshes)
                if (
                  mesh.material instanceof StandardMaterial &&
                  mesh.material.name.includes("bedding-")
                )
                  mesh.material.diffuseColor = Color3.FromHexString(
                    mesh.material.name.includes("bedding-trim")
                      ? bedding.trim
                      : bedding.color,
                  );
            const product = productFor(placed.productId),
              finish =
                product?.finishes?.find((f) => f.id === placed.finish) ??
                product?.finishes?.[0];
            for (const mesh of model.meshes)
              if (
                mesh.material instanceof StandardMaterial &&
                mesh.material.name.includes("finish-primary")
              ) {
                if (finish)
                  mesh.material.diffuseColor = Color3.FromHexString(
                    placed.materialColor ?? finish.color,
                  );
                const clear =
                  placed.productId === "magazine-rack" &&
                  finish?.id === "clear";
                mesh.material.alpha = clear ? 0.08 : 1;
                mesh.material.backFaceCulling = !clear;
                mesh.material.specularColor = clear
                  ? new Color3(0.55, 0.6, 0.6)
                  : Color3.Black();
                mesh.material.specularPower = 64;
                if (placed.materialGloss !== undefined) {
                  mesh.material.specularColor = Color3.White().scale(
                    placed.materialGloss * 0.8,
                  );
                  mesh.material.specularPower = 8 + 120 * placed.materialGloss;
                }
                if (mesh instanceof Mesh) {
                  mesh.outlineWidth = clear
                    ? 0.002
                    : placed.productId === "casalino" ||
                        placed.productId === "kd27"
                      ? 0.003
                      : 0.005;
                  mesh.outlineColor = clear ? OUTLINE_CLEAR : OUTLINE_DARK;
                }
              }
          }
          if (isStatic) {
            model.root.computeWorldMatrix(true);
            for (const node of model.entries.rootNodes) {
              node.computeWorldMatrix(true);
            }
            for (const mesh of model.meshes) {
              mesh.computeWorldMatrix(true);
              mesh.freezeWorldMatrix();
              mesh.doNotSyncBoundingInfo = true;
            }
            model.root.freezeWorldMatrix();
          }
        }
      }
      this.clockModels = [];
      this.tvModels = [];
      for (const model of this.models.values()) {
        if (model.model === "orange-cat-clock") this.clockModels.push(model);
        else if (model.model === "lg-g4") this.tvModels.push(model);
      }
      this.tvMaterialsDirty = true;
      this.refreshMirrors();
      this.refreshCasters();
    } finally {
      this.scene.blockMaterialDirtyMechanism = prevBlock;
    }
  }
  private refreshMirrors(): void {
    for (const [id, model] of this.models) {
      const glass = model.meshes.find((m) =>
        m.material?.name.includes("mirror-silver"),
      );
      if (!glass || !(glass.material instanceof StandardMaterial)) continue;
      let reflection = this.mirrors.get(id);
      if (!reflection) {
        reflection = new MirrorTexture(
          "mirror/" + id,
          512,
          this.scene,
          false,
          undefined,
          Texture.NEAREST_SAMPLINGMODE,
        );
        reflection.refreshRate = 0;
        this.mirrors.set(id, reflection);
      }
      const backing = model.meshes.find((m) =>
        m.material?.name.includes("mirror-back"),
      );
      if (!backing) continue;
      glass.computeWorldMatrix(true);
      backing.computeWorldMatrix(true);
      const center = glass.getBoundingInfo().boundingBox.centerWorld;
      // The isolated glass polygon has no reliable solid-volume winding. The
      // physical backing identifies the room-facing side without a normal guess.
      const inward = backing
        .getBoundingInfo()
        .boundingBox.centerWorld.subtract(center)
        .normalize();
      reflection.mirrorPlane = Plane.FromPositionAndNormal(center, inward);
      this.mirrorViews.set(
        id,
        new MirrorView(this.camera, reflection.mirrorPlane),
      );
      this.mirrorDirty.add(id);
      glass.material.reflectionTexture = reflection;
      glass.material.diffuseColor = Color3.Black();
      glass.material.specularColor = new Color3(0.25, 0.25, 0.25);
      if (glass instanceof Mesh) glass.renderOutline = false;
    }
  }
  private getItemsKey(items: readonly Item[]): string {
    if (items === this.lastItemsRef && items.length === this.lastItemsLen) {
      return this.cachedItemsKey;
    }
    this.lastItemsRef = items;
    this.lastItemsLen = items.length;
    this.cachedItemsKey = JSON.stringify(items);
    return this.cachedItemsKey;
  }
  update(options: WorldOptions, force = false): void {
    this.options = options;
    const sun = options.sunlight ?? sunlight(options.hass, options.environment),
      lights =
        options.sceneLights ??
        sceneLights(options.items, options.hass, options.environment);
    const itemsKey = this.getItemsKey(options.items);
    const catsKey = serializeCats(options.cats);
    let vacuumsKey = "";
    for (let i = 0; i < options.items.length; i++) {
      const item = options.items[i];
      if (!item || item.productId !== "vacuum") continue;
      const docked =
        !options.hass ||
        ["docked", "charging"].includes(
          options.hass.states[item.entityId]?.state ?? "",
        );
      vacuumsKey += `${item.id}:${docked ? 1 : 0};`;
    }
    const lightsStr = serializeLights(lights);
    const sunKey = `${sun.elevation}|${sun.azimuth}|${sun.daylight}|${sun.direct}|${sun.direction.x}|${sun.direction.y}|${sun.direction.z}`;
    const lightingKey = `${sunKey}#${options.background ?? ""}#${lightsStr}#${options.devices ? 1 : 0}#${options.q}#${options.walls}#${options.fittings !== false ? 1 : 0}#${itemsKey}`;
    const ghostKey = options.ghost ? JSON.stringify(options.ghost) : "";
    const visualKey = `${lightingKey}#${catsKey}#${vacuumsKey}#${options.selected ?? ""}#${ghostKey}#${options.grid ? 1 : 0}#${options.downlights !== false ? 1 : 0}`;
    if (!force && visualKey === this.visualKey) return;
    this.visualKey = visualKey;
    this.dirty = true;

    const mirrorDisplayKey = `${options.grid ? 1 : 0}|${options.labels ? 1 : 0}`;
    if (mirrorDisplayKey !== this.mirrorDisplayKey) {
      this.mirrorDisplayKey = mirrorDisplayKey;
      this.invalidateMirrors();
    }

    const lightsGeomKey = serializeLightsGeometry(lights);
    // Camera angle q does not change shadow casters because cutaway walls and frames
    // keep SHADOW_LAYER shadow proxies enabled in all views.
    const shadowKey = `${sun.direction.x}|${sun.direction.y}|${sun.direction.z}|${sun.direct > 0 ? 1 : 0}|${options.walls}|${itemsKey}|${vacuumsKey}|${options.fittings !== false ? 1 : 0}|${options.downlights !== false ? 1 : 0}|${lightsGeomKey}`;
    const geometryChanged = force || shadowKey !== this.shadowKey;
    const cameraChanged = force || options.q !== this.lastQ;
    if (geometryChanged) this.settling = true;
    if (
      options.sceneLights &&
      !geometryChanged &&
      !cameraChanged &&
      lightingKey !== this.lightingKey
    )
      this.lightingSettlesAt = performance.now() + 150;
    if (geometryChanged) {
      this.shadowKey = shadowKey;
      this.invalidateShadows();
      this.shadowCats = options.cats;
      this.deferredCatShadows = false;
    } else if (catsKey !== this.catShadowKey) {
      if (
        options.sceneLights &&
        (this.lightingInteraction || performance.now() < this.lightingSettlesAt)
      )
        this.deferredCatShadows = true;
      else this.refreshPetShadows(options.cats);
    }
    const previousCatShadowKey = this.catShadowKey;
    this.catShadowKey = catsKey;

    const placementsChanged = options.items !== this.placements;
    if (cameraChanged) {
      this.lastQ = options.q;
      configureCamera(this.camera, options.q);
    }
    if (force || placementsChanged) {
      this.updatePlacements(options.items, force);
    }

    const wallsChanged =
      force || cameraChanged || options.walls !== this.lastWalls;
    if (wallsChanged) {
      this.lastWalls = options.walls;
      for (const part of this.shell.walls) {
        part.mesh.unfreezeWorldMatrix();
        const top =
          options.walls === "low" ? Math.min(part.high, 0.2) : part.high;
        const visible =
          options.walls !== "hidden" &&
          !(
            options.walls === "cutaway" && isWallCutAway(part.wall, options.q)
          ) &&
          top > part.low;
        part.mesh.setEnabled(visible);
        if (visible) {
          part.mesh.scaling.y = (top - part.low) / (part.high - part.low);
          part.mesh.position.y = ((top + part.low) * HEIGHT_SCALE) / 2;
          part.mesh.computeWorldMatrix(true);
          part.mesh.freezeWorldMatrix();
        }
      }
    }

    if (force || options.grid !== this.lastGrid) {
      this.lastGrid = options.grid;
      for (const mesh of this.shell.grids) mesh.setEnabled(options.grid);
    }

    if (
      force ||
      wallsChanged ||
      placementsChanged ||
      options.fittings !== this.lastFittings
    ) {
      this.lastFittings = options.fittings;
      for (const fitting of FIXED_FITTINGS) {
        const model = this.models.get("fixed/" + fitting.id);
        if (!model) continue;
        let visible = options.fittings !== false;
        if (fitting.wallNormal) {
          const n = rotateAroundOrigin(fitting.wallNormal, options.q);
          visible &&=
            options.walls === "full" ||
            (options.walls === "cutaway" &&
              (fitting.id !== "overheads" || n.x < 0 || n.z < 0));
        }
        // Keep upper cabinetry as a shadow blocker even when the cutaway camera hides it.
        model.root.setEnabled(options.fittings !== false);
        const mask = visible ? CAMERA_LAYER : SHADOW_LAYER;
        for (const mesh of model.meshes) mesh.layerMask = mask;
      }
    }

    const movedPetMeshes: AbstractMesh[] = [];
    if (force) this.petLightPos.clear();
    if (force || placementsChanged || catsKey !== this.lastCatsPoseKey) {
      this.lastCatsPoseKey = catsKey;
      for (const id of ["pearl", "maree"]) {
        const model = this.models.get("pet/" + id),
          cat = options.cats.find((c) => c.id === id);
        if (!model) {
          this.petLightPos.delete(id);
          continue;
        }
        model.root.setEnabled(Boolean(cat));
        if (!cat) {
          this.petLightPos.delete(id);
          continue;
        }
        model.root.position.set(cat.x, (cat.height ?? 0) * HEIGHT_SCALE, cat.z);
        model.root.rotation.y = (-cat.direction * Math.PI) / 2;
        const posKey = `${cat.x}|${cat.z}|${cat.height ?? 0}|${cat.direction}`;
        if (this.petLightPos.get(id) !== posKey) {
          this.petLightPos.set(id, posKey);
          model.root.computeWorldMatrix(true);
          for (const node of model.root.getChildTransformNodes(false)) {
            node.computeWorldMatrix(true);
          }
          movedPetMeshes.push(...model.meshes);
        }
        const pose = cat.animation + "_" + (cat.frame ?? 0);
        if (this.poses.get(id) === pose) continue;
        this.poses.set(id, pose);
        for (const mesh of model.meshes)
          if (mesh instanceof Mesh && mesh.morphTargetManager) {
            const manager = mesh.morphTargetManager;
            manager.areUpdatesFrozen = true;
            for (let i = 0; i < manager.numTargets; i++) {
              const t = manager.getTarget(i);
              t.influence = t.name === pose ? 1 : 0;
            }
            manager.areUpdatesFrozen = false;
          }
      }
    }

    if (
      force ||
      placementsChanged ||
      wallsChanged ||
      options.downlights !== this.lastDownlights ||
      vacuumsKey !== this.lastVacuumsKey
    ) {
      this.lastDownlights = options.downlights;
      this.lastVacuumsKey = vacuumsKey;
      const entryNormal = rotateAroundOrigin({ x: 0, z: 1 }, options.q);
      const entryVisible =
        options.walls === "full" ||
        (options.walls === "cutaway" &&
          (entryNormal.x < 0 || entryNormal.z < 0));
      for (const item of options.items) {
        const model = this.models.get(item.id);
        if (!model) continue;
        const placement = productFor(item.productId)?.placement;
        if (placement === "entry-door") {
          const mask = entryVisible ? CAMERA_LAYER : SHADOW_LAYER;
          for (const mesh of model.meshes) mesh.layerMask = mask;
        } else if (placement === "downlight") {
          model.root.setEnabled(options.downlights !== false);
        } else if (item.productId === "vacuum") {
          model.root.setEnabled(
            !options.hass ||
              ["docked", "charging"].includes(
                options.hass.states[item.entityId]?.state ?? "",
              ),
          );
        }
      }
    }

    if (options.selected !== this.selectedId) this.invalidateMirrors();
    if (force || placementsChanged || options.selected !== this.selectedId) {
      this.selected?.dispose();
      this.selected = null;
      this.selectedId = options.selected;
      const item = options.items.find((i) => i.id === options.selected);
      if (item) this.selected = this.outline(bounds(item), "#52c7bd");
    }
    if (force || ghostKey !== this.ghostKey) {
      this.ghostKey = ghostKey;
      this.invalidateMirrors();
      if (this.ghost) {
        this.remove(this.ghost);
        this.ghost = null;
      }
      if (options.ghost) {
        this.ghost = this.instantiate("ghost", options.ghost.productId);
        if (this.ghost) {
          this.ghost.root.position.set(
            options.ghost.x,
            baseHeight(options.ghost) * HEIGHT_SCALE,
            options.ghost.z,
          );
          this.ghost.root.rotation.y = (-options.ghost.rotation * Math.PI) / 2;
          const visibility = placeable(options.ghost, options.items)
            ? 0.45
            : 0.18;
          for (const m of this.ghost.meshes) m.visibility = visibility;
        }
      }
    }
    if (geometryChanged || cameraChanged) this.refreshMirrors();
    let selectionUpdated = false;
    if (force || lightingKey !== this.lightingKey) {
      this.lightingKey = lightingKey;
      selectionUpdated = this.updateLighting(
        sun,
        lights,
        lightsGeomKey,
        itemsKey,
      );
      this.invalidateMirrors();
    } else if (catsKey !== previousCatShadowKey) this.invalidateMirrors(); // Cats can cast a visible shadow even when outside the reflection.
    if (!selectionUpdated && movedPetMeshes.length > 0) {
      prioritizeRoomLights(
        this.scene,
        this.nominalLightMap(lights),
        movedPetMeshes,
      );
    }
  }
  pickSurface(x: number, y: number): { owner: string; height: number } | null {
    const hit = this.scene.pick(
      x,
      y,
      (m) =>
        m.isEnabled() &&
        m.isVisible &&
        m.layerMask === CAMERA_LAYER &&
        !m.name.startsWith("ghost/") &&
        !m.name.startsWith("pet/"),
    );
    const data: unknown = hit?.pickedMesh?.metadata;
    if (
      !hit?.pickedPoint ||
      typeof data !== "object" ||
      data === null ||
      !("itemId" in data) ||
      typeof data.itemId !== "string"
    )
      return null;
    return {
      owner: data.itemId.replace(/^fixed\//, ""),
      height: hit.pickedPoint.y / HEIGHT_SCALE,
    };
  }
  pickWallPoint(x: number, y: number): { x: number; z: number } | undefined {
    const hit = this.scene.pick(
      x,
      y,
      (m) =>
        m.isEnabled() &&
        m.isVisible &&
        this.shell.walls.some(
          (p) =>
            p.mesh === m &&
            (p.wall.kind === "inner" || p.wall.kind === "outer"),
        ),
    );
    return hit?.pickedPoint
      ? { x: hit.pickedPoint.x, z: hit.pickedPoint.z }
      : undefined;
  }
  private outline(r: Rect, color: string): Mesh {
    const points = [
      new Vector3(r.x, 0.008, r.z),
      new Vector3(r.x + r.w, 0.008, r.z),
      new Vector3(r.x + r.w, 0.008, r.z + r.d),
      new Vector3(r.x, 0.008, r.z + r.d),
      new Vector3(r.x, 0.008, r.z),
    ];
    const mesh = CreateLines("selected", { points }, this.scene);
    mesh.color = Color3.FromHexString(color);
    return mesh;
  }
  private syncGlowLayerEnabled(): void {
    this.lampGlow.isEnabled =
      !this.glowWarmed || this.hasLampGlow || this.hasTvGlow;
  }
  private nominalLightMap(
    lights: readonly SceneLight[],
  ): ReadonlyMap<PointLight | SpotLight, number> | undefined {
    if (!this.options?.sceneLights) return undefined;
    return new Map(
      lights.flatMap((value) => {
        const source = this.sources.get(value.key);
        return source
          ? [
              [source.light, 0.8 * (value.power ?? 1)] satisfies [
                PointLight | SpotLight,
                number,
              ],
            ]
          : [];
      }),
    );
  }
  private updateLighting(
    sun: Sunlight,
    lights: SceneLight[],
    lightsGeomKey: string,
    itemsKey: string,
  ): boolean {
    if (!this.options) return false;
    const o = this.options;
    this.sky.intensity = 0.12 + sun.daylight * 0.55;
    Color3.LerpToRef(SKY_NIGHT, SKY_DAY, sun.daylight, this.sky.diffuse);
    this.sun.direction.set(sun.direction.x, sun.direction.y, sun.direction.z);
    this.sun.position.set(
      CENTER.x - sun.direction.x * 24,
      -sun.direction.y * 24,
      CENTER.z - sun.direction.z * 24,
    );
    this.sun.intensity = sun.direct;
    const sunEnabled = sun.direct > 0;
    if (this.sun.isEnabled() !== sunEnabled) this.sun.setEnabled(sunEnabled);
    this.sun.diffuse.copyFrom(sun.elevation < 12 ? SUN_LOW : SUN_HIGH);
    if (this.options.background === "light") {
      this.scene.clearColor.copyFrom(CLEAR_LIGHT);
    } else if (this.options.background === "dark") {
      this.scene.clearColor.copyFrom(CLEAR_DARK);
    } else {
      Color4.LerpToRef(
        CLEAR_NIGHT,
        CLEAR_DAY,
        sun.daylight,
        this.scene.clearColor,
      );
    }
    const keys = new Set(lights.map((l) => l.key));
    for (const [key, bound] of this.sources)
      if (!keys.has(key)) {
        bound.cache?.dispose();
        bound.shadow.dispose();
        bound.light.dispose();
        bound.bulb.dispose();
        bound.material.dispose();
        this.sources.delete(key);
        this.lightBudgetDirty = true;
      }
    const overheadsModel = this.models.get("fixed/overheads");
    const stripVisible = Boolean(
      overheadsModel?.meshes.some(
        (m) => m.isEnabled() && m.layerMask === CAMERA_LAYER,
      ),
    );
    let anyLampGlow = false;
    for (const value of lights) {
      let source = this.sources.get(value.key);
      if (!source) {
        const position = new Vector3(
          value.x,
          value.height * HEIGHT_SCALE,
          value.z,
        );
        const direction = value.direction
          ? new Vector3(value.direction.x, value.direction.y, value.direction.z)
          : new Vector3(0, -1, 0);
        const light =
          value.kind === "spot"
            ? new SpotLight(
                value.key,
                position,
                direction,
                Math.PI * 0.82,
                1,
                this.scene,
              )
            : new PointLight(value.key, position, this.scene);
        light.range = value.range ?? 6;
        light.falloffType = Light.FALLOFF_GLTF;
        light.shadowMinZ = 0.06;
        light.shadowMaxZ = 8;
        const shadow = new ShadowGenerator(
          value.kind === "spot" ? 512 : 256,
          light,
          false,
          undefined,
          this.redShadowTextures,
        );
        shadow.forceBackFacesOnly = true;
        shadow.bias = 0.001;
        shadow.normalBias = 0;
        if (value.kind === "spot") {
          shadow.usePercentageCloserFiltering = true;
          shadow.filteringQuality = ShadowGenerator.QUALITY_LOW;
        }
        const bulb = value.stripLength
            ? CreateBox(
                "strip/" + value.key,
                {
                  width: 0.022,
                  height: 0.009 * HEIGHT_SCALE,
                  depth: value.stripLength,
                },
                this.scene,
              )
            : CreateSphere(
                "bulb/" + value.key,
                { diameter: 0.095, segments: 6 },
                this.scene,
              ),
          material = new StandardMaterial(
            value.stripLength ? "kitchen-strip-diffuser" : "bulb-material",
            this.scene,
          );
        bulb.material = material;
        bulb.layerMask = CAMERA_LAYER;
        // Keep disableLighting constant per material kind so brightness changes never trigger shader recompiles.
        material.disableLighting = !value.stripLength;
        material.diffuseColor.copyFrom(STRIP_DIFFUSE);
        material.specularColor = Color3.Black();
        material.maxSimultaneousLights = 12;
        material.allowShaderHotSwapping = false;
        source = {
          ...(this.shadowCachePool
            ? { cache: new StaticShadowCache(this.shadowCachePool, shadow) }
            : {}),
          light,
          shadow,
          bulb,
          material,
          ...(value.ownerId ? { ownerId: value.ownerId } : {}),
        };
        this.sources.set(value.key, source);
        this.lightBudgetDirty = true;
      }
      if (source.light instanceof SpotLight && value.direction)
        source.light.direction.set(
          value.direction.x,
          value.direction.y,
          value.direction.z,
        );
      source.light.position.set(value.x, value.height * HEIGHT_SCALE, value.z);
      const color = rgbToRef(value.color, this.tempColor);
      source.light.diffuse.copyFrom(color);
      source.light.intensity = value.brightness * 0.8 * (value.power ?? 1);
      const lightEnabled = o.sceneLights !== undefined || value.brightness > 0;
      if (source.light.isEnabled() !== lightEnabled) {
        source.light.setEnabled(lightEnabled);
      }
      if (
        source.shadowStale &&
        source.light.intensity > 0 &&
        !this.lightingInteraction
      ) {
        source.shadow.getShadowMap()?.resetRefreshCounter();
        source.shadowStale = false;
      }
      source.bulb.position.copyFrom(source.light.position);
      const bulbVisible =
        !value.screen &&
        (value.stripLength
          ? stripVisible
          : value.brightness > 0 &&
            ((o.devices && !value.ownerId) || value.kind === "point"));
      if (source.bulb.isEnabled() !== bulbVisible) {
        source.bulb.setEnabled(bulbVisible);
      }
      const bulbScale = value.stripLength ? value.brightness : 1;
      source.material.emissiveColor.set(
        color.r * bulbScale,
        color.g * bulbScale,
        color.b * bulbScale,
      );
      if (value.brightness > 0 && !value.screen) {
        anyLampGlow = true;
      }
      // Lampshades remain visibly lit while the same physical source lights the room.
      const lamp = this.models.get(value.ownerId ?? value.key);
      if (lamp && lamp.shades.length > 0) {
        for (let si = 0; si < lamp.shades.length; si++) {
          const shade = lamp.shades[si];
          if (!shade) continue;
          if (shade.isDejsa) {
            // Opal glass looks luminous even when dimmed. This display response does not
            // increase the point light's output or change the Home Assistant brightness.
            Color3.LerpToRef(color, Color3.White(), 0.55, this.tempDejsa);
            const factor = 1.55 * Math.sqrt(value.brightness);
            shade.material.emissiveColor.set(
              this.tempDejsa.r * factor,
              this.tempDejsa.g * factor,
              this.tempDejsa.b * factor,
            );
          } else {
            const factor = value.brightness * shade.gain;
            shade.material.emissiveColor.set(
              color.r * factor,
              color.g * factor,
              color.b * factor,
            );
          }
        }
      }
    }
    this.hasLampGlow = anyLampGlow;
    this.syncGlowLayerEnabled();
    // Brightness and colour are uniforms; they do not change cached shadow geometry.
    const casterGeometryKey = `${lightsGeomKey}#${itemsKey}#${o.fittings !== false ? 1 : 0}#${this.scene.meshes.length}`;
    if (casterGeometryKey !== this.casterGeometryKey) {
      this.casterGeometryKey = casterGeometryKey;
      this.refreshCasters();
    }
    // Public sliders keep a fixed set of shader light slots, including zero-intensity sources.
    // Camera angle q does not change light ranking because all shell walls are ranked upfront.
    const activeFlags = o.sceneLights
      ? "pub"
      : lights.map((l) => (l.brightness > 0 ? "1" : "0")).join("");
    const selectionKey = `${casterGeometryKey}#${activeFlags}#${sun.direct > 0 ? 1 : 0}#${o.walls}#${o.downlights !== false ? 1 : 0}`;
    if (selectionKey !== this.lightSelectionKey) {
      this.lightSelectionKey = selectionKey;
      this.settling = true;
      prioritizeRoomLights(this.scene, this.nominalLightMap(lights));
      return true;
    }
    return false;
  }
  pickItem(x: number, y: number): string | null {
    const hit = this.scene.pick(x, y, (m) => {
      const data: unknown = m.metadata;
      return (
        typeof data === "object" &&
        data !== null &&
        "itemId" in data &&
        typeof data.itemId === "string" &&
        !data.itemId.startsWith("fixed/") &&
        !data.itemId.startsWith("pet/") &&
        data.itemId !== "ghost"
      );
    });
    const data: unknown = hit?.pickedMesh?.metadata;
    return typeof data === "object" &&
      data !== null &&
      "itemId" in data &&
      typeof data.itemId === "string"
      ? data.itemId
      : null;
  }
  private updateTelevision(now: number): void {
    const options = this.options;
    if (!options) return;
    const mode = televisionMode(
        options.hass,
        options.environment.mode !== "live" &&
          options.environment.previewLights,
      ),
      frame = this.televisionClock.advance(now, mode),
      key = mode + "/" + frame;
    if (key === this.televisionFrame && !this.tvMaterialsDirty) return;
    const modeChanged = this.televisionFrame.split("/")[0] !== mode;
    if (modeChanged) this.settling = true;
    this.hasTvGlow = mode !== "off" && this.tvModels.length > 0;
    this.syncGlowLayerEnabled();
    const screens: StandardMaterial[] = [];
    for (const model of this.tvModels) {
      for (const mesh of model.meshes) {
        if (
          mesh.isEnabled() &&
          mesh.material instanceof StandardMaterial &&
          mesh.material.name.includes("screen-lit")
        ) {
          screens.push(mesh.material);
        }
      }
    }
    if (!screens.length) {
      this.televisionFrame = key;
      this.tvMaterialsDirty = false;
      return;
    }
    if (key !== this.televisionFrame) {
      this.dirty = true;
      const tvMeshes: AbstractMesh[] = [];
      for (const model of this.tvModels) tvMeshes.push(...model.meshes);
      this.invalidateMirrors(tvMeshes);
    }
    if (!this.televisionTexture) {
      this.settling = true;
      this.televisionTexture = RawTexture.CreateRGBATexture(
        televisionPixels(mode, frame),
        TV_WIDTH,
        TV_HEIGHT,
        this.scene,
        false,
        false,
        Texture.NEAREST_SAMPLINGMODE,
      );
      this.televisionTexture.name = "Apple TV pixel picture";
      this.televisionTexture.uScale = -1;
      this.televisionTexture.uOffset = 1;
      this.televisionTexture.vScale = -1;
      this.televisionTexture.vOffset = 1;
      this.televisionTexture.gammaSpace = true;
      this.televisionFrame = key;
    } else if (this.televisionFrame !== key) {
      this.televisionTexture.update(televisionPixels(mode, frame));
      this.televisionFrame = key;
    }
    this.tvMaterialsDirty = false;
    const emissiveIntensity = mode === "off" ? 0 : mode === "idle" ? 0.65 : 1;
    for (const material of screens) {
      material.emissiveTexture = mode === "off" ? null : this.televisionTexture;
      material.diffuseColor.copyFrom(TV_DIFFUSE);
      material.disableLighting = mode !== "off";
      material.emissiveColor.set(
        emissiveIntensity,
        emissiveIntensity,
        emissiveIntensity,
      );
    }
  }
  private refreshPetShadows(cats: WorldOptions["cats"]): void {
    this.sunShadow.getShadowMap()?.resetRefreshCounter();
    // Retain the last rendered footprints, including cats that have moved away.
    const footprints = [...this.shadowCats, ...cats];
    for (const source of this.sources.values())
      if (
        footprints.some((c) => {
          const dx = c.x - source.light.position.x,
            dz = c.z - source.light.position.z,
            dy = (c.height ?? 0) * HEIGHT_SCALE - source.light.position.y;
          return dx * dx + dy * dy + dz * dz < (source.light.range + 0.65) ** 2;
        })
      ) {
        if (source.light.intensity > 0)
          source.shadow.getShadowMap()?.resetRefreshCounter();
        else source.shadowStale = true;
      }
    this.shadowCats = cats;
    this.deferredCatShadows = false;
  }
  /** Shadow textures depend on geometry and light transforms, not each TV frame. */
  private invalidateShadows(): void {
    for (const source of this.sources.values()) source.cache?.invalidate();
    this.sunShadow.getShadowMap()?.resetRefreshCounter();
    for (const source of this.sources.values()) {
      if (source.light.intensity > 0)
        source.shadow.getShadowMap()?.resetRefreshCounter();
      else source.shadowStale = true;
    }
  }
  contextRestored(): void {
    for (const source of this.sources.values()) source.cache?.dispose();
    this.settling = true;
    this.lightBudgetDirty = true;
    this.invalidate();
  }
  invalidate(): void {
    this.dirty = true;
    this.invalidateShadows();
    this.invalidateMirrors();
  }
  setPresentationPaused(paused: boolean): void {
    this.presentationPaused = paused;
  }
  setLightingInteraction(active: boolean): void {
    this.lightingInteraction = active;
    if (!active) {
      this.lightingSettlesAt = performance.now() + 150;
      for (const source of this.sources.values()) {
        if (source.shadowStale && source.light.intensity > 0) {
          source.shadow.getShadowMap()?.resetRefreshCounter();
          source.shadowStale = false;
          this.dirty = true;
        }
      }
    }
  }
  render(now = performance.now()): void {
    if (this.disposed || this.presentationPaused) return;
    let moreStale = false;
    if (this.lightingInteraction) {
      // Stagger waking previously zero-output lights during active slider drags so
      // a 0% -> 100% sweep never stalls one frame with dozens of shadow renders.
      let woken = 0;
      for (const source of this.sources.values()) {
        if (source.shadowStale && source.light.intensity > 0) {
          if (woken < 1) {
            source.shadow.getShadowMap()?.resetRefreshCounter();
            source.shadowStale = false;
            this.dirty = true;
            woken++;
          } else {
            moreStale = true;
          }
        }
      }
      if (moreStale) this.dirty = true;
    }
    if (
      this.deferredCatShadows &&
      !this.lightingInteraction &&
      now >= this.lightingSettlesAt &&
      this.options
    ) {
      this.refreshPetShadows(this.options.cats);
      this.dirty = true;
    }
    const reflectionsReady =
      !this.lightingInteraction && now >= this.lightingSettlesAt;
    if (reflectionsReady && this.mirrorDirty.size) this.dirty = true;
    this.updateTelevision(now);
    this.updateCatClocks(now);
    // Keep rendering through shader compilation, including asynchronous GLB loading.
    if (!this.dirty && !this.settling) return;
    if (this.lightBudgetDirty) {
      enforceLightBudget(this.scene);
      this.lightBudgetDirty = false;
    }
    for (const [id, mirror] of this.mirrors)
      if ((reflectionsReady && this.mirrorDirty.has(id)) || this.settling) {
        const view = this.mirrorViews.get(id);
        const selfMeshes = new Set(this.models.get(id)?.meshes ?? []);
        mirror.renderList = this.scene.meshes.filter(
          (m) =>
            m.layerMask === CAMERA_LAYER &&
            !m.material?.name.includes("mirror-silver") &&
            !selfMeshes.has(m) &&
            view?.sees(m),
        );
        mirror.resetRefreshCounter();
      }
    if (reflectionsReady) this.mirrorDirty.clear();
    const ready = !this.settling || this.scene.isReady();
    this.scene.render();
    if (!this.glowWarmed && ready) {
      this.glowWarmed = true;
      this.syncGlowLayerEnabled();
    }
    this.dirty = moreStale;
    this.settling = !ready;
  }
  private updateCatClocks(now: number): void {
    if (!this.clockModels.length) return;
    const swing = Math.round(Math.sin((now * Math.PI * 2) / 1800) * 12) / 12;
    let changed = false;
    for (const model of this.clockModels) {
      for (const mesh of model.meshes)
        if (mesh instanceof Mesh && mesh.morphTargetManager) {
          const manager = mesh.morphTargetManager;
          manager.areUpdatesFrozen = true;
          for (let i = 0; i < manager.numTargets; i++) {
            const target = manager.getTarget(i),
              weight =
                target.name === "clock-left"
                  ? Math.max(0, -swing)
                  : target.name === "clock-right"
                    ? Math.max(0, swing)
                    : 0;
            if (target.influence !== weight) {
              target.influence = weight;
              changed = true;
            }
          }
          manager.areUpdatesFrozen = false;
        }
    }
    if (changed) {
      this.dirty = true;
      const clockMeshes: AbstractMesh[] = [];
      for (const model of this.clockModels) clockMeshes.push(...model.meshes);
      this.invalidateMirrors(clockMeshes);
    }
  }
  dispose(): void {
    this.disposed = true;
    this.loadAbort.abort();
    for (const source of this.sources.values()) source.cache?.dispose();
    for (const model of this.models.values()) this.remove(model);
    for (const template of this.templates.values()) template.dispose();
    this.scene.dispose();
  }
}
export function startApartmentWorld(
  canvas: HTMLCanvasElement,
  options: GraphicsRuntimeOptions = {},
): { world: ApartmentWorld; dispose: () => void } {
  const engine = new Engine(
    canvas,
    false,
    { preserveDrawingBuffer: true, stencil: true },
    false,
  );
  engine.setSize(WIDTH, HEIGHT);
  // A failed VAO allocation can be bypassed without changing any scene detail.
  // Set this before geometries/post-processes are constructed, including on restore.
  if (options.disableVertexArrayObjects) {
    engine.disableVertexArrayObjects = true;
    engine.getCaps().vertexArrayObject = false;
  }
  let world: ApartmentWorld;
  try {
    world = new ApartmentWorld(engine);
  } catch (error) {
    engine.dispose();
    throw error;
  }
  let last = 0,
    visible = true,
    disposed = false,
    failed = false,
    recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  const fail = (error: unknown) => {
    if (disposed || failed) return;
    failed = true;
    clearTimeout(recoveryTimer);
    engine.stopRenderLoop(draw);
    options.onRenderError?.(error);
  };
  const draw = () => {
    const now = performance.now();
    if (disposed || failed || canvas.clientWidth === 0 || now - last < 32)
      return;
    last = now;
    try {
      world.render(now);
    } catch (error) {
      // Context loss may happen during a draw, before its DOM event is delivered.
      // Never let it escape the callback: Babylon would stop scheduling frames.
      if (gl?.isContextLost()) {
        engine.stopRenderLoop(draw);
        return;
      }
      fail(error);
    }
  };
  const visibility = () => {
    engine.stopRenderLoop(draw);
    if (!disposed && !failed && !document.hidden && visible) {
      world.invalidate();
      last = 0;
      engine.runRenderLoop(draw);
    }
  };
  engine.onContextLostObservable.add(() => {
    engine.stopRenderLoop(draw);
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(
      () => fail(new Error("WebGL context did not recover")),
      CONTEXT_RECOVERY_TIMEOUT_MS,
    );
  });
  engine.onContextRestoredObservable.add(() => {
    if (disposed || failed) return;
    clearTimeout(recoveryTimer);
    world.contextRestored();
    visibility();
  });
  const observer = new IntersectionObserver(([entry]) => {
    if (entry && entry.isIntersecting !== visible) {
      visible = entry.isIntersecting;
      visibility();
    }
  });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return {
    world,
    dispose: () => {
      disposed = true;
      clearTimeout(recoveryTimer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      engine.stopRenderLoop();
      world.dispose();
      engine.dispose();
    },
  };
}
export function projectedWorld(camera: FreeCamera, p: Vector3): Vector3 {
  return Vector3.Project(
    p,
    Matrix.Identity(),
    camera.getTransformationMatrix(),
    camera.viewport.toGlobal(WIDTH, HEIGHT),
  );
}
export { DEFAULT_ENVIRONMENT };
