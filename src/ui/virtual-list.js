export function computeVirtualWindow({ totalCount, scrollTop, viewportHeight, estimatedItemHeight = 148, overscan = 4 }) {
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
