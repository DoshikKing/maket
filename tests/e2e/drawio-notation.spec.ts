import 'dotenv/config';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes, scryptSync } from 'node:crypto';
import { databaseConfig } from '../../scripts/database-config.mjs';
async function selectLine(page: Page, id: string) {
  const path = page.locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-interaction`);
  const point = await path.evaluate((element) => {
    const path = element as SVGPathElement;
    const point = path
      .getPointAtLength(path.getTotalLength() * 0.35)
      .matrixTransform(path.getScreenCTM()!);
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(point.x, point.y);
}
const { connectionString, schema } = databaseConfig();
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }, { schema }) });
const emails: string[] = [];
test.afterAll(async () => {
  await db.user.deleteMany({ where: { email: { in: emails } } });
  await db.$disconnect();
});
async function login(page: Page, request: APIRequestContext) {
  const email = `notation-${crypto.randomUUID()}@example.com`,
    password = 'Import-notation-test-42',
    salt = randomBytes(16).toString('hex');
  emails.push(email);
  const user = await db.user.create({
    data: {
      email,
      name: 'Импорт нотации',
      emailVerified: true,
      passwordHash: `${salt}:${scryptSync(password, salt, 64).toString('hex')}`,
      settings: { autosave: true, snapToGrid: false },
    },
  });
  expect((await request.post('/api/auth/login', { data: { email, password } })).status()).toBe(200);
  await page.context().addCookies((await request.storageState()).cookies);
  return user;
}
const node = (id: string, x: number, y: number, style: string, width = 180) =>
  `<mxCell id="${id}" vertex="1" parent="1" value="${id}" style="${style}"><mxGeometry x="${x}" y="${y}" width="${width}" height="80" as="geometry"/></mxCell>`;
const graph =
  '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  node('A', 0, 0, 'rounded=1;fillColor=#ff0000;') +
  node('B', 400, 0, 'ellipse;fillColor=#ffffff;') +
  node('C', 400, 220, 'fillColor=#00ff00;') +
  node('D', 0, 220, 'fillColor=#ff0000;rounded=1;', 220) +
  '<mxCell id="edge" edge="1" parent="1" source="A" target="B" value="Поток" style="strokeColor=#123456;dashed=1;endArrow=block;exitX=0.5;exitY=1;exitPerimeter=0;entryX=0.5;entryY=0;entryPerimeter=0;"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>';
for (const save of [true, false])
  test(`imports ${save ? 'a shared library notation' : 'an embedded basic notation'} and reconnects an arrow to another shape`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    const user = await login(page, request);
    await page.goto('/solutions?view=diagrams');
    const xml = `<mxfile><diagram name="Page 1">${graph}</diagram><diagram name="Page 2">${graph}</diagram></mxfile>`;
    const upload = () =>
      page.locator('.diagram-browser input[type=file]').setInputFiles({
        name: 'Network.drawio',
        mimeType: 'application/xml',
        buffer: Buffer.from(xml),
      });
    await upload();
    const preview = page.getByRole('dialog', { name: 'Импорт draw.io', exact: true });
    await expect(preview).toBeVisible();
    expect(await db.notation.count({ where: { ownerId: user.id } })).toBe(0);
    await preview.getByRole('button', { name: 'Отмена', exact: true }).click();
    expect(await db.diagram.count({ where: { ownerId: user.id } })).toBe(0);
    await upload();
    if (save) {
      await preview.getByLabel('Название нотации', { exact: true }).fill('Сеть предприятия');
      await preview.getByLabel('Тип элемента 1', { exact: true }).fill('Компонент');
      await page.screenshot({ path: '/tmp/maket-notation-preview.png' });
    } else await preview.getByLabel('Создать и сохранить нотацию', { exact: true }).uncheck();
    const pending = page.waitForResponse(
      (r) => r.url().endsWith('/api/diagram-imports') && r.request().method() === 'POST',
    );
    await preview.getByRole('button', { name: 'Импортировать', exact: true }).click();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(201);
    const result = await response.json();
    const id = result.diagrams[0].id;
    const read = async () => await (await request.get(`/api/diagrams/${id}`)).json();
    let live = await read();
    if (save) {
      expect(result.notation.name).toBe('Сеть предприятия');
      const list = await (await request.get('/api/notations')).json();
      const item = list.find((n: { id: string }) => n.id === result.notation.id);
      expect(item.document.nodeTypes).toHaveLength(3);
      expect(item.document.nodeTypes[0].name).toBe('Компонент');
      expect(item.document.edgeTypes[0].appearance).toMatchObject({
        line: 'dashed',
        targetMarker: 'triangle',
        color: '#123456',
      });
      expect(live.document.bindings[0].versionId).toBe(item.versionId);
      const second = await (await request.get(`/api/diagrams/${result.diagrams[1].id}`)).json();
      expect(second.document.bindings[0].versionId).toBe(item.versionId);
      const reused = await request.post('/api/diagrams', {
        data: { name: 'Новая схема', notationIds: [item.id] },
      });
      expect(reused.status()).toBe(201);
      const update = await request.put(`/api/notations/${item.id}`, {
        data: { ...item.document, version: '1.0.1', name: 'Обновлённая нотация' },
      });
      expect(update.status()).toBe(200);
      expect((await read()).document.bindings[0].document.name).toBe('Сеть предприятия');
    } else {
      expect(result.notation).toBeUndefined();
      expect(await db.notation.count({ where: { ownerId: user.id } })).toBe(0);
    }
    const target = live.document.nodes.find((n: { label: string }) => n.label === 'C'),
      old = live.document.edges[0];
    await page.goto(`/solutions?diagram=${id}`);
    await expect(page.locator('.react-flow__node-notation')).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'Просмотр', exact: true })).toBeEnabled();
    await page.locator('.react-flow__controls-fitview').click();
    const end = page.locator(
      `.react-flow__edge[data-id="${old.id}"] .react-flow__edgeupdater-target`,
    );
    await selectLine(page, old.id);
    const handle = (await end.boundingBox())!,
      box = (await page.locator(`.react-flow__node[data-id="${target.id}"]`).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 2, box.y + box.height * 0.7, { steps: 24 });
    await page.mouse.up();
    await expect
      .poll(
        async () =>
          (await read()).document.edges.find((e: { id: string }) => e.id === old.id).target,
      )
      .toBe(target.id);
    live = await read();
    const changed = live.document.edges.find((e: { id: string }) => e.id === old.id);
    expect(changed.appearance).toEqual(old.appearance);
    expect(changed.sourceAnchor).toEqual(old.sourceAnchor);
    expect(
      live.document.relations.find((r: { id: string }) => r.id === changed.relationId).targetId,
    ).toBe(target.objectId);
    // Grab the actual visible endpoint, including when it sits over a node face.
    const { edgeGeometry } = await import('../../src/lib/diagram-geometry');
    const { projectDocument } = await import('../../src/lib/model');
    async function selectArrow() {
      await selectLine(page, old.id);
      await expect(page.locator('.edge-endpoint-targets')).toHaveCount(1);
    }
    async function dragEndpoint(side: 'source' | 'target', destination: { x: number; y: number }) {
      await selectArrow();
      const handle = page.locator(`.edge-endpoint-targets [data-endpoint="${side}"]`);
      const b = (await handle.boundingBox())!;
      expect(b.width).toBeCloseTo(28, 1);
      const world = edgeGeometry(projectDocument((await read()).document)).get(old.id)![side];
      const screen = await page.locator('.react-flow__viewport').evaluate((el, point) => {
        const transform = new DOMMatrix(getComputedStyle(el).transform);
        const canvas = el.closest('.react-flow')!.getBoundingClientRect();
        return {
          x: canvas.x + transform.e + point.x * transform.a,
          y: canvas.y + transform.f + point.y * transform.d,
        };
      }, world);
      expect(b.x + b.width / 2).toBeCloseTo(screen.x, 0);
      expect(b.y + b.height / 2).toBeCloseTo(screen.y, 0);
      await page.mouse.move(screen.x, screen.y);
      await page.mouse.down();
      await page.mouse.move(destination.x, destination.y, { steps: 24 });
      await page.mouse.up();
    }
    const canvas = (await page.locator('.react-flow').boundingBox())!;
    await dragEndpoint('target', {
      x: canvas.x + canvas.width * 0.6,
      y: canvas.y + canvas.height * 0.8,
    });
    await expect.poll(async () => !!(await read()).document.edges[0].detachedTarget).toBe(true);
    await page.reload();
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    const bNode = live.document.nodes.find((n: { label: string }) => n.label === 'B');
    const bBox = (await page.locator(`.react-flow__node[data-id="${bNode.id}"]`).boundingBox())!;
    await dragEndpoint('target', { x: bBox.x - 2, y: bBox.y + bBox.height * 0.4 });
    await expect.poll(async () => (await read()).document.edges[0].target).toBe(bNode.id);
    expect((await read()).document.edges[0].detachedTarget).toBeUndefined();
    await dragEndpoint('source', {
      x: canvas.x + canvas.width * 0.35,
      y: canvas.y + canvas.height * 0.75,
    });
    await expect.poll(async () => !!(await read()).document.edges[0].detachedSource).toBe(true);
    const dNode = live.document.nodes.find((n: { label: string }) => n.label === 'D');
    const dBox = (await page.locator(`.react-flow__node[data-id="${dNode.id}"]`).boundingBox())!;
    await dragEndpoint('source', { x: dBox.x + dBox.width + 2, y: dBox.y + dBox.height * 0.6 });
    await expect.poll(async () => (await read()).document.edges[0].source).toBe(dNode.id);
    expect((await read()).document.edges[0].detachedSource).toBeUndefined();
    await page.locator('.react-flow__controls-zoomout').click();
    await selectArrow();
    await expect
      .poll(
        async () =>
          (await page.locator('.edge-endpoint-targets [data-endpoint="target"]').boundingBox())!
            .width,
      )
      .toBeCloseTo(28, 1);
    await page.screenshot({ path: `/tmp/maket-notation-canvas-${save}.png` });
  });
test('rolls back notation creation with a failing later page and rejects inconsistent snapshots', async ({
  page,
  request,
}) => {
  const user = await login(page, request);
  await page.goto('/solutions?view=diagrams');
  await page.locator('.diagram-browser input[type=file]').setInputFiles({
    name: 'Atomic.drawio',
    mimeType: 'application/xml',
    buffer: Buffer.from(graph),
  });
  const posted = page.waitForRequest(
    (r) => r.url().endsWith('/api/diagram-imports') && r.method() === 'POST',
  );
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click();
  const input = (await posted).postDataJSON();
  await expect(page).toHaveURL(/parent=/);
  const before = await db.notation.count({ where: { ownerId: user.id } }),
    diagrams = await db.diagram.count({ where: { ownerId: user.id } });
  const broken = structuredClone(input.pages[0]);
  broken.document.objects = [];
  const rejected = await request.post('/api/diagram-imports', {
    data: { ...input, pages: [input.pages[0], broken] },
  });
  expect(rejected.status()).toBe(400);
  expect(await db.notation.count({ where: { ownerId: user.id } })).toBe(before);
  expect(await db.diagram.count({ where: { ownerId: user.id } })).toBe(diagrams);
  input.notation.name = 'Mismatch';
  expect((await request.post('/api/diagram-imports', { data: input })).status()).toBe(400);
  expect(await db.notation.count({ where: { ownerId: user.id } })).toBe(before);
});
test('can opt into observed type rules and rejects an unobserved reconnection', async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await login(page, request);
  await page.goto('/solutions?view=diagrams');
  await page.locator('.diagram-browser input[type=file]').setInputFiles({
    name: 'Strict.drawio',
    mimeType: 'application/xml',
    buffer: Buffer.from(graph),
  });
  const preview = page.getByRole('dialog', { name: 'Импорт draw.io', exact: true });
  await preview.getByText('Правила соединений', { exact: true }).click();
  await preview.getByLabel('Ограничить сочетаниями из файла', { exact: true }).check();
  const pending = page.waitForResponse(
    (r) => r.url().endsWith('/api/diagram-imports') && r.request().method() === 'POST',
  );
  await preview.getByRole('button', { name: 'Импортировать', exact: true }).click();
  const result = await (await pending).json();
  const id = result.diagrams[0].id;
  const read = async () => await (await request.get(`/api/diagrams/${id}`)).json();
  const initial = await read();
  expect(initial.document.bindings[0].document.connectionRules[0].source.nodeType).not.toBe('*');
  await page.goto(`/solutions?diagram=${id}`);
  await expect(page.locator('.react-flow__node-notation')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Просмотр', exact: true })).toBeEnabled();
  await page.locator('.react-flow__controls-fitview').click();
  const edge = initial.document.edges[0],
    target = initial.document.nodes.find((n: { label: string }) => n.label === 'C');
  const h = (await page
      .locator(`.react-flow__edge[data-id="${edge.id}"] .react-flow__edgeupdater-target`)
      .boundingBox())!,
    b = (await page.locator(`.react-flow__node[data-id="${target.id}"]`).boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x - 2, b.y + b.height * 0.7, { steps: 24 });
  await page.mouse.up();
  await expect(page.locator('.connection-toast')).toContainText('Соединение запрещено');
  expect((await read()).document.edges[0].target).toBe(edge.target);
});
test('opens and saves a persisted legacy 32-type import without rewriting its frozen notation', async ({
  page,
  request,
}) => {
  await login(page, request);
  await page.goto('/solutions?view=diagrams');
  await page.locator('.diagram-browser input[type=file]').setInputFiles({
    name: 'Legacy.drawio',
    mimeType: 'application/xml',
    buffer: Buffer.from(graph),
  });
  await page.getByLabel('Создать и сохранить нотацию', { exact: true }).uncheck();
  const pending = page.waitForResponse(
    (r) => r.url().endsWith('/api/diagram-imports') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click();
  const imported = await (await pending).json();
  const first = await (await request.get(`/api/diagrams/${imported.diagrams[0].id}`)).json();
  const old = first.document,
    binding = old.bindings[0],
    template = binding.document.nodeTypes[0];
  binding.document.nodeTypes = Array.from({ length: 32 }, (_, i) => ({
    ...template,
    id: `node_${i}`,
  }));
  binding.document.connectionRules = binding.document.nodeTypes.map((t: { id: string }) => ({
    edgeType: 'association',
    source: { nodeType: t.id, port: 'out' },
    target: { nodeType: t.id, port: 'in' },
    allowSelfLoop: true,
  }));
  old.nodes.forEach((n: { typeId: string }, i: number) => {
    n.typeId = `node_${i}`;
  });
  old.edges[0].bindingId = binding.id;
  const created = await request.post('/api/diagrams', {
    data: { name: 'Legacy 32', document: old },
  });
  expect(created.status(), await created.text()).toBe(201);
  const live = await created.json();
  expect(live.document.bindings[0].document.connectionRules).toHaveLength(32);
  const { projectDocument, packDocument, rebindEdge } = await import('../../src/lib/model');
  const view = projectDocument(live.document);
  const target = view.nodes.find((n) => n.label === 'C')!;
  const next = rebindEdge(view, {
    ...view.edges[0],
    target: target.id,
    targetPort: 'in',
    detachedTarget: undefined,
  });
  const saved = await request.put(`/api/diagrams/${live.id}`, {
    data: { revision: live.revision, document: packDocument(next, live.document.objects) },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const result = await saved.json();
  expect(result.document.edges[0].target).toBe(target.id);
  expect(result.document.bindings[0].document).toEqual(live.document.bindings[0].document);
});
