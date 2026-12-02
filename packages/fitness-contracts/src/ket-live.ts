/// <reference lib="dom" />

import earcut from "earcut";
import model from "../assets/ket/live-mesh.json";
import type { KetExpression } from "./ket";

type Graphics = WebGLRenderingContext | WebGL2RenderingContext;
type Surface = { positions: number[]; indices: number[] };
export type KetAppearance = "light" | "dark";
export type KetGeometry = {
  unit: number;
  camera: number[];
  limits: { yaw: number; pitch: number; roll: number; lift: number };
  body: Surface;
  poses: Record<KetExpression, { face: number[][]; blink: number[][] }>;
};

const PALETTES: Record<
  KetAppearance,
  {
    body: readonly [number, number, number, number];
    face: readonly [number, number, number, number];
  }
> = {
  light: {
    body: [20 / 255, 22 / 255, 18 / 255, 1],
    face: [200 / 255, 245 / 255, 59 / 255, 1],
  },
  dark: {
    body: [200 / 255, 245 / 255, 59 / 255, 1],
    face: [17 / 255, 19 / 255, 14 / 255, 1],
  },
};

const vertexShader = `
  attribute vec3 a_position;
  uniform mat4 u_camera;
  uniform vec3 u_cos;
  uniform vec3 u_sin;
  uniform float u_lift;

  void main() {
    vec3 point = a_position;
    point.xz = mat2(u_cos.x, -u_sin.x, u_sin.x, u_cos.x) * point.xz;
    point.yz = mat2(u_cos.y, u_sin.y, -u_sin.y, u_cos.y) * point.yz;
    point.xy = mat2(u_cos.z, u_sin.z, -u_sin.z, u_cos.z) * point.xy;
    point.y += u_lift;
    gl_Position = u_camera * vec4(point, 1.0);
    gl_Position.xy *= 0.9375;
  }
`;

const fragmentShader = `
  precision mediump float;
  uniform vec4 u_ink;

  void main() {
    gl_FragColor = u_ink;
  }
`;

function compile(gl: Graphics, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Ket could not allocate a shader.");
  try {
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(
        gl.getShaderInfoLog(shader) || "Ket could not compile a shader.",
      );
    }
    return shader;
  } catch (error) {
    gl.deleteShader(shader);
    throw error;
  }
}

