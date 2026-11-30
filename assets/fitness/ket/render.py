"""Build Ket's editable Blender scene and render its expression presets."""

import argparse
from dataclasses import dataclass
from math import atan2, cos, pi, radians, sin, tan
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector


EYE_SCALE = 1.0
MIN_EYE_SCALE = 0.65
MAX_EYE_SCALE = 1.35
OUTPUT_DIRECTORY = Path("dist") / "ket-rig"
POSE_INTERVAL = 12
FEATURES = ("Left eye", "Right eye", "Mouth")

# Closed Bézier profiles viewed from the front. Each segment has two handles
# followed by the next anchor. The handle opening winds opposite the outline.
BODY = (
    (0.0, 1.12),
    (
        ((0.57, 1.12), (0.78, 0.94), (0.77, 0.65)),
        ((0.78, 0.47), (0.71, 0.31), (0.64, 0.17)),
        ((0.62, 0.12), (0.67, 0.08), (0.71, 0.04)),
        ((0.89, -0.12), (1.07, -0.44), (1.08, -0.68)),
        ((1.11, -0.94), (0.94, -1.12), (0.62, -1.12)),
        ((0.33, -1.12), (-0.33, -1.12), (-0.62, -1.12)),
        ((-0.94, -1.12), (-1.11, -0.94), (-1.08, -0.68)),
        ((-1.07, -0.44), (-0.89, -0.12), (-0.71, 0.04)),
        ((-0.67, 0.08), (-0.62, 0.12), (-0.64, 0.17)),
        ((-0.71, 0.31), (-0.78, 0.47), (-0.77, 0.65)),
        ((-0.78, 0.94), (-0.57, 1.12), (0.0, 1.12)),
    ),
)

HANDLE_OPENING = (
    (0.0, 0.91),
    (
        ((-0.37, 0.91), (-0.60, 0.86), (-0.61, 0.62)),
        ((-0.62, 0.51), (-0.55, 0.38), (-0.48, 0.31)),
        ((-0.44, 0.28), (-0.39, 0.29), (-0.33, 0.30)),
        ((-0.12, 0.35), (0.12, 0.35), (0.33, 0.30)),
        ((0.39, 0.29), (0.44, 0.28), (0.48, 0.31)),
        ((0.55, 0.38), (0.62, 0.51), (0.61, 0.62)),
        ((0.60, 0.86), (0.37, 0.91), (0.0, 0.91)),
    ),
)

def rounded_rectangle(width, height, radius):
    x, y = width / 2, height / 2
    r = radius
    k = r * 0.55228475
    return (
        (-x + r, y),
        (
            ((-x + r, y), (x - r, y), (x - r, y)),
            ((x - r + k, y), (x, y - r + k), (x, y - r)),
            ((x, y - r), (x, -y + r), (x, -y + r)),
            ((x, -y + r - k), (x - r + k, -y), (x - r, -y)),
            ((x - r, -y), (-x + r, -y), (-x + r, -y)),
            ((-x + r - k, -y), (-x, -y + r - k), (-x, -y + r)),
            ((-x, -y + r), (-x, y - r), (-x, y - r)),
            ((-x, y - r + k), (-x + r - k, y), (-x + r, y)),
        ),
    )


def semicircle(center, normal, tangent, radius):
    # Three cubic segments give the rounded tip the same topology as an eye corner.
    step = pi / 3
    handle = 4 / 3 * tan(step / 4) * radius
    nodes = [
        (
            center + radius * (cos(angle) * normal + sin(angle) * tangent),
            -sin(angle) * normal + cos(angle) * tangent,
        )
        for angle in (0, step, 2 * step, pi)
    ]
    return tuple(
        (tuple(start + handle * outgoing), tuple(end - handle * incoming), tuple(end))
        for (start, outgoing), (end, incoming) in zip(nodes, nodes[1:])
    )


