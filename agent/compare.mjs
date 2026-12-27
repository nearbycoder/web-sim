import { decode, encode } from 'fast-png';

function rgbaFrom(image) {
  const { width, height, data, channels, depth } = image;
  const pixels = width * height;
  if (depth !== 8) throw new Error('Only 8-bit PNG baselines are supported.');
  if (channels === 4) return new Uint8Array(data);
  const out = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    const source = i * channels;
    const target = i * 4;
    if (channels === 1) {
      out[target] = data[source];
      out[target + 1] = data[source];
      out[target + 2] = data[source];
      out[target + 3] = 255;
    } else if (channels === 2) {
      out[target] = data[source];
      out[target + 1] = data[source];
      out[target + 2] = data[source];
      out[target + 3] = data[source + 1];
    } else if (channels === 3) {
      out[target] = data[source];
      out[target + 1] = data[source + 1];
      out[target + 2] = data[source + 2];
      out[target + 3] = 255;
    } else {
      throw new Error('Unsupported PNG channel layout.');
    }
  }
  return out;
}

function decodeRgba(bytes) {
  const image = decode(bytes);
  return {
    width: image.width,
    height: image.height,
    rgba: rgbaFrom(image),
  };
}

// Compare two PNG buffers pixel by pixel. When diff is requested, the encoded
// visual diff marks changed pixels red and keeps matching pixels dimmed.
export function comparePng(actualBytes, baselineBytes, { diff = false } = {}) {
  const actual = decodeRgba(actualBytes);
  const baseline = decodeRgba(baselineBytes);
  const width = Math.max(actual.width, baseline.width);
  const height = Math.max(actual.height, baseline.height);
  const totalPixels = width * height;
  const dimensionMismatch = actual.width !== baseline.width || actual.height !== baseline.height;
  const diffData = diff ? new Uint8Array(width * height * 4) : null;
  let diffPixels = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const inActual = x < actual.width && y < actual.height;
      const inBaseline = x < baseline.width && y < baseline.height;
      let changed = !inActual || !inBaseline;
      let ar = 0, ag = 0, ab = 0, aa = 0;
      if (inActual) {
        const ai = (y * actual.width + x) * 4;
        ar = actual.rgba[ai]; ag = actual.rgba[ai + 1]; ab = actual.rgba[ai + 2]; aa = actual.rgba[ai + 3];
      }
      if (inBaseline) {
        const bi = (y * baseline.width + x) * 4;
        const br = baseline.rgba[bi], bg = baseline.rgba[bi + 1], bb = baseline.rgba[bi + 2], ba = baseline.rgba[bi + 3];
        if (!changed && (ar !== br || ag !== bg || ab !== bb || aa !== ba)) changed = true;
        if (!inActual) { ar = br; ag = bg; ab = bb; aa = ba; }
      }
      if (changed) {
        diffPixels++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (diffData) {
          diffData[index] = 255;
          diffData[index + 1] = 48;
          diffData[index + 2] = 48;
          diffData[index + 3] = 255;
        }
      } else if (diffData) {
        const gray = Math.round((ar * 0.299 + ag * 0.587 + ab * 0.114) * 0.35 + 150);
        diffData[index] = gray;
        diffData[index + 1] = gray;
        diffData[index + 2] = gray;
        diffData[index + 3] = 255;
      }
    }
  }
  const changedBBox = diffPixels > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
  const result = {
    width: actual.width,
    height: actual.height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    totalPixels,
    diffPixels,
    diffPercentage: totalPixels === 0 ? 0 : Math.round((diffPixels / totalPixels) * 1000000) / 10000,
    changedBBox,
    dimensionMismatch,
    match: diffPixels === 0,
  };
  if (diffData) {
    result.diffPng = encode({ width, height, data: diffData });
  }
  return result;
}
