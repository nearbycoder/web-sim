import { decode, encode } from 'fast-png';
import makeCompareTool from '../runtime/wasm/compare-tool.mjs';

const compareTool = makeCompareTool({});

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
  const metrics = JSON.parse(compareTool.compare_rgba_exact(
    actual.rgba, actual.width, actual.height,
    baseline.rgba, baseline.width, baseline.height,
  ));
  const result = {
    width: actual.width,
    height: actual.height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    totalPixels: metrics.totalPixels,
    diffPixels: metrics.diffPixels,
    diffPercentage: metrics.diffPercentage,
    changedBBox: metrics.changedBBox,
    dimensionMismatch: metrics.dimensionMismatch,
    match: metrics.match,
  };
  if (diff) {
    const length = compareTool.diff_rgba_exact(
      actual.rgba, actual.width, actual.height,
      baseline.rgba, baseline.width, baseline.height,
    );
    const diffData = compareTool.bytes.slice(0, length);
    result.diffPng = encode({ width: metrics.unionWidth, height: metrics.unionHeight, data: diffData });
  }
  return result;
}
