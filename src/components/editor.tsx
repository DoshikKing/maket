'use client';
import { appPath } from '@/lib/base-path';
import {
  mergeDiagramState,
  mergeSavedDiagram,
  sameDiagramValue,
  DiagramConflict,
} from '@/lib/diagram-merge';
import { useEditLease, LeaseNotice } from './collaboration';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  useReactFlow,
  useNodesInitialized,
  useKeyPress,
  type NodeChange,
  type EdgeChange,
  type OnConnectEnd,
  type Connection,
  type ConnectionLineComponentProps,
  getBezierPath,
  BackgroundVariant,
  ConnectionMode,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowLeft,
  Save,
  Download,
  Upload,
  Undo2,
  Redo2,
  History,
  Trash2,
  Plus,
  MousePointer2,
  GitBranch,
  ChevronDown,
  CheckCircle2,
  AlertCircle,
  X,
  Share2,
} from 'lucide-react';
import type { Structure, Viewpoint } from '@/lib/structure';
import { graphSolutionId } from '@/lib/solution-graph';
import { api, date, download, readJson } from '@/lib/client';
import { type DiagramDocument as LegacyDocument, defaults } from '@/lib/notation';
import { useUser } from './workspace';
import { Modal } from './modal';
import { handleCommandKey, CommandEditingContext, permittedActions } from './command-shortcuts';
import { commands } from '@/lib/shortcuts';
import { ContextMenu } from './tree-context-menu';
import { RepresentationAttributes } from './representation-attributes';
import { useUnsavedNavigation } from './use-unsaved-navigation';
import { DiagramLinks } from './diagram-links';
import { ViewpointBrowser, ViewpointExplorer } from './viewpoint-browser';
import { EntityRelations } from './entity-relations';
import { useWorkspacePanels, HidePanel, PanelEdge, TreeResizeHandle } from './workspace-panels';
import { ShareDialog } from './share-dialog';
import { ExportDialog } from './export-dialog';
import {
  diagramNodeTypes,
  NodeActionsContext,
  type ShapeNode,
  type ShapeData,
} from './diagram-node';
import { EdgeMarkers, markerId } from './edge-markers';
import {
  RelationAnchor,
  FreeEndpoint,
  type FreeEndpointNode,
  type RelationAnchorNode,
} from './relation-anchor';
import {
  ConnectionTargets,
  importedEdgeTypes,
  importedHandleId,
  type ImportedHandle,
} from './imported-edge';
import { faceAttachment, edgeGeometry } from '@/lib/diagram-geometry';
import { NumberField, TextAppearanceControls, EdgeAppearanceControls } from './appearance-controls';
import {
  nodeAppearance,
  fontCss,
  nodeLabel,
  edgeAppearance,
  lineDash,
  moveLayer,
  baseShapes,
  type NodeOverride,
  type EdgeOverride,
} from '@/lib/appearance';
import { RelationEditor, RelationPlacement } from './relation-browser';
import { ObjectTree, ObjectEditor } from './object-tree';
import { DiagramPreview } from './library';
import { DiagramNotations } from './diagram-notations';
import { ImportDiagramButton } from './import-diagram';
import {
  projectDocument,
  connectionTypeForSource,
  mergeModelObjects,
  packDocument,
  participantId,
  rebindEdge,
  normalizeConnection,
  relationEntity,
  modelErrors,
  effectiveNode,
  resolveInheritance,
  effectiveEdge,
  type ModelRelation,
  qualify,
  splitType,
  portableDiagramSchema,
  displayedView,
  type ModelDiagram,
  type ModelObject,
  type Space,
  type ViewDocument,
  type ModelDocument,
} from '@/lib/model';
const canvasNodeTypes = {
  ...diagramNodeTypes,
  'relation-anchor': RelationAnchor,
  'free-endpoint': FreeEndpoint,
};
const freeEndpointId = (id: string, end: 'source' | 'target') => `free:${id}:${end}`;
type DiagramDocument = ViewDocument;
type Diagram = {
  id: string;
  name: string;
  revision: number;
  document: ViewDocument;
  objects: ModelObject[];
  relations: ModelRelation[];
  entityId?: string | null;
  diagrams: Structure['diagrams'];
  viewpointId?: string | null;
  viewpoints?: Viewpoint[];
};

