'use client';
import { useLayoutEffect, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import {
  BaseEdge,
  Handle,
  Position,
  ViewportPortal,
  useStore,
  type EdgeProps,
} from '@xyflow/react';
import type { EdgeGeometry } from '@/lib/diagram-geometry';

export const importedHandleId = (id: string, side: 'source' | 'target') => `imported:${id}:${side}`;
export type ImportedHandle = { id: string; side: 'source' | 'target'; x: number; y: number };
export function ImportedHandles({ handles }: { handles?: ImportedHandle[] }) {
  return handles?.map((handle) => (
    <Handle
      key={handle.id}
      id={handle.id}
      type={handle.side}
      position={handle.side === 'source' ? Position.Right : Position.Left}
      isConnectable={false}
      style={{
        width: 0,
        height: 0,
        minWidth: 0,
        minHeight: 0,
        border: 0,
        left: handle.x,
        top: handle.y,
        right: 'auto',
        transform: 'translate(-50%, -50%)',
        visibility: 'hidden',
      }}
    />
  ));
}
export function ImportedEdge(props: EdgeProps) {
  const geometry = props.data?.geometry as EdgeGeometry | undefined;
  if (!geometry) return null;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={geometry.path}
        label={props.label}
        labelX={geometry.label.x}
        labelY={geometry.label.y}
        labelStyle={props.labelStyle}
        labelBgStyle={props.labelBgStyle}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        style={props.style}
        interactionWidth={props.interactionWidth}
      />
      {props.selected && <SelectedEndpoints id={props.id} geometry={geometry} />}
    </>
  );
}
export const importedEdgeTypes = { imported: ImportedEdge };

// Keep native reconnect hit targets centered on the visible line ends and sized
// in screen pixels, without rerendering the editor during zoom gestures.
export function ConnectionTargets() {
  const zoom = useStore((s) => s.transform[2]);
  const root = useStore((s) => s.domNode);
  useLayoutEffect(() => {
    root?.style.setProperty('--connection-zoom', String(zoom));
  }, [root, zoom]);
  return null;
}

// A selected arrow's endpoints must remain grabbable above node surfaces even
// when the arrow itself is behind them. Reuse React Flow's native reconnection
// lifecycle (validation, cancellation, undo), rather than implement another drag.
function SelectedEndpoints({ id, geometry }: { id: string; geometry: EdgeGeometry }) {
  const root = useStore((s) => s.domNode);
  const zoom = useStore((s) => s.transform[2]);
  const editable = useStore((s) => s.edgesReconnectable);
  if (!editable) return null;
  function start(event: ReactMouseEvent<SVGCircleElement>, end: 'source' | 'target') {
    if (event.button !== 0) return;
    const updater = root?.querySelector(
      `.react-flow__edge[data-id="${CSS.escape(id)}"] .react-flow__edgeupdater-${end}`,
    );
    if (!updater) return;
    event.preventDefault();
    event.stopPropagation();
    updater.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: event.clientX,
        clientY: event.clientY,
        button: 0,
        buttons: 1,
      }),
    );
  }
  return (
    <ViewportPortal>
      <svg
        className="edge-endpoint-targets"
        aria-hidden="true"
        style={{ '--connection-zoom': zoom } as CSSProperties}
      >
        {(['source', 'target'] as const).map((end) => (
          <circle
            key={end}
            data-endpoint={end}
            cx={geometry[end].x}
            cy={geometry[end].y}
            onMouseDown={(event) => start(event, end)}
          >
            <title>{end === 'source' ? 'Перетащить начало связи' : 'Перетащить конец связи'}</title>
          </circle>
        ))}
      </svg>
    </ViewportPortal>
  );
}
