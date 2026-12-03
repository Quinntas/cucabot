import type { CodeGraphEdgeView, CodeGraphNodeView } from "@cucabot/contract";

export const CLUSTER_COLORS = [
  "#c6f432",
  "#38bdf8",
  "#a78bfa",
  "#f59e0b",
  "#34d399",
  "#f472b6",
  "#60a5fa",
  "#fb7185",
] as const;

export const VIEW_W = 1000;
export const VIEW_H = 620;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2.8;

const VIEW_ASPECT = VIEW_W / VIEW_H;
const GOLDEN_ANGLE = 2.399963229728653;
const MAX_LABEL_CHARS = 32;
const LABEL_PILL_HEIGHT = 16;
const MIN_BUBBLE_GAP = 56;
const SOFT_BUBBLE_GAP = 84;
const PRE_SETTLE_TICKS = 150;

export const groupKey = (path: string): string => {
  const parts = path.split("/");
  if (parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? "root";
};

export const shortFileName = (path: string): string => {
  const name = path.split("/").at(-1) ?? path;
  return name.length > MAX_LABEL_CHARS ? `${name.slice(0, MAX_LABEL_CHARS - 1)}…` : name;
};

export const labelPillWidth = (label: string): number => Math.max(48, label.length * 6.4 + 14);

export const computeLabelScale = (zoom: number): number =>
  zoom < 0.9 ? Math.min(1.85, 0.9 / Math.max(zoom, 0.25)) : 1;

export interface SimNode {
  readonly node: CodeGraphNodeView;
  readonly group: string;
  readonly color: string;
  readonly coreRadius: number;
  readonly bubbleRadius: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly clusterRx: number;
  readonly clusterRy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface PhysicsLink {
  readonly from: number;
  readonly to: number;
  readonly sameGroup: boolean;
  readonly stiffness: number;
}

export interface ClusterLegendItem {
  readonly group: string;
  readonly color: string;
  readonly count: number;
}

export interface SeededSimulation {
  readonly simNodes: Array<SimNode>;
  readonly physicsLinks: ReadonlyArray<PhysicsLink>;
  readonly initialZoom: number;
  readonly initialPan: { readonly x: number; readonly y: number };
  readonly clusters: ReadonlyArray<ClusterLegendItem>;
}

interface PlacedCluster {
  readonly group: string;
  readonly count: number;
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
}

const clusterRadii = (count: number): { readonly rx: number; readonly ry: number } => {
  const base = count <= 1 ? 64 : 68 + Math.sqrt(count) * 68;
  return {
    rx: base * 1.32,
    ry: base * 0.82,
  };
};

const placeClusters = (
  orderedGroups: ReadonlyArray<readonly [string, number]>,
): ReadonlyMap<string, PlacedCluster> => {
  const placed: Array<PlacedCluster> = [];
  const clusterGap = 110;

  if (orderedGroups.length === 1) {
    const first = orderedGroups[0];
    if (first !== undefined) {
      const [group, count] = first;
      const { rx, ry } = clusterRadii(count);
      placed.push({ group, count, x: 0, y: 0, rx, ry });
    }
  } else if (orderedGroups.length === 2) {
    const first = orderedGroups[0];
    const second = orderedGroups[1];
    if (first !== undefined && second !== undefined) {
      const r0 = clusterRadii(first[1]);
      const r1 = clusterRadii(second[1]);
      const separation = (r0.rx + r1.rx) * 0.78 + 90;
      const shift = (r1.rx - r0.rx) * 0.45;
      placed.push(
        {
          group: first[0],
          count: first[1],
          x: -separation / 2 - shift,
          y: 0,
          rx: r0.rx,
          ry: r0.ry,
        },
        {
          group: second[0],
          count: second[1],
          x: separation / 2 - shift,
          y: 0,
          rx: r1.rx,
          ry: r1.ry,
        },
      );
    }
  } else {
    for (const [index, [group, count]] of orderedGroups.entries()) {
      const { rx, ry } = clusterRadii(count);
      if (index === 0) {
        placed.push({ group, count, x: 0, y: 0, rx, ry });
        continue;
      }

      let bestX = 0;
      let bestY = 0;
      let bestScore = Number.POSITIVE_INFINITY;

      // Search outward on a landscape-proportioned spiral for the tightest non-overlapping spot.
      const angleSteps = 36;
      const firstCluster = placed[0];
      const startRadius = (firstCluster?.ry ?? 160) + ry + clusterGap * 0.5;
      for (let ring = 0; ring < 24; ring += 1) {
        const radius = startRadius + ring * 75;
        let foundInRing = false;
        for (let step = 0; step < angleSteps; step += 1) {
          const angle = (2 * Math.PI * step) / angleSteps + index * 0.37;
          const cx = Math.cos(angle) * radius * VIEW_ASPECT * 0.88;
          const cy = Math.sin(angle) * radius * 0.82;

          let overlaps = false;
          for (const other of placed) {
            const reqX = rx + other.rx + clusterGap;
            const reqY = ry + other.ry + clusterGap;
            const normDist = Math.hypot((cx - other.x) / reqX, (cy - other.y) / reqY);
            if (normDist < 1) {
              overlaps = true;
              break;
            }
          }
          if (!overlaps) {
            // Prefer balanced landscape extent around the origin.
            const score = Math.hypot(cx / VIEW_ASPECT, cy);
            if (score < bestScore) {
              bestScore = score;
              bestX = cx;
              bestY = cy;
              foundInRing = true;
            }
          }
        }
        if (foundInRing) {
          break;
        }
      }

      placed.push({ group, count, x: bestX, y: bestY, rx, ry });
    }
  }

  return new Map(placed.map((item) => [item.group, item] as const));
};

const buildPhysicsLinks = (
  simNodes: ReadonlyArray<SimNode>,
  edges: ReadonlyArray<CodeGraphEdgeView>,
): ReadonlyArray<PhysicsLink> => {
  const indexByPath = new Map(simNodes.map((item, idx) => [item.node.path, idx] as const));
  const pairCounts = new Map<
    string,
    { readonly from: number; readonly to: number; count: number }
  >();

  for (const edge of edges) {
    const rawFrom = indexByPath.get(edge.from);
    const rawTo = indexByPath.get(edge.to);
    if (rawFrom === undefined || rawTo === undefined || rawFrom === rawTo) {
      continue;
    }
    const from = Math.min(rawFrom, rawTo);
    const to = Math.max(rawFrom, rawTo);
    const key = `${from}:${to}`;
    const existing = pairCounts.get(key);
    if (existing === undefined) {
      pairCounts.set(key, { from, to, count: 1 });
    } else {
      existing.count += 1;
    }
  }

  const linkDegrees = Array.from({ length: simNodes.length }, () => 0);
  for (const pair of pairCounts.values()) {
    linkDegrees[pair.from] = (linkDegrees[pair.from] ?? 0) + 1;
    linkDegrees[pair.to] = (linkDegrees[pair.to] ?? 0) + 1;
  }

  const links: Array<PhysicsLink> = [];
  for (const pair of pairCounts.values()) {
    const a = simNodes[pair.from];
    const b = simNodes[pair.to];
    if (a === undefined || b === undefined) continue;
    const degA = Math.max(1, linkDegrees[pair.from] ?? 1);
    const degB = Math.max(1, linkDegrees[pair.to] ?? 1);
    const hubDamping = 1 / Math.pow(degA * degB, 0.28);
    const weightBoost = Math.min(1.5, 1 + Math.log2(pair.count) * 0.25);
    links.push({
      from: pair.from,
      to: pair.to,
      sameGroup: a.group === b.group,
      stiffness: 0.0085 * hubDamping * weightBoost,
    });
  }
  return links;
};

export const resolveOverlaps = (
  simNodes: ReadonlyArray<SimNode>,
  draggedIndex: number | null,
  passes = 1,
): void => {
  const count = simNodes.length;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const a = simNodes[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < count; j += 1) {
        const b = simNodes[j];
        if (b === undefined) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.001) {
          const angle = (i * 1.618 + j * 2.399) % (Math.PI * 2);
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        const sameRowBonus = Math.abs(dy) < 42 ? 22 : 0;
        const minDist = a.bubbleRadius + b.bubbleRadius + MIN_BUBBLE_GAP + sameRowBonus;
        if (dist >= minDist) {
          continue;
        }
        const overlap = minDist - dist;
        const ux = dx / dist;
        const uy = dy / dist;
        if (i === draggedIndex) {
          b.x += ux * overlap;
          b.y += uy * overlap;
        } else if (j === draggedIndex) {
          a.x -= ux * overlap;
          a.y -= uy * overlap;
        } else {
          const half = overlap * 0.5;
          a.x -= ux * half;
          a.y -= uy * half;
          b.x += ux * half;
          b.y += uy * half;
        }
      }
    }
  }
};

