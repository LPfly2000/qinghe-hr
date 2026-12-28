// Minute offsets in this helper are relative to the start of the roster day.
// A worker cannot implicitly clock out of a shift that began 24+ hours ago.
export function fitsPreviousShift(clock, startToday, end, inAt) {
  const actual = clock + 1440
  return clock < startToday && actual <= end + (end >= 1440 ? 120 : 480)
    && actual >= inAt && actual - inAt < 1440
}
