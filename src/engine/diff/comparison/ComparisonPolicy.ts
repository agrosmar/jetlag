// Ported from platform/util/diff/src/com/intellij/diff/comparison/ComparisonPolicy.kt and
// platform/diff-api/src/com/intellij/diff/comparison/InnerFragmentsPolicy.java
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

export type ComparisonPolicy = 'DEFAULT' | 'TRIM_WHITESPACES' | 'IGNORE_WHITESPACES';

export type InnerFragmentsPolicy = 'NONE' | 'WORDS' | 'CHARS';
