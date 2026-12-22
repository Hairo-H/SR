import type { Point } from './types';

export function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function mulberry32(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export function chooseMoveDuration(distance: number, seed: string): number {
  const rng = mulberry32(hashSeed(seed));
  const jitter = rng() * 60;
  return Math.round(Math.min(575, Math.max(275, 240 + Math.sqrt(Math.max(0, distance)) * 5 + jitter)));
}

/**
 * A cubic Bezier with a perpendicular bell-shaped wobble, sampled by a
 * smootherstep clock. It starts and ends at rest and is deterministic for a seed.
 */
export function generateTrajectory(start: Point, end: Point, seed: string, durationMs: number): Point[] {
  const rng = mulberry32(hashSeed(seed));
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.001) return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];

  const nx = -dy / distance;
  const ny = dx / distance;
  const bend1 = (rng() * 0.26 - 0.13) * distance;
  const bend2 = (rng() * 0.26 - 0.13) * distance;
  const along1 = 0.26 + rng() * 0.16;
  const along2 = 0.58 + rng() * 0.16;
  const cp1 = { x: start.x + dx * along1 + nx * bend1, y: start.y + dy * along1 + ny * bend1 };
  const cp2 = { x: start.x + dx * along2 + nx * bend2, y: start.y + dy * along2 + ny * bend2 };
  const amplitude = Math.min(12, 1.8 + distance * 0.006);
  const phase = rng() * Math.PI * 2;
  const count = Math.max(18, Math.min(150, Math.round(Math.max(120, durationMs) / 16)));
  const points: Point[] = [];

  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    if (i === 0) {
      points.push({ x: start.x, y: start.y });
      continue;
    }
    if (i === count - 1) {
      points.push({ x: end.x, y: end.y });
      continue;
    }
    const s = smootherstep(t);
    const inv = 1 - s;
    const bx = inv * inv * inv * start.x + 3 * inv * inv * s * cp1.x + 3 * inv * s * s * cp2.x + s * s * s * end.x;
    const by = inv * inv * inv * start.y + 3 * inv * inv * s * cp1.y + 3 * inv * s * s * cp2.y + s * s * s * end.y;
    const envelope = Math.sin(Math.PI * t);
    const wobble =
      (Math.sin(Math.PI * 2 * t + phase) + 0.22 * Math.sin(Math.PI * 5 * t + phase * 0.5)) * amplitude * envelope * envelope;
    points.push({ x: bx + nx * wobble, y: by + ny * wobble });
  }
  return points;
}

export function maxTrajectoryStep(points: Point[]): number {
  let max = 0;
  for (let i = 1; i < points.length; i += 1) {
    max = Math.max(max, Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  return max;
}
