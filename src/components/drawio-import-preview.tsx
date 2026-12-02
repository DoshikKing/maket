'use client';
import { useId, useState } from 'react';
import { generateDrawioNotation } from '@/lib/drawio-notation';
import type { importDrawio } from '@/lib/drawio-import';
import type { NotationDocument } from '@/lib/notation';
import { edgeAppearance, lineDash } from '@/lib/appearance';
import { EdgeMarkerDefs, markerId } from './edge-markers';
import { NodeShape } from './node-shape';
import { Modal } from './modal';
type Imported = Awaited<ReturnType<typeof importDrawio>>;
export function DrawioImportPreview({
  imported,
  onConfirm,
  onClose,
}: {
  imported: Imported;
  onConfirm: (pages: Imported['pages'], notation?: NotationDocument, warnings?: string[]) => void;
  onClose: () => void;
}) {
  const prefix = useId();
  const [generated] = useState(() => {
    try {
      return { result: generateDrawioNotation(imported.pages, imported.folderName), error: '' };
    } catch (e) {
      return { result: null, error: (e as Error).message };
    }
  });
  const [notation, setNotation] = useState(generated.result?.notation);
  const [save, setSave] = useState(!!notation),
    [strict, setStrict] = useState(false);
  const warnings = [...imported.warnings, ...(generated.result?.warnings ?? [])];
  return (
    <Modal title="Импорт draw.io" onClose={onClose} className="drawio-import-dialog">
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (save && notation && generated.result) {
            const document = {
              ...notation,
              name: notation.name.trim(),
              connectionRules: strict ? generated.result.observedRules : notation.connectionRules,
            };
            onConfirm(
              generated.result.pages.map((p) => ({
                ...p,
                document: {
                  ...p.document,
                  bindings: [{ id: 'drawio', versionId: null, document }],
                },
              })),
              document,
              warnings,
            );
          } else onConfirm(imported.pages, undefined, imported.warnings);
        }}
      >
        <p>
          Папка «{imported.folderName}» · страниц: {imported.pages.length}. Объекты и диаграммы
          будут созданы после подтверждения.
        </p>
        <label className="inline-check" htmlFor={`${prefix}-save`}>
          <input
            id={`${prefix}-save`}
            type="checkbox"
            checked={save}
            disabled={!notation}
            onChange={(e) => setSave(e.target.checked)}
          />
          Создать и сохранить нотацию
        </label>
        {!save && (
          <p className="muted">
            Будет использована встроенная базовая нотация: прямоугольник и связь. Оформление
            импортированных элементов и свободные концы стрелок сохранятся. В библиотеке новая
            нотация не создаётся.
          </p>
        )}
        {generated.error && (
          <p className="error">{generated.error} Можно продолжить обычный импорт.</p>
        )}
        {save && notation && (
          <>
            <label htmlFor={`${prefix}-name`}>
              Название нотации
              <input
                id={`${prefix}-name`}
                data-autofocus
                pattern=".*\S.*"
                required
                maxLength={100}
                value={notation.name}
                onChange={(e) => setNotation({ ...notation, name: e.target.value })}
              />
            </label>
            <p className="muted">
              Нотация появится в разделе «Нотации». Все страницы получат снимок одной версии;
              дальнейшие правки в библиотеке не изменят эти диаграммы.
            </p>
            <details open>
              <summary>Элементы ({notation.nodeTypes.length})</summary>
              <div className="drawio-type-list">
                {notation.nodeTypes.map((t, i) => (
                  <label className="drawio-type-row" key={t.id} htmlFor={`${prefix}-${t.id}`}>
                    <NodeShape
                      appearance={{ ...t.appearance, width: 72, height: 36 }}
                      shapes={notation.shapes}
                      className="drawio-symbol"
                    />
                    <span>
                      Тип элемента {i + 1}
                      <input
                        id={`${prefix}-${t.id}`}
                        required
                        maxLength={100}
                        value={t.name}
                        onChange={(e) =>
                          setNotation({
                            ...notation,
                            nodeTypes: notation.nodeTypes.map((n) =>
                              n.id === t.id ? { ...n, name: e.target.value } : n,
                            ),
                          })
                        }
                      />
                    </span>
                  </label>
                ))}
              </div>
            </details>
            <details>
              <summary>Стрелки ({notation.edgeTypes.length})</summary>
              <div className="drawio-type-list">
                {notation.edgeTypes.map((t, i) => {
                  const a = edgeAppearance(t.appearance);
                  return (
                    <label className="drawio-type-row" key={t.id} htmlFor={`${prefix}-${t.id}`}>
                      <svg width="72" height="36" aria-hidden="true">
                        <EdgeMarkerDefs diagramId={prefix} edges={[{ id: t.id, appearance: a }]} />
                        <path
                          d="M 8 18 L 62 18"
                          fill="none"
                          stroke={a.color}
                          strokeWidth={a.width}
                          strokeDasharray={lineDash(a)}
                          markerStart={`url(#${markerId(prefix, t.id, 'start')})`}
                          markerEnd={`url(#${markerId(prefix, t.id, 'end')})`}
                        />
                      </svg>
                      <span>
                        Тип стрелки {i + 1}
                        <input
                          id={`${prefix}-${t.id}`}
                          required
                          maxLength={100}
                          value={t.name}
                          onChange={(e) =>
                            setNotation({
                              ...notation,
                              edgeTypes: notation.edgeTypes.map((n) =>
                                n.id === t.id ? { ...n, name: e.target.value } : n,
                              ),
                            })
                          }
                        />
                      </span>
                    </label>
                  );
                })}
              </div>
            </details>
            <details>
              <summary>Правила соединений</summary>
              <p>
                По умолчанию каждый тип стрелки соединяет выход любого типа элемента со входом
                любого типа этой нотации. Допускаются петли и перепривязка; соединения между разными
                нотациями запрещены.
              </p>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={strict}
                  disabled={
                    !generated.result?.observedRules.length ||
                    generated.result.observedRules.length > 1000
                  }
                  onChange={(e) => setStrict(e.target.checked)}
                />
                Ограничить сочетаниями из файла
              </label>
              <p className="muted">
                Найдено сочетаний: {generated.result?.observedRules.length}. Ограничение запрещает
                новые сочетания типов, которых не было в файле. Смысловые правила нужно проверить
                вручную в редакторе нотации.
              </p>
              {generated.result && generated.result.observedRules.length > 0 && (
                <details>
                  <summary>Сочетания из файла</summary>
                  <ul className="drawio-rule-list">
                    {generated.result.observedRules.slice(0, 100).map((r, i) => (
                      <li key={i}>
                        {notation.edgeTypes.find((e) => e.id === r.edgeType)?.name}:{' '}
                        {notation.nodeTypes.find((t) => t.id === r.source.nodeType)?.name ??
                          'Любой тип'}{' '}
                        →{' '}
                        {notation.nodeTypes.find((t) => t.id === r.target.nodeType)?.name ??
                          'Любой тип'}
                      </li>
                    ))}
                  </ul>
                  {generated.result.observedRules.length > 100 && (
                    <p className="muted">Показаны первые 100 сочетаний.</p>
                  )}
                </details>
              )}
            </details>
          </>
        )}
        {warnings.length > 0 && (
          <details>
            <summary>Предупреждения ({warnings.length})</summary>
            <ul>
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="button-row">
          <button type="button" className="secondary" onClick={onClose}>
            Отмена
          </button>
          <button type="submit" className="primary">
            Импортировать
          </button>
        </div>
      </form>
    </Modal>
  );
}
