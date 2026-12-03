import { describe, expect, test } from "bun:test";
import type { CodeGraphEdgeView, CodeGraphNodeView } from "@cucabot/contract";
import {
  computeLabelScale,
  computeVisibleLabelPaths,
  labelPillWidth,
  seedSimulation,
  shortFileName,
  stepPhysics,
  VIEW_H,
  VIEW_W,
} from "../src/lib/code-graph-layout";

const makeNode = (path: string, inDegree: number, outDegree: number): CodeGraphNodeView => ({
  path,
  language: path.endsWith(".tsx") ? "tsx" : "typescript",
  size: 1024,
  symbolCount: 4,
  inDegree,
  outDegree,
  matched: false,
  symbols: [],
});

const makeEdge = (
  from: string,
  to: string,
  kind: CodeGraphEdgeView["kind"] = "import",
): CodeGraphEdgeView => ({
  from,
  to,
  kind,
  count: 1,
  samples: [],
});

const buildDenseFixture = () => {
  const groups = [
    { prefix: "apps/web/src", count: 48 },
    { prefix: "packages/ui/src", count: 18 },
    { prefix: "packages/automations/src", count: 12 },
    { prefix: "packages/review/src", count: 10 },
    { prefix: "packages/billing/src", count: 8 },
    { prefix: "packages/core/src", count: 8 },
    { prefix: "packages/contract/src", count: 8 },
    { prefix: "packages/db/src", count: 8 },
  ];

  const paths: Array<string> = [];
  for (const group of groups) {
    for (let i = 0; i < group.count; i += 1) {
      paths.push(`${group.prefix}/module-${i}.ts`);
    }
  }

  const edges: Array<CodeGraphEdgeView> = [];
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const addLink = (from: string, to: string, kind: CodeGraphEdgeView["kind"]) => {
    edges.push(makeEdge(from, to, kind));
    outDeg.set(from, (outDeg.get(from) ?? 0) + 1);
    inDeg.set(to, (inDeg.get(to) ?? 0) + 1);
  };

  // Connect heavy hubs with duplicate import + call edges (mimicking real tree-sitter output).
  const hubs = [paths[0]!, paths[48]!, paths[66]!, paths[104]!];
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i]!;
    const hub = hubs[i % hubs.length]!;
    if (path !== hub) {
      addLink(path, hub, "import");
      addLink(path, hub, "call");
    }
    const next = paths[(i + 1) % paths.length]!;
    if (path !== next) {
      addLink(path, next, "import");
    }
  }

  const nodes = paths.map((path) => makeNode(path, inDeg.get(path) ?? 0, outDeg.get(path) ?? 0));
  return { nodes, edges };
};

