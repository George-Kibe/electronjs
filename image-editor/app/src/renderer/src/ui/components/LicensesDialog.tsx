import { useEffect, useState } from 'react';
import { PRODUCT_NAME } from '@shared/constants';
import {
  CHROMIUM_LICENSES_FILE,
  LICENSES_FILE,
  type LicensedComponent,
  type LicenseList,
} from '@shared/licenses';
import { api, errorMessage } from '../../lib/api';
import { Button } from './Button';
import { Modal } from './Modal';

/** Help › Third-Party Licenses: what the app contains from others, from the list the build made (docs/08 §2). */
export function LicensesDialog({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<LicenseList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let open = true;
    fetch(LICENSES_FILE)
      .then((response) => response.json() as Promise<LicenseList>)
      .then(
        (loaded) => open && setList(loaded),
        () => open && setProblem('The list is not there: it is made when the app is built.'),
      );
    return () => {
      open = false;
    };
  }, []);
  const showChromium = () =>
    api.app.showChromiumLicenses().then(
      () => setProblem(null),
      (err: unknown) => setProblem(errorMessage(err)),
    );
  return (
    <Modal
      title="Third-Party Licenses"
      onCancel={onClose}
      width="w-[640px]"
      footer={
        <Button variant="primary" data-autofocus onClick={onClose}>
          Close
        </Button>
      }
    >
      <p className="text-ui-muted pb-2">
        {PRODUCT_NAME} contains the work of others. This is what it is made of, with the license of each part.
      </p>
      <div className="flex items-center gap-3 pb-3">
        <p className="text-ui-muted flex-1">
          The licenses of Chromium, Node.js and what they contain are in a file of their own,{' '}
          {CHROMIUM_LICENSES_FILE}.
        </p>
        <Button className="ring-ui-border ring-1" onClick={() => void showChromium()}>
          Show in Folder
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-danger pb-3">
          {problem}
        </p>
      )}
      {list && (
        <ul aria-label="Components" className="border-ui-border border-t">
          {list.components.map((c) => (
            <li key={`${c.name} ${c.version}`} className="border-ui-border border-b">
              <Component component={c} texts={list.texts} />
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function Component({ component: c, texts }: { component: LicensedComponent; texts: LicenseList['texts'] }) {
  // The texts are only on the page while they are open: together they are 600 kB.
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="hover:bg-ui-raised cursor-default rounded px-1 py-1.5">
        <span className="font-semibold">{c.name}</span> {c.version}{' '}
        <span className="text-ui-muted">
          {c.license}
          {c.partOf && `, in ${c.partOf}`}
        </span>
      </summary>
      {open && (
        <div className="flex flex-col gap-1 px-1 pb-2 select-text">
          {c.note && <p>{c.note}</p>}
          {c.url && <p className="break-all">{c.url}</p>}
          {c.source && <p className="break-all">Source code: {c.source}</p>}
          {c.texts.map((key) => (
            <pre
              key={key}
              tabIndex={0}
              aria-label={`License text: ${key}`}
              className="bg-ui-bg border-ui-border max-h-72 overflow-auto rounded border p-2 font-mono text-[11px] whitespace-pre-wrap"
            >
              {texts[key]}
            </pre>
          ))}
        </div>
      )}
    </details>
  );
}
