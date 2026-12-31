import { createContext, useContext } from 'react';
import { useWindowDimensions } from 'react-native';

/** From this width on the window is a tablet's (phones stay in portrait, so they never reach it). */
export const TABLET_MIN = 600;
/** Settings, search boxes and single-column lists get no wider than this, their 16 dp side padding included. */
const PAGE_MAX = 760;
/** Lists of cards show two side by side from this width on, e.g. a tablet in landscape. */
const TWO_COLUMNS_MIN = 900;

/** The width of the dialog the content is in; null = it has the whole window. */
export const PageWidth = createContext<number | null>(null);

/** How wide the space for content is: the window, or the dialog around it. */
export function usePageWidth(): number {
  const window = useWindowDimensions().width;
  return useContext(PageWidth) ?? window;
}

/** Space to leave on each side so that content stays centred and at most [max] wide; 0 on phones. */
export function usePageInset(max = PAGE_MAX): number {
  return Math.max(0, Math.floor((usePageWidth() - max) / 2));
}

export function useCardColumns(): number {
  return usePageWidth() >= TWO_COLUMNS_MIN ? 2 : 1;
}