def curved_stroke(width, thickness, arch, *, tilt=0, y=0):
    """Draw an eyelid or smile with smooth, rounded ends."""
    radius = thickness / 2
    shoulder = width / 2 - radius
    left = Vector((-shoulder, y - tilt / 2))
    right = Vector((shoulder, y + tilt / 2))
    left_handle = Vector((-shoulder / 3, left.y + arch * 4 / 3))
    right_handle = Vector((shoulder / 3, right.y + arch * 4 / 3))
    left_tangent = (left_handle - left).normalized()
    right_tangent = (right - right_handle).normalized()
    left_normal = Vector((-left_tangent.y, left_tangent.x))
    right_normal = Vector((-right_tangent.y, right_tangent.x))
    left_offset = radius * left_normal
    right_offset = radius * right_normal
    return (
        tuple(left + left_offset),
        (
            (tuple(left_handle + left_offset), tuple(right_handle + right_offset), tuple(right + right_offset)),
            *semicircle(right, right_normal, right_tangent, radius),
            (tuple(right_handle - right_offset), tuple(left_handle - left_offset), tuple(left - left_offset)),
            *semicircle(left, -left_normal, -left_tangent, radius),
        ),
    )


def place(profile, *, angle=0.0, x=0.0, y=0.0):
    """Rotate a profile about its origin by degrees, then move it."""
    turn = Matrix.Rotation(radians(angle), 2)
    shift = Vector((x, y))

    def move(point):
        return tuple(turn @ Vector(point) + shift)

    start, segments = profile
    return move(start), tuple(tuple(move(point) for point in segment) for segment in segments)


def corner_cap(center, entering, leaving, radius):
    """Turn clockwise around a rounded corner in three equal cubic segments."""
    start, end = atan2(entering.y, entering.x), atan2(leaving.y, leaving.x)
    sweep = (start - end) % (2 * pi)
    handle = 4 / 3 * tan(sweep / 12) * radius
    directions = [
        Vector((cos(start - sweep * step / 3), sin(start - sweep * step / 3)))
        for step in range(4)
    ]
    nodes = [(center + radius * Vector((-d.y, d.x)), d) for d in directions]
    return tuple(
        (tuple(begin + handle * outgoing), tuple(finish - handle * incoming), tuple(finish))
        for (begin, outgoing), (finish, incoming) in zip(nodes, nodes[1:])
    )


def grin(width, depth, lip_curve, corner, *, drop=62, x=0.0, y=0.0):
    """Draw an open laughing mouth: a gently curved top lip over a deep bowl.

    drop is how steeply, in degrees, the lower lip leaves each corner.
    """
    half = width / 2 - corner
    slope = 2 * atan2(lip_curve, half)
    lip = 2 * half / (3 * cos(slope / 2) ** 2) - 4 / 3 * tan(slope / 2) * corner
    right, left = Vector((half, 0)), Vector((-half, 0))
    right_tangent = Vector((cos(slope), sin(slope)))
    left_tangent = Vector((cos(slope), -sin(slope)))
    down_right = Vector((-cos(radians(drop)), -sin(radians(drop))))
    up_left = Vector((-cos(radians(drop)), sin(radians(drop))))
    top_left = left + corner * Vector((-left_tangent.y, left_tangent.x))
    top_right = right + corner * Vector((-right_tangent.y, right_tangent.x))
    low_right = right + corner * Vector((-down_right.y, down_right.x))
    low_left = left + corner * Vector((-up_left.y, up_left.x))
    bowl = (depth + low_right.y) / (0.75 * sin(radians(drop)))
    profile = (
        tuple(top_left),
        (
            (tuple(top_left + lip * left_tangent), tuple(top_right - lip * right_tangent), tuple(top_right)),
            *corner_cap(right, right_tangent, down_right, corner),
            (tuple(low_right + bowl * down_right), tuple(low_left - bowl * up_left), tuple(low_left)),
            *corner_cap(left, up_left, left_tangent, corner),
        ),
    )
    return place(profile, x=x, y=y)


