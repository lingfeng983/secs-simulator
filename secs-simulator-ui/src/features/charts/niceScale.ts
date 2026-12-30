/**
 * 「好看刻度」（nice numbers）：按 1 / 2 / 5 步长把纵轴范围取整，
 * 避免出现 177.1 / 178.5 / 179.9 这种碎小数刻度。
 */
export interface NiceScale {
  min: number;
  max: number;
  step: number;
  values: number[];
  digits: number;
}

export function niceScale(low: number, high: number, intervals = 4): NiceScale {
  if (!Number.isFinite(low) || !Number.isFinite(high) || !(high > low)) {
    return { min: 0, max: 1, step: 0.25, values: [0, 0.25, 0.5, 0.75, 1], digits: 2 };
  }
  const target = Math.max(2, Math.floor(intervals));
  const rawStep = (high - low) / target;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const residual = rawStep / magnitude;
  const multiplier = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  const step = multiplier * magnitude;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;

  const values: number[] = [];
  for (let i = 0; i < 24; i += 1) {
    const value = Number((min + i * step).toFixed(8));
    if (value > max + step * 1e-6) {
      break;
    }
    values.push(value);
    if (value >= max - step * 1e-6) {
      break;
    }
  }
  return { min: values[0], max: values[values.length - 1], step, values, digits };
}
