export type Guide = {
  id: string;
  /**
   * The illustration's revision. The sheet and thumbnail are served at paths
   * that include it, so a changed picture gets a new URL and no app shows a
   * cached older one.
   */
  revision: string;
  setup: string;
  illustrationAlt: string;
  steps: string[];
  avoid: string;
  video: string;
  credit: string;
};
export const guides: Guide[] = [
  {
    id: "squat",
    revision: "29e7c9a82d",
    illustrationAlt:
      "Goblet squat from the front and side, showing standing with the dumbbell cupped at the chest, squatting below parallel and standing again.",
    setup:
      "Hold one dumbbell upright against your upper chest, cupping its top end in both palms. Stand with feet about shoulder width, toes turned slightly out.",
    steps: [
      "Brace your trunk, keep your chest up and keep your whole foot on the floor.",
      "Sit your hips back and down between your knees, with knees following your toes. Go below parallel if you can keep that position.",
      "Press through the floor to stand tall with your hips fully straight. Breathe out as you rise.",
    ],
    avoid:
      "Keep heels down and elbows close. Reduce depth or load if your back rounds or your heels lift.",
    video: "MeIiIdhvXT4",
    credit: "Scott Herman · Goblet squat",
  },
  {
    id: "bench",
    revision: "ea0b563645",
    illustrationAlt:
      "Flat dumbbell bench press from the side and head end, showing the dumbbells close together above the chest, lowering with the upper arms about 45 degrees from the body and pressing back up.",
    setup:
      "Sit on a flat bench with the dumbbells on your thighs, then lie back and bring them over your chest. Plant your feet wide and pull your shoulder blades back and down.",
    steps: [
      "Hold the dumbbells above your chest with your wrists over your elbows.",
      "Lower them beside your lower chest, upper arms about 45 degrees from your body, until your elbows are just below your torso.",
      "Press up and slightly in so the dumbbells finish close together above your chest.",
    ],
    avoid:
      "Don't flare your elbows straight out or pin them to your sides. Use weights you can set up and put down safely, and avoid bouncing.",
    video: "Y_7aHqXeCfQ",
    credit: "Scott Herman · Dumbbell bench press",
  },
  {
    id: "row",
    revision: "efbb8da10e",
    illustrationAlt:
      "Bench-supported one-arm row from the side and front, with one knee and the same-side hand on the bench and the other foot on the floor, showing the hang, the pull toward the hip and the lowering.",
    setup:
      "Kneel with one knee on a flat bench, under your hip, and put the same hand on the bench under your shoulder with that arm straight. Stand the other foot on the floor out to the side. Hold a dumbbell in your free hand.",
    steps: [
      "Keep your back flat and close to parallel with the bench, chin tucked. Let the dumbbell hang below your shoulder.",
      "Set your shoulder blade, then pull your elbow up and back toward your hip, keeping your torso square.",
      "Lower slowly until your arm is straight and you feel a stretch across your back. Repeat on the other side.",
    ],
    avoid:
      "Keep shoulders level and avoid twisting or shrugging. Record the dumbbell weight and the reps for each side.",
    video: "KRN38chlkds",
    credit: "Scott Herman · Dumbbell single-arm row on bench",
  },
  {
    id: "rdl",
    revision: "b064cb2e29",
    illustrationAlt:
      "Dumbbell Romanian deadlift from the side and front three-quarter angle, showing standing with the dumbbells in front of the thighs, hinging to mid shin and standing again.",
    setup:
      "Stand with feet about shoulder width and a dumbbell in each hand, palms facing your thighs. Bend your knees slightly.",
    steps: [
      "Lift your chest, pull your shoulder blades together and brace your trunk.",
      "Push your hips back and slide the dumbbells down the front of your legs, keeping your back flat and knees only softly bent. Stop when your hamstrings are fully stretched, around mid shin.",
      "Drive your hips forward to stand tall. Breathe out and squeeze your glutes at the top.",
    ],
    avoid:
      "This is a hip hinge, not a squat. Keep the weights close to your legs and stop before your back rounds.",
    video: "FQKfr1YDhEk",
    credit: "Scott Herman · Dumbbell Romanian deadlift",
  },
  {
    id: "raise",
    revision: "6bef74adec",
    illustrationAlt:
      "Dumbbell lateral raise from the front and rear, showing the dumbbells at the sides, raising the arms out to about chin height and lowering.",
    setup:
      "Stand with feet about hip width and knees slightly bent. Hold light dumbbells at your sides, palms facing in, and set your shoulder blades back and down.",
    steps: [
      "Raise both arms out to your sides with soft elbows and straight wrists. Breathe out as you lift.",
      "Stop with your hands around chin height, palms facing the floor.",
      "Lower the dumbbells back to your sides under control.",
    ],
    avoid:
      "Avoid swinging the weights or shrugging toward your ears. Stop lower if your shoulders hurt.",
    video: "3VcKaXpzqRo",
    credit: "Scott Herman · Lateral raise",
  },
  {
    id: "plank",
    revision: "17aa5ff4f4",
    illustrationAlt:
      "Forearm plank from the side and front three-quarter angle, showing the start on hands and knees, a straight-body hold on the forearms and toes and lowering the knees to finish.",
    setup:
      "Start on your hands and knees. Step your feet back onto your toes, feet close together, then lower onto one forearm at a time with elbows under your shoulders and hands together.",
    steps: [
      "Tense your glutes, legs, arms and abdomen hard.",
      "Keep your head, shoulders, hips and ankles in one line. Pull your elbows and toes toward each other without moving them, and keep breathing.",
      "End the hold when you can no longer keep the tension or your hips start to sag.",
    ],
    avoid:
      "Log seconds, not reps. To practise, hold for less time or keep your knees on the floor.",
    video: "fqzUlmyTpJk",
    credit: "Scott Herman · Plank",
  },
  {
    id: "split",
    revision: "a40b90dbf7",
    illustrationAlt:
      "Stationary split squat with dumbbells from the side and front three-quarter angle, showing the split stance, lowering until the back knee nearly touches the floor and rising with the feet in place.",
    setup:
      "Hold a dumbbell at each side. Take one long step back, feet about hip width apart side to side. Keep your front foot flat and your back heel raised.",
    steps: [
      "Lower straight down slowly until your back knee nearly touches the floor, most of your weight through your front foot.",
      "Keep your torso tall with a slight forward lean and your front foot planted.",
      "Push through your front foot to rise, keeping a slight bend in the front knee. Complete both sides.",
    ],
    avoid:
      "Keep your feet in the same spots for every rep. Practise without weights first, and use light fingertip support if balance limits you.",
    video: "4bNQITw0VdY",
    credit: "E3 Rehab · Split squat, weighted version at 1:34",
  },
  {
    id: "incline",
    revision: "ba7ee24c9b",
    illustrationAlt:
      "Low-incline dumbbell press from the side and head end, showing the dumbbells above the chest, lowering to the middle of the chest and pressing back up.",
    setup:
      "Set the bench to a low incline, around 15–30 degrees. Sit with the dumbbells on your thighs, then lie back with head, upper back and hips on the bench and feet flat.",
    steps: [
      "Lift your chest and set your shoulder blades back. Hold the dumbbells above your chest, wrists over elbows.",
      "Lower them to the middle of your chest, level with your nipples, with elbows bent about 90 degrees.",
      "Press up and slightly in, breathing out, so the dumbbells finish close together above your chest.",
    ],
    avoid:
      "Don't lower toward your collarbones. Keep the incline low and your hips on the bench.",
    video: "8iPEnn-ltC8",
    credit: "Scott Herman · Incline dumbbell press",
  },
  {
    id: "press",
    revision: "6c5b3888ba",
    illustrationAlt:
      "Seated dumbbell shoulder press from the front and side, showing elbows at about 90 degrees with the dumbbells at ear height, pressing overhead and lowering against a tall backrest.",
    setup:
      "Set the bench upright and sit with hips, back and head against it, feet flat. Lift the dumbbells from your thighs one at a time to ear height, palms facing forward.",
    steps: [
      "Brace your trunk and keep your ribs down. Hold your elbows at about 90 degrees, slightly in front of your body.",
      "Press the dumbbells up until your arms are nearly straight and the weights are close together overhead. Breathe out as you press.",
      "Lower slowly until your elbows are back at about 90 degrees.",
    ],
    avoid:
      "Avoid arching your lower back or flaring your elbows straight out to the sides. Use a weight you can bring to your shoulders safely.",
    video: "qEwKCR5JCog",
    credit: "Scott Herman · Dumbbell shoulder press",
  },
  {
    id: "curl",
    revision: "98c4b0724d",
    illustrationAlt:
      "Dumbbell hammer curl from the front and side, showing palms facing in, curling with the elbows just in front of the hips and lowering.",
    setup:
      "Stand with feet about shoulder width and knees soft. Hold a dumbbell in each hand, palms facing in, elbows just in front of your hips.",
    steps: [
      "Keep your upper arms still and curl both dumbbells until your elbows are just past 90 degrees. Breathe out as you curl.",
      "Keep your palms facing in and your wrists straight.",
      "Lower slowly, stopping with a slight bend still in your elbows.",
    ],
    avoid:
      "Avoid swinging your body. Record the weight of one dumbbell; each arm does the logged reps.",
    video: "zC3nLlEvin4",
    credit: "Scott Herman · Hammer curl",
  },
];

const revisions = new Map(guides.map((guide) => [guide.id, guide.revision]));
/**
 * The path of an exercise's illustration sheet. Each revision has its own
 * file, so a changed sheet never reuses a cached URL, and the files at the
 * plain `<id>.png` paths stay as earlier app builds expect them.
 */
export function guideImagePath(id: string) {
  const revision = revisions.get(id);
  return `/exercise-guides/${revision ? `${id}-${revision}` : id}.png`;
}
/** The path of an exercise's thumbnail, by revision like its sheet. */
export function guideThumbPath(id: string) {
  const revision = revisions.get(id);
  return `/exercise-guides/thumbs/${revision ? `${id}-${revision}` : id}.jpg`;
}
