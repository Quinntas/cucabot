import type { CodeGraphEdgeKind, CodeGraphEdgeView, CodeGraphNodeView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

const CLUSTER_COLORS = [
  "#c6f432",
  "#38bdf8",
  "#a78bfa",
  "#f59e0b",
  "#34d399",
  "#f472b6",
  "#60a5fa",
  "#fb7185",
] as const;

const EDGE_COLORS: Readonly<Record<CodeGraphEdgeKind, string>> = {
  import: "#94a3b8",
  call: "#c6f432",
  extends: "#a78bfa",
  test: "#34d399",
};

const groupKey = (path: string): string => {
  const parts = path.split("/");
  if (parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? "root";
};

const shortFileName = (path: string): string => path.split("/").at(-1) ?? path;

interface SimNode {
  readonly node: CodeGraphNodeView;
  readonly group: string;
  readonly color: string;
  readonly coreRadius: number;
  readonly bubbleRadius: number;
  readonly anchorX: number;
  readonly anchorY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const VIEW_W = 1000;
const VIEW_H = 620;

const seedSimulation = (
  nodes: ReadonlyArray<CodeGraphNodeView>,
  edges: ReadonlyArray<CodeGraphEdgeView>,
) => {
  const groupCounts = new Map<string, number>();
  for (const node of nodes) {
    const group = groupKey(node.path);
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
  }
  const orderedGroups = [...groupCounts.entries()].toSorted((left, right) => right[1] - left[1]);
  const colorMap = new Map<string, string>();
  const clusterCenter = new Map<string, { readonly x: number; readonly y: number }>();

  const clusterCount = Math.max(1, orderedGroups.length);
  const ringRadius = clusterCount === 1 ? 0 : Math.min(540, 220 + clusterCount * 42);

  for (const [index, [group]] of orderedGroups.entries()) {
    colorMap.set(group, CLUSTER_COLORS[index % CLUSTER_COLORS.length] ?? "#c6f432");
    const angle = (2 * Math.PI * index) / clusterCount - Math.PI / 2;
    clusterCenter.set(group, {
      x: Math.cos(angle) * ringRadius,
      y: Math.sin(angle) * ringRadius,
    });
  }

  const groupOffsets = new Map<string, number>();
  const simNodes: Array<SimNode> = nodes.map((node) => {
    const group = groupKey(node.path);
    const center = clusterCenter.get(group) ?? { x: 0, y: 0 };
    const localIdx = groupOffsets.get(group) ?? 0;
    groupOffsets.set(group, localIdx + 1);
    const totalInGroup = groupCounts.get(group) ?? 1;
    const localRadius = totalInGroup === 1 ? 0 : 62 + Math.sqrt(localIdx) * 58;
    const angle = localIdx * 2.39996;
    const degree = node.inDegree + node.outDegree;
    const coreRadius = Math.min(13, Math.max(6, 6 + Math.sqrt(degree) * 1.4));
    const bubbleRadius = coreRadius + Math.min(20, 11 + Math.sqrt(degree) * 2.1);
    return {
      node,
      group,
      color: colorMap.get(group) ?? "#c6f432",
      coreRadius,
      bubbleRadius,
      anchorX: center.x,
      anchorY: center.y,
      x: center.x + Math.cos(angle) * localRadius,
      y: center.y + Math.sin(angle) * localRadius,
      vx: 0,
      vy: 0,
    };
  });

  // Pre-settle a few ticks so the initial frame already looks relaxed & spaced out.
  const indexByPath = new Map(simNodes.map((item, idx) => [item.node.path, idx] as const));
  const indexedEdges = edges.flatMap((edge) => {
    const from = indexByPath.get(edge.from);
    const to = indexByPath.get(edge.to);
    return from === undefined || to === undefined ? [] : [{ from, to, edge }];
  });

  for (let tick = 0; tick < 36; tick += 1) {
    stepPhysics(simNodes, indexedEdges, null);
  }

  // Compute an auto-fit camera scale so all bubbles sit comfortably in view.
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const item of simNodes) {
    minX = Math.min(minX, item.x - item.bubbleRadius - 48);
    maxX = Math.max(maxX, item.x + item.bubbleRadius + 48);
    minY = Math.min(minY, item.y - item.bubbleRadius - 32);
    maxY = Math.max(maxY, item.y + item.bubbleRadius + 44);
  }
  const spanX = Math.max(240, maxX - minX);
  const spanY = Math.max(240, maxY - minY);
  const initialZoom = Number(
    Math.min(1.15, Math.max(0.42, Math.min(VIEW_W / spanX, VIEW_H / spanY) * 0.92)).toFixed(2),
  );
  const centerX = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const centerY = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;

  return {
    simNodes,
    indexedEdges,
    initialZoom,
    initialPan: { x: -centerX, y: -centerY },
    clusters: orderedGroups.slice(0, 8).map(([group, count]) => ({
      group,
      color: colorMap.get(group) ?? "#c6f432",
      count,
    })),
  };
};

const stepPhysics = (
  simNodes: Array<SimNode>,
  indexedEdges: ReadonlyArray<{
    readonly from: number;
    readonly to: number;
    readonly edge: CodeGraphEdgeView;
  }>,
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
      const dist = Math.sqrt(dx * dx + dy * dy);
      const minBubbleDist = a.bubbleRadius + b.bubbleRadius + 44;

      // Soft bubble collision push + gentle long-range repulsion (unclamped open space)
      let force = 1200 / (dist * dist + 250);
      if (dist < minBubbleDist) {
        force += (minBubbleDist - dist) * 0.14;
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
      // Gentle pull toward cluster center & world origin prevents drifting to infinity.
      a.vx += (a.anchorX - a.x) * 0.0045 - a.x * 0.0012;
      a.vy += (a.anchorY - a.y) * 0.0045 - a.y * 0.0012;
    }
  }

  for (const link of indexedEdges) {
    const a = simNodes[link.from];
    const b = simNodes[link.to];
    if (a === undefined || b === undefined) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const rest = a.group === b.group ? 145 : 230;
    const spring = (dist - rest) * 0.012;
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
    item.vx *= 0.82;
    item.vy *= 0.82;
    const speed = Math.sqrt(item.vx * item.vx + item.vy * item.vy);
    if (speed > 26) {
      item.vx = (item.vx / speed) * 26;
      item.vy = (item.vy / speed) * 26;
    }
    item.x += item.vx;
    item.y += item.vy;
    totalEnergy += item.vx * item.vx + item.vy * item.vy;
  }
  return totalEnergy;
};

interface CodeGraphCanvasProps {
  readonly nodes: ReadonlyArray<CodeGraphNodeView>;
  readonly edges: ReadonlyArray<CodeGraphEdgeView>;
  readonly selectedPath: string | null;
  readonly onSelectPath: (path: string | null) => void;
}

const snapshotSimNodes = (simNodes: ReadonlyArray<SimNode>): ReadonlyArray<SimNode> =>
  simNodes.map((item) => ({ ...item }));

export function CodeGraphCanvas(props: CodeGraphCanvasProps) {
  const graphKey = useMemo(
    () => `${props.nodes.map((node) => node.path).join("|")}#${props.edges.length}`,
    [props.nodes, props.edges],
  );
  return <CodeGraphCanvasInner key={graphKey} {...props} />;
}

function CodeGraphCanvasInner({ nodes, edges, selectedPath, onSelectPath }: CodeGraphCanvasProps) {
  const [seed] = useState(() => seedSimulation(nodes, edges));
  const simRef = useRef<Array<SimNode>>(seed.simNodes);
  const edgesRef = useRef(seed.indexedEdges);
  const draggedIdxRef = useRef<number | null>(null);
  const dragMovedRef = useRef(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const [zoom, setZoom] = useState(seed.initialZoom);
  const [pan, setPan] = useState(seed.initialPan);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [renderedNodes, setRenderedNodes] = useState<ReadonlyArray<SimNode>>(() =>
    snapshotSimNodes(seed.simNodes),
  );

  const panDragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    const frame = () => {
      const energy = stepPhysics(simRef.current, edgesRef.current, draggedIdxRef.current);
      setRenderedNodes(snapshotSimNodes(simRef.current));
      if (draggedIdxRef.current !== null || energy > 0.15) {
        rafRef.current = requestAnimationFrame(frame);
      } else {
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(frame);
  }, []);

  useEffect(() => {
    startLoop();
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [startLoop]);

  const toWorld = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (svg === null) {
      return { x: 0, y: 0 };
    }
    const rect = svg.getBoundingClientRect();
    const viewX = ((clientX - rect.left) / rect.width) * VIEW_W;
    const viewY = ((clientY - rect.top) / rect.height) * VIEW_H;
    return {
      x: (viewX - VIEW_W / 2) / zoom - pan.x,
      y: (viewY - VIEW_H / 2) / zoom - pan.y,
    };
  };

  const byPath = useMemo(
    () => new Map(renderedNodes.map((item) => [item.node.path, item] as const)),
    [renderedNodes],
  );
  const matchedPaths = useMemo(
    () => new Set(nodes.filter((node) => node.matched).map((node) => node.path)),
    [nodes],
  );

  const focusPath = selectedPath ?? hoveredPath;
  const connectedPaths = useMemo(() => {
    if (focusPath === null) {
      return null;
    }
    const set = new Set<string>([focusPath]);
    for (const edge of edges) {
      if (edge.from === focusPath) set.add(edge.to);
      if (edge.to === focusPath) set.add(edge.from);
    }
    return set;
  }, [focusPath, edges]);

  const handleSvgPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-graph-node='true']") !== null
    ) {
      return;
    }
    panDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleSvgPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (draggedIdxRef.current !== null) {
      const world = toWorld(event.clientX, event.clientY);
      const node = simRef.current[draggedIdxRef.current];
      if (node !== undefined) {
        const moved = Math.hypot(world.x - node.x, world.y - node.y);
        if (moved > 3) {
          dragMovedRef.current = true;
        }
        node.x = world.x;
        node.y = world.y;
        node.vx = 0;
        node.vy = 0;
        startLoop();
      }
      return;
    }
    if (panDragRef.current !== null) {
      const svg = svgRef.current;
      const scaleX = svg === null ? 1 : VIEW_W / svg.getBoundingClientRect().width;
      const scaleY = svg === null ? 1 : VIEW_H / svg.getBoundingClientRect().height;
      const dx = ((event.clientX - panDragRef.current.startX) * scaleX) / zoom;
      const dy = ((event.clientY - panDragRef.current.startY) * scaleY) / zoom;
      setPan({ x: panDragRef.current.originX + dx, y: panDragRef.current.originY + dy });
    }
  };

  const handleSvgPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    if (draggedIdxRef.current !== null) {
      const idx = draggedIdxRef.current;
      draggedIdxRef.current = null;
      if (!dragMovedRef.current) {
        const clicked = simRef.current[idx];
        if (clicked !== undefined) {
          onSelectPath(clicked.node.path === selectedPath ? null : clicked.node.path);
        }
      }
      dragMovedRef.current = false;
      startLoop();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      return;
    }
    if (panDragRef.current !== null) {
      panDragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const resetView = () => {
    setZoom(seed.initialZoom);
    setPan(seed.initialPan);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="relative overflow-hidden rounded-lg border bg-card">
        <div className="pointer-events-none absolute top-3 left-3 z-10 rounded-md border bg-background/80 px-2.5 py-1 text-[11px] text-muted-foreground backdrop-blur">
          Drag bubbles to rearrange · Scroll to zoom · Drag background to pan
        </div>
        <div className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-md border bg-background/90 p-1 backdrop-blur">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))}
          >
            <Minus className="size-3.5" />
          </Button>
          <span className="w-10 text-center font-mono text-[11px] text-muted-foreground tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(2.8, Number((z + 0.15).toFixed(2))))}
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Reset graph view"
            onClick={resetView}
          >
            <RotateCcw className="size-3.5" />
          </Button>
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="h-[580px] w-full cursor-grab select-none active:cursor-grabbing"
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onWheel={(event) => {
            event.preventDefault();
            const delta = event.deltaY < 0 ? 0.1 : -0.1;
            setZoom((z) => Math.max(0.25, Math.min(2.8, Number((z + delta).toFixed(2)))));
          }}
        >
          <defs>
            <marker
              id="arrow-default"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#64748b" />
            </marker>
            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#c6f432" />
            </marker>
          </defs>

          <g
            transform={`translate(${VIEW_W / 2}, ${VIEW_H / 2}) scale(${zoom}) translate(${pan.x}, ${pan.y})`}
          >
            {edges.map((edge) => {
              const from = byPath.get(edge.from);
              const to = byPath.get(edge.to);
              if (from === undefined || to === undefined) {
                return null;
              }
              const isRelated =
                focusPath !== null && (edge.from === focusPath || edge.to === focusPath);
              const dimmed = focusPath !== null && !isRelated;
              const stroke = isRelated
                ? edge.to === focusPath
                  ? "#38bdf8"
                  : "#c6f432"
                : EDGE_COLORS[edge.kind];
              return (
                <line
                  key={`${edge.from}->${edge.to}:${edge.kind}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={stroke}
                  strokeOpacity={dimmed ? 0.07 : isRelated ? 0.85 : 0.25}
                  strokeWidth={isRelated ? 1.8 : 1.1}
                  strokeDasharray={edge.kind === "test" ? "5 4" : undefined}
                  markerEnd={isRelated ? "url(#arrow-active)" : "url(#arrow-default)"}
                />
              );
            })}

            {renderedNodes.map((item, idx) => {
              const isSelected = item.node.path === selectedPath;
              const isMatched = matchedPaths.has(item.node.path);
              const isHovered = item.node.path === hoveredPath;
              const isConnected = connectedPaths === null || connectedPaths.has(item.node.path);
              const showLabel =
                isSelected ||
                isMatched ||
                isHovered ||
                (connectedPaths !== null && isConnected) ||
                zoom >= 0.7 ||
                item.node.inDegree + item.node.outDegree >= 4;
              const label = shortFileName(item.node.path);
              const pillWidth = Math.max(46, label.length * 6.4 + 12);

              return (
                <g
                  key={item.node.path}
                  data-graph-node="true"
                  transform={`translate(${item.x}, ${item.y})`}
                  className="cursor-grab active:cursor-grabbing"
                  opacity={isConnected ? 1 : 0.18}
                  onMouseEnter={() => setHoveredPath(item.node.path)}
                  onMouseLeave={() => setHoveredPath(null)}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    draggedIdxRef.current = idx;
                    dragMovedRef.current = false;
                    svgRef.current?.setPointerCapture(event.pointerId);
                    startLoop();
                  }}
                >
                  {/* Soft translucent bubble aura */}
                  <circle
                    r={item.bubbleRadius}
                    fill={item.color}
                    fillOpacity={isSelected || isHovered ? 0.24 : 0.12}
                    stroke={isSelected ? "#ffffff" : item.color}
                    strokeWidth={isSelected ? 2 : isMatched ? 1.8 : 1}
                    strokeOpacity={isSelected || isMatched ? 0.9 : 0.42}
                  />
                  {/* Crisp inner core node */}
                  <circle
                    r={item.coreRadius}
                    fill={item.color}
                    fillOpacity={0.95}
                    stroke="#0b0d0b"
                    strokeWidth={1.5}
                  />
                  {showLabel ? (
                    <g
                      transform={`translate(0, ${item.bubbleRadius + 13})`}
                      className="pointer-events-none"
                    >
                      <rect
                        x={-pillWidth / 2}
                        y={-9}
                        width={pillWidth}
                        height={16}
                        rx={8}
                        fill="#0b0d0b"
                        fillOpacity={0.82}
                        stroke={isSelected || isMatched ? item.color : "#27272a"}
                        strokeWidth={0.8}
                      />
                      <text
                        y={2.5}
                        textAnchor="middle"
                        className="fill-foreground font-mono text-[10px]"
                        style={{ fontWeight: isSelected || isMatched ? 600 : 400 }}
                      >
                        {label}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          {seed.clusters.map((cluster) => (
            <Badge key={cluster.group} variant="outline" className="gap-1.5 font-mono text-[11px]">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: cluster.color }}
                aria-hidden
              />
              {cluster.group} ({cluster.count})
            </Badge>
          ))}
        </div>
        <div className="flex items-center gap-3 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-0.5 w-3 bg-[#c6f432]" /> outgoing
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-0.5 w-3 bg-[#38bdf8]" /> incoming
          </span>
        </div>
      </div>
    </div>
  );
}
