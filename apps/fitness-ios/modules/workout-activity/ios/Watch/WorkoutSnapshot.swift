import Foundation

struct WorkoutSnapshot: Decodable {
  let running: RunPlan?
  let version: Int
  let scope: String?
  let identity: String?
  let title: String
  let status: String?
  let ket: String?
  let plan: Plan?
  let workout: Workout?
  let cloudLoaded: Bool?
  let finishedWorkoutIds: [String]?
  let finishedWorkoutTimes: [String: Double]?
  let finishedWorkoutsTruncated: Bool?
  let pendingWorkoutIds: [String]?
  let food: Food?

  struct Food: Decodable {
    let end: Double
    let calories: FoodAmount
    let protein: FoodAmount
    let nutrients: [FoodAmount]
  }

  struct FoodAmount: Decodable {
    let label: String
    let unit: String
    let value: Double
    let target: Double?
  }

  struct Plan: Decodable {
    let day: String
    let planRevision: Int
    let exercises: [String]
  }

  struct Workout: Decodable {
    let workoutId: String
    let revision: Int
    let units: String
    let completed: Int
    let total: Int
    let restUntil: Double?
    let hold: Hold?
    let next: SetTarget?
  }

  struct Hold: Decodable {
    let exercise: String
    let phases: [Phase]
  }

  struct Phase: Decodable {
    let title: String
    let endsAt: Double
  }

  struct SetTarget: Decodable {
    let exerciseIndex: Int
    let setIndex: Int
    let count: Int
    let name: String
    let value: Double
    let side: Bool
    let right: Double?
    let timed: Bool
    let weight: Weight?
  }

  struct Weight: Decodable {
    let label: String
    let value: Double
    let maximum: Double
    let step: Double
  }
}

struct WorkoutCommand: Encodable, Equatable {
  let action: String
  var day: String?
  var planRevision: Int?
  var workoutId: String?
  var revision: Int?
  var exerciseIndex: Int?
  var setIndex: Int?
  var units: String?
  var weight: Double?
  var value: Double?
  var right: Double?

  static func start(_ plan: WorkoutSnapshot.Plan) -> Self {
    Self(action: "start", day: plan.day, planRevision: plan.planRevision)
  }

  static func workout(_ action: String, _ workout: WorkoutSnapshot.Workout) -> Self {
    Self(action: action, workoutId: workout.workoutId, revision: workout.revision)
  }

  static func set(
    _ action: String, _ workout: WorkoutSnapshot.Workout, _ set: WorkoutSnapshot.SetTarget
  ) -> Self {
    var command = Self.workout(action, workout)
    command.exerciseIndex = set.exerciseIndex
    command.setIndex = set.setIndex
    return command
  }
}

struct WorkoutRequest: Encodable {
  let version = 1
  let id = UUID().uuidString.lowercased()
  let scope: String
  let identity: String
  let command: WorkoutCommand
}