def arc_stroke(width, thickness, curve, *, angle=0.0, x=0.0, y=0.0):
    """Draw a closed eye or mouth as an even-weight circular arc with round caps.

    The ends sit on y and the centreline dips by curve at the middle, so a
    positive curve smiles and a negative curve arches like a happy closed eye.
    """
    radius = thickness / 2
    half = width / 2 - radius
    slope = 2 * atan2(curve, half)
    # Exact cubic handles for concentric arcs; this form stays finite when flat.
    centre = 2 * half / (3 * cos(slope / 2) ** 2)
    bend = 4 / 3 * tan(slope / 2) * radius
    upper, lower = centre - bend, centre + bend
    right, left = Vector((half, 0)), Vector((-half, 0))
    right_tangent = Vector((cos(slope), sin(slope)))
    left_tangent = Vector((cos(slope), -sin(slope)))
    right_normal = Vector((-right_tangent.y, right_tangent.x))
    left_normal = Vector((-left_tangent.y, left_tangent.x))
    top_left, top_right = left + radius * left_normal, right + radius * right_normal
    low_right, low_left = right - radius * right_normal, left - radius * left_normal
    profile = (
        tuple(top_left),
        (
            (tuple(top_left + upper * left_tangent), tuple(top_right - upper * right_tangent), tuple(top_right)),
            *semicircle(right, right_normal, right_tangent, radius),
            (tuple(low_right - lower * right_tangent), tuple(low_left + lower * left_tangent), tuple(low_left)),
            *semicircle(left, -left_normal, -left_tangent, radius),
        ),
    )
    return place(profile, angle=angle, x=x, y=y)


def rounded_quad(corners, radii):
    """Round a convex quadrilateral given clockwise from its top-left corner."""
    corners = [Vector(corner) for corner in corners]
    arcs = []
    for index, corner in enumerate(corners):
        incoming = (corner - corners[index - 1]).normalized()
        outgoing = (corners[(index + 1) % 4] - corner).normalized()
        turn = incoming.angle(outgoing)
        reach = radii[index] * tan(turn / 2)
        handle = 4 / 3 * tan(turn / 4) * radii[index]
        before, after = corner - reach * incoming, corner + reach * outgoing
        arcs.append((before, before + handle * incoming, after - handle * outgoing, after))

    # Match rounded_rectangle: start on the top edge, then edge, corner, edge.
    segments = []
    for index in range(4):
        start, end = arcs[index][3], arcs[(index + 1) % 4][0]
        segments.append((tuple(start), tuple(end), tuple(end)))
        segments.append(tuple(tuple(point) for point in arcs[(index + 1) % 4][1:]))
    return tuple(arcs[0][3]), tuple(segments)


def lidded_eye(inner_top, outer_top, *, mirror=False):
    """Lower the upper lid of the open eye so it slopes down toward the nose."""
    x, bottom = 0.248 / 2, -0.200
    left_top, right_top = (inner_top, outer_top) if mirror else (outer_top, inner_top)
    left_radius, right_radius = (0.058, 0.070) if mirror else (0.070, 0.058)
    return rounded_quad(
        ((-x, left_top), (x, right_top), (x, bottom), (-x, bottom)),
        (left_radius, right_radius, 0.094, 0.094),
    )


OPEN_EYE = rounded_rectangle(0.248, 0.400, 0.094)
SMILE = curved_stroke(0.342, 0.066, -0.093, y=0.040)
EYE_TOP, EYE_BOTTOM = 0.200, -0.200


@dataclass(frozen=True)
class FacePose:
    profiles: tuple
    offsets: tuple = ((0, 0), (0, 0), (0, 0))