export const stepPhysics = (
  simNodes: ReadonlyArray<SimNode>,
  physicsLinks: ReadonlyArray<PhysicsLink>,
  draggedIndex: number | null,
): number => {
  const count = simNodes.length;
  for (let i = 0; i < count; i += 1) {
    const a = simNodes[i];
    if (a === undefined) continue;

    for (let j = i + 1; j < count; j += 1) {
      const b = simNodes[j];
      if (b === undefined) continue;
      const dx = b.x - a.x || 0.01;
      const dy = b.y - a.y || 0.01;
      const dist = Math.hypot(dx, dy);
      const minBubbleDist = a.bubbleRadius + b.bubbleRadius + SOFT_BUBBLE_GAP;

      // Wide Coulomb repulsion + soft collision push keeps bubbles openly spaced.
      let force = 6200 / (dist * dist + 600);
      if (dist < minBubbleDist) {
        force += (minBubbleDist - dist) * 0.22;
      }
      const rx = (dx / dist) * force;
      const ry = (dy / dist) * force;
      if (i !== draggedIndex) {
        a.vx -= rx;
        a.vy -= ry;
      }
      if (j !== draggedIndex) {
        b.vx += rx;
        b.vy += ry;
      }
    }

    if (i !== draggedIndex) {
      // Soft landscape-shaped leash around the cluster's natural ellipse avoids collapsing nodes into its center.
      const offsetX = a.x - a.anchorX;
      const offsetY = a.y - a.anchorY;
      const ellipseDist = Math.hypot(offsetX / a.clusterRx, offsetY / a.clusterRy);
      const anchorPull = ellipseDist > 0.9 ? 0.0065 : 0.0009;
      a.vx += -offsetX * anchorPull * 0.72 - a.x * 0.00025;
      a.vy += -offsetY * anchorPull * 1.35 - a.y * 0.0014;
    }
  }

  for (const link of physicsLinks) {
    const a = simNodes[link.from];
    const b = simNodes[link.to];
    if (a === undefined || b === undefined) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const rest = link.sameGroup ? 190 : 320;
    const spring = (dist - rest) * link.stiffness;
    const sx = (dx / dist) * spring;
    const sy = (dy / dist) * spring;
    if (link.from !== draggedIndex) {
      a.vx += sx;
      a.vy += sy;
    }
    if (link.to !== draggedIndex) {
      b.vx -= sx;
      b.vy -= sy;
    }
  }

  let totalEnergy = 0;
  for (let i = 0; i < count; i += 1) {
    const item = simNodes[i];
    if (item === undefined || i === draggedIndex) continue;
    item.vx *= 0.8;
    item.vy *= 0.8;
    const speed = Math.hypot(item.vx, item.vy);
    if (speed > 28) {
      item.vx = (item.vx / speed) * 28;
      item.vy = (item.vy / speed) * 28;
    }
    item.x += item.vx;
    item.y += item.vy;
    totalEnergy += item.vx * item.vx + item.vy * item.vy;
  }

  resolveOverlaps(simNodes, draggedIndex, 1);
  return totalEnergy;
};

