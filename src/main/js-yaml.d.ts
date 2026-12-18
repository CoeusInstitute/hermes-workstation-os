// js-yaml ships no types; this is the one function used (src/main/settings.ts).
declare module 'js-yaml' { export function load(text: string): unknown }
