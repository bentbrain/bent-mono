"""Render PNG frames with Blender.

blender -b assets/fitness/pebble/pebble.blend -P assets/fitness/pebble/animate.py -- OUTPUT
"""
import sys
from math import pi, radians, sin
from pathlib import Path

import bpy


def smoothstep(value):
    value = min(1, max(0, value))
    return value * value * (3 - 2 * value)


def render(output):
    scene = bpy.context.scene
    rig = bpy.data.objects["Pebble controls"]
    poses = {marker.name: marker.frame for marker in scene.timeline_markers}
    eyes = [bpy.data.objects[name] for name in ("Left eye", "Right eye")]
    eye_offsets = [eye.delta_location.copy() for eye in eyes]
    lids = [eye.data.shape_keys for eye in eyes]
    for keys in lids:
        # The blink takes over the lid shapes. The rest of the face keeps its pose controls.
        for key in list(keys.key_blocks)[1:]:
            key.driver_remove("value")

    scene.render.resolution_x = scene.render.resolution_y = 256
    scene.render.resolution_percentage = 100
    scene.render.dither_intensity = 0
    scene.cycles.samples = 10
    scene.cycles.use_denoising = False

    for expression in ("Default", "Nudge", "Focus", "Rest", "Celebrate"):
        folder = output / expression.lower()
        folder.mkdir(parents=True, exist_ok=True)
        scene.frame_set(poses[expression])
        # Nudge looks up and to the side, so its gaze needs a little more room.
        gaze_inset = 0.06 if expression == "Nudge" else 0
        for eye, offset, inset in zip(eyes, eye_offsets, (0.17, -0.17)):
            eye.delta_location.x = offset.x + inset - gaze_inset
            eye.delta_location.y = offset.y + 0.11 - gaze_inset
        for frame in range(33):
            progress = frame / 32
            lift = sin(pi * progress)
            sway = sin(2 * pi * progress) * lift
            rig.rotation_euler = (radians(-4 * lift), radians(8 * sway), radians(8 * sway))
            rig.location.y = 0.13 * lift ** 2
            blink = 0
            if expression not in ("Rest", "Celebrate"):
                blink = smoothstep(1 - abs(frame - 16) / 2.5)
            for keys in lids:
                for key in list(keys.key_blocks)[1:]:
                    pose_weight = 1 - blink if key.name == expression else 0
                    blink_weight = blink if key.name == "Rest" else 0
                    if key.name == "Rest lid guide" and expression != "Focus":
                        blink_weight = 4 * blink * (1 - blink)
                    key.value = pose_weight + blink_weight
            rig.update_tag()
            bpy.context.view_layer.update()
            scene.render.filepath = str(folder / f"{frame:02d}.png")
            bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    render(Path(sys.argv[sys.argv.index("--") + 1]).resolve())
