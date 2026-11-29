"""Export the live mascot and a reference for the renderer benchmark.

blender -b assets/fitness/pebble/pebble.blend -P assets/fitness/pebble/export-live.py -- OUTPUT
Run optimize.mjs with the resulting JSON to select and publish a mesh.
"""

import argparse
import json
from math import radians, sin
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import interpolate_bezier

UNIT = 8192
FEATURES = ("Left eye", "Right eye", "Mouth")
# Limits in pebble-live.ts include both idle movement and pointer tracking.
MOTION_LIMITS = {"yaw": 0.205, "pitch": 0.11, "roll": 0.085, "lift": 0.038}


def packed(points):
    return [round(component * UNIT) for point in points for component in point]


def body_variants(body, depsgraph, camera):
    evaluated = body.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        mesh.calc_loop_triangles()
        points = [Vector(round(axis * UNIT) / UNIT for axis in evaluated.matrix_world @ vertex.co)
                  for vertex in mesh.vertices]
        triangles = [tuple(triangle.vertices) for triangle in mesh.loop_triangles]
    finally:
        evaluated.to_mesh_clear()

    def compact(faces):
        vertex_map = {}
        vertices = []
        indices = []
        for face in faces:
            for index in face:
                if index not in vertex_map:
                    vertex_map[index] = len(vertices)
                    vertices.append(points[index])
                indices.append(vertex_map[index])
        return {"positions": packed(vertices), "indices": indices}

    def visible(steps):
        # Split the allowed motion into cells. Bound the camera displacement
        # inside each cell by its rotation and vertical translation.
        angles = [MOTION_LIMITS[axis] for axis in ("yaw", "pitch", "roll")]
        half_angle = sum(angles) / steps
        travel = 2 * camera.length * sin(half_angle / 2) + MOTION_LIMITS["lift"] + 2 / UNIT
        samples = [[limit * ((2 * index + 1) / steps - 1)
                    for index in range(steps)] for limit in angles]
        cameras = [
            (Matrix.Rotation(roll, 3, "Z") @ Matrix.Rotation(pitch, 3, "X")
             @ Matrix.Rotation(yaw, 3, "Y")).transposed() @ camera
            for yaw in samples[0] for pitch in samples[1] for roll in samples[2]
        ]
        faces = []
        for a, b, c in triangles:
            origin = points[a]
            normal = (points[b] - origin).cross(points[c] - origin)
            if normal.length_squared == 0:
                continue
            threshold = normal.dot(origin) - normal.length * travel
            if any(normal.dot(center) >= threshold for center in cameras):
                faces.append((a, b, c))
        return compact(faces)

    return {"reference": compact(triangles), "visible": visible(1), "bounded": visible(5)}


def contour(part, key, surface, depsgraph):
    points = []
    controls = key.data
    for index, point in enumerate(controls):
        following = controls[(index + 1) % len(controls)]
        points.extend(interpolate_bezier(
            point.co, point.handle_right, following.handle_left, following.co, 13
        )[:-1])

    # The silhouette of the rounded bevel sits just outside the spline.
    area = sum(point.x * following.y - point.y * following.x
               for point, following in zip(points, points[1:] + points[:1]))
    direction = 1 if area > 0 else -1
    transform = part.evaluated_get(depsgraph).matrix_world
    inverse = transform.inverted()
    modifier = part.modifiers[0]
    inputs = {item.name: item.identifier for item in modifier.node_group.interface.items_tree
              if item.item_type == "SOCKET" and item.in_out == "INPUT"}
    reference = modifier[inputs["Surface reference"]]
    follow = modifier[inputs["Follow curvature"]]
    cap = []
    for index, point in enumerate(points):
        tangent = points[(index + 1) % len(points)] - points[index - 1]
        outward = Vector((tangent.y, -tangent.x, 0)).normalized()
        point = point + outward * (part.data.bevel_depth * direction)
        point.z = part.data.extrude
        world = transform @ point
        hit, *_ = surface.ray_cast(Vector((world.x, world.y, 4)), Vector((0, 0, -1)))
        if hit is not None:
            point.z += ((inverse @ hit).z - reference) * follow
        cap.append(transform @ point)
    return packed(cap)


def export(output, eye_scale):
    scene = bpy.context.scene
    rig = bpy.data.objects["Pebble controls"]
    if eye_scale is not None:
        rig["eye_scale"] = eye_scale
        rig.update_tag()
        bpy.context.view_layer.update()
    body = bpy.data.objects["Rounded bell"]
    parts = [bpy.data.objects[name] for name in FEATURES]
    eyes = parts[:2]
    eye_offsets = [eye.delta_location.copy() for eye in eyes]
    scene.frame_set(1)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    camera = scene.camera.evaluated_get(depsgraph)
    # Keep the close-up lens and orbit a little higher and to the side.
    orbit = Matrix.Rotation(radians(-4), 4, "X") @ Matrix.Rotation(radians(-5), 4, "Y")
    view = orbit @ camera.matrix_world
    projection = camera.calc_matrix_camera(depsgraph, x=256, y=256) @ view.inverted()
    surface = BVHTree.FromObject(body, depsgraph)
    variants = body_variants(body, depsgraph, view.translation)
    poses = {}
    for marker in scene.timeline_markers:
        scene.frame_set(marker.frame)
        gaze_inset = 0.06 if marker.name == "Nudge" else 0
        for eye, offset, inset in zip(eyes, eye_offsets, (0.17, -0.17)):
            eye.delta_location.x = offset.x + inset - gaze_inset
            eye.delta_location.y = offset.y + 0.11 - gaze_inset
        bpy.context.view_layer.update()

        def sample(part, name):
            keys = part.data.shape_keys.key_blocks
            return contour(part, keys.get(name) or keys["Basis"], surface, depsgraph)

        poses[marker.name.lower()] = {
            "face": [sample(part, marker.name) for part in parts],
            "blink": [sample(eye, "Rest") for eye in eyes],
        }

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({
        "unit": UNIT,
        "camera": [component for column in projection.transposed() for component in column],
        "limits": MOTION_LIMITS,
        "variants": variants,
        "poses": poses,
    }, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--eye-scale", type=float)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if args.eye_scale is not None and not 0.65 <= args.eye_scale <= 1.35:
        parser.error("--eye-scale must be between 0.65 and 1.35")
    export(args.output, args.eye_scale)
