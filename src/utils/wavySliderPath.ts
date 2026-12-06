/**
 * Generates a periodic SVG sine-wave path spanning [0, totalWidth] so it can be
 * scrolled seamlessly by 1 wavelength using GPU-composited `translate3d`.
 */
export function buildWaveTilePath(
  wavelength: number,
  amplitude: number,
  totalWidth: number,
  centerY: number,
  step: number = 4
): string {
  if (wavelength <= 0 || totalWidth <= 0) return '';
  const invWavelength2Pi = (2 * Math.PI) / wavelength;
  const parts: string[] = [];

  for (let x = 0; x <= totalWidth; x += step) {
    const waveHeight = (0.5 + 0.5 * Math.sin(x * invWavelength2Pi)) * amplitude;
    const y = (centerY - waveHeight).toFixed(2);
    parts.push(x === 0 ? `M0 ${y}` : `L${x} ${y}`);
  }

  const endWaveHeight = (0.5 + 0.5 * Math.sin(totalWidth * invWavelength2Pi)) * amplitude;
  const endY = (centerY - endWaveHeight).toFixed(2);
  parts.push(`L${totalWidth.toFixed(1)} ${endY}`);

  return parts.join(' ');
}