function createProgram(gl: Graphics) {
  const program = gl.createProgram();
  if (!program) throw new Error("Ket could not allocate a program.");
  const shaders: WebGLShader[] = [];
  try {
    for (const { type, source } of [
      { type: gl.VERTEX_SHADER, source: vertexShader },
      { type: gl.FRAGMENT_SHADER, source: fragmentShader },
    ]) {
      const shader = compile(gl, type, source);
      shaders.push(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(
        gl.getProgramInfoLog(program) || "Ket could not link its program.",
      );
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

type Mesh = { vertices: WebGLBuffer; triangles: WebGLBuffer; count: number };

function clamp(value: number) {
  return Math.max(-1, Math.min(1, value));
}

function idleMotion(random: () => number, blinks: boolean) {
  const between = (low: number, high: number) => low + (high - low) * random();
  let blinkAt = between(1.25, 2.15);
  let blinkDuration = between(0.18, 0.28);
  const turn = between(1.15, 1.55);
  const nod = between(0.68, 0.88);
  const roll = between(1.05, 1.35);
  const breath = between(1.55, 1.95);
  let previous = 0;
  return (seconds: number) => {
    if (seconds < previous) blinkAt = seconds + between(1.25, 2.15);
    previous = seconds;
    if (seconds > blinkAt + blinkDuration) {
      blinkAt = seconds + between(3.1, 5.5);
      blinkDuration = between(0.18, 0.28);
    }
    const progress = (seconds - blinkAt) / blinkDuration;
    const lid = blinks
      ? Math.max(0, Math.min(progress / 0.44, (1 - progress) / 0.56))
      : 0;
    return {
      turn: Math.sin(seconds * turn),
      nod: Math.sin(seconds * nod),
      roll: Math.sin(seconds * roll),
      breath: Math.sin(seconds * breath),
      closure: lid * lid * (3 - 2 * lid),
    };
  };
}

function motionTrack(random: () => number, blinks: boolean) {
  const idle = idleMotion(random, blinks);
  let look = { x: 0, y: 0 };
  return (seconds: number, target: { x: number; y: number }) => {
    look = {
      x: look.x + (clamp(target.x) - look.x) * 0.16,
      y: look.y + (clamp(target.y) - look.y) * 0.16,
    };
    return { movement: idle(seconds), look };
  };
}

// A heading can get a new GL surface when its route opens. Keep the figure's
// rhythm and gaze in the same track while the surface or expression changes.
const headingMotion = motionTrack(Math.random, true);
let headingStart: number | undefined;

function headingSeconds() {
  const now = performance.now();
  return (now - (headingStart ??= now)) / 1000;
}

export function createKetRenderer(
  gl: Graphics,
  expression: KetExpression,
  {
    geometry = model,
    random = Math.random,
    exclusiveContext = false,
    continuous = false,
    appearance = "light",
  }: {
    geometry?: KetGeometry;
    random?: () => number;
    exclusiveContext?: boolean;
    continuous?: boolean;
    appearance?: KetAppearance;
  } = {},
) {
  const palette = PALETTES[appearance];
  const program = createProgram(gl);
  const locations = {
    position: gl.getAttribLocation(program, "a_position"),
    camera: gl.getUniformLocation(program, "u_camera"),
    sin: gl.getUniformLocation(program, "u_sin"),
    cos: gl.getUniformLocation(program, "u_cos"),
    lift: gl.getUniformLocation(program, "u_lift"),
    ink: gl.getUniformLocation(program, "u_ink"),
  };
  const buffers: WebGLBuffer[] = [];
  function buffer() {
    const result = gl.createBuffer();
    if (!result) throw new Error("Ket could not allocate geometry.");
    buffers.push(result);
    return result;
  }
  function upload(
    mesh: Mesh,
    values: Float32Array<ArrayBuffer>,
    indices: number[],
    usage: number,
  ) {
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, values, usage);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.triangles);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.from(indices), usage);
    mesh.count = indices.length;
  }
  function mesh(points: number[], indices: number[]) {
    const result = { vertices: buffer(), triangles: buffer(), count: 0 };
    upload(
      result,
      Float32Array.from(points, (point) => point / geometry.unit),
      indices,
      gl.STATIC_DRAW,
    );
    return result;
  }
  function draw(surface: Mesh) {
    gl.bindBuffer(gl.ARRAY_BUFFER, surface.vertices);
    gl.vertexAttribPointer(locations.position, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, surface.triangles);
    gl.drawElements(gl.TRIANGLES, surface.count, gl.UNSIGNED_SHORT, 0);
  }
  function dispose() {
    // Expo GL can confuse a buffer and a program with the same numeric name.
    // On iPhone, Ket owns the whole GLView and can unbind directly.
    if (exclusiveContext || gl.getParameter(gl.CURRENT_PROGRAM) === program) {
      gl.useProgram(null);
    }
    for (const item of buffers) gl.deleteBuffer(item);
    gl.deleteProgram(program);
  }

  try {
    const body = mesh(geometry.body.positions, geometry.body.indices);
    const pose = geometry.poses[expression];
    const face = pose.face.map((points) =>
      mesh(points, earcut(points, undefined, 3)),
    );
    const blinks = expression !== "rest" && expression !== "celebrate";
    const animate = continuous ? headingMotion : motionTrack(random, blinks);
    const movingLids = blinks
      ? pose.blink.map((closed, eye) => ({
          mesh: { vertices: buffer(), triangles: buffer(), count: 0 },
          open: pose.face[eye] ?? closed,
          closed,
          values: new Float32Array(closed.length),
        }))
      : [];
    const limits = geometry.limits;

    gl.useProgram(program);
    gl.enableVertexAttribArray(locations.position);
    gl.uniformMatrix4fv(
      locations.camera,
      false,
      new Float32Array(geometry.camera),
    );
    gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);

    return {
      draw(seconds: number, target: { x: number; y: number }) {
        const { movement, look } = animate(
          continuous ? headingSeconds() : seconds,
          target,
        );
        const yaw = limits.yaw * (movement.turn * 0.46 + look.x * 0.54);
        const pitch = limits.pitch * (movement.nod * 0.32 + look.y * 0.68);
        const roll = limits.roll * (movement.roll * 0.53 - look.x * 0.47);
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform3f(
          locations.sin,
          Math.sin(yaw),
          Math.sin(pitch),
          Math.sin(roll),
        );
        gl.uniform3f(
          locations.cos,
          Math.cos(yaw),
          Math.cos(pitch),
          Math.cos(roll),
        );
        gl.uniform1f(locations.lift, movement.breath * limits.lift);
        gl.uniform4f(locations.ink, ...palette.body);
        draw(body);

        // Depth testing keeps the curved face behind the body wherever it turns away.
        gl.uniform4f(locations.ink, ...palette.face);
        face.forEach((part, index) => {
          const eye = movement.closure > 0 ? movingLids[index] : undefined;
          if (!eye) {
            draw(part);
            return;
          }
          // Triangulating the interpolated outline keeps the closing crescent filled.
          for (const [i, open] of eye.open.entries()) {
            eye.values[i] =
              (open + ((eye.closed[i] ?? open) - open) * movement.closure) /
              geometry.unit;
          }
          upload(
            eye.mesh,
            eye.values,
            earcut(eye.values, undefined, 3),
            gl.DYNAMIC_DRAW,
          );
          draw(eye.mesh);
        });
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
