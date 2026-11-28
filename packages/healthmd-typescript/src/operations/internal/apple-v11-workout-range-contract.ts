// Validated against the registry 3 output order and Apple's native semantic adapter.
export const appleV11WorkoutOutputs = [
  { key: 'workout_count', unit: 'count', rule: 'sum', kind: 'signed_integer' },
  { key: 'workout_minutes', unit: 'minute', rule: 'sum', kind: 'binary64' },
  { key: 'workout_calories', unit: 'kilocalorie', rule: 'sum', kind: 'binary64' },
  { key: 'workout_distance_km', unit: 'kilometer', rule: 'sum', kind: 'binary64' },
  { key: 'workout_distance_mi', unit: 'mile', rule: 'sum', kind: 'binary64' },
  { key: 'workouts', rule: 'union', kind: 'text_list' },
  { key: 'workout_avg_heart_rate', unit: 'beat_per_minute', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_max_heart_rate', unit: 'beat_per_minute', rule: 'maximum', kind: 'binary64' },
  { key: 'workout_min_heart_rate', unit: 'beat_per_minute', rule: 'minimum', kind: 'binary64' },
  { key: 'workout_running_cadence', unit: 'step_per_minute', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_running_stride_length', unit: 'meter', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_running_ground_contact', unit: 'millisecond', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_running_vertical_oscillation', unit: 'centimeter', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_cycling_cadence', unit: 'revolution_per_minute', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_avg_power', unit: 'watt', rule: 'weighted_average', kind: 'binary64' },
  { key: 'workout_max_power', unit: 'watt', rule: 'maximum', kind: 'binary64' },
] as const;