export const seedSimulation = (
  nodes: ReadonlyArray<CodeGraphNodeView>,
  edges: ReadonlyArray<CodeGraphEdgeView>,
): SeededSimulation => {
  const groupCounts = new Map<string, number>();
  for (const node of nodes) {
    const group = groupKey(node.path);
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
  }
  const orderedGroups = [...groupCounts.entries()].toSorted(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );

  const colorMap = new Map<string, string>();
  for (const [index, [group]] of orderedGroups.entries()) {
    colorMap.set(group, CLUSTER_COLORS[index % CLUSTER_COLORS.length] ?? "#c6f432");
  }
  const clusterMap = placeClusters(orderedGroups);

  // Order nodes within each group by descending degree so hubs seed near cluster centers.
  const nodesByGroup = new Map<string, Array<CodeGraphNodeView>>();
  for (const node of nodes) {
    const group = groupKey(node.path);
    const list = nodesByGroup.get(group) ?? [];
    list.push(node);
    nodesByGroup.set(group, list);
  }
  const rankInGroup = new Map<string, number>();
  for (const list of nodesByGroup.values()) {
    const sorted = list.toSorted(
      (left, right) =>
        right.inDegree + right.outDegree - (left.inDegree + left.outDegree) ||
        left.path.localeCompare(right.path),
    );
    for (const [idx, item] of sorted.entries()) {
      rankInGroup.set(item.path, idx);
    }
  }

  const simNodes: Array<SimNode> = nodes.map((node) => {
    const group = groupKey(node.path);
    const placed = clusterMap.get(group) ?? {
      group,
      count: 1,
      x: 0,
      y: 0,
      rx: 120,
      ry: 90,
    };
    const localIdx = rankInGroup.get(node.path) ?? 0;
    const totalInGroup = groupCounts.get(group) ?? 1;
    const localRadius = totalInGroup === 1 ? 0 : 52 + Math.sqrt(localIdx) * 76;
    const angle = localIdx * GOLDEN_ANGLE;
    const degree = node.inDegree + node.outDegree;
    const coreRadius = Math.min(12, Math.max(5.5, 5.5 + Math.sqrt(degree) * 1.25));
    const bubbleRadius = coreRadius + Math.min(16, 9 + Math.sqrt(degree) * 1.6);

    return {
      node,
      group,
      color: colorMap.get(group) ?? "#c6f432",
      coreRadius,
      bubbleRadius,
      anchorX: placed.x,
      anchorY: placed.y,
      clusterRx: placed.rx,
      clusterRy: placed.ry,
      x: placed.x + Math.cos(angle) * localRadius * 1.32,
      y: placed.y + Math.sin(angle) * localRadius * 0.82,
      vx: 0,
      vy: 0,
    };
  });

  const physicsLinks = buildPhysicsLinks(simNodes, edges);

  for (let tick = 0; tick < PRE_SETTLE_TICKS; tick += 1) {
    const energy = stepPhysics(simNodes, physicsLinks, null);
    if (tick >= 60 && energy < 0.08) {
      break;
    }
  }
  resolveOverlaps(simNodes, null, 6);
  for (const item of simNodes) {
    item.vx = 0;
    item.vy = 0;
  }

  // Fit the settled graph cleanly into the canvas, accounting for scaled label pills.
  const fitCamera = (zoomGuess: number) => {
    const labelScale = computeLabelScale(zoomGuess);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const item of simNodes) {
      const halfLabelW = labelPillWidth(shortFileName(item.node.path)) * 0.5 * labelScale;
      const padX = Math.max(item.bubbleRadius + 36, halfLabelW + 18);
      const padBottom = item.bubbleRadius + (13 + 8) * labelScale + 18;
      minX = Math.min(minX, item.x - padX);
      maxX = Math.max(maxX, item.x + padX);
      minY = Math.min(minY, item.y - item.bubbleRadius - 32);
      maxY = Math.max(maxY, item.y + padBottom);
    }
    const spanX = Number.isFinite(minX) ? Math.max(240, maxX - minX) : VIEW_W;
    const spanY = Number.isFinite(minY) ? Math.max(240, maxY - minY) : VIEW_H;
    const rawZoom = Math.min(VIEW_W / spanX, VIEW_H / spanY) * 0.92;
    const nextZoom = Math.min(1.15, Math.max(MIN_ZOOM, Math.floor(rawZoom * 100) / 100));
    return {
      zoom: nextZoom,
      centerX: Number.isFinite(minX) ? (minX + maxX) / 2 : 0,
      centerY: Number.isFinite(minY) ? (minY + maxY) / 2 : 0,
    };
  };

  let fit = fitCamera(1);
  for (let iter = 0; iter < 3; iter += 1) {
    const next = fitCamera(fit.zoom);
    fit = next;
  }
  const initialZoom = fit.zoom;
  const centerX = fit.centerX;
  const centerY = fit.centerY;

  return {
    simNodes,
    physicsLinks,
    initialZoom,
    initialPan: { x: -centerX, y: -centerY },
    clusters: orderedGroups.slice(0, 8).map(([group, count]) => ({
      group,
      color: colorMap.get(group) ?? "#c6f432",
      count,
    })),
  };
};

