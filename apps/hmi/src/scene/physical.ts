// Physical colours of the 3D renderer: light and the neutral values of the shading maths. These are not design colours
// (they don't change with the theme and carry no meaning on screen), so they live here as named constants instead of
// tokens. Every themed or meaningful 3D colour is a scene-* token in tokens.json, read through PALETTES (palette.ts).
// This is the one file outside src/styles where the design-system lint allows hex values.

/** daylight, and a material's untinted base (instance colours multiply it) */
export const WHITE = "#ffffff";
/** no emission: an emissive channel that is switched off */
export const BLACK = "#000000";
/** a low sun's warm cast (dusk and dawn) */
export const SUN_LOW = "#ffd6a8";
/** moonlight: pale enough to keep about 85 % of daylight's brightness, cool enough to read as night */
export const MOON_LIGHT = "#e8eef7";