export function EditorPage({ id }: { id: string }) {
  const [diagram, setDiagram] = useState<Diagram | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    setDiagram(null);
    setError('');
    let active = true;
    Promise.all([api<ModelDiagram>(`diagrams/${id}`), api<Space>('model')])
      .then(([d, space]) => {
        if (!active) return;
        setDiagram({
          ...d,
          diagrams: space.diagrams ?? [],
          viewpoints: space.viewpoints ?? [],
          document: projectDocument(d.document),
          objects: mergeModelObjects(space.objects, d.document.objects),
          relations: mergeModelObjects(space.relations ?? [], d.document.relations ?? []),
        });
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [id]);
  return diagram ? (
    <ReactFlowProvider>
      <Editor key={id} initial={diagram} />
    </ReactFlowProvider>
  ) : (
    <div className="empty">{error || 'Открываем диаграмму…'}</div>
  );
}
function Editor({ initial }: { initial: Diagram }) {
  const lease = useEditLease(initial.id, false);
  const spacePan = useKeyPress('Space', { actInsideInputWithModifier: false });
  const [mode, setMode] = useState<'view' | 'edit'>('edit');
  const canEdit = lease.held && mode === 'edit';
  const editable = useRef(false);
  editable.current = canEdit;
  const router = useRouter();
  const { panels, setPanels } = useWorkspacePanels();
  const { user } = useUser(),
    flow = useReactFlow();
  const focusedElement = useSearchParams().get('element');
  const nodesInitialized = useNodesInitialized();
  const [name, setName] = useState(initial.name),
    [document, setDocument] = useState(initial.document),
    [revision, setRevision] = useState(initial.revision),
    [selected, setSelected] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null),
    [edgeType, setEdgeType] = useState(initial.document.notation.edgeTypes[0].id),
    [error, setError] = useState(''),
    [canvasMenu, setCanvasMenu] = useState<{
      x: number;
      y: number;
      target: { kind: 'node' | 'edge'; id: string } | null;
    } | null>(null),
    [treeFocus, setTreeFocus] = useState<{ id: string; token: number } | null>(null),
    [connectionNotice, setConnectionNotice] = useState<{ message: string } | null>(null),
    [saving, setSaving] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false),
    [shareOpen, setShareOpen] = useState(false),
    [exportOpen, setExportOpen] = useState(false),
    [revisions, setRevisions] = useState<{ number: number; createdAt: string; reason: string }[]>(
      [],
    ),
    [savedDoc, setSavedDoc] = useState(JSON.stringify(initial.document)),
    [undo, setUndo] = useState<DiagramDocument[]>([]),
    [redo, setRedo] = useState<DiagramDocument[]>([]),
    [blocked, setBlocked] = useState(false),
    [interacting, setInteracting] = useState(false),
    [objects, setObjects] = useState(initial.objects),
    [diagrams, setDiagrams] = useState(initial.diagrams),
    [relations, setRelations] = useState(initial.relations),
    [relationEditing, setRelationEditing] = useState<ModelRelation | 'new' | null>(null),
    [relationPlacement, setRelationPlacement] = useState<ModelRelation | null>(null),
    [objectEditing, setObjectEditing] = useState<ModelObject | null>(null),
    [viewpoints, setViewpoints] = useState(initial.viewpoints ?? []),
    [viewpointsOpen, setViewpointsOpen] = useState(false),
    [diagramLinks, setDiagramLinks] = useState<{
      entityId: string;
      kind: 'decomposition' | 'viewpoint';
    } | null>(null),
    [linksOpen, setLinksOpen] = useState(false),
    [commandBusy, setCommandBusy] = useState(false),
    [objectSaving, setObjectSaving] = useState(false),
    [diagramPropertiesOpen, setDiagramPropertiesOpen] = useState(false),
    [placementType, setPlacementType] = useState(initial.document.notation.nodeTypes[0].id),
    [skinChange, setSkinChange] = useState<{
      nodeId: string;
      typeId: string;
      ports: Record<string, string>;
      types: Record<string, string>;
    } | null>(null),
    [historical, setHistorical] = useState<ModelDocument | LegacyDocument | null>(null),
    [placementRequest, setPlacementRequest] = useState<{
      typeId: string;
      objectId?: string;
      position?: { x: number; y: number };
      values: ModelObject['attributes'];
    } | null>(null);
  const docRef = useRef(document),
    revisionRef = useRef(revision),
    savingRef = useRef(false),
    gesture = useRef<DiagramDocument | null>(null),
    file = useRef<HTMLInputElement>(null);
  const objectWrites = useRef<Promise<unknown>>(Promise.resolve());
  const objectGeneration = useRef(0),
    refreshSequence = useRef(0);
  const objectsRef = useRef(objects);
  objectsRef.current = objects;
  const relationsRef = useRef(relations);
  relationsRef.current = relations;
  const allRelations = useMemo(
    () =>
      mergeModelObjects(
        (document.relations ?? []).filter((r) => document.edges.some((e) => e.relationId === r.id)),
        relations,
      ),
    [relations, document.relations, document.edges],
  );
  const relationLookup = useMemo(() => new Map(allRelations.map((r) => [r.id, r])), [allRelations]);
  const mergeRelations = useCallback((updates: ModelRelation[], replace = false) => {
    const next = mergeModelObjects(relationsRef.current, updates, replace);
    if (
      next.length === relationsRef.current.length &&
      next.every((r, i) => r === relationsRef.current[i])
    )
      return;
    objectGeneration.current++;
    relationsRef.current = next;
    setRelations(next);
  }, []);
  const objectLookup = useMemo(
    () => new Map(resolveInheritance(objects, allRelations).map((o) => [o.id, o])),
    [objects, allRelations],
  );
  const mergeObjects = useCallback((updates: ModelObject[], replace = false) => {
    const previous = new Map(objectsRef.current.map((o) => [o.id, o]));
    const next = mergeModelObjects(objectsRef.current, updates, replace);
    if (next.length === objectsRef.current.length && next.every((o) => previous.get(o.id) === o))
      return;
    objectGeneration.current++;
    objectsRef.current = next;
    setObjects(next);
  }, []);
  const refreshObjects = useCallback(async () => {
    const generation = objectGeneration.current,
      sequence = ++refreshSequence.current;
    try {
      const space = await api<Space>('model');
      if (generation === objectGeneration.current && sequence === refreshSequence.current) {
        if (space.diagrams) setDiagrams(space.diagrams);
        if (space.viewpoints) setViewpoints(space.viewpoints);
        mergeObjects(space.objects, true);
        mergeRelations(space.relations ?? [], true);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [mergeObjects, mergeRelations]);
  useEffect(() => {
    const refresh = () => {
      if (!window.document.hidden) void refreshObjects();
    };
    const timer = setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [refreshObjects]);
  const cleanDocument = useRef(savedDoc);
  cleanDocument.current = savedDoc;
  useEffect(() => {
    let active = true,
      pending = false,
      queued = false;
    const refresh = async () => {
      if (pending) {
        queued = true;
        return;
      }
      if (window.document.hidden || savingRef.current || gesture.current) return;
      pending = true;
      const expected = docRef.current;
      try {
        const d = await api<ModelDiagram>(`diagrams/${initial.id}`);
        if (!active || savingRef.current || gesture.current) return;
        if (docRef.current !== expected) {
          queued = true;
          return;
        }
        setName(d.name);
        if (d.revision !== revisionRef.current) {
          const remote = projectDocument(d.document);
          const base = JSON.parse(cleanDocument.current) as ViewDocument;
          const next = mergeDiagramState(base, docRef.current, remote);
          // Rebase pending undo snapshots too: undo must never revert another participant's changes.
          setUndo((items) =>
            items.flatMap((item) => {
              try {
                return [mergeDiagramState(base, item as ViewDocument, remote)];
              } catch {
                return [];
              }
            }),
          );
          setRedo([]);
          docRef.current = next;
          revisionRef.current = d.revision;
          cleanDocument.current = JSON.stringify(remote);
          setDocument(next);
          setSavedDoc(cleanDocument.current);
          setRevision(d.revision);
          mergeObjects(d.document.objects);
          mergeRelations(d.document.relations ?? []);
          setBlocked(false);
        }
        await refreshObjects();
      } catch (e) {
        if (active) {
          setError((e as Error).message);
          if (e instanceof DiagramConflict) setBlocked(true);
        }
      } finally {
        pending = false;
        if (active && queued) {
          queued = false;
          void refresh();
        }
      }
    };
    window.addEventListener('maket:workspace-changed', refresh);
    window.addEventListener('focus', refresh);
    // Also refresh after gaining a lease: another editor may have saved while this tab was asleep.
    void refresh();
    return () => {
      active = false;
      window.removeEventListener('maket:workspace-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [initial.id, lease.held, refreshObjects, interacting, saving]);
  const serialized = useMemo(() => JSON.stringify(document), [document]);
  const savedDocument = useMemo(() => JSON.parse(savedDoc) as ViewDocument, [savedDoc]);
  const dirty = !sameDiagramValue(document, savedDocument);
  const errors = useMemo(
    () => modelErrors(packDocument(document, objects, relations)),
    [document, objects, relations],
  );
  const change = useCallback((next: DiagramDocument, record = true) => {
    if (!editable.current) return;
    if (sameDiagramValue(next, docRef.current)) return;
    if (record && !gesture.current) {
      const previous = structuredClone(docRef.current);
      setUndo((u) => [...u.slice(-49), previous]);
      setRedo([]);
    }
    docRef.current = next;
    setDocument(next);
    setError('');
  }, []);
  const save = useCallback(
    async (retry = false): Promise<boolean> => {
      if (!editable.current || gesture.current || savingRef.current || (blocked && !retry))
        return false;
      savingRef.current = true;
      setSaving(true);
      try {
        // Claim the save slot before awaiting model writes; preparation can fail too.
        const writes = objectWrites.current;
        if ((await writes) === false) {
          if (objectWrites.current === writes) objectWrites.current = Promise.resolve();
          throw new Error(
            'Не удалось сохранить общие свойства. Повторите изменение свойства; локальная диаграмма остаётся в редакторе.',
          );
        }
        if (gesture.current || !editable.current) return false;
        const snapshot = docRef.current;
        if (sameDiagramValue(snapshot, JSON.parse(cleanDocument.current))) {
          setBlocked(false);
          setError('');
          return true;
        }
        const packed = packDocument(snapshot, objectsRef.current, relationsRef.current);
        const issues = modelErrors(packed);
        if (issues.length) throw new Error(issues.join('; '));
        setError('');
        const result = await api<ModelDiagram & { concurrentBase?: ModelDocument }>(
          `diagrams/${initial.id}`,
          'PUT',
          {
            revision: revisionRef.current,
            document: packed,
            concurrent: true,
          },
        );
        const remote = projectDocument(result.document);
        const next = mergeSavedDiagram(snapshot, docRef.current, remote, !!result.concurrentBase);
        mergeObjects(result.document.objects);
        mergeRelations(result.document.relations ?? []);
        if (result.concurrentBase) {
          const base = JSON.parse(cleanDocument.current) as ViewDocument;
          const incoming = projectDocument(result.concurrentBase);
          setUndo((items) =>
            items.flatMap((item) => {
              try {
                return [mergeDiagramState(base, item as ViewDocument, incoming)];
              } catch {
                return [];
              }
            }),
          );
        }
        docRef.current = next;
        setDocument(next);
        revisionRef.current = result.revision;
        setRevision(result.revision);
        cleanDocument.current = JSON.stringify(remote);
        setSavedDoc(cleanDocument.current);
        setBlocked(false);
        return sameDiagramValue(docRef.current, remote);
      } catch (e) {
        const message = (e as Error).message;
        setError(message);
        setBlocked(true);
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [initial.id, blocked],
  );
  useEffect(() => {
    if (!dirty || interacting || !user.settings.autosave || errors.length || blocked || saving)
      return;
    const timer = setTimeout(() => void save(), 1500);
    return () => clearTimeout(timer);
  }, [
    serialized,
    savedDoc,
    dirty,
    interacting,
    user.settings.autosave,
    errors.length,
    blocked,
    saving,
    save,
  ]);
  useUnsavedNavigation(
    dirty,
    user.settings.autosave && !errors.length && !blocked ? () => save() : undefined,
  );
  const gestureKind = useRef<'drag' | 'resize' | 'text' | null>(null);
  const beginGesture = useCallback((kind: 'drag' | 'resize' | 'text') => {
    if (!editable.current || gesture.current) return;
    gestureKind.current = kind;
    gesture.current = structuredClone(docRef.current);
    setInteracting(true);
  }, []);
  const endGesture = useCallback(() => {
    queueMicrotask(() => {
      const previous = gesture.current;
      if (previous && !sameDiagramValue(previous, docRef.current)) {
        setUndo((u) => [...u.slice(-49), previous]);
        setRedo([]);
      }
      gesture.current = null;
      gestureKind.current = null;
      setInteracting(false);
    });
  }, []);
  useEffect(() => {
    const release = () => {
      if (gestureKind.current !== 'text') endGesture();
    };
    window.addEventListener('blur', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('blur', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [endGesture]);
  const setNodeLabel = useCallback(
    (id: string, text: string) => {
      const node = docRef.current.nodes.find((n) => n.id === id);
      if (!node) return;
      change(
        {
          ...docRef.current,
          nodes: docRef.current.nodes.map((n) => (n.id === id ? { ...n, label: text } : n)),
        },
        false,
      );
    },
    [change],
  );
  const nodeActions = useMemo(
    () => ({
      editable: canEdit && !spacePan,
      begin: beginGesture,
      end: endGesture,
      label: setNodeLabel,
    }),
    [canEdit, spacePan, beginGesture, endGesture, setNodeLabel],
  );
  function updateNodeAppearance(patch: NodeOverride) {
    if (selected?.kind !== 'node') return;
    change({
      ...docRef.current,
      nodes: docRef.current.nodes.map((n) =>
        n.id === selected.id ? { ...n, appearance: { ...n.appearance, ...patch } } : n,
      ),
    });
  }
  function updateEdgeAppearance(patch: EdgeOverride) {
    if (selected?.kind !== 'edge') return;
    change({
      ...docRef.current,
      edges: docRef.current.edges.map((e) =>
        e.id === selected.id
          ? {
              ...e,
              ...(patch.routing ? { waypoints: undefined } : {}),
              appearance: { ...e.appearance, ...patch },
            }
          : e,
      ),
    });
  }
  function updateNodeSize(axis: 'width' | 'height', value: number) {
    if (selected?.kind !== 'node') return;
    change({
      ...docRef.current,
      nodes: docRef.current.nodes.map((n) => {
        if (n.id !== selected.id) return n;
        const a = nodeAppearance(
          n,
          docRef.current.notation.nodeTypes.find((t) => t.id === n.typeId)!,
        );
        return { ...n, size: { width: a.width, height: a.height, [axis]: value } };
      }),
    });
  }
  function reorderNode(id: string, direction: 'front' | 'back' | 'forward' | 'backward') {
    const current = docRef.current;
    const items = moveLayer<{ id: string; layer?: number }>(
      [...current.edges, ...current.nodes],
      id,
      direction,
    );
    const layers = new Map(items.map((item) => [item.id, item.layer]));
    change({
      ...current,
      nodes: current.nodes.map((n) => ({ ...n, layer: layers.get(n.id) })),
      edges: current.edges.map((e) => ({ ...e, layer: layers.get(e.id) })),
    });
  }
  function adopt(result: ModelDiagram & { concurrentBase?: ModelDocument }, record = true) {
    const remote = projectDocument(result.document);
    const next = mergeDiagramState(
      JSON.parse(cleanDocument.current) as ViewDocument,
      docRef.current,
      remote,
    );
    mergeObjects(result.document.objects);
    mergeRelations(result.document.relations ?? []);
    if (record) {
      const base = JSON.parse(cleanDocument.current) as ViewDocument;
      const incoming = result.concurrentBase ? projectDocument(result.concurrentBase) : base;
      const previous = mergeDiagramState(base, docRef.current, incoming);
      setUndo((items) => [
        ...items
          .flatMap((item) => {
            try {
              return [mergeDiagramState(base, item as ViewDocument, incoming)];
            } catch {
              return [];
            }
          })
          .slice(-49),
        previous,
      ]);
      setRedo([]);
    }
    change(next, false);
    cleanDocument.current = JSON.stringify(remote);
    setSavedDoc(cleanDocument.current);
    revisionRef.current = result.revision;
    setRevision(result.revision);
    setBlocked(false);
    if (!next.notation.nodeTypes.some((t) => t.id === placementType))
      setPlacementType(next.notation.nodeTypes[0].id);
    if (!next.notation.edgeTypes.some((t) => t.id === edgeType))
      setEdgeType(next.notation.edgeTypes[0].id);
  }
  async function flush() {
    await objectWrites.current;
    if (sameDiagramValue(docRef.current, JSON.parse(cleanDocument.current))) return true;
    return save();
  }
  async function addNode(
    typeId: string,
    objectId?: string,
    dropPosition?: { x: number; y: number },
    properties?: ModelObject['attributes'],
  ) {
    if (!editable.current || commandBusy || interacting) return;
    setPlacementType(typeId);
    const definition = docRef.current.notation.nodeTypes.find((t) => t.id === typeId)!;
    const existing = objectsRef.current.find((o) => o.id === objectId);
    const missing = definition.properties.filter((p) => {
      if (!p.required) return false;
      if (p.key === 'title' && p.type === 'string' && p.scope !== 'object') return false;
      const value =
        p.scope === 'object' && existing ? existing.attributes[p.objectKey ?? p.key] : p.default;
      return value === undefined || value === '' || typeof value !== p.type;
    });
    if (!properties && missing.length) {
      setPlacementRequest({
        typeId,
        objectId,
        position: dropPosition,
        values: Object.fromEntries(
          missing.map((p) => {
            const value =
              p.scope === 'object' && existing
                ? existing.attributes[p.objectKey ?? p.key]
                : p.default;
            return [
              p.key,
              typeof value === p.type
                ? value!
                : p.type === 'boolean'
                  ? false
                  : p.type === 'number'
                    ? 0
                    : '',
            ];
          }),
        ),
      });
      return;
    }
    const container = window.document.querySelector('.flow-container')!.getBoundingClientRect();
    const center = flow.screenToFlowPosition({
      x: container.left + container.width / 2,
      y: container.top + container.height / 2,
    });
    const { width, height } = definition.appearance;
    let position = { x: center.x - width / 2, y: center.y - height / 2 };
    for (let i = 0; i <= document.nodes.length * 5; i++) {
      const col = [0, 1, -1][i % 3],
        row = Math.floor(i / 3);
      position = {
        x:
          center.x -
          width / 2 +
          col *
            (Math.max(width, ...document.notation.nodeTypes.map((t) => t.appearance.width)) + 40),
        y:
          center.y -
          height / 2 +
          row *
            (Math.max(height, ...document.notation.nodeTypes.map((t) => t.appearance.height)) + 40),
      };
      const overlap = document.nodes.some((n) => {
        const a = nodeAppearance(
          n,
          document.notation.nodeTypes.find((t) => t.id === n.typeId)!,
        );
        return (
          position.x < n.position.x + a.width + 25 &&
          position.x + width + 25 > n.position.x &&
          position.y < n.position.y + a.height + 25 &&
          position.y + height + 25 > n.position.y
        );
      });
      if (!overlap) break;
    }
    if (dropPosition) position = dropPosition;
    setCommandBusy(true);
    try {
      if (!(await flush())) return;
      const shared = definition.properties.filter(
        (p) => p.scope === 'object' && properties?.[p.key] !== undefined,
      );
      if (objectId && shared.length) {
        const current = objectsRef.current.find((o) => o.id === objectId)!;
        mergeObjects([
          await api<ModelObject>(`objects/${objectId}`, 'PATCH', {
            revision: current.revision,
            incarnation: current.incarnation,
            attributes: {
              ...current.attributes,
              ...Object.fromEntries(shared.map((p) => [p.objectKey ?? p.key, properties![p.key]])),
            },
          }),
        ]);
      }
      const [bindingId, symbolId] = splitType(typeId);
      const before = new Set(docRef.current.nodes.map((n) => n.id));
      const result = await api<ModelDiagram>(`diagrams/${initial.id}/representations`, 'POST', {
        revision: revisionRef.current,
        concurrent: true,
        bindingId,
        typeId: symbolId,
        objectId,
        position,
        properties: objectId
          ? Object.fromEntries(
              Object.entries(properties ?? {}).filter(
                ([key]) => definition.properties.find((p) => p.key === key)?.scope !== 'object',
              ),
            )
          : properties,
      });
      adopt(result);
      setPlacementRequest(null);
      const added = result.document.nodes.find((n) => !before.has(n.id));
      if (added) setSelected({ kind: 'node', id: added.id });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCommandBusy(false);
    }
  }
  const connectionStart = useRef<{
    nodeId: string;
    handleId: string | null;
    point: { x: number; y: number };
  } | null>(null);
  const pendingConnection = useRef<{ connection: Connection; edgeId?: string } | null>(null);
  const connectionPointer = useRef<{ x: number; y: number } | null>(null);
  const ConnectionPreview = useCallback((p: ConnectionLineComponentProps) => {
    const start = connectionStart.current;
    const from =
      start && faceAttachment(docRef.current, p.fromNode.id, p.fromHandle.id, start.point);
    const to =
      p.connectionStatus === 'valid' &&
      p.toNode &&
      p.toHandle &&
      faceAttachment(docRef.current, p.toNode.id, p.toHandle.id, connectionPointer.current);
    const [path] = getBezierPath({
      sourceX: from ? from.point.x : p.fromX,
      sourceY: from ? from.point.y : p.fromY,
      targetX: to ? to.point.x : p.toX,
      targetY: to ? to.point.y : p.toY,
      sourcePosition: p.fromPosition,
      targetPosition: p.toPosition,
    });
    return (
      <path
        className="react-flow__connection-path"
        d={path}
        fill="none"
        style={p.connectionLineStyle}
      />
    );
  }, []);
  function connectionAnchor(id: string, handle?: string | null) {
    const start = connectionStart.current;
    if (!start) return;
    return faceAttachment(
      docRef.current,
      id,
      handle,
      id === start.nodeId && handle === start.handleId ? start.point : connectionPointer.current,
    )?.anchor;
  }
  const reconnecting = useRef<{ id: string; end: 'source' | 'target'; completed: boolean } | null>(
    null,
  );
  function reconnectCandidate(
    id: string,
    c: Omit<Connection, 'sourceHandle' | 'targetHandle'> & {
      sourceHandle?: string | null;
      targetHandle?: string | null;
    },
  ) {
    const current = docRef.current;
    const old = current.edges.find((e) => e.id === id)!;
    const sourceFree = c.source === freeEndpointId(id, 'source'),
      targetFree = c.target === freeEndpointId(id, 'target');
    return rebindEdge(
      { ...current, relations: mergeModelObjects(current.relations ?? [], relationsRef.current) },
      {
        ...old,
        source: sourceFree ? old.source : c.source,
        target: targetFree ? old.target : c.target,
        sourcePort:
          sourceFree || c.sourceHandle === importedHandleId(id, 'source')
            ? old.sourcePort
            : (c.sourceHandle ?? ''),
        targetPort:
          targetFree || c.targetHandle === importedHandleId(id, 'target')
            ? old.targetPort
            : (c.targetHandle ?? ''),
        sourceAnchor:
          reconnecting.current?.end === 'source'
            ? connectionAnchor(c.source, c.sourceHandle)
            : old.sourceAnchor,
        targetAnchor:
          reconnecting.current?.end === 'target'
            ? connectionAnchor(c.target, c.targetHandle)
            : old.targetAnchor,
        detachedSource: sourceFree ? old.detachedSource : undefined,
        detachedTarget: targetFree ? old.detachedTarget : undefined,
      },
    );
  }
  function detachEnd(id: string, end: 'source' | 'target', point?: { x: number; y: number }) {
    const current = docRef.current;
    const position = point ?? edgeGeometry(current).get(id)?.[end];
    if (!position) return;
    change({
      ...current,
      edges: current.edges.map((e) =>
        e.id === id
          ? {
              ...e,
              [end === 'source' ? 'detachedSource' : 'detachedTarget']: position,
              [end === 'source' ? 'sourceAnchor' : 'targetAnchor']: undefined,
            }
          : e,
      ),
    });
  }
  function candidate(c: {
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  }): DiagramDocument {
    const current = docRef.current;
    c = normalizeConnection(current, c);
    const typeId = current.edges.some((e) => e.id === c.source || e.id === c.target)
      ? 'universal:association'
      : connectionTypeForSource(current, c.source, edgeType, c.sourceHandle);
    const definition = current.notation.edgeTypes.find((t) => t.id === typeId);
    const values = defaults(definition?.properties ?? []);
    const relationId = crypto.randomUUID();
    const relation: ModelRelation = {
      id: relationId,
      sourceId: participantId(current, c.source)!,
      targetId: participantId(current, c.target)!,
      parentId: null,
      name: definition?.name ?? 'Связь',
      description: '',
      archived: false,
      revision: 1,
      attributes: Object.fromEntries(
        (definition?.properties ?? [])
          .filter((p) => p.scope === 'object' && values[p.key] !== undefined)
          .map((p) => [p.objectKey ?? p.key, values[p.key]]),
      ),
    };
    return {
      ...current,
      relations: [...(current.relations ?? []), relation],
      edges: [
        ...current.edges,
        {
          id: `edge-${crypto.randomUUID()}`,
          relationId,
          typeId,
          source: c.source,
          target: c.target,
          sourcePort: c.sourceHandle ?? '',
          targetPort: c.targetHandle ?? '',
          sourceAnchor: connectionAnchor(c.source, c.sourceHandle),
          targetAnchor: connectionAnchor(c.target, c.targetHandle),
          properties: Object.fromEntries(
            Object.entries(values).filter(
              ([key]) => definition?.properties.find((p) => p.key === key)?.scope !== 'object',
            ),
          ),
        },
      ],
    };
  }
  useEffect(() => {
    if (!connectionNotice) return;
    const timer = setTimeout(() => setConnectionNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [connectionNotice]);
  const connectionEnded: OnConnectEnd = (_, state) => {
    if (reconnecting.current || state.isValid === true || !state.fromHandle || !state.toHandle)
      return;
    const [source, target] =
      state.fromHandle.type === 'source'
        ? [state.fromHandle, state.toHandle]
        : [state.toHandle, state.fromHandle];
    if (
      !docRef.current.edges.some((e) => e.id === source.nodeId || e.id === target.nodeId) &&
      (source.type !== 'source' || target.type !== 'target')
    ) {
      setConnectionNotice({ message: 'Соедините выходной порт с входным' });
      return;
    }
    const issues = modelErrors(
      packDocument(
        candidate({
          source: source.nodeId,
          target: target.nodeId,
          sourceHandle: source.id,
          targetHandle: target.id,
        }),
        objectsRef.current,
        relationsRef.current,
      ),
    );
    if (issues.length) setConnectionNotice({ message: issues.join('; ') });
  };
  const completeConnection: OnConnectEnd = (event, state) => {
    const pending = pendingConnection.current;
    if (pending) {
      // Use the release event: move events can be coalesced, and the viewport can pan mid-drag.
      const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
      if (pointer)
        connectionPointer.current = flow.screenToFlowPosition(
          { x: pointer.clientX, y: pointer.clientY },
          { snapToGrid: false },
        );
      const next = pending.edgeId
        ? reconnectCandidate(pending.edgeId, pending.connection)
        : candidate(pending.connection);
      const issues = modelErrors(packDocument(next, objectsRef.current, relationsRef.current));
      if (issues.length) setConnectionNotice({ message: issues.join('; ') });
      else {
        if (!pending.edgeId) setEdgeType(next.edges[next.edges.length - 1].typeId);
        change(next);
        if (reconnecting.current) reconnecting.current.completed = true;
      }
    } else connectionEnded(event, state);
    pendingConnection.current = null;
    connectionStart.current = null;
  };
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const fittedIds = useRef('');
  const nodeIds = document.nodes.map((n) => n.id).join(',');
  useEffect(() => {
    if (nodesInitialized && nodeIds !== fittedIds.current) {
      fittedIds.current = nodeIds;
      const node = docRef.current.nodes.find((n) => n.id === focusedElement);
      const edge = docRef.current.edges.find((e) => e.id === focusedElement);
      void flowRef.current.fitView({
        ...(node || edge
          ? { nodes: node ? [{ id: node.id }] : [{ id: edge!.source }, { id: edge!.target }] }
          : {}),
        padding: 0.25,
        maxZoom: 1,
        duration: 0,
      });
    }
  }, [nodesInitialized, nodeIds, focusedElement]);
  useEffect(() => {
    const node = docRef.current.nodes.find((n) => n.id === focusedElement);
    const edge = docRef.current.edges.find((e) => e.id === focusedElement);
    if (node || edge) setSelected({ kind: node ? 'node' : 'edge', id: focusedElement! });
  }, [focusedElement]);
  const nodeCache = useRef(new Map<string, ShapeNode>());
  const geometry = useMemo(
    () => edgeGeometry(document),
    [document.nodes, document.edges, document.notation],
  );
  type CanvasNode = ShapeNode | RelationAnchorNode | FreeEndpointNode;
  const nodes = useMemo<CanvasNode[]>(() => {
    const origins = new Map(document.nodes.map((n) => [n.id, n.position]));
    for (const [id, g] of geometry)
      origins.set(id, { x: g.center.x - 12, y: g.center.y + g.attachmentOffset - 8 });
    const handles = new Map<string, ImportedHandle[]>();
    for (const edge of document.edges)
      for (const side of ['source', 'target'] as const) {
        const point = geometry.get(edge.id)?.[side],
          origin = origins.get(edge[side]);
        if (!point || !origin || edge[side === 'source' ? 'detachedSource' : 'detachedTarget'])
          continue;
        const list = handles.get(edge[side]) ?? [];
        list.push({
          id: importedHandleId(edge.id, side),
          side,
          x: point.x - origin.x,
          y: point.y - origin.y,
        });
        handles.set(edge[side], list);
      }
    const result = document.nodes.map((n) => {
      const definition = document.notation.nodeTypes.find((t) => t.id === n.typeId)!;
      const isSelected = selected?.kind === 'node' && selected.id === n.id;
      const importedHandles = handles.get(n.id) ?? [];
      const previous = nodeCache.current.get(n.id);
      if (
        previous?.data.node === n &&
        JSON.stringify(previous.data.importedHandles) === JSON.stringify(importedHandles) &&
        previous.data.definition === definition &&
        previous.data.shapes === document.notation.shapes &&
        previous.data.object === objectLookup.get(n.objectId ?? '') &&
        previous.selected === isSelected
      )
        return previous;
      const a = nodeAppearance(n, definition);
      const next: ShapeNode = {
        id: n.id,
        type: 'notation',
        position: n.position,
        width: a.width,
        height: a.height,
        style: { width: a.width, height: a.height },
        zIndex: n.layer ?? 0,
        data: {
          definition,
          node: n,
          importedHandles,
          shapes: document.notation.shapes,
          object: objectLookup.get(n.objectId ?? ''),
        },
        selected: isSelected,
      };
      nodeCache.current.set(n.id, next);
      return next;
    });
    const ids = new Set(document.nodes.map((n) => n.id));
    for (const id of nodeCache.current.keys()) if (!ids.has(id)) nodeCache.current.delete(id);
    const anchors: RelationAnchorNode[] = document.edges.flatMap((e) => {
      const center = geometry.get(e.id)?.center;
      return center
        ? [
            {
              id: e.id,
              type: 'relation-anchor',
              position: {
                x: center.x - 12,
                y: center.y + geometry.get(e.id)!.attachmentOffset - 8,
              },
              width: 24,
              height: 16,
              draggable: false,
              zIndex: e.layer ?? 0,
              selected: selected?.kind === 'edge' && selected.id === e.id,
              data: {
                name: relationLookup.get(e.relationId ?? '')?.name ?? 'Связь',
                importedHandles: handles.get(e.id),
              },
            },
          ]
        : [];
    });
    const free: FreeEndpointNode[] = document.edges.flatMap((e) =>
      (['source', 'target'] as const).flatMap((end) => {
        const point = end === 'source' ? e.detachedSource : e.detachedTarget;
        return point
          ? [
              {
                id: freeEndpointId(e.id, end),
                type: 'free-endpoint' as const,
                position: { x: point.x - 4, y: point.y - 4 },
                width: 8,
                height: 8,
                draggable: false,
                selectable: false,
                zIndex: e.layer ?? 0,
                data: { edgeId: e.id, end },
              },
            ]
          : [];
      }),
    );
    return [...result, ...anchors, ...free];
  }, [
    document.nodes,
    document.edges,
    document.notation,
    selected,
    objectLookup,
    geometry,
    relationLookup,
  ]);
  const styledEdges = useMemo(
    () =>
      document.edges.map((e) => ({
        id: e.id,
        appearance: edgeAppearance(
          document.notation.edgeTypes.find((t) => t.id === e.typeId)!.appearance,
          effectiveEdge(
            e,
            document.notation.edgeTypes.find((t) => t.id === e.typeId)!,
            relationLookup.get(e.relationId ?? ''),
          ).appearance,
        ),
      })),
    [document.edges, document.notation, relationLookup],
  );
  const edges = useMemo(
    () =>
      document.edges.map((e, i) => {
        const a = styledEdges[i].appearance;
        return {
          id: e.id,
          source: e.detachedSource ? freeEndpointId(e.id, 'source') : e.source,
          target: e.detachedTarget ? freeEndpointId(e.id, 'target') : e.target,
          // Edge-specific handles preserve legacy port locations as well as arbitrary face attachments.
          sourceHandle: e.detachedSource ? 'free' : importedHandleId(e.id, 'source'),
          targetHandle: e.detachedTarget ? 'free' : importedHandleId(e.id, 'target'),
          type: 'imported',
          data: { geometry: geometry.get(e.id) },
          zIndex: e.layer ?? 0,
          label: String(
            effectiveEdge(
              e,
              document.notation.edgeTypes.find((t) => t.id === e.typeId)!,
              relationLookup.get(e.relationId ?? ''),
            ).properties.label ?? '',
          ),
          selected: selected?.kind === 'edge' && selected.id === e.id,
          markerEnd: a.targetMarker === 'none' ? undefined : markerId(initial.id, e.id, 'end'),
          markerStart:
            (a.sourceMarker ?? 'none') === 'none' ? undefined : markerId(initial.id, e.id, 'start'),
          labelStyle: { ...fontCss(a), fontSize: a.fontSize, fill: 'var(--text)' },
          labelBgStyle: { fill: 'var(--panel)' },
          style: {
            stroke: a.color,
            strokeWidth: a.width,
            strokeDasharray: lineDash(a),
            strokeLinecap: a.line === 'dotted' ? ('round' as const) : ('butt' as const),
          },
        };
      }),
    [
      document.edges,
      geometry,
      styledEdges,
      selected,
      initial.id,
      relationLookup,
      document.notation.edgeTypes,
    ],
  );
  function deleteItems(nodeIds: string[], edgeIds: string[]) {
    const removed = new Set([...nodeIds, ...edgeIds]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of docRef.current.edges)
        if (
          !removed.has(e.id) &&
          ((!e.detachedSource && removed.has(e.source)) ||
            (!e.detachedTarget && removed.has(e.target)))
        ) {
          removed.add(e.id);
          changed = true;
        }
    }
    change({
      ...docRef.current,
      nodes: docRef.current.nodes.filter((n) => !removed.has(n.id)),
      edges: docRef.current.edges.filter((e) => !removed.has(e.id)),
    });
    endGesture();
    setSelected(null);
  }
  function nodesChanged(changes: NodeChange<CanvasNode>[]) {
    const removed = changes.filter((c) => c.type === 'remove').map((c) => c.id);
    if (removed.length) {
      deleteItems(removed, []);
      return;
    }
    let changed = false;
    const updated = docRef.current.nodes.map((n) => {
      let next = n;
      for (const c of changes) {
        if (!('id' in c) || c.id !== n.id) continue;
        if (
          c.type === 'position' &&
          c.position &&
          (c.position.x !== n.position.x || c.position.y !== n.position.y)
        ) {
          next = { ...next, position: c.position };
          changed = true;
        }
        if (c.type === 'dimensions' && c.dimensions && c.setAttributes) {
          const a = nodeAppearance(
            next,
            docRef.current.notation.nodeTypes.find((t) => t.id === n.typeId)!,
          );
          if (a.width !== c.dimensions.width || a.height !== c.dimensions.height) {
            next = { ...next, size: { width: c.dimensions.width, height: c.dimensions.height } };
            changed = true;
          }
        }
      }
      return next;
    });
    if (changed) change({ ...docRef.current, nodes: updated }, false);
  }

  function edgesChanged(changes: EdgeChange[]) {
    const ids = changes.filter((c) => c.type === 'remove').map((c) => c.id);
    if (ids.length) deleteItems([], ids);
  }
  function undoAction() {
    if (!editable.current || gesture.current || !undo.length) return;
    const previous = undo[undo.length - 1];
    const current = structuredClone(docRef.current);
    setRedo((r) => [...r, current]);
    setUndo(undo.slice(0, -1));
    change(previous, false);
  }
  function redoAction() {
    if (!editable.current || gesture.current || !redo.length) return;
    const next = redo[redo.length - 1];
    const current = structuredClone(docRef.current);
    setUndo((u) => [...u, current]);
    setRedo(redo.slice(0, -1));
    change(next, false);
  }
  function locateRelation(id: string) {
    const edge = docRef.current.edges.find((e) => e.relationId === id);
    if (edge) {
      setSelected({ kind: 'edge', id: edge.id });
      void flow.fitView({
        nodes: [{ id: edge.source }, { id: edge.target }],
        padding: 0.3,
        maxZoom: 1,
      });
    } else setConnectionNotice({ message: 'На текущей диаграмме нет представления этой связи' });
  }
  async function editRelation(r?: ModelRelation) {
    try {
      if (r && !(await flush())) throw new Error('Сначала сохраните диаграмму');
      setRelationEditing(r ? (relationsRef.current.find((x) => x.id === r.id) ?? r) : 'new');
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const rawSelectedObject =
    selected?.kind === 'node'
      ? document.nodes.find((n) => n.id === selected.id)
      : selected?.kind === 'edge'
        ? document.edges.find((e) => e.id === selected.id)
        : undefined;
  const definition = rawSelectedObject
    ? selected?.kind === 'node'
      ? document.notation.nodeTypes.find((t) => t.id === rawSelectedObject.typeId)
      : document.notation.edgeTypes.find((t) => t.id === rawSelectedObject.typeId)
    : undefined;
  const selectedObject =
    rawSelectedObject && definition && selected?.kind === 'node'
      ? effectiveNode(
          rawSelectedObject as LegacyDocument['nodes'][number],
          definition as (typeof document.notation.nodeTypes)[number],
          objectLookup.get((rawSelectedObject as LegacyDocument['nodes'][number]).objectId ?? ''),
        )
      : rawSelectedObject && definition && selected?.kind === 'edge'
        ? effectiveEdge(
            rawSelectedObject as LegacyDocument['edges'][number],
            definition as (typeof document.notation.edgeTypes)[number],
            relationLookup.get(
              (rawSelectedObject as ViewDocument['edges'][number]).relationId ?? '',
            ),
          )
        : rawSelectedObject;
  const selectedNode =
    selected?.kind === 'node' ? document.nodes.find((n) => n.id === selected.id) : undefined;
  const selectedEdge =
    selected?.kind === 'edge' ? document.edges.find((e) => e.id === selected.id) : undefined;
  const selectedNodeCaption =
    selected?.kind === 'node' && selectedObject && definition
      ? nodeLabel(
          selectedObject as LegacyDocument['nodes'][number],
          definition as (typeof document.notation.nodeTypes)[number],
        )
      : undefined;
  const selectedNodeAppearance = selectedNode
    ? nodeAppearance(
        selectedNode,
        document.notation.nodeTypes.find((t) => t.id === selectedNode.typeId)!,
      )
    : undefined;
  function representationAttributes(attributes: ModelObject['attributes']) {
    if (!selected) return;
    const list = selected.kind === 'node' ? 'nodes' : 'edges';
    change({
      ...docRef.current,
      [list]: docRef.current[list].map((item) =>
        item.id === selected.id ? { ...item, attributes } : item,
      ),
    });
  }
  const selectedRelation = relationLookup.get(selectedEdge?.relationId ?? '');
  const baseEntity = selectedNode
    ? objectLookup.get(selectedNode.objectId ?? '')
    : selectedRelation
      ? relationEntity(selectedRelation)
      : undefined;
  const diagramMetadata = diagrams.find((d) => d.id === initial.id);
  const currentViewpoint = viewpoints.find(
    (v) => v.id === (diagramMetadata ? diagramMetadata.viewpointId : initial.viewpointId),
  );
  function showInTree() {
    if (!baseEntity) return;
    setPanels((p) => ({ ...p, tree: true }));
    setTreeFocus({ id: baseEntity.id, token: Date.now() });
  }
  function propertyChange(key: string, value: string | number | boolean) {
    if (!selected) return;
    const p = definition?.properties.find((p) => p.key === key);
    const attributeKey = p?.objectKey ?? key;
    if (
      p?.scope === 'object' &&
      rawSelectedObject?.attributes &&
      Object.hasOwn(rawSelectedObject.attributes, attributeKey)
    ) {
      representationAttributes({ ...rawSelectedObject.attributes, [attributeKey]: value });
      return;
    }
    if (selected.kind === 'edge' && p?.scope === 'object') {
      const relationId = selectedEdge?.relationId;
      setObjectSaving(true);
      const operation = objectWrites.current
        .then(async () => {
          const r = relationsRef.current.find((r) => r.id === relationId);
          if (!r) {
            const current = docRef.current;
            const draft = current.relations?.find((x) => x.id === relationId);
            if (!draft) throw new Error('Связь модели не найдена');
            change({
              ...current,
              relations: current.relations?.map((x) =>
                x.id === relationId
                  ? { ...x, attributes: { ...x.attributes, [p.objectKey ?? p.key]: value } }
                  : x,
              ),
            });
            return true;
          }
          mergeRelations([
            await api<ModelRelation>(`relations/${r.id}`, 'PATCH', {
              revision: r.revision,
              incarnation: r.incarnation,
              attributes: { ...r.attributes, [p.objectKey ?? p.key]: value },
            }),
          ]);
          return true;
        })
        .catch((err) => {
          setError(err.message);
          return false;
        });
      objectWrites.current = operation;
      void operation.finally(() => {
        if (objectWrites.current === operation) setObjectSaving(false);
      });
      return operation;
    }
    if (selected.kind === 'node' && p?.scope === 'object') {
      const objectId = selectedNode?.objectId;
      setObjectSaving(true);
      const operation = objectWrites.current
        .then(async () => {
          const object = objectsRef.current.find((o) => o.id === objectId);
          if (!object) return;
          const updated = await api<ModelObject>(`objects/${object.id}`, 'PATCH', {
            revision: object.revision,
            incarnation: object.incarnation,
            attributes: { ...object.attributes, [p.objectKey ?? p.key]: value },
          });
          mergeObjects([updated]);
          return true;
        })
        .catch((err) => {
          setError(err.message);
          return false;
        });
      objectWrites.current = operation;
      void operation.finally(() => {
        if (objectWrites.current === operation) setObjectSaving(false);
      });
      return operation;
    }
    change({
      ...docRef.current,
      [selected.kind === 'node' ? 'nodes' : 'edges']: (selected.kind === 'node'
        ? docRef.current.nodes
        : docRef.current.edges
      ).map((x) =>
        x.id === selected.id
          ? {
              ...x,
              ...(selected.kind === 'node' && key === 'title' ? { label: undefined } : {}),
              properties: { ...x.properties, [key]: value },
            }
          : x,
      ),
    } as DiagramDocument);
  }
  function skinCandidate(
    nodeId: string,
    typeId: string,
    ports: Record<string, string>,
    types: Record<string, string>,
  ): ViewDocument {
    const current = docRef.current,
      definition = current.notation.nodeTypes.find((t) => t.id === typeId)!;
    return {
      ...current,
      nodes: current.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const cached = n.profiles?.[typeId] ?? n.properties;
        const properties: Record<string, string | number | boolean> = {};
        for (const p of definition.properties)
          if (p.scope !== 'object') {
            if (cached[p.key] !== undefined && typeof cached[p.key] === p.type)
              properties[p.key] = cached[p.key];
            else if (p.key !== 'title' && p.default !== undefined) properties[p.key] = p.default;
          }
        return {
          ...n,
          typeId,
          size: n.size ?? {
            width: nodeAppearance(
              n,
              current.notation.nodeTypes.find((t) => t.id === n.typeId)!,
            ).width,
            height: nodeAppearance(
              n,
              current.notation.nodeTypes.find((t) => t.id === n.typeId)!,
            ).height,
          },
          properties,
          profiles: { ...n.profiles, [n.typeId]: n.properties },
          appearance: n.appearance
            ? { ...n.appearance, shape: undefined, shapeId: undefined }
            : undefined,
        };
      }),
      edges: current.edges
        .filter((e) => types[e.id] !== 'delete')
        .map((e) => {
          if (e.source !== nodeId && e.target !== nodeId) return e;
          const newType = types[e.id] ?? e.typeId,
            t = current.notation.edgeTypes.find((t) => t.id === newType)!;
          const properties = Object.fromEntries(
            t.properties
              .map((p) => [
                p.key,
                typeof e.properties[p.key] === p.type ? e.properties[p.key] : p.default,
              ])
              .filter(([, v]) => v !== undefined),
          );
          return {
            ...e,
            typeId: newType,
            properties,
            sourcePort:
              e.source === nodeId ? (ports[`${e.id}:source`] ?? e.sourcePort) : e.sourcePort,
            targetPort:
              e.target === nodeId ? (ports[`${e.id}:target`] ?? e.targetPort) : e.targetPort,
          };
        }),
    };
  }
  function requestSkin(nodeId: string, typeId: string) {
    const definition = docRef.current.notation.nodeTypes.find((t) => t.id === typeId)!,
      ports: Record<string, string> = {},
      types: Record<string, string> = {};
    for (const e of docRef.current.edges.filter(
      (e) => e.source === nodeId || e.target === nodeId,
    )) {
      types[e.id] = e.typeId;
      if (e.source === nodeId)
        ports[`${e.id}:source`] = definition.ports.some(
          (p) => p.id === e.sourcePort && p.direction === 'output',
        )
          ? e.sourcePort
          : '';
      if (e.target === nodeId)
        ports[`${e.id}:target`] = definition.ports.some(
          (p) => p.id === e.targetPort && p.direction === 'input',
        )
          ? e.targetPort
          : '';
    }
    const next = skinCandidate(nodeId, typeId, ports, types),
      issues = modelErrors(packDocument(next, objectsRef.current, relationsRef.current));
    if (issues.length) setSkinChange({ nodeId, typeId, ports, types });
    else change(next);
  }
  async function updateNotations(notationId?: string, removeBindingId?: string) {
    if (!editable.current) return;
    setCommandBusy(true);
    try {
      if (!(await flush()))
        throw new Error(
          'Не удалось сохранить текущие изменения. Закройте свойства и повторите сохранение диаграммы.',
        );
      adopt(
        await api<ModelDiagram>(`diagrams/${initial.id}/notations`, 'POST', {
          revision: revisionRef.current,
          notationId,
          removeBindingId,
        }),
      );
    } catch (err) {
      setError((err as Error).message);
      throw err;
    } finally {
      setCommandBusy(false);
    }
  }
  async function showHistory() {
    try {
      setRevisions(await api(`diagrams/${initial.id}/revisions`));
      setHistoryOpen(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const canvasActions = permittedActions(
    selected ? (
      <>
        <button
          data-command="tree"
          aria-label="Показать в дереве объектов"
          disabled={!baseEntity}
          onClick={showInTree}
        >
          <GitBranch size={14} />
        </button>
        <button
          data-command="properties"
          aria-label="Изменить свойства объекта"
          disabled={!baseEntity}
          onClick={() => {
            if (selected?.kind === 'edge')
              void editRelation(relationLookup.get(selectedEdge?.relationId ?? ''));
            else if (baseEntity) setObjectEditing(baseEntity);
          }}
        >
          <MousePointer2 size={14} />
        </button>
        <button
          data-command="decomposition"
          aria-label="Декомпозиция объекта"
          disabled={!baseEntity}
          onClick={() => {
            if (baseEntity) setDiagramLinks({ entityId: baseEntity.id, kind: 'decomposition' });
          }}
        >
          <GitBranch size={14} />
        </button>
        <button
          data-command="viewpoint"
          aria-label="Углубление / смена ракурса"
          disabled={!baseEntity}
          onClick={() => {
            if (baseEntity) setDiagramLinks({ entityId: baseEntity.id, kind: 'viewpoint' });
          }}
        >
          <GitBranch size={14} />
        </button>
        <button
          data-command="representation"
          aria-label="Свойства представления"
          onClick={() => setPanels((p) => ({ ...p, properties: true }))}
        >
          <MousePointer2 size={14} />
        </button>
        {selectedNode && (
          <>
            <button
              disabled={!canEdit}
              data-command="place"
              aria-label="Ещё одно представление"
              onClick={() => void addNode(selectedNode.typeId, selectedNode.objectId)}
            >
              <Plus size={14} />
            </button>
          </>
        )}
        <button
          disabled={!canEdit}
          data-command="front"
          aria-label="На передний план"
          onClick={() => reorderNode(selected!.id, 'front')}
        >
          <Plus size={14} />
        </button>
        <button
          disabled={!canEdit}
          data-command="back"
          aria-label="На задний план"
          onClick={() => reorderNode(selected!.id, 'back')}
        >
          <Plus size={14} />
        </button>
        <button
          disabled={!canEdit}
          data-command="forward"
          aria-label="На уровень выше"
          onClick={() => reorderNode(selected!.id, 'forward')}
        >
          <Plus size={14} />
        </button>
        <button
          disabled={!canEdit}
          data-command="backward"
          aria-label="На уровень ниже"
          onClick={() => reorderNode(selected!.id, 'backward')}
        >
          <Plus size={14} />
        </button>
        {selectedEdge && (
          <>
            <button
              data-command="detachSource"
              aria-label="Отвязать начало связи"
              disabled={!canEdit || !!selectedEdge.detachedSource}
              onClick={() => detachEnd(selectedEdge.id, 'source')}
            >
              <GitBranch size={14} />
            </button>
            <button
              data-command="detachTarget"
              aria-label="Отвязать конец связи"
              disabled={!canEdit || !!selectedEdge.detachedTarget}
              onClick={() => detachEnd(selectedEdge.id, 'target')}
            >
              <GitBranch size={14} />
            </button>
          </>
        )}
        <button
          data-command="delete"
          aria-label="Удалить представление"
          disabled={!canEdit || commandBusy || objectSaving}
          onClick={() =>
            deleteItems(
              selected?.kind === 'node' ? [selected.id] : [],
              selected?.kind === 'edge' ? [selected.id] : [],
            )
          }
        >
          <Trash2 size={14} />
        </button>
      </>
    ) : (
      <>
        <button
          data-command="save"
          aria-label="Сохранить диаграмму"
          disabled={!canEdit || saving || !dirty}
          onClick={() => void save(true)}
        >
          <Save size={14} />
        </button>
        <button
          data-command="undo"
          aria-label="Отменить изменение"
          disabled={!canEdit || interacting || !undo.length}
          onClick={undoAction}
        >
          <Undo2 size={14} />
        </button>
        <button
          data-command="panels"
          aria-label="Показать все панели"
          onClick={() => setPanels((p) => ({ ...p, tree: true, palette: true, properties: true }))}
        >
          <MousePointer2 size={14} />
        </button>
      </>
    ),
    canEdit,
  );
  const generalActions = (
    <>
      <button
        data-command="save"
        disabled={saving || interacting || commandBusy || objectSaving || !canEdit}
        onClick={() => void save(true)}
      />
      <button
        data-command="undo"
        disabled={!canEdit || commandBusy || interacting || !undo.length}
        onClick={undoAction}
      />
      <button
        data-command="redo"
        disabled={!canEdit || commandBusy || interacting || !redo.length}
        onClick={redoAction}
      />
      <button
        data-command="mode"
        disabled={!lease.held || saving || interacting || commandBusy || objectSaving}
        onClick={() => void toggleMode()}
      />
      <button
        data-command="fit"
        onClick={() => void flow.fitView({ padding: 0.25, duration: 250 })}
      />
    </>
  );
  async function toggleMode() {
    if (!lease.held || interacting || saving || commandBusy || objectSaving) return;
    if (mode === 'edit' && !(await flush())) return;
    setCanvasMenu(null);
    setMode(mode === 'edit' ? 'view' : 'edit');
  }
  const layerControls = selectedObject && (
    <div className="inspector-appearance form-stack">
      <h3>Слой представления</h3>
      <NumberField
        label="Уровень слоя"
        value={rawSelectedObject?.layer ?? 0}
        min={-1000000}
        max={1000000}
        onChange={(layer) => {
          const current = docRef.current;
          if (selected?.kind === 'node')
            change({
              ...current,
              nodes: current.nodes.map((n) =>
                n.id === selected.id ? { ...n, layer: Math.round(layer) } : n,
              ),
            });
          else if (selected)
            change({
              ...current,
              edges: current.edges.map((e) =>
                e.id === selected.id ? { ...e, layer: Math.round(layer) } : e,
              ),
            });
        }}
      />
      <div className="layer-actions">
        {(['front', 'back', 'forward', 'backward'] as const).map((direction) => (
          <button
            key={direction}
            className="secondary small"
            onClick={() => reorderNode(selected!.id, direction)}
          >
            {commands[direction].label}
          </button>
        ))}
      </div>
    </div>
  );

  const notationSettings = (
    <DiagramNotations
      bindings={document.bindings}
      usedBindings={[...document.nodes, ...document.edges].map((e) => splitType(e.typeId)[0])}
      disabled={!canEdit || commandBusy || saving || interacting || objectSaving}
      onUpdate={updateNotations}
    />
  );
  return (
    <CommandEditingContext.Provider value={canEdit}>
      <main
        data-command-scope
        onKeyDown={(event) => handleCommandKey(event, user.settings.shortcuts)}
        className={`editor ${canEdit ? 'is-edit' : 'is-view'} ${commandBusy || objectSaving ? 'remote-busy' : ''}`}
      >
        <div hidden data-shortcut-actions onClick={(event) => event.stopPropagation()}>
          {generalActions}
          {canvasActions}
        </div>
        <div className="editor-toolbar">
          <div className="editor-title">
            <Link
              href={`/solutions${initial.entityId ? `?parent=${initial.entityId}` : ''}`}
              className="icon-button"
              aria-label="К модели решения"
            >
              <ArrowLeft size={20} />
            </Link>
            <div>
              <button
                className="title-button"
                aria-label={`Свойства диаграммы ${name}`}
                title="Свойства диаграммы"
                onClick={() => setDiagramPropertiesOpen(true)}
              >
                {name}
                <ChevronDown size={14} />
              </button>
              <small>
                {initial.entityId && (
                  <Link href={`/solutions?parent=${initial.entityId}`}>Декомпозиция · </Link>
                )}
                {document.notation.name} · v{document.notation.version}
              </small>
            </div>
          </div>
          <LeaseNotice {...lease} />
          <div className="editor-mode" role="group" aria-label="Режим диаграммы">
            <button
              className="secondary small"
              aria-pressed={!canEdit}
              disabled={!canEdit || saving || interacting || commandBusy || objectSaving}
              onClick={() => void toggleMode()}
            >
              Просмотр
            </button>
            <button
              className="secondary small"
              aria-pressed={canEdit}
              disabled={
                canEdit || !lease.held || saving || interacting || commandBusy || objectSaving
              }
              onClick={() => void toggleMode()}
            >
              Редактирование
            </button>
          </div>
          <div className="editor-save-state">
            {saving ? (
              'Сохраняем…'
            ) : dirty ? (
              <>
                <span className="unsaved-dot" />
                Есть изменения
              </>
            ) : (
              <>
                <CheckCircle2 size={14} />
                Сохранено · ревизия {revision}
              </>
            )}
          </div>
          <div className="button-row">
            <Link className="secondary small" href="/solutions?view=diagrams">
              Диаграммы
            </Link>
            <button
              className="secondary small"
              onClick={async () => {
                if (await flush()) setLinksOpen(true);
              }}
            >
              <GitBranch size={14} /> Связи модели
            </button>
            <button
              className="secondary small"
              onClick={async () => {
                if (await flush())
                  router.push(
                    `/solutions?graph=${graphSolutionId(initial.entityId, { objects, relations: allRelations })}${initial.entityId ? `&object=${initial.entityId}` : ''}`,
                  );
              }}
            >
              Граф решения
            </button>
            <button
              className="secondary small"
              aria-label="Ракурсы"
              onClick={async () => {
                if (await flush()) setViewpointsOpen(true);
              }}
            >
              Ракурс: {currentViewpoint?.name ?? 'Без ракурса'}
            </button>
            <button
              className="secondary small"
              onClick={async () => {
                if (await flush()) router.push(`/solutions?layers=1&focus=${initial.id}`);
              }}
            >
              Слои ракурсов · 2.5D
            </button>
            <button
              className="icon-button"
              title="Отменить"
              aria-label="Отменить"
              disabled={!canEdit || commandBusy || interacting || !undo.length}
              onClick={undoAction}
            >
              <Undo2 size={18} />
            </button>
            <button
              className="icon-button"
              title="Повторить"
              aria-label="Повторить"
              disabled={!canEdit || commandBusy || interacting || !redo.length}
              onClick={redoAction}
            >
              <Redo2 size={18} />
            </button>
            <span className="toolbar-divider" />
            <button className="secondary small" onClick={showHistory}>
              <History size={16} />
              История
            </button>
            <button
              className="secondary small"
              disabled={commandBusy || saving || interacting}
              onClick={async () => {
                if (await flush()) setShareOpen(true);
              }}
            >
              <Share2 size={16} />
              Поделиться
            </button>
            <ImportDiagramButton compact beforeImport={flush} />
            <button className="secondary small" onClick={() => setExportOpen(true)}>
              <Download size={16} />
              Экспорт
            </button>
            <button
              className="primary small"
              aria-label={blocked ? 'Повторить сохранение' : 'Сохранить'}
              onClick={() => void save(true)}
              disabled={
                commandBusy || objectSaving || interacting || saving || (!dirty && !blocked)
              }
            >
              <Save size={16} />
              {blocked ? 'Повторить' : 'Сохранить'}
            </button>
          </div>
        </div>
        {shareOpen && (
          <ShareDialog
            id={initial.id}
            selectedId={selected?.id}
            onClose={() => setShareOpen(false)}
          />
        )}
        {exportOpen && (
          <ExportDialog
            name={name}
            document={{ ...document, relations: allRelations }}
            objects={objects}
            json={{
              name,
              document: packDocument(docRef.current, objectsRef.current, relationsRef.current),
            }}
            onClose={() => setExportOpen(false)}
          />
        )}
        {error && (
          <div className="error editor-error" role="alert">
            <span>
              {error}
              {blocked ? ' Несохранённые изменения остаются в редакторе.' : ''}
            </span>
            {blocked && (
              <button
                className="secondary small"
                onClick={() =>
                  download(`${name}.maket.json`, {
                    name,
                    document: packDocument(
                      docRef.current,
                      objectsRef.current,
                      relationsRef.current,
                    ),
                  })
                }
              >
                Скачать несохранённую копию
              </button>
            )}
          </div>
        )}
        {connectionNotice && (
          <div className="connection-toast" role="alert">
            <AlertCircle size={20} aria-hidden="true" />
            <span>{connectionNotice.message}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Закрыть уведомление"
              onClick={() => setConnectionNotice(null)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        <div
          style={{ '--tree-width': `${panels.treeWidth}px` } as CSSProperties}
          className={`editor-body model-editor-body ${panels.tree ? '' : 'hide-tree'} ${panels.palette ? '' : 'hide-palette'} ${panels.properties ? '' : 'hide-properties'}`}
        >
          <PanelEdge
            side="left"
            items={[
              ...(!panels.tree
                ? [
                    {
                      label: 'Дерево объектов',
                      onShow: () => setPanels((p) => ({ ...p, tree: true })),
                    },
                  ]
                : []),
              ...(!panels.palette
                ? [
                    {
                      label: 'Палитра объектов',
                      onShow: () => setPanels((p) => ({ ...p, palette: true })),
                    },
                  ]
                : []),
            ]}
          />
          <PanelEdge
            side="right"
            items={
              !panels.properties
                ? [
                    {
                      label: 'Свойства',
                      onShow: () => setPanels((p) => ({ ...p, properties: true })),
                    },
                  ]
                : []
            }
          />
          <ObjectTree
            diagramSettings={notationSettings}
            beforeNavigate={flush}
            onHide={() => setPanels((p) => ({ ...p, tree: false }))}
            focusId={initial.entityId}
            focusRequest={treeFocus}
            diagramId={initial.id}
            diagrams={diagrams}
            defaultParentId={objects.find((o) => o.id === initial.entityId)?.parentId}
            representations={[
              ...document.nodes.map((n) => ({
                id: n.id,
                entityId: n.objectId!,
                diagramId: initial.id,
                diagramName: name,
                notation:
                  document.bindings.find((b) => b.id === splitType(n.typeId)[0])?.document.name ??
                  '',
                type: document.notation.nodeTypes.find((t) => t.id === n.typeId)?.name ?? '',
                name: nodeLabel(
                  effectiveNode(
                    n,
                    document.notation.nodeTypes.find((t) => t.id === n.typeId)!,
                    objectLookup.get(n.objectId!),
                  ),
                  document.notation.nodeTypes.find((t) => t.id === n.typeId)!,
                ),
              })),
              ...document.edges
                .filter((e) => e.relationId)
                .map((e) => ({
                  id: e.id,
                  entityId: e.relationId!,
                  diagramId: initial.id,
                  diagramName: name,
                  notation:
                    document.bindings.find((b) => b.id === splitType(e.typeId)[0])?.document.name ??
                    'Универсальная связь',
                  type: document.notation.edgeTypes.find((t) => t.id === e.typeId)?.name ?? '',
                  name: String(
                    effectiveEdge(
                      e,
                      document.notation.edgeTypes.find((t) => t.id === e.typeId)!,
                      relationLookup.get(e.relationId!),
                    ).properties.label ||
                      relationLookup.get(e.relationId!)?.name ||
                      'Связь',
                  ),
                })),
            ]}
            onRepresentationLocate={(id, diagramId) => {
              if (diagramId !== initial.id) {
                void flush().then((ok) => {
                  if (ok)
                    window.location.assign(
                      appPath(`/solutions?diagram=${diagramId}&element=${encodeURIComponent(id)}`),
                    );
                });
                return;
              }
              const n = docRef.current.nodes.find((n) => n.id === id),
                e = docRef.current.edges.find((e) => e.id === id);
              if (n || e) {
                setSelected({ kind: n ? 'node' : 'edge', id });
                void flow.fitView({
                  nodes: n ? [{ id }] : [{ id: e!.source }, { id: e!.target }],
                  padding: 0.4,
                  maxZoom: 1,
                });
              }
            }}
            objects={objects}
            relations={allRelations}
            onRelationLocate={locateRelation}
            footer={
              <ViewpointExplorer
                viewpoints={viewpoints}
                diagrams={diagrams}
                currentDiagramId={initial.id}
                onManage={async () => {
                  if (await flush()) setViewpointsOpen(true);
                }}
              />
            }
            onDiagramLinks={(entityId, kind) => setDiagramLinks({ entityId, kind })}
            onRelationEdit={(r) => void editRelation(r)}
            onRelationPlace={setRelationPlacement}
            onRelationSaved={(r) => mergeRelations([r])}

            counts={
              new Map([
                ...objects.map(
                  (o) => [o.id, document.nodes.filter((n) => n.objectId === o.id).length] as const,
                ),
                ...allRelations.map(
                  (r) =>
                    [r.id, document.edges.filter((e) => e.relationId === r.id).length] as const,
                ),
              ])
            }
            selectedId={selectedNode?.objectId ?? selectedEdge?.relationId}
            onSaved={(o) => mergeObjects([o])}
            onRefresh={() => void refreshObjects()}
            onRemove={async (o) => {
              setCommandBusy(true);
              try {
                if (!(await flush()))
                  throw new Error(
                    'Сначала завершите сохранение диаграммы, затем повторите удаление',
                  );
                await api(`objects/${o.id}`, 'DELETE', {
                  revision: o.revision,
                  incarnation: o.incarnation,
                });
                mergeObjects(
                  objectsRef.current.filter((x) => x.id !== o.id),
                  true,
                );
              } finally {
                setCommandBusy(false);
              }
            }}
            onSelect={(id) => {
              const node = docRef.current.nodes.find((n) => n.objectId === id);
              const edge = docRef.current.edges.find((e) => e.relationId === id);
              setSelected(
                node ? { kind: 'node', id: node.id } : edge ? { kind: 'edge', id: edge.id } : null,
              );
            }}
            onPlace={(id) => void addNode(placementType, id)}
            onLocate={(id) => {
              const n = docRef.current.nodes.find((n) => n.objectId === id);
              if (n) {
                setSelected({ kind: 'node', id: n.id });
                void flow.fitView({
                  nodes: docRef.current.nodes
                    .filter((n) => n.objectId === id)
                    .map((n) => ({ id: n.id })),
                  padding: 0.5,
                  maxZoom: 1,
                });
              } else
                setConnectionNotice({
                  message: 'На текущей диаграмме нет представления этого объекта',
                });
            }}
          />

          <TreeResizeHandle
            width={panels.treeWidth}
            onResize={(treeWidth) => setPanels((p) => ({ ...p, treeWidth }))}
          />
          <aside className="palette">
            <div className="palette-title">
              <h3>Инструменты</h3>
              <div className="button-row">
                <span className="badge">{document.notation.nodeTypes.length}</span>
                <HidePanel
                  label="Палитра объектов"
                  onHide={() => setPanels((p) => ({ ...p, palette: false }))}
                />
              </div>
            </div>
            <p className="muted small-text">Нажмите, чтобы добавить элемент</p>
            <label className="small-text">
              Отображение при размещении
              <select
                aria-label="Отображение при размещении"
                value={placementType}
                onChange={(e) => setPlacementType(e.target.value)}
              >
                {document.bindings.map((b) => (
                  <optgroup label={b.document.name} key={b.id}>
                    {b.document.nodeTypes.map((t) => (
                      <option value={qualify(b.id, t.id)} key={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {document.bindings.map((b) => (
              <section
                className="notation-palette-section"
                key={b.id}
                aria-label={`Палитра ${b.document.name}`}
              >
                <div className="palette-section">
                  {b.document.name} · {b.document.version}
                </div>
                {b.document.nodeTypes.map((t) => (
                  <button
                    className="palette-item"
                    key={t.id}
                    disabled={!canEdit || commandBusy}
                    draggable={canEdit}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/maket-type', qualify(b.id, t.id));
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => void addNode(qualify(b.id, t.id))}
                  >
                    <span
                      className={`palette-shape ${t.appearance.shape}`}
                      style={{ borderColor: t.appearance.stroke, background: t.appearance.fill }}
                    />
                    <span>{t.name}</span>
                    <Plus size={14} />
                  </button>
                ))}
              </section>
            ))}
            <div className="palette-section">СОЕДИНЕНИЯ</div>
            <label className="small-text">
              Тип связи
              <select
                value={edgeType}
                onChange={(e) => setEdgeType(e.target.value)}
                aria-label="Тип связи"
              >
                {document.bindings.map((b) => (
                  <optgroup label={b.document.name} key={b.id}>
                    {b.document.edgeTypes.map((t) => (
                      <option value={qualify(b.id, t.id)} key={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <optgroup label="Пояснения">
                  <option value="universal:association">Поясняющая связь</option>
                </optgroup>
              </select>
            </label>
            <p className="muted small-text">
              Перетащите связь от правого порта к левому. Тип связи выбирается в нотации исходного
              представления. Соединение должно соответствовать её правилам.
            </p>
            <div className="palette-section">СЛОИ</div>
            <div className="layers-panel" aria-label="Слои диаграммы">
              {[
                ...document.edges.map((e) => ({ ...e, kind: 'edge' as const })),
                ...document.nodes.map((n) => ({ ...n, kind: 'node' as const })),
              ]
                .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
                .reverse()
                .map((n) => (
                  <button
                    className={selected?.kind === n.kind && selected.id === n.id ? 'selected' : ''}
                    key={n.id}
                    onClick={() => setSelected({ kind: n.kind, id: n.id })}
                  >
                    <span>
                      {String(
                        (n.kind === 'node'
                          ? (n.label ?? n.properties.title)
                          : n.properties.label) ??
                          (n.kind === 'edge'
                            ? document.notation.edgeTypes
                            : document.notation.nodeTypes
                          ).find((t) => t.id === n.typeId)?.name,
                      )}
                    </span>
                    <small>{n.layer ?? 0}</small>
                  </button>
                ))}
              {!document.nodes.length && !document.edges.length && (
                <span className="muted small-text">Пока нет элементов</span>
              )}
            </div>
            <div className="palette-bottom">
              <input
                type="file"
                hidden
                ref={file}
                accept=".json"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  try {
                    const raw = await readJson(f),
                      parsed = portableDiagramSchema.parse(raw.document ?? raw);
                    if (parsed.schemaVersion !== 2 || parsed.modelSpaceId !== document.modelSpaceId)
                      throw new Error(
                        'Импортируйте этот файл как новую диаграмму в рабочей области на вкладке «Диаграммы».',
                      );
                    if (JSON.stringify(parsed.bindings) !== JSON.stringify(document.bindings))
                      throw new Error(
                        'Другой набор нотаций. Используйте импорт в рабочей области на вкладке «Диаграммы».',
                      );
                    if (parsed.nodes.some((n) => !objectLookup.has(n.objectId)))
                      throw new Error(
                        'Объекты файла отсутствуют в модели. Используйте «Импорт» для создания новой диаграммы.',
                      );
                    const next = packDocument(
                      projectDocument(parsed),
                      objectsRef.current,
                      relationsRef.current,
                    );
                    const issues = modelErrors(next);
                    if (issues.length) throw new Error(issues.join('; '));
                    change(projectDocument(next));
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              />
              <button
                className="secondary wide small"
                disabled={!canEdit}
                onClick={() => file.current?.click()}
              >
                <Upload size={15} />
                Заменить раскладку (JSON)
              </button>
              <span className="muted small-text">
                Перемещение поля:{' '}
                {canEdit ? 'Пробел + перетаскивание или средняя кнопка' : 'левая кнопка мыши'}
                <br />
                Масштаб: колесо мыши
              </span>
            </div>
          </aside>
          <div
            className="flow-container"
            onDragOver={(e) => {
              if (
                e.dataTransfer.types.some(
                  (t) =>
                    t === 'application/maket-object' ||
                    t === 'application/maket-type' ||
                    t === 'application/maket-relation',
                )
              ) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!canEdit) return;
              const relationId = e.dataTransfer.getData('application/maket-relation');
              if (relationId) {
                const r = relationLookup.get(relationId);
                if (r) setRelationPlacement(r);
                return;
              }
              const objectId = e.dataTransfer.getData('application/maket-object'),
                typeId = e.dataTransfer.getData('application/maket-type');
              if (objectId || typeId)
                void addNode(
                  typeId || placementType,
                  objectId || undefined,
                  flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
                );
            }}
          >
            <NodeActionsContext.Provider value={nodeActions}>
              <ReactFlow<CanvasNode>
                tabIndex={0}
                nodesDraggable={canEdit && !spacePan}
                nodesConnectable={canEdit && !spacePan}
                edgesReconnectable={canEdit && !spacePan}
                nodes={nodes}
                edges={edges}
                nodeTypes={canvasNodeTypes}
                edgeTypes={importedEdgeTypes}
                connectionMode={ConnectionMode.Loose}
                connectionLineComponent={ConnectionPreview}
                onPointerMoveCapture={(e) => {
                  if (!connectionStart.current) return;
                  connectionPointer.current = flow.screenToFlowPosition(
                    { x: e.clientX, y: e.clientY },
                    { snapToGrid: false },
                  );
                }}
                onClickConnectStart={() => {
                  connectionStart.current = null;
                }}
                colorMode={user.settings.theme}
                elevateNodesOnSelect={false}
                elevateEdgesOnSelect={false}
                onNodesChange={nodesChanged}
                onEdgesChange={edgesChanged}
                onNodeClick={(_, n) =>
                  setSelected({ kind: n.type === 'relation-anchor' ? 'edge' : 'node', id: n.id })
                }
                onEdgeClick={(_, e) => setSelected({ kind: 'edge', id: e.id })}
                onNodeContextMenu={(event, node) => {
                  event.preventDefault();
                  (event.target as Element)
                    .closest<HTMLElement>('.react-flow')
                    ?.focus({ preventScroll: true });
                  const target = {
                    kind:
                      node.type === 'relation-anchor' || node.type === 'free-endpoint'
                        ? ('edge' as const)
                        : ('node' as const),
                    id:
                      node.type === 'free-endpoint'
                        ? (node.data as FreeEndpointNode['data']).edgeId
                        : node.id,
                  };
                  setSelected(target);
                  setCanvasMenu({ x: event.clientX, y: event.clientY, target });
                }}
                onEdgeContextMenu={(event, edge) => {
                  event.preventDefault();
                  (event.target as Element)
                    .closest<HTMLElement>('.react-flow')
                    ?.focus({ preventScroll: true });
                  const target = { kind: 'edge' as const, id: edge.id };
                  setSelected(target);
                  setCanvasMenu({ x: event.clientX, y: event.clientY, target });
                }}
                onPaneContextMenu={(event) => {
                  event.preventDefault();
                  (event.target as Element)
                    .closest<HTMLElement>('.react-flow')
                    ?.focus({ preventScroll: true });
                  setSelected(null);
                  setCanvasMenu({ x: event.clientX, y: event.clientY, target: null });
                }}
                onPaneClick={() => {
                  setSelected(null);
                  setCanvasMenu(null);
                }}
                onNodeDragStart={() => beginGesture('drag')}
                onNodeDragStop={endGesture}
                onConnectStart={(event, { nodeId, handleId, handleType }) => {
                  pendingConnection.current = null;
                  const pointer = 'touches' in event ? event.touches[0] : event;
                  const fixed = reconnecting.current;
                  const fixedPoint =
                    fixed &&
                    edgeGeometry(docRef.current).get(fixed.id)?.[
                      fixed.end === 'source' ? 'target' : 'source'
                    ];
                  connectionStart.current =
                    nodeId && pointer
                      ? {
                          nodeId,
                          handleId,
                          point:
                            fixedPoint ||
                            flow.screenToFlowPosition(
                              { x: pointer.clientX, y: pointer.clientY },
                              { snapToGrid: false },
                            ),
                        }
                      : null;
                  if (nodeId && handleType === 'source')
                    setEdgeType(
                      connectionTypeForSource(docRef.current, nodeId, edgeType, handleId),
                    );
                }}
                onConnect={(c) => {
                  pendingConnection.current = { connection: c };
                }}
                reconnectRadius={0}
                onReconnectStart={(_, e, handle) => {
                  reconnecting.current = {
                    id: e.id,
                    end: handle === 'source' ? 'target' : 'source',
                    completed: false,
                  };
                  beginGesture('drag');
                }}
                onReconnect={(e, c) => {
                  pendingConnection.current = { connection: c, edgeId: e.id };
                }}
                onReconnectEnd={(event, e, handle, state) => {
                  if (!reconnecting.current?.completed && !state.toHandle && !state.toNode) {
                    const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
                    if (pointer)
                      detachEnd(
                        e.id,
                        handle === 'source' ? 'target' : 'source',
                        flow.screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY }),
                      );
                  } else if (!reconnecting.current?.completed) {
                    setConnectionNotice({
                      message: 'Соединение запрещено: выберите совместимый порт',
                    });
                  }
                  reconnecting.current = null;
                  endGesture();
                }}
                onConnectEnd={completeConnection}
                onClickConnectEnd={completeConnection}
                isValidConnection={(c) =>
                  modelErrors(
                    packDocument(
                      reconnecting.current
                        ? reconnectCandidate(reconnecting.current.id, c)
                        : candidate(c),
                      objectsRef.current,
                      relationsRef.current,
                    ),
                  ).length === 0
                }
                snapToGrid={user.settings.snapToGrid}
                snapGrid={[20, 20]}
                deleteKeyCode={null}
                panOnDrag={canEdit ? [1, 2] : [0, 1, 2]}
                panActivationKeyCode="Space"
                minZoom={0.2}
                maxZoom={2}
              >
                <ConnectionTargets />
                <EdgeMarkers diagramId={initial.id} edges={styledEdges} />
                <Background
                  variant={BackgroundVariant.Dots}
                  gap={20}
                  size={1}
                  color="var(--canvas-dots)"
                />
                <Controls showInteractive={false} />
                <MiniMap
                  pannable
                  maskColor="var(--minimap-mask)"
                  bgColor="var(--panel)"
                  zoomable
                  nodeColor={(n) =>
                    n.type !== 'notation'
                      ? 'transparent'
                      : nodeAppearance((n.data as ShapeData).node, (n.data as ShapeData).definition)
                          .fill
                  }
                  nodeStrokeColor={(n) =>
                    n.type !== 'notation'
                      ? 'transparent'
                      : nodeAppearance((n.data as ShapeData).node, (n.data as ShapeData).definition)
                          .stroke
                  }
                />
              </ReactFlow>
            </NodeActionsContext.Provider>
            {!document.nodes.length && (
              <div className="canvas-empty">
                <span>
                  <GitBranch size={30} />
                </span>
                <h2>Всё начинается с одного элемента</h2>
                <p>
                  Выберите инструмент в палитре слева
                  <br />и создайте первую связь.
                </p>
              </div>
            )}
            <div className="canvas-caption">
              <MousePointer2 size={13} /> {document.nodes.length} элементов ·{' '}
              {document.edges.length} связей
            </div>
          </div>
          <aside className="inspector">
            <div className="palette-title">
              <h3>Свойства</h3>
              <HidePanel
                label="Свойства"
                side="right"
                onHide={() => setPanels((p) => ({ ...p, properties: false }))}
              />
            </div>
            <fieldset className="lease-fields" disabled={!canEdit}>
              {selectedObject && definition ? (
                <>
                  <div className="inspector-type">
                    <span className="file-icon">
                      <GitBranch size={20} />
                    </span>
                    <div>
                      <strong>{selectedNodeCaption ?? definition.name}</strong>
                      <small>{selected?.kind === 'node' ? definition.name : 'Соединение'}</small>
                    </div>
                  </div>
                  {selectedNode?.objectId && objectLookup.get(selectedNode.objectId) && (
                    <div className="model-object-summary">
                      <strong>{objectLookup.get(selectedNode.objectId)!.name}</strong>
                      <small>
                        Общий объект ·{' '}
                        {document.nodes.filter((n) => n.objectId === selectedNode.objectId).length}{' '}
                        представлений здесь
                      </small>
                      <button
                        className="secondary small"
                        onClick={() => setObjectEditing(objectLookup.get(selectedNode.objectId!)!)}
                      >
                        Общие свойства объекта
                      </button>
                      <button
                        className="secondary small"
                        onClick={() => void addNode(selectedNode.typeId, selectedNode.objectId)}
                      >
                        Ещё одно представление
                      </button>
                      <button
                        className="secondary small"
                        disabled={
                          selectedNode.label === undefined &&
                          selectedNode.properties.title === undefined
                        }
                        onClick={() =>
                          change({
                            ...docRef.current,
                            nodes: docRef.current.nodes.map((n) => {
                              if (n.id !== selectedNode.id) return n;
                              const properties = { ...n.properties };
                              if (
                                definition.properties.some(
                                  (p) =>
                                    p.key === 'title' &&
                                    p.type === 'string' &&
                                    p.scope !== 'object',
                                )
                              )
                                delete properties.title;
                              return { ...n, label: undefined, properties };
                            }),
                          })
                        }
                      >
                        Сбросить локальную подпись
                      </button>
                      <label>
                        Отображение объекта
                        <select
                          aria-label="Отображение объекта"
                          value={selectedNode.typeId}
                          onChange={(e) => requestSkin(selectedNode.id, e.target.value)}
                        >
                          {document.bindings.map((b) => (
                            <optgroup
                              label={`${b.document.name} · ${b.document.version}`}
                              key={b.id}
                            >
                              {b.document.nodeTypes.map((t) => (
                                <option key={t.id} value={qualify(b.id, t.id)}>
                                  {t.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                  <div className="form-stack">
                    {definition.properties.map((p) => (
                      <label key={p.key}>
                        {p.label}
                        {p.scope === 'object' && (
                          <small>
                            {' '}
                            ·{' '}
                            {Object.hasOwn(
                              rawSelectedObject?.attributes ?? {},
                              p.objectKey ?? p.key,
                            )
                              ? 'локальное переопределение'
                              : 'общий атрибут'}
                          </small>
                        )}
                        {p.required && <span className="required"> *</span>}
                        {p.type === 'boolean' ? (
                          <PropertyCheckbox
                            key={`${selected?.id}:${p.key}`}
                            value={Boolean(selectedObject.properties[p.key])}
                            onValue={(value) => propertyChange(p.key, value)}
                          />
                        ) : (
                          <PropertyInput
                            key={`${selected?.id}:${p.key}`}
                            shared={p.scope === 'object' && selected?.kind === 'node'}
                            type={p.type === 'number' ? 'number' : 'text'}
                            value={
                              selectedNodeCaption !== undefined &&
                              p.key === 'title' &&
                              p.type === 'string' &&
                              p.scope !== 'object'
                                ? selectedNodeCaption
                                : String(selectedObject.properties[p.key] ?? '')
                            }
                            onValue={(value) =>
                              propertyChange(p.key, p.type === 'number' ? Number(value) : value)
                            }
                          />
                        )}
                      </label>
                    ))}
                    {!definition.properties.length && (
                      <p className="muted">У этого типа нет дополнительных свойств.</p>
                    )}
                  </div>
                  <RepresentationAttributes
                    key={selectedObject.id}
                    local={rawSelectedObject?.attributes}
                    object={baseEntity}
                    onChange={representationAttributes}
                  />
                  {layerControls}
                  {selectedNode && selectedNodeAppearance && (
                    <div className="inspector-appearance form-stack">
                      <h3>Размер и слои</h3>
                      <div className="appearance-grid">
                        <NumberField
                          label="Ширина объекта"
                          value={selectedNodeAppearance.width}
                          min={40}
                          max={2000}
                          onChange={(v) => updateNodeSize('width', v)}
                        />
                        <NumberField
                          label="Высота объекта"
                          value={selectedNodeAppearance.height}
                          min={30}
                          max={1600}
                          onChange={(v) => updateNodeSize('height', v)}
                        />
                      </div>
                      <h3>Оформление объекта</h3>
                      <label>
                        Форма объекта
                        <select
                          aria-label="Форма объекта"
                          value={
                            selectedNodeAppearance.shape === 'custom'
                              ? `custom:${selectedNodeAppearance.shapeId}`
                              : selectedNodeAppearance.shape
                          }
                          onChange={(e) =>
                            updateNodeAppearance(
                              e.target.value.startsWith('custom:')
                                ? { shape: 'custom', shapeId: e.target.value.slice(7) }
                                : {
                                    shape: e.target.value as NodeOverride['shape'],
                                    shapeId: undefined,
                                  },
                            )
                          }
                        >
                          {baseShapes.map((shape, i) => (
                            <option value={shape} key={shape}>
                              {['Прямоугольник', 'Скруглённый', 'Ромб', 'Эллипс', 'Текст'][i]}
                            </option>
                          ))}
                          {document.notation.shapes
                            ?.filter(
                              (s) => splitType(s.id)[0] === splitType(selectedNode.typeId)[0],
                            )
                            .map((s) => (
                              <option value={`custom:${s.id}`} key={s.id}>
                                {s.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <div className="appearance-grid">
                        <label>
                          Заливка объекта
                          <input
                            type="color"
                            aria-label="Заливка объекта"
                            value={selectedNodeAppearance.fill}
                            onChange={(e) => updateNodeAppearance({ fill: e.target.value })}
                          />
                        </label>
                        <label>
                          Контур объекта
                          <input
                            type="color"
                            aria-label="Контур объекта"
                            value={selectedNodeAppearance.stroke}
                            onChange={(e) => updateNodeAppearance({ stroke: e.target.value })}
                          />
                        </label>
                      </div>
                      <TextAppearanceControls
                        value={selectedNodeAppearance}
                        onChange={updateNodeAppearance}
                      />
                      <small className="muted">
                        Двойной щелчок — изменить текст. Enter — сохранить, Esc — отменить.
                      </small>
                    </div>
                  )}
                  {selectedEdge && (
                    <div className="inspector-appearance form-stack">
                      <h3>Связь модели</h3>
                      <p className="small-text">
                        {relationLookup.get(selectedEdge.relationId ?? '')?.name ?? 'Связь'} · общая
                        для всех стрелок
                      </p>
                      <button
                        className="secondary small"
                        onClick={() => {
                          const r = relationLookup.get(selectedEdge.relationId ?? '');
                          if (r) void editRelation(r);
                        }}
                      >
                        Общие свойства связи
                      </button>
                      <label>
                        Использовать связь модели
                        <select
                          aria-label="Использовать связь модели"
                          value={selectedEdge.relationId ?? ''}
                          onChange={(e) =>
                            change({
                              ...docRef.current,
                              edges: docRef.current.edges.map((x) =>
                                x.id === selectedEdge.id ? { ...x, relationId: e.target.value } : x,
                              ),
                            })
                          }
                        >
                          {allRelations
                            .filter(
                              (r) =>
                                (!r.archived || r.id === selectedEdge.relationId) &&
                                r.sourceId ===
                                  (selectedEdge.detachedSource
                                    ? relationLookup.get(selectedEdge.relationId ?? '')?.sourceId
                                    : participantId(document, selectedEdge.source)) &&
                                r.targetId ===
                                  (selectedEdge.detachedTarget
                                    ? relationLookup.get(selectedEdge.relationId ?? '')?.targetId
                                    : participantId(document, selectedEdge.target)),
                            )
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <h3>Концы стрелки</h3>
                      <p className="muted small-text">
                        Перетащите конец вдоль грани, к другому объекту или на свободное место. При
                        смене участника создаётся отдельная модельная связь.
                      </p>
                      {(['source', 'target'] as const).map((end) => (
                        <button
                          key={end}
                          className="secondary small"
                          disabled={Boolean(
                            end === 'source'
                              ? selectedEdge.detachedSource
                              : selectedEdge.detachedTarget,
                          )}
                          onClick={() => detachEnd(selectedEdge.id, end)}
                        >
                          {end === 'source' ? 'Отвязать начало' : 'Отвязать конец'}
                        </button>
                      ))}
                      {(['source', 'target'] as const).map((end) => {
                        const node = document.nodes.find((n) => n.id === selectedEdge[end]);
                        const type = document.notation.nodeTypes.find((t) => t.id === node?.typeId);
                        const port = type?.ports.find(
                          (p) =>
                            p.id === selectedEdge[end === 'source' ? 'sourcePort' : 'targetPort'],
                        );
                        if (
                          !node ||
                          !type ||
                          !port ||
                          selectedEdge[end === 'source' ? 'detachedSource' : 'detachedTarget']
                        )
                          return null;
                        const ports = type.ports.filter((p) => p.direction === port.direction);
                        const key = end === 'source' ? 'sourceAnchor' : 'targetAnchor';
                        const y =
                          selectedEdge[key]?.y ?? (ports.indexOf(port) + 1) / (ports.length + 1);
                        return (
                          <NumberField
                            key={end}
                            label={end === 'source' ? 'Положение начала, %' : 'Положение конца, %'}
                            min={0}
                            max={100}
                            value={Math.round(y * 100)}
                            onChange={(value) =>
                              change({
                                ...document,
                                edges: document.edges.map((e) =>
                                  e.id === selectedEdge.id
                                    ? {
                                        ...e,
                                        [key]: {
                                          x: port.direction === 'output' ? 1 : 0,
                                          y: value / 100,
                                        },
                                      }
                                    : e,
                                ),
                              })
                            }
                          />
                        );
                      })}
                      <h3>Оформление стрелки</h3>
                      <EdgeAppearanceControls
                        value={edgeAppearance(
                          document.notation.edgeTypes.find((t) => t.id === selectedEdge.typeId)!
                            .appearance,
                          selectedEdge.appearance,
                        )}
                        onChange={updateEdgeAppearance}
                      />
                    </div>
                  )}
                  <div className="inspector-meta">
                    <small>ID</small>
                    <code>{selectedObject.id.slice(0, 22)}…</code>
                  </div>
                  <button
                    className="secondary danger wide small"
                    onClick={() =>
                      deleteItems(
                        selected?.kind === 'node' ? [selected.id] : [],
                        selected?.kind === 'edge' ? [selected.id] : [],
                      )
                    }
                  >
                    <Trash2 size={15} />
                    Удалить {selected?.kind === 'node' ? 'элемент' : 'связь'}
                  </button>
                </>
              ) : (
                <div className="inspector-empty">
                  <MousePointer2 size={26} />
                  <p>
                    Выберите элемент или связь,
                    <br />
                    чтобы изменить свойства.
                  </p>
                </div>
              )}
              <div className="validation-box">
                <strong>
                  {errors.length ? (
                    <>
                      <AlertCircle size={15} />
                      {errors.length} ошибок
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={15} />
                      Диаграмма корректна
                    </>
                  )}
                </strong>
                {errors.map((error, i) => (
                  <p key={i}>{error}</p>
                ))}
                <small>Проверка по правилам нотации</small>
              </div>
            </fieldset>
          </aside>
        </div>
        {historyOpen && (
          <Modal title="История диаграммы" onClose={() => setHistoryOpen(false)}>
            <p className="muted">Последние 100 сохранений. Восстановление создаёт новую ревизию.</p>
            <div className="revision-list">
              {revisions.map((r) => (
                <div className="revision-row" key={r.number}>
                  <div>
                    <strong>
                      Ревизия {r.number}
                      {r.number === revision && <span className="badge">Текущая</span>}
                    </strong>
                    <small>
                      {date(r.createdAt)} ·{' '}
                      {r.reason === 'restore'
                        ? 'Восстановление'
                        : r.reason === 'create'
                          ? 'Создание'
                          : r.reason === 'duplicate'
                            ? 'Копирование'
                            : r.reason === 'viewpoint'
                              ? 'Смена ракурса'
                              : 'Сохранение'}
                    </small>
                  </div>
                  <button
                    className="secondary small"
                    onClick={async () => {
                      try {
                        const d = await api<{ document: ModelDocument | LegacyDocument }>(
                          `diagrams/${initial.id}/history?number=${r.number}`,
                        );
                        setHistorical(d.document);
                      } catch (err) {
                        setError((err as Error).message);
                      }
                    }}
                  >
                    Просмотреть снимок
                  </button>
                  <button
                    className="secondary small"
                    disabled={!canEdit || commandBusy || r.number === revision || saving}
                    onClick={async () => {
                      if (
                        !confirm('Восстановить эту версию? Несохранённые изменения будут потеряны.')
                      )
                        return;
                      try {
                        const d = await api<ModelDiagram>(
                          `diagrams/${initial.id}/restore`,
                          'POST',
                          {
                            revision: revisionRef.current,
                            number: r.number,
                          },
                        );
                        adopt(d);
                        setHistoryOpen(false);
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    Восстановить
                  </button>
                </div>
              ))}
            </div>
          </Modal>
        )}
        {relationEditing && (
          <RelationEditor
            key={
              relationEditing === 'new'
                ? 'new'
                : `${relationEditing.id}:${relationEditing.revision}`
            }
            relation={relationEditing === 'new' ? undefined : relationEditing}
            objects={[...objects, ...allRelations.map(relationEntity)]}
            onSaved={(r) => mergeRelations([r])}
            onClose={() => setRelationEditing(null)}
          >
            {relationEditing !== 'new' && (
              <EntityRelations
                entityId={relationEditing.id}
                onChanged={() => void refreshObjects()}
              />
            )}
          </RelationEditor>
        )}
        {linksOpen && (
          <Modal
            title="Менеджер связей"
            onClose={() => setLinksOpen(false)}
            className="object-modal"
          >
            <EntityRelations onChanged={() => void refreshObjects()} />
          </Modal>
        )}
        {relationPlacement && (
          <RelationPlacement
            relation={relationPlacement}
            document={document}
            onClose={() => setRelationPlacement(null)}
            onPlace={async (edge) => {
              if (!(await flush())) throw new Error('Сначала сохраните диаграмму');
              const next = {
                ...docRef.current,
                edges: [...docRef.current.edges, edge],
                relations: mergeModelObjects(docRef.current.relations ?? [], [relationPlacement]),
              };
              const issues = modelErrors(
                packDocument(next, objectsRef.current, relationsRef.current),
              );
              if (issues.length) throw new Error(issues.join('; '));
              change(next);
              setSelected({ kind: 'edge', id: edge.id });
            }}
          />
        )}
        {canvasMenu && (
          <ContextMenu
            position={canvasMenu}
            entityId={baseEntity?.id}
            beforeNavigate={flush}
            onClose={() => setCanvasMenu(null)}
            actions={canvasActions}
          />
        )}
        {diagramLinks && (
          <DiagramLinks
            entityId={diagramLinks.entityId}
            sourceDiagramId={initial.id}
            initialKind={diagramLinks.kind}
            onClose={() => setDiagramLinks(null)}
            onChanged={() => void refreshObjects()}
          />
        )}
        {viewpointsOpen && (
          <ViewpointBrowser
            currentDiagramId={initial.id}
            onClose={() => setViewpointsOpen(false)}
            onChanged={(diagram) => {
              if (diagram?.id === initial.id) {
                revisionRef.current = diagram.revision;
                setRevision(diagram.revision);
              }
              void refreshObjects();
            }}
          />
        )}
        {objectEditing && (
          <ObjectEditor
            onRelationsChanged={() => void refreshObjects()}
            diagramId={diagrams.find((d) => d.entityId === objectEditing.id)?.id}
            diagramSettings={objectEditing.id === initial.entityId ? notationSettings : undefined}
            key={`${objectEditing.id}:${objectEditing.revision}`}
            object={objectEditing}
            objects={objects}
            onSaved={(o) => mergeObjects([o])}
            onClose={() => setObjectEditing(null)}
          />
        )}
        {diagramPropertiesOpen && (
          <Modal title="Свойства диаграммы" onClose={() => setDiagramPropertiesOpen(false)}>
            <form
              className="form-stack"
              onSubmit={async (e) => {
                e.preventDefault();
                const next = new FormData(e.currentTarget).get('name');
                try {
                  if (!(await flush())) return;
                  const result = await api<Diagram>(`diagrams/${initial.id}`, 'PATCH', {
                    name: next,
                  });
                  setName(result.name);
                  void refreshObjects();
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              <label>
                Название диаграммы
                <input
                  name="name"
                  defaultValue={name}
                  required
                  maxLength={100}
                  disabled={!canEdit || commandBusy}
                />
              </label>
              <button className="secondary" disabled={!canEdit || commandBusy}>
                Сохранить название
              </button>
            </form>
            {notationSettings}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
          </Modal>
        )}
        {placementRequest && (
          <Modal title="Свойства перед размещением" onClose={() => setPlacementRequest(null)}>
            <p className="muted">
              Заполните обязательные свойства отображения. Общие атрибуты относятся к объекту и
              применяются ко всем его представлениям.
            </p>
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void addNode(
                  placementRequest.typeId,
                  placementRequest.objectId,
                  placementRequest.position,
                  placementRequest.values,
                );
              }}
            >
              {Object.entries(placementRequest.values).map(([key, value]) => {
                const p = document.notation.nodeTypes
                  .find((t) => t.id === placementRequest.typeId)!
                  .properties.find((p) => p.key === key)!;
                return (
                  <label key={key}>
                    {p.label}
                    {p.scope === 'object' && (
                      <small> · общий атрибут ({p.objectKey ?? p.key})</small>
                    )}
                    <input
                      type={
                        p.type === 'boolean' ? 'checkbox' : p.type === 'number' ? 'number' : 'text'
                      }
                      required={p.type !== 'boolean'}
                      maxLength={2000}
                      disabled={commandBusy}
                      checked={p.type === 'boolean' ? Boolean(value) : undefined}
                      value={p.type === 'boolean' ? undefined : String(value)}
                      onChange={(e) =>
                        setPlacementRequest({
                          ...placementRequest,
                          values: {
                            ...placementRequest.values,
                            [key]:
                              p.type === 'boolean'
                                ? e.target.checked
                                : p.type === 'number'
                                  ? Number(e.target.value)
                                  : e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                );
              })}
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary" disabled={commandBusy}>
                Разместить объект
              </button>
            </form>
          </Modal>
        )}
        {skinChange && (
          <Modal title="Изменить отображение объекта" onClose={() => setSkinChange(null)}>
            <p className="muted">
              Объект, размер и положение сохраняются. Сопоставьте порты и выберите совместимые
              связи. Прежние локальные свойства сохраняются для возврата к прежнему отображению.
            </p>
            <div className="skin-preview" aria-label="Предпросмотр нового отображения">
              <DiagramPreview
                document={displayedView(
                  skinCandidate(
                    skinChange.nodeId,
                    skinChange.typeId,
                    skinChange.ports,
                    skinChange.types,
                  ),
                  objects,
                )}
              />
            </div>
            {docRef.current.edges
              .filter((e) => e.source === skinChange.nodeId || e.target === skinChange.nodeId)
              .map((e) => (
                <fieldset className="skin-edge-map" key={e.id}>
                  <legend>{String(e.properties.label || e.id)}</legend>
                  <label>
                    Отображение связи
                    <select
                      aria-label={`Отображение связи ${e.id}`}
                      value={skinChange.types[e.id]}
                      onChange={(ev) =>
                        setSkinChange({
                          ...skinChange,
                          types: { ...skinChange.types, [e.id]: ev.target.value },
                        })
                      }
                    >
                      {document.notation.edgeTypes.map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.name}
                        </option>
                      ))}
                      <option value="delete">Удалить эту связь</option>
                    </select>
                  </label>
                  {(['source', 'target'] as const)
                    .filter((end) => (end === 'source' ? e.source : e.target) === skinChange.nodeId)
                    .map((end) => (
                      <label key={end}>
                        {end === 'source' ? 'Выходной' : 'Входной'} порт
                        <select
                          aria-label={`${end === 'source' ? 'Выходной' : 'Входной'} порт ${e.id}`}
                          value={skinChange.ports[`${e.id}:${end}`]}
                          onChange={(ev) =>
                            setSkinChange({
                              ...skinChange,
                              ports: { ...skinChange.ports, [`${e.id}:${end}`]: ev.target.value },
                            })
                          }
                        >
                          <option value="">Выберите порт</option>
                          {document.notation.nodeTypes
                            .find((t) => t.id === skinChange.typeId)!
                            .ports.filter(
                              (p) => p.direction === (end === 'source' ? 'output' : 'input'),
                            )
                            .map((p) => (
                              <option value={p.id} key={p.id}>
                                {p.id}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                </fieldset>
              ))}
            {modelErrors(
              packDocument(
                skinCandidate(
                  skinChange.nodeId,
                  skinChange.typeId,
                  skinChange.ports,
                  skinChange.types,
                ),
                objects,
                relations,
              ),
            ).map((issue, i) => (
              <p className="error" key={i}>
                {issue}
              </p>
            ))}
            <button
              className="primary"
              disabled={
                !!modelErrors(
                  packDocument(
                    skinCandidate(
                      skinChange.nodeId,
                      skinChange.typeId,
                      skinChange.ports,
                      skinChange.types,
                    ),
                    objects,
                    relations,
                  ),
                ).length
              }
              onClick={() => {
                change(
                  skinCandidate(
                    skinChange.nodeId,
                    skinChange.typeId,
                    skinChange.ports,
                    skinChange.types,
                  ),
                );
                setSkinChange(null);
              }}
            >
              Применить отображение
            </button>
          </Modal>
        )}
        {historical && (
          <Modal title="Снимок диаграммы" onClose={() => setHistorical(null)}>
            <p className="muted">
              Объекты показаны в состоянии на момент сохранения. Восстановление диаграммы использует
              актуальные общие данные модели.
            </p>
            <div className="history-preview">
              <DiagramPreview
                document={
                  historical.schemaVersion === 2
                    ? displayedView(projectDocument(historical), historical.objects)
                    : historical
                }
              />
            </div>
            {historical.schemaVersion === 2 && (
              <ul>
                {historical.objects.map((o) => (
                  <li key={o.id}>
                    {o.name} · версия объекта {o.revision}
                  </li>
                ))}
              </ul>
            )}
            <button
              className="secondary"
              onClick={() => download(`${name}-history.maket.json`, { name, document: historical })}
            >
              Экспорт снимка
            </button>
          </Modal>
        )}
      </main>
    </CommandEditingContext.Provider>
  );
}

// Shared fields commit on blur so typing creates one object revision.
function PropertyInput({
  value,
  type,
  shared,
  onValue,
}: {
  value: string;
  type: 'text' | 'number';
  shared: boolean;
  onValue: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  return (
    <input
      type={type}
      value={shared ? draft : value}
      maxLength={2000}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        if (!shared) onValue(e.target.value);
      }}
      onBlur={() => {
        focused.current = false;
        if (shared && draft !== value) onValue(draft);
      }}
      onKeyDown={(e) => {
        if (shared && e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function PropertyCheckbox({
  value,
  onValue,
}: {
  value: boolean;
  onValue: (value: boolean) => void | Promise<boolean | void>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      type="checkbox"
      checked={draft}
      onChange={async (e) => {
        const checked = e.target.checked;
        setDraft(checked);
        if ((await onValue(checked)) === false) setDraft(value);
      }}
    />
  );
}