interface Rect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const rectsIntersect = (a: Rect, b: Rect): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export interface LabelVisibilityOptions {
  readonly nodes: ReadonlyArray<SimNode>;
  readonly zoom: number;
  readonly selectedPath: string | null;
  readonly hoveredPath: string | null;
  readonly matchedPaths: ReadonlySet<string>;
  readonly connectedPaths: ReadonlySet<string> | null;
}

/**
 * Selects non-overlapping labels in priority order (selected -> hovered ->
 * search matches -> connected neighbors -> highest-degree files) so labels stay
 * crisp and readable at any zoom level without colliding.
 */
export const computeVisibleLabelPaths = ({
  nodes,
  zoom,
  selectedPath,
  hoveredPath,
  matchedPaths,
  connectedPaths,
}: LabelVisibilityOptions): ReadonlySet<string> => {
  const labelScale = computeLabelScale(zoom);
  const padX = 6 / Math.max(zoom, MIN_ZOOM);
  const padY = 4 / Math.max(zoom, MIN_ZOOM);

  const priorityOf = (item: SimNode): number => {
    const path = item.node.path;
    if (path === selectedPath) return 5_000_000;
    if (path === hoveredPath) return 4_000_000;
    if (matchedPaths.has(path)) return 3_000_000 + item.node.inDegree + item.node.outDegree;
    if (connectedPaths !== null && connectedPaths.has(path)) {
      return 2_000_000 + item.node.inDegree + item.node.outDegree;
    }
    if (connectedPaths !== null) {
      return -1;
    }
    return item.node.inDegree + item.node.outDegree;
  };

  const ordered = nodes
    .map((item) => ({ item, priority: priorityOf(item) }))
    .filter((entry) => entry.priority >= 0)
    .toSorted(
      (left, right) =>
        right.priority - left.priority || left.item.node.path.localeCompare(right.item.node.path),
    );

  const acceptedRects: Array<Rect> = [];
  const visible = new Set<string>();
  const pinnedPath = selectedPath ?? hoveredPath;

  for (const { item } of ordered) {
    const path = item.node.path;
    const isPinned = path === pinnedPath;
    const width = labelPillWidth(shortFileName(path)) * labelScale;
    const height = LABEL_PILL_HEIGHT * labelScale;
    const centerY = item.y + item.bubbleRadius + 13 * labelScale;
    const rect: Rect = {
      left: item.x - width / 2 - padX,
      right: item.x + width / 2 + padX,
      top: centerY - height / 2 - padY,
      bottom: centerY + height / 2 + padY,
    };

    if (!isPinned) {
      let collides = false;
      for (const existing of acceptedRects) {
        if (rectsIntersect(rect, existing)) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        // Avoid covering another node's inner core dot.
        for (const other of nodes) {
          if (other.node.path === path) continue;
          const corePad = other.coreRadius + 3;
          if (
            other.x + corePad > rect.left &&
            other.x - corePad < rect.right &&
            other.y + corePad > rect.top &&
            other.y - corePad < rect.bottom
          ) {
            collides = true;
            break;
          }
        }
      }
      if (collides) {
        continue;
      }
    }

    visible.add(path);
    acceptedRects.push(rect);
  }

  return visible;
};
