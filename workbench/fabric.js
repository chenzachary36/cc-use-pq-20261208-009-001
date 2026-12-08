export const windowSize = Object.freeze({width: 480, height: 270});

export function clampWindow(roll, u, v) {
  const width = Math.min(windowSize.width, roll.fabric.width);
  const height = Math.min(windowSize.height, roll.fabric.height);
  return {
    x: Math.max(0, Math.min(roll.fabric.width - width, Math.round(u - width / 2))),
    y: Math.max(0, Math.min(roll.fabric.height - height, Math.round(v - height / 2))),
    width,
    height,
  };
}

export function tilesInWindow(roll, rect) {
  return roll.tiles.filter(tile =>
    tile.x < rect.x + rect.width && tile.x + tile.width > rect.x &&
    tile.y < rect.y + rect.height && tile.y + tile.height > rect.y,
  );
}

export function fabricPoint(roll, u, v) {
  const tile = roll.tiles.find(tile =>
    u >= tile.x && u < tile.x + tile.width && v >= tile.y && v < tile.y + tile.height,
  );
  if (!tile) return null;
  return {tile: tile.id, x: u - tile.x, y: v - tile.y};
}

export function markFabric(roll, mark) {
  const tile = roll.tiles.find(tile => tile.id === mark.tile);
  if (!tile) throw new Error('标记图块不在布面中');
  return {u: tile.x + mark.x, v: tile.y + mark.y};
}