# All profiles follow eight corresponding Bézier points so Blender can
# interpolate a corner, lid, or lip against its counterpart in another pose.
# Closed eyes and mouths use even-weight arcs so they read as one drawn line.
HAPPY_LID = dict(width=0.300, thickness=0.076, curve=-0.056)
RESTING_LID = dict(width=0.284, thickness=0.072, curve=0.036)
POSES = {
    "default": FacePose((OPEN_EYE, OPEN_EYE, SMILE)),
    # A bright sideways glance: both eyes open a little wider and look the
    # same way, and a small round mouth says "oh, hey".
    "nudge": FacePose(
        (
            rounded_rectangle(0.252, 0.424, 0.100),
            rounded_rectangle(0.252, 0.424, 0.100),
            rounded_rectangle(0.146, 0.170, 0.071),
        ),
        ((0.078, 0.022), (0.078, 0.022), (0.062, -0.006)),
    ),
    # The closing eye's cheek pushes up and pulls that mouth corner with it.
    "wink": FacePose(
        (
            OPEN_EYE,
            arc_stroke(**HAPPY_LID, angle=-5, y=-0.028),
            arc_stroke(0.350, 0.068, 0.084, angle=9, x=0.010, y=0.034),
        ),
        ((0, 0.006), (-0.006, 0.020), (0.018, 0)),
    ),
    # Lids lower and slope toward the nose; the mouth sets into a firm line.
    "focus": FacePose(
        (
            lidded_eye(0.036, 0.104),
            lidded_eye(0.036, 0.104, mirror=True),
            arc_stroke(0.196, 0.068, 0.010),
        ),
        ((0.010, -0.018), (-0.010, -0.018), (0, -0.004)),
    ),
    # Both eyes squeeze into happy arches as the grin opens wide.
    "celebrate": FacePose(
        (
            arc_stroke(**HAPPY_LID, angle=6, y=-0.018),
            arc_stroke(**HAPPY_LID, angle=-6, y=-0.018),
            grin(0.392, 0.172, 0.034, 0.032, y=0.060),
        ),
        ((0, 0.026), (0, 0.026), (0, 0.004)),
    ),
    # Relaxed lids droop at the outer corners above a small, settled smile.
    "rest": FacePose(
        (
            arc_stroke(**RESTING_LID, angle=4, y=-0.082),
            arc_stroke(**RESTING_LID, angle=-4, y=-0.082),
            arc_stroke(0.216, 0.060, 0.034, y=0.008),
        ),
        ((0, -0.016), (0, -0.016), (0, -0.010)),
    ),
}
POSE_FRAMES = {name: 1 + index * POSE_INTERVAL for index, name in enumerate(POSES)}
EXPRESSION_CONTROLS = tuple(name for name in POSES if name != "default")
CLOSING_EXPRESSIONS = (("celebrate", "rest"), ("wink", "celebrate", "rest"), ())
# Poses that already lower the upper lid, so a closing guide must not add more.
LIDDED_EXPRESSIONS = ("focus",)


def lid_corrective(base, closed):
    """Guide a closing eye through a clean half-lidded shape.

    A real blink lowers the upper lid further than the lower lid rises, so at
    half closure the eye is a shorter rounded rectangle sitting low, which
    then bends into the closed arc.
    """
    anchors = [closed[0], *(segment[2] for segment in closed[1])]
    closed_top = max(y for _, y in anchors)
    closed_bottom = min(y for _, y in anchors)
    top = (EYE_TOP + closed_top) / 2 - 0.018
    bottom = (EYE_BOTTOM + closed_bottom) / 2
    height = top - bottom
    midway = place(rounded_rectangle(0.258, height, min(0.090, height / 2 - 0.004)), y=(top + bottom) / 2)

    def correction(open_point, closed_point, guide_point):
        return (
            guide_point[0] + (open_point[0] - closed_point[0]) / 2,
            guide_point[1] + (open_point[1] - closed_point[1]) / 2,
        )

    return (
        correction(base[0], closed[0], midway[0]),
        tuple(
            tuple(correction(*points) for points in zip(open_segment, closed_segment, guide_segment))
            for open_segment, closed_segment, guide_segment in zip(base[1], closed[1], midway[1])
        ),
    )


def set_profile(points, profile):
    start, segments = profile
    if len(points) != len(segments):
        raise ValueError("The profile and target must have the same number of points.")
    for index, point in enumerate(points):
        point.co = (*start, 0) if index == 0 else (*segments[index - 1][2], 0)
        point.handle_left = (*segments[index - 1][1], 0)
        point.handle_right = (*segments[index][0], 0)


def add_profile(curve, profile):
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(profile[1]) - 1)
    spline.use_cyclic_u = True
    spline.use_smooth = True
    for point in spline.bezier_points:
        point.handle_left_type = point.handle_right_type = "FREE"
    set_profile(spline.bezier_points, profile)


def solid_profile(name, profiles, material, extrude, bevel, parent):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "2D"
    curve.resolution_u = 24
    curve.fill_mode = "BOTH"
    curve.extrude = extrude
    curve.bevel_depth = bevel
    curve.bevel_resolution = 6
    for profile in profiles:
        add_profile(curve, profile)
    curve.materials.append(material)
    obj = bpy.data.objects.new(name, curve)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    return obj


