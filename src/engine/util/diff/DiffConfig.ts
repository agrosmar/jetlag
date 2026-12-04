// Ported from platform/util/diff/src/com/intellij/util/diff/DiffConfig.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

export const DiffConfig = {
  USE_PATIENCE_ALG: false as boolean,
  USE_GREEDY_MERGE_MAGIC_RESOLVE: false as boolean,
  DELTA_THRESHOLD_SIZE: 20000,
  MAX_BAD_LINES: 3, // Do not try to compare lines by-word after that many prior failures.
  UNIMPORTANT_LINE_CHAR_COUNT: 3,
};