describe("code graph layout", () => {
  test("spaces dense 120-node graphs with zero bubble overlaps and fits the viewport", () => {
    const { nodes, edges } = buildDenseFixture();
    const seeded = seedSimulation(nodes, edges);

    expect(seeded.simNodes).toHaveLength(120);

    const labelScale = computeLabelScale(seeded.initialZoom);

    for (let i = 0; i < seeded.simNodes.length; i += 1) {
      const a = seeded.simNodes[i]!;
      expect(a.vx).toBe(0);
      expect(a.vy).toBe(0);
      for (let j = i + 1; j < seeded.simNodes.length; j += 1) {
        const b = seeded.simNodes[j]!;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        expect(dist).toBeGreaterThanOrEqual(a.bubbleRadius + b.bubbleRadius + 40);
      }

      const halfPillW = labelPillWidth(shortFileName(a.node.path)) * 0.5 * labelScale;
      const screenLeft = VIEW_W / 2 + (a.x - halfPillW + seeded.initialPan.x) * seeded.initialZoom;
      const screenRight = VIEW_W / 2 + (a.x + halfPillW + seeded.initialPan.x) * seeded.initialZoom;
      const screenTop =
        VIEW_H / 2 + (a.y - a.bubbleRadius + seeded.initialPan.y) * seeded.initialZoom;
      const screenBottom =
        VIEW_H / 2 +
        (a.y + a.bubbleRadius + (13 + 8) * labelScale + seeded.initialPan.y) * seeded.initialZoom;
      expect(screenLeft).toBeGreaterThanOrEqual(0);
      expect(screenRight).toBeLessThanOrEqual(VIEW_W);
      expect(screenTop).toBeGreaterThanOrEqual(0);
      expect(screenBottom).toBeLessThanOrEqual(VIEW_H);
    }
  });

  test("fits scaled long-filename pills inside the viewport on initial load", () => {
    const longSuffix = "x".repeat(175);
    const nodes = Array.from({ length: 120 }, (_, i) =>
      makeNode(
        `pkg-${String(i % 60).padStart(2, "0")}/src/f-${String(i).padStart(3, "0")}-${longSuffix}.tsx`,
        0,
        0,
      ),
    );
    const seeded = seedSimulation(nodes, []);
    const labelScale = computeLabelScale(seeded.initialZoom);

    for (const item of seeded.simNodes) {
      const label = shortFileName(item.node.path);
      expect(label.length).toBeLessThanOrEqual(32);
      const halfPillW = labelPillWidth(label) * 0.5 * labelScale;
      const left = VIEW_W / 2 + (item.x - halfPillW + seeded.initialPan.x) * seeded.initialZoom;
      const right = VIEW_W / 2 + (item.x + halfPillW + seeded.initialPan.x) * seeded.initialZoom;
      const bottom =
        VIEW_H / 2 +
        (item.y + item.bubbleRadius + (13 + 8) * labelScale + seeded.initialPan.y) *
          seeded.initialZoom;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(VIEW_W);
      expect(bottom).toBeLessThanOrEqual(VIEW_H);
    }
  });

  test("arranges two-cluster graphs horizontally in landscape aspect ratio", () => {
    const nodes: Array<CodeGraphNodeView> = [];
    for (let i = 0; i < 10; i += 1) {
      nodes.push(makeNode(`packages/code-graph/file-${i}.ts`, i === 0 ? 4 : 0, i === 0 ? 0 : 1));
    }
    for (let i = 0; i < 8; i += 1) {
      nodes.push(makeNode(`packages/core/util-${i}.ts`, i === 0 ? 3 : 0, i === 0 ? 0 : 1));
    }
    const edges = [
      makeEdge("packages/code-graph/file-1.ts", "packages/core/util-0.ts", "import"),
      makeEdge("packages/code-graph/file-2.ts", "packages/core/util-0.ts", "call"),
    ];

    const seeded = seedSimulation(nodes, edges);
    const xs = seeded.simNodes.map((n) => n.x);
    const ys = seeded.simNodes.map((n) => n.y);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);

    expect(spanX).toBeGreaterThan(spanY);
  });

  test("selects non-overlapping visible labels and always preserves selected and hovered nodes", () => {
    const { nodes, edges } = buildDenseFixture();
    const seeded = seedSimulation(nodes, edges);
    const selectedPath = seeded.simNodes[0]!.node.path;
    const hoveredPath = seeded.simNodes[1]!.node.path;

    const visible = computeVisibleLabelPaths({
      nodes: seeded.simNodes,
      zoom: seeded.initialZoom,
      selectedPath: null,
      hoveredPath: null,
      matchedPaths: new Set(),
      connectedPaths: null,
    });
    expect(visible.size).toBeGreaterThan(20);

    const scale = computeLabelScale(seeded.initialZoom);
    const rects = seeded.simNodes
      .filter((item) => visible.has(item.node.path))
      .map((item) => {
        const w = labelPillWidth(shortFileName(item.node.path)) * scale;
        const h = 16 * scale;
        const cy = item.y + item.bubbleRadius + 13 * scale;
        return {
          left: item.x - w / 2,
          right: item.x + w / 2,
          top: cy - h / 2,
          bottom: cy + h / 2,
        };
      });

    for (let i = 0; i < rects.length; i += 1) {
      const a = rects[i]!;
      for (let j = i + 1; j < rects.length; j += 1) {
        const b = rects[j]!;
        const overlaps =
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        expect(overlaps).toBe(false);
      }
    }

    // Hovering a node whose pill collides with the selected label must not overlap it.
    const closePair = seeded.simNodes.slice(0, 2).map((item, idx) => ({
      ...item,
      x: idx * 20,
      y: 0,
    }));
    const collidingFocus = computeVisibleLabelPaths({
      nodes: closePair,
      zoom: 0.4,
      selectedPath: closePair[0]!.node.path,
      hoveredPath: closePair[1]!.node.path,
      matchedPaths: new Set(),
      connectedPaths: new Set([closePair[0]!.node.path, closePair[1]!.node.path]),
    });
    expect(collidingFocus.has(closePair[0]!.node.path)).toBe(true);
    expect(collidingFocus.has(closePair[1]!.node.path)).toBe(false);

    // When nothing is selected, hovering pins the hovered node's label.
    const hoverOnly = computeVisibleLabelPaths({
      nodes: closePair,
      zoom: 0.4,
      selectedPath: null,
      hoveredPath: hoveredPath === closePair[1]!.node.path ? hoveredPath : closePair[1]!.node.path,
      matchedPaths: new Set(),
      connectedPaths: new Set([closePair[1]!.node.path]),
    });
    expect(hoverOnly.has(closePair[1]!.node.path)).toBe(true);

    // Non-colliding selected + hovered labels both render cleanly.
    const farPair = seeded.simNodes.slice(0, 2).map((item, idx) => ({
      ...item,
      x: idx * 600,
      y: 0,
    }));
    const separatedFocus = computeVisibleLabelPaths({
      nodes: farPair,
      zoom: 0.6,
      selectedPath,
      hoveredPath,
      matchedPaths: new Set(),
      connectedPaths: new Set([selectedPath, hoveredPath]),
    });
    expect(separatedFocus.has(selectedPath)).toBe(true);
    expect(separatedFocus.has(hoveredPath)).toBe(true);
  });

  test("keeps a dragged node pinned while pushing overlapping neighbors away", () => {
    const nodes = [makeNode("apps/web/a.ts", 1, 0), makeNode("apps/web/b.ts", 0, 1)];
    const seeded = seedSimulation(nodes, [makeEdge("apps/web/b.ts", "apps/web/a.ts")]);
    const dragged = seeded.simNodes[0]!;
    const neighbor = seeded.simNodes[1]!;

    // Drop dragged node right on top of its neighbor.
    dragged.x = neighbor.x;
    dragged.y = neighbor.y;
    const pinnedX = dragged.x;
    const pinnedY = dragged.y;

    stepPhysics(seeded.simNodes, seeded.physicsLinks, 0);

    expect(dragged.x).toBe(pinnedX);
    expect(dragged.y).toBe(pinnedY);
    expect(Math.hypot(neighbor.x - dragged.x, neighbor.y - dragged.y)).toBeGreaterThanOrEqual(
      dragged.bubbleRadius + neighbor.bubbleRadius + 40,
    );
  });
});