def flat_material(name, hex_color):
    def linear(byte):
        channel = byte / 255
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4

    color = tuple(linear(int(hex_color[index:index + 2], 16)) for index in (0, 2, 4)) + (1,)
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    nodes = material.node_tree.nodes
    nodes.clear()
    ink = nodes.new("ShaderNodeEmission")
    ink.inputs["Color"].default_value = color
    output = nodes.new("ShaderNodeOutputMaterial")
    material.node_tree.links.new(ink.outputs[0], output.inputs["Surface"])
    return material


def property_driver(owner, data_path, rig, variables, expression, index=None):
    fcurve = owner.driver_add(data_path, index) if index is not None else owner.driver_add(data_path)
    driver = fcurve.driver
    for name in variables:
        variable = driver.variables.new()
        variable.name = name
        variable.type = "SINGLE_PROP"
        variable.targets[0].id = rig
        variable.targets[0].data_path = f'["{name}"]'
    driver.expression = expression


def animate_pose_controls(scene, rig):
    for control in EXPRESSION_CONTROLS:
        rig[control] = 0.0
        rig.id_properties_ui(control).update(
            min=0.0, max=1.0, default=0.0,
            description=f"{control.title()} expression weight",
        )

    for name, frame in POSE_FRAMES.items():
        scene.timeline_markers.new(name.title(), frame=frame)
        for control in EXPRESSION_CONTROLS:
            rig[control] = float(control == name)
            rig.keyframe_insert(data_path=f'["{control}"]', frame=frame, group="Expression weights")

    rig.animation_data.action.name = "Ket expression presets"


def add_shape_target(part, rig, name, profile, weight):
    key = part.shape_key_add(name=name, from_mix=False)
    set_profile(key.data, profile)
    property_driver(key, "value", rig, EXPRESSION_CONTROLS, weight)


def rig_face(rig, cream):
    default = POSES["default"]
    anchors = ((-0.53, -0.60), (0.53, -0.60), (0.0, -0.755))
    total_weight = " + ".join(EXPRESSION_CONTROLS)
    normalization = f"max(1.0, {total_weight})"

    for index, (label, anchor) in enumerate(zip(FEATURES, anchors)):
        base_profile = default.profiles[index]
        part = solid_profile(label, (base_profile,), cream, 0.009, 0.012, rig)
        part.location = (*anchor, 0.357)
        part.shape_key_add(name="Basis")
        closing_poses = CLOSING_EXPRESSIONS[index]

        for control in EXPRESSION_CONTROLS:
            target = POSES[control].profiles[index]
            if target == base_profile:
                continue
            add_shape_target(part, rig, control.title(), target, f"{control} / {normalization}")
            if control in closing_poses:
                lowered = (*closing_poses, *LIDDED_EXPRESSIONS)
                closure = f"({' + '.join(lowered)}) / {normalization}"
                # The correction peaks halfway and fades out as the lid reaches a closed or lowered pose.
                weight = f"4 * {control} / {normalization} * (1 - {closure})"
                add_shape_target(part, rig, f"{control.title()} lid guide", lid_corrective(base_profile, target), weight)

        for axis, position in enumerate(anchor):
            terms = [
                f"{pose} * {POSES[pose].offsets[index][axis]}"
                for pose in EXPRESSION_CONTROLS
                if POSES[pose].offsets[index][axis] != 0
            ]
            if terms:
                offset = " + ".join(terms)
                property_driver(part, "location", rig, EXPRESSION_CONTROLS, f"{position} + ({offset}) / {normalization}", axis)
            if label != "Mouth":
                property_driver(part, "scale", rig, ("eye_scale",), "eye_scale", axis)


def build_ket(scene, eye_scale):
    rig = bpy.data.objects.new("Ket controls", None)
    scene.collection.objects.link(rig)
    rig.empty_display_type = "CIRCLE"
    rig.empty_display_size = 0.20
    rig["eye_scale"] = eye_scale
    rig.id_properties_ui("eye_scale").update(
        min=MIN_EYE_SCALE, max=MAX_EYE_SCALE, default=EYE_SCALE,
        description="Width and height multiplier for both eyes in every expression",
    )

    body = flat_material("Ket body blue", "0647FF")
    face = flat_material("Ket face white", "FFFFFF")
    solid_profile("Ket body", (BODY, HANDLE_OPENING), body, 0.255, 0.104, rig)
    animate_pose_controls(scene, rig)
    rig_face(rig, face)

    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)


