const profiles = {
  plain: {name: '平纹校样', tone: 116, stride: 7, amplitude: 10},
  twill: {name: '斜纹校样', tone: 141, stride: 11, amplitude: 16},
  dense: {name: '高密校样', tone: 158, stride: 5, amplitude: 8},
};
const spots = ['断纱', '污点', '结节'];
export const labels = Object.freeze({break: spots[0], stain: spots[1], knot: spots[2]});
export const versions = Object.keys(profiles);

function validCount(value) {
  if (!Number.isInteger(value) || value < 4 || value > 36) {
    throw new RangeError('练习图块数量须为 4–36');
  }
  return value;
}

function dimensions(index, profile) {
  return {
    width: 384 + (index % 3) * 32,
    height: 256 + (profile.amplitude % 3) * 32,
  };
}

function witnesses(index, width, height) {
  if (index % 4 === 0) return [];
  return [{
    kind: Object.keys(labels)[(index - 1) % 3],
    x: Math.floor(width * (0.29 + (index % 3) * 0.16)),
    y: Math.floor(height * (0.35 + (index % 2) * 0.28)),
    radius: 10 + index % 5,
  }];
}

export function makeRoll({version = 'plain', count = 8} = {}) {
  const profile = Object.hasOwn(profiles, version) ? profiles[version] : undefined;
  if (!profile) throw new Error('未知练习图版');
  validCount(count);
  const tiles = Array.from({length: count}, (_, index) => {
    const {width, height} = dimensions(index, profile);
    return {
      id: 'swatch-' + String(index + 1).padStart(2, '0'),
      index,
      width,
      height,
      witnesses: witnesses(index, width, height),
    };
  });
  return {id: version + '-' + count, title: profile.name, version, profile, tiles};
}

export const overviewScale = 4;

export function fabricLayout(roll) {
  const columns = Math.ceil(Math.sqrt(roll.tiles.length));
  const tiles = [];
  let y = 0;
  let width = 0;
  for (let start = 0; start < roll.tiles.length; start += columns) {
    const row = roll.tiles.slice(start, start + columns);
    const height = Math.max(...row.map(tile => tile.height));
    let x = 0;
    for (const tile of row) {
      tiles.push({id: tile.id, width: tile.width, height: tile.height, x, y});
      x += tile.width;
    }
    width = Math.max(width, x);
    y += height;
  }
  return {
    columns,
    fabric: {width, height: y},
    overview: {
      width: Math.ceil(width / overviewScale),
      height: Math.ceil(y / overviewScale),
      scale: overviewScale,
    },
    tiles,
  };
}

export function overview(roll) {
  const layout = fabricLayout(roll);
  return {
    id: roll.id,
    title: roll.title,
    fabric: layout.fabric,
    overview: layout.overview,
    tiles: layout.tiles,
  };
}

function weave(x, y, tile, profile) {
  const grain = (x * 13 + y * 7 + tile.index * 11) % 13 - 6;
  const warp = (x + (profile.stride === 11 ? y : 0)) % profile.stride;
  const crossing = (y % 4 < 2 ? 1 : -1) * (warp < 3 ? profile.amplitude : -profile.amplitude);
  return profile.tone + crossing + grain + (y % 3);
}

function defectPixel(value, dx, dy, witness) {
  if (witness.kind === 'break' && Math.abs(dx) <= 3 && Math.abs(dy) <= witness.radius * 3) {
    return 32 + Math.abs(dx);
  }
  const circle = dx * dx + dy * dy;
  if (witness.kind === 'stain' && circle <= witness.radius ** 2) return value - 75;
  if (witness.kind === 'knot' && circle <= witness.radius ** 2) return 236 - Math.abs(dy);
  return value;
}

export function renderTile(roll, id) {
  const tile = roll.tiles.find(tile => tile.id === id);
  if (!tile) throw new Error('找不到图块');
  const pixels = new Uint8Array(tile.width * tile.height);
  for (let y = 0; y < tile.height; y++) {
    for (let x = 0; x < tile.width; x++) {
      let value = weave(x, y, tile, roll.profile);
      for (const witness of tile.witnesses) {
        value = defectPixel(value, x - witness.x, y - witness.y, witness);
      }
      pixels[y * tile.width + x] = Math.max(0, Math.min(255, value));
    }
  }
  return pixels;
}

export function renderOverview(roll) {
  const layout = fabricLayout(roll);
  const {width, height, scale} = layout.overview;
  const frame = new Uint8Array(width * height);
  const placed = new Map(layout.tiles.map(tile => [tile.id, tile]));
  for (const tile of roll.tiles) {
    const at = placed.get(tile.id);
    const pixels = renderTile(roll, tile.id);
    for (let oy = 0; oy < Math.ceil(tile.height / scale); oy++) {
      for (let ox = 0; ox < Math.ceil(tile.width / scale); ox++) {
        let sum = 0;
        let count = 0;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const x = ox * scale + dx;
            const y = oy * scale + dy;
            if (x < tile.width && y < tile.height) {
              sum += pixels[y * tile.width + x];
              count++;
            }
          }
        }
        const u = Math.floor((at.x + ox * scale) / scale);
        const v = Math.floor((at.y + oy * scale) / scale);
        frame[v * width + u] = Math.round(sum / count);
      }
    }
  }
  return frame;
}

export function canonicalMarks(roll, input) {
  if (!Array.isArray(input) || input.length > 120) throw new RangeError('标记数量无效');
  const tiles = new Map(roll.tiles.map(tile => [tile.id, tile]));
  const keys = new Set();
  return input.map(mark => {
    if (!mark || typeof mark !== 'object') throw new Error('无效标记');
    const tile = tiles.get(mark.tile);
    if (!tile || !Object.hasOwn(labels, mark.kind) ||
        !Number.isInteger(mark.x) || mark.x < 0 || mark.x >= tile.width ||
        !Number.isInteger(mark.y) || mark.y < 0 || mark.y >= tile.height) {
      throw new Error('标记超出图块范围或分类无效');
    }
    const identity = [mark.tile, mark.kind, mark.x, mark.y].join(':');
    if (keys.has(identity)) throw new Error('重复标记');
    keys.add(identity);
    return {tile: tile.id, kind: mark.kind, x: mark.x, y: mark.y};
  });
}

export function summarizeEvidence(roll, marks) {
  const tiles = new Map(roll.tiles.map(tile => [tile.id, tile]));
  const remaining = new Map();
  let witnessCount = 0;
  for (const tile of tiles.values()) {
    remaining.set(tile.id, [...tile.witnesses]);
    witnessCount += tile.witnesses.length;
  }
  let matched = 0;
  for (const mark of marks) {
    const candidates = remaining.get(mark.tile);
    const index = candidates.findIndex(witness =>
      mark.kind === witness.kind &&
      (mark.x - witness.x) ** 2 + (mark.y - witness.y) ** 2 <= (witness.radius + 5) ** 2,
    );
    if (index !== -1) {
      candidates.splice(index, 1);
      matched++;
    }
  }
  return {marked: marks.length, matched, extra: marks.length - matched, missed: witnessCount - matched};
}
