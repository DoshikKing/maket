import { notationSchema, NOTATION_TYPE_LIMIT, type NotationDocument } from './notation';
import { nodeAppearance, edgeAppearance, type CustomShape } from './appearance';
import { modelDiagramSchema, modelErrors, type ModelDocument, type ModelObject } from './model';
export type ImportedPage = { name: string; document: ModelDocument };
const shapesNames = {
  rectangle: 'Прямоугольник',
  rounded: 'Скруглённый блок',
  ellipse: 'Эллипс',
  diamond: 'Ромб',
  text: 'Текст',
  custom: 'Контур',
};
// Stable keys ignore XML property order, color case and insignificant numeric precision.
function key(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(key).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${key(v)}`)
      .join(',')}}`;
  return JSON.stringify(
    typeof value === 'number'
      ? Math.round(value * 10000) / 10000
      : typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)
        ? value.toLowerCase()
        : value,
  );
}
export function generateDrawioNotation(input: ImportedPage[], name: string) {
  const warnings = new Set<string>();
  const nodeTypes = new Map<string, NotationDocument['nodeTypes'][number]>();
  const edgeTypes = new Map<string, NotationDocument['edgeTypes'][number]>();
  const shapes = new Map<string, CustomShape>();
  const props = (
    values: ModelObject['attributes'],
    object?: Pick<ModelObject, 'attributes' | 'inheritedAttributes'>,
    local: ModelObject['attributes'] = {},
  ) => {
    const result: NotationDocument['nodeTypes'][number]['properties'] = Object.entries(values).map(
      ([key, value]) => ({
        key,
        label: key,
        type: typeof value as 'string' | 'number' | 'boolean',
        required: false,
        scope: 'representation',
      }),
    );
    for (const [k, v] of Object.entries({
      ...object?.inheritedAttributes,
      ...object?.attributes,
      ...local,
    }).sort(([a], [b]) => a.localeCompare(b))) {
      if (
        [
          'drawio_id',
          'id',
          'value',
          'label',
          'vertex',
          'edge',
          'parent',
          'source',
          'target',
          'style',
          'connectable',
          'visible',
          'collapsed',
        ].includes(k) ||
        result.some((p) => p.key === k)
      )
        continue;
      if (result.length >= 30) {
        warnings.add('Свойства сверх лимита 30 сохранены в атрибутах объектов и представлений.');
        continue;
      }
      result.push({
        key: k,
        label: k.replace(/^drawio_property_/, ''),
        type: typeof v as 'string' | 'number' | 'boolean',
        required: false,
        scope: 'object',
        objectKey: k,
      });
    }
    return result.sort((a, b) => a.key.localeCompare(b.key));
  };
  const pages = input.map((page) => {
    const d = page.document;
    const nodes = d.nodes.map((n) => {
      const binding = d.bindings.find((b) => b.id === n.bindingId)!;
      const type = binding.document.nodeTypes.find((t) => t.id === n.typeId)!;
      const appearance = nodeAppearance(n, type);
      if (appearance.shapeId) {
        const shape = binding.document.shapes?.find((s) => s.id === appearance.shapeId);
        if (!shape) throw new Error('Не найдена форма импортированного элемента');
        const fingerprint = key({
          baseShape: shape.baseShape,
          points: shape.points,
          rounding: shape.rounding,
        });
        if (!shapes.has(fingerprint))
          shapes.set(fingerprint, { ...shape, id: `shape_${shapes.size}` });
        appearance.shapeId = shapes.get(fingerprint)!.id;
      }
      const { width: _w, height: _h, textOffset: _offset, ...style } = appearance;
      const properties = props(
        n.properties,
        d.objects.find((o) => o.id === n.objectId),
        n.attributes,
      );
      const fingerprint = key({ style, properties });
      if (!nodeTypes.has(fingerprint)) {
        if (nodeTypes.size >= NOTATION_TYPE_LIMIT)
          throw new Error(
            `Больше ${NOTATION_TYPE_LIMIT} типов элементов. Отключите создание нотации или разделите файл.`,
          );
        nodeTypes.set(fingerprint, {
          id: `node_${nodeTypes.size}`,
          name: `${shapesNames[appearance.shape]} ${nodeTypes.size + 1}`,
          appearance: {
            ...style,
            width: Math.min(600, appearance.width),
            height: Math.min(400, appearance.height),
          },
          properties,
          ports: [
            { id: 'in', direction: 'input' },
            { id: 'out', direction: 'output' },
          ],
        });
      }
      return {
        ...n,
        bindingId: 'drawio',
        typeId: nodeTypes.get(fingerprint)!.id,
        appearance,
        profiles: undefined,
      };
    });
    const edges = d.edges.map((e) => {
      const definition = d.bindings
        .find((b) => b.id === e.bindingId)
        ?.document.edgeTypes.find((t) => t.id === e.typeId);
      const appearance = edgeAppearance(
        definition?.appearance ?? { line: 'solid', targetMarker: 'arrow', color: '#64748b' },
        e.appearance,
      );
      const properties = props(
        e.properties,
        d.relations?.find((r) => r.id === e.relationId),
        e.attributes,
      );
      const fingerprint = key({ appearance, properties });
      if (!edgeTypes.has(fingerprint)) {
        if (edgeTypes.size >= NOTATION_TYPE_LIMIT)
          throw new Error(
            `Больше ${NOTATION_TYPE_LIMIT} типов стрелок. Отключите создание нотации или разделите файл.`,
          );
        edgeTypes.set(fingerprint, {
          id: `edge_${edgeTypes.size}`,
          name: `Связь ${edgeTypes.size + 1}`,
          appearance,
          properties,
        });
      }
      // Links to links remain universal annotations; their full style and model relation are retained.
      const annotation = d.edges.some((other) => other.id === e.source || other.id === e.target);
      return {
        ...e,
        bindingId: annotation ? null : 'drawio',
        typeId: annotation ? 'association' : edgeTypes.get(fingerprint)!.id,
        appearance,
      };
    });
    return { ...page, document: { ...d, nodes, edges } };
  });
  if (!nodeTypes.size)
    nodeTypes.set('empty', {
      id: 'node_0',
      name: 'Объект',
      appearance: {
        shape: 'rectangle',
        width: 180,
        height: 80,
        fill: '#ffffff',
        stroke: '#000000',
      },
      properties: [],
      ports: [
        { id: 'in', direction: 'input' },
        { id: 'out', direction: 'output' },
      ],
    });
  if (!edgeTypes.size)
    edgeTypes.set('empty', {
      id: 'edge_0',
      name: 'Связь',
      appearance: { line: 'solid', targetMarker: 'arrow', color: '#64748b' },
      properties: [
        { key: 'label', label: 'Подпись', type: 'string', required: false, default: '' },
      ],
    });
  const notation = notationSchema.parse({
    schemaVersion: 1,
    id: `drawio_${crypto.randomUUID()}`,
    name: name.trim(),
    version: '1.0.0',
    description:
      'Сформирована из draw.io. Свободные соединения между входными и выходными портами; смысловые ограничения настраиваются вручную.',
    shapes: [...shapes.values()],
    nodeTypes: [...nodeTypes.values()],
    edgeTypes: [...edgeTypes.values()],
    connectionRules: [...edgeTypes.values()].map((e) => ({
      edgeType: e.id,
      source: { nodeType: '*', port: 'out' },
      target: { nodeType: '*', port: 'in' },
      allowSelfLoop: true,
    })),
  });
  const converted = pages.map((p) => ({
    ...p,
    document: modelDiagramSchema.parse({
      ...p.document,
      bindings: [{ id: 'drawio', versionId: null, document: notation }],
    }),
  }));
  for (const p of converted) {
    const errors = modelErrors(p.document);
    if (errors.length) throw new Error(errors.join('; '));
  }
  const observed = new Map<string, NotationDocument['connectionRules'][number]>();
  for (const page of converted)
    for (const edge of page.document.edges) {
      if (!edge.bindingId) continue;
      const source = page.document.nodes.find((n) => n.id === edge.source),
        target = page.document.nodes.find((n) => n.id === edge.target);
      const rule = {
        edgeType: edge.typeId,
        source: { nodeType: source?.typeId ?? '*', port: edge.sourcePort },
        target: { nodeType: target?.typeId ?? '*', port: edge.targetPort },
        allowSelfLoop: true,
      };
      observed.set(key(rule), rule);
    }
  return {
    notation,
    pages: converted,
    warnings: [...warnings],
    observedRules: [...observed.values()],
  };
}
