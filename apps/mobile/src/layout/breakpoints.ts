/** Narrowest window that gets the iPad workspace; an iPad in portrait is 744-834 pt wide. */
export const TABLET_MIN_WIDTH = 700;

/** Width at which the right column widens, like the web `xl` breakpoint (300 -> 340 px). */
const WIDE_MIN_WIDTH = 1180;

export function isTablet(width: number): boolean {
  return width >= TABLET_MIN_WIDTH;
}

/** Width of the right-hand column (the web inspector): 300, or 340 on wide landscape windows. */
export function inspectorWidth(width: number): number {
  return width >= WIDE_MIN_WIDTH ? 340 : 300;
}
