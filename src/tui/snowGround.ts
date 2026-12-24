/**
 * The row the snow lands on: the help line's, or without one the first below the screen. The `Screen` shown sets it,
 * the snowfall outside React reads it. Undefined before the first one: the bottom.
 */
export const snowGround: { row: number | undefined } = { row: undefined };
