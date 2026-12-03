'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Upload } from 'lucide-react';
import { api, readJson } from '@/lib/client';
import { importDrawio } from '@/lib/drawio-import';
import { portableDiagramSchema } from '@/lib/model';
import { DrawioImportPreview } from './drawio-import-preview';
import type { NotationDocument } from '@/lib/notation';
import { Modal } from './modal';
export function ImportDiagramButton({
  beforeImport,
  onImported,
  compact = false,
}: {
  compact?: boolean;
  beforeImport?: () => Promise<boolean>;
  onImported?: () => void;
}) {
  const file = useRef<HTMLInputElement>(null),
    router = useRouter();
  const [pending, setPending] = useState<Awaited<ReturnType<typeof importDrawio>> | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [importWarnings, setImportWarnings] = useState<string[]>([]),
    [importFolderId, setImportFolderId] = useState<string>();
  async function confirmImport(
    pages: Awaited<ReturnType<typeof importDrawio>>['pages'],
    notation?: NotationDocument,
    warnings: string[] = [],
  ) {
    if (!pending) return;
    const folderName = pending.folderName;
    setPending(null);
    setBusy(true);
    try {
      const result = await api<{ folder: { id: string }; diagrams: { id: string }[] }>(
        'diagram-imports',
        'POST',
        { folderName, pages, notation },
      );
      window.dispatchEvent(new Event('maket:workspace-changed'));
      if (warnings.length) {
        setImportWarnings(warnings);
        setImportFolderId(result.folder.id);
        onImported?.();
      } else router.push(`/solutions?parent=${result.folder.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <input
        ref={file}
        type="file"
        accept=".json,.drawio,.xml"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setError('');
          setImportWarnings([]);
          setImportFolderId(undefined);
          setBusy(true);
          try {
            if (beforeImport && !(await beforeImport())) return;
            if (/\.(drawio|xml)$/i.test(f.name)) {
              setPending(await importDrawio(f));
              return;
            }
            const raw = await readJson(f);
            const document = portableDiagramSchema.parse(raw.document ?? raw);
            const d = await api<{ id: string }>('diagrams', 'POST', {
              name:
                typeof raw.name === 'string'
                  ? raw.name
                  : f.name.replace(/\.maket\.json$|\.json$/, ''),
              document,
            });
            window.dispatchEvent(new Event('maket:workspace-changed'));
            router.push(`/solutions?diagram=${d.id}`);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />
      <button
        className={`secondary${compact ? ' small' : ''}`}
        disabled={busy}
        onClick={() => file.current?.click()}
      >
        <Upload size={compact ? 16 : 17} />
        Импорт
      </button>
      {pending && (
        <DrawioImportPreview
          imported={pending}
          onClose={() => setPending(null)}
          onConfirm={confirmImport}
        />
      )}
      {importWarnings.length > 0 && (
        <Modal title="Импорт завершён" onClose={() => setImportWarnings([])}>
          <div>
            <ul>
              {importWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
            {importFolderId && (
              <Link
                className="text-link"
                href={`/solutions?parent=${importFolderId}`}
                onNavigate={() => setImportWarnings([])}
              >
                Открыть папку импорта
              </Link>
            )}
          </div>
        </Modal>
      )}
      {error && (
        <Modal title="Не удалось импортировать диаграмму" onClose={() => setError('')}>
          <div className="error" role="alert">
            {error}
          </div>
        </Modal>
      )}
    </>
  );
}
