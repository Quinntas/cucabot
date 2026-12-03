import type { CodeGraphEdgeKind, CodeGraphEdgeView, CodeGraphNodeView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computeLabelScale,
  computeVisibleLabelPaths,
  labelPillWidth,
  MAX_ZOOM,
  MIN_ZOOM,
  seedSimulation,
  shortFileName,
  type SimNode,
  stepPhysics,
  VIEW_H,
  VIEW_W,
} from "#lib/code-graph-layout";

const MAX_POST_DRAG_TICKS = 90;

const EDGE_COLORS: Readonly<Record<CodeGraphEdgeKind, string>> = {
  import: "#94a3b8",
  call: "#c6f432",
  extends: "#a78bfa",
  test: "#34d399",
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
  const linksRef = useRef(seed.physicsLinks);
  const draggedIdxRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const dragMovedRef = useRef(false);
  const settleTicksRef = useRef(0);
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
      const energy = stepPhysics(simRef.current, linksRef.current, draggedIdxRef.current);
      setRenderedNodes(snapshotSimNodes(simRef.current));
      if (draggedIdxRef.current !== null) {
        settleTicksRef.current = 0;
        rafRef.current = requestAnimationFrame(frame);
      } else if (energy > 0.12 && settleTicksRef.current < MAX_POST_DRAG_TICKS) {
        settleTicksRef.current += 1;
        rafRef.current = requestAnimationFrame(frame);
      } else {
        for (const item of simRef.current) {
          item.vx = 0;
          item.vy = 0;
        }
        settleTicksRef.current = 0;
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(frame);
  }, []);

  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    [],
  );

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

  const activeSelectedPath =
    selectedPath !== null && byPath.has(selectedPath) ? selectedPath : null;
  const activeHoveredPath = hoveredPath !== null && byPath.has(hoveredPath) ? hoveredPath : null;
  const focusPath = activeSelectedPath ?? activeHoveredPath;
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

  const labelScale = useMemo(() => computeLabelScale(zoom), [zoom]);
  const visibleLabels = useMemo(
    () =>
      computeVisibleLabelPaths({
        nodes: renderedNodes,
        zoom,
        selectedPath: activeSelectedPath,
        hoveredPath: activeHoveredPath,
        matchedPaths,
        connectedPaths,
      }),
    [renderedNodes, zoom, activeSelectedPath, activeHoveredPath, matchedPaths, connectedPaths],
  );

  // Render focused/connected nodes last so their bubbles and labels stay in front.
  const orderedNodes = useMemo(() => {
    const indexed = renderedNodes.map((item, idx) => ({ item, idx }));
    if (focusPath === null && matchedPaths.size === 0) {
      return indexed;
    }
    const rank = (path: string): number => {
      if (path === activeSelectedPath) return 4;
      if (path === activeHoveredPath) return 3;
      if (matchedPaths.has(path)) return 2;
      if (connectedPaths?.has(path) === true) return 1;
      return 0;
    };
    return indexed.toSorted(
      (left, right) => rank(left.item.node.path) - rank(right.item.node.path),
    );
  }, [
    renderedNodes,
    focusPath,
    activeSelectedPath,
    activeHoveredPath,
    matchedPaths,
    connectedPaths,
  ]);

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
      const start = dragStartRef.current;
      if (!dragMovedRef.current && start !== null) {
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) {
          dragMovedRef.current = true;
        }
      }
      if (dragMovedRef.current) {
        const world = toWorld(event.clientX, event.clientY);
        const node = simRef.current[draggedIdxRef.current];
        if (node !== undefined) {
          node.x = world.x;
          node.y = world.y;
          node.vx = 0;
          node.vy = 0;
          settleTicksRef.current = 0;
          startLoop();
        }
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
      const didDrag = dragMovedRef.current;
      draggedIdxRef.current = null;
      dragStartRef.current = null;
      dragMovedRef.current = false;
      if (!didDrag) {
        const clicked = simRef.current[idx];
        if (clicked !== undefined) {
          onSelectPath(clicked.node.path === selectedPath ? null : clicked.node.path);
        }
      } else {
        settleTicksRef.current = 0;
        startLoop();
      }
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
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - 0.15).toFixed(2))))}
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
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.15).toFixed(2))))}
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
            setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((z + delta).toFixed(2)))));
          }}
        >
          <defs>
            <marker
              id="arrow-default"
              viewBox="0 0 10 10"
              refX="9"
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
              refX="9"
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
              const dx = to.x - from.x;
              const dy = to.y - from.y;
              const dist = Math.hypot(dx, dy);
              const trim = dist > from.bubbleRadius + to.bubbleRadius + 4;
              const ux = trim ? dx / dist : 0;
              const uy = trim ? dy / dist : 0;
              const x1 = trim ? from.x + ux * from.bubbleRadius : from.x;
              const y1 = trim ? from.y + uy * from.bubbleRadius : from.y;
              const x2 = trim ? to.x - ux * (to.bubbleRadius + 2) : to.x;
              const y2 = trim ? to.y - uy * (to.bubbleRadius + 2) : to.y;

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
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={stroke}
                  strokeOpacity={dimmed ? 0.07 : isRelated ? 0.85 : 0.25}
                  strokeWidth={isRelated ? 1.8 : 1.1}
                  strokeDasharray={edge.kind === "test" ? "5 4" : undefined}
                  markerEnd={isRelated ? "url(#arrow-active)" : "url(#arrow-default)"}
                />
              );
            })}

            {orderedNodes.map(({ item, idx }) => {
              const isSelected = item.node.path === activeSelectedPath;
              const isMatched = matchedPaths.has(item.node.path);
              const isHovered = item.node.path === activeHoveredPath;
              const isConnected = connectedPaths === null || connectedPaths.has(item.node.path);
              const showLabel = visibleLabels.has(item.node.path);
              const label = shortFileName(item.node.path);
              const pillWidth = labelPillWidth(label);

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
                    dragStartRef.current = { x: event.clientX, y: event.clientY };
                    dragMovedRef.current = false;
                    svgRef.current?.setPointerCapture(event.pointerId);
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
                      transform={`translate(0, ${item.bubbleRadius + 13 * labelScale}) scale(${labelScale})`}
                      className="pointer-events-none"
                    >
                      <rect
                        x={-pillWidth / 2}
                        y={-9}
                        width={pillWidth}
                        height={16}
                        rx={8}
                        fill="#0b0d0b"
                        fillOpacity={0.84}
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
