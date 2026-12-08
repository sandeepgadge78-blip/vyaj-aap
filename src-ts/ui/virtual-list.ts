// व्याज Infinity X - 60 FPS Virtualized List Windowing Helper (src-ts/ui/virtual-list.ts)
// मोठ्या याद्या (1000+ ग्राहक) असतांना फक्त स्क्रीनवर दिसणारे घटक रेंडर करून स्मूथ स्क्रोलिंग ठेवते.

export interface VirtualWindowRange {
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

export function computeVirtualWindow({
  totalCount,
  scrollTop,
  viewportHeight,
  estimatedItemHeight = 148,
  overscan = 4
}: {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedItemHeight?: number;
  overscan?: number;
}): VirtualWindowRange {
  const count = Math.max(0, Math.floor(totalCount));
  const rowH = Math.max(24, estimatedItemHeight);
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  const safeScroll = Math.max(0, scrollTop);
  const safeViewport = Math.max(rowH, viewportHeight);
  const firstVisible = Math.floor(safeScroll / rowH);
  const visibleCount = Math.ceil(safeViewport / rowH);

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(count, firstVisible + visibleCount + overscan);

  const totalHeightPx = count * rowH;
  const topSpacerPx = startIndex * rowH;
  const bottomSpacerPx = Math.max(0, (count - endIndex) * rowH);

  return { startIndex, endIndex, topSpacerPx, bottomSpacerPx, totalHeightPx };
}