def make_camera(scene, name, location, scale):
    camera = bpy.data.cameras.new(name)
    camera.type = "ORTHO"
    camera.ortho_scale = scale
    obj = bpy.data.objects.new(name, camera)
    scene.collection.objects.link(obj)
    obj.location = location
    # The profile is upright along world Y. Keep that axis up in both views.
    back = obj.location.normalized()
    right = Vector((0, 1, 0)).cross(back).normalized()
    up = back.cross(right)
    obj.rotation_euler = Matrix((right, up, back)).transposed().to_euler()
    return obj


def build_scene(args):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "Ket"
    scene.frame_start = 1
    scene.frame_end = max(POSE_FRAMES.values())
    build_ket(scene, args.eye_scale)

    front = make_camera(scene, "Front", (0, 0, 8), 3.20)
    alternate = make_camera(scene, "Three-quarter", (3.8, 1.65, 7.3), 3.36)
    scene.camera = front if args.view == "front" else alternate
    scene.view_settings.view_transform = "Standard"
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.adaptive_threshold = 0.025
    scene.render.resolution_x = scene.render.resolution_y = args.size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True

    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.region_3d.view_perspective = "CAMERA"
                area.spaces.active.overlay.show_overlays = False
                area.spaces.active.shading.color_type = "MATERIAL"
    scene.frame_set(1)
    return scene


def parse_args():
    arguments = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--eye-scale", type=float, default=EYE_SCALE, help="Eye size in every expression")
    parser.add_argument("--out", type=Path, default=OUTPUT_DIRECTORY, help="Output directory")
    parser.add_argument("--size", type=int, default=1024, help="Square PNG dimension in pixels")
    parser.add_argument("--samples", type=int, default=32, help="Maximum Cycles samples per pixel")
    parser.add_argument("--expression", choices=tuple(POSES), help="Render a single expression")
    parser.add_argument("--view", choices=("front", "three-quarter"), default="front", help="Render camera")
    parser.add_argument("--no-blend", action="store_true", help="Export PNGs only")
    args = parser.parse_args(arguments)
    if not MIN_EYE_SCALE <= args.eye_scale <= MAX_EYE_SCALE:
        parser.error(f"--eye-scale must be between {MIN_EYE_SCALE} and {MAX_EYE_SCALE}")
    if args.size < 1 or args.samples < 1:
        parser.error("--size and --samples must be positive")
    args.out = args.out.resolve()
    return args


def render_still(scene, expression, output):
    scene.frame_set(POSE_FRAMES[expression])
    scene.render.filepath = str(output)
    camera = scene.camera
    original_lens = camera.data.lens
    original_view = None
    try:
        if expression == "nudge" and camera.name == "Front":
            # Orbit the close-up camera so both eyes sit within the blue outline.
            original_view = camera.matrix_world.copy()
            yaw = Matrix.Rotation(radians(9), 4, "Y")
            pitch = Matrix.Rotation(radians(-4), 4, "X")
            camera.matrix_world = pitch @ yaw @ original_view
            if camera.data.type == "PERSP":
                # Pull back to soften perspective and lengthen the lens to keep the framing.
                camera.matrix_world @= Matrix.Translation((0, 0, 0.4))
                camera.data.lens *= 4 / 3
        bpy.ops.render.render(write_still=True)
    finally:
        if original_view is not None:
            camera.matrix_world = original_view
            camera.data.lens = original_lens


def main():
    args = parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    scene = build_scene(args)
    if not args.no_blend:
        bpy.context.preferences.filepaths.save_version = 0
        scene.render.filepath = "//"
        bpy.ops.wm.save_as_mainfile(filepath=str(args.out / "ket.blend"))

    suffix = "-three-quarter" if args.view == "three-quarter" else ""
    for name in POSE_FRAMES:
        if args.expression and name != args.expression:
            continue
        render_still(scene, name, args.out / f"ket-{name}{suffix}.png")


if __name__ == "__main__":
    main()
