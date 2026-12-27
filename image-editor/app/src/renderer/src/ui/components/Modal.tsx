import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';

type Props = {
  title: string;
  onCancel: () => void;
  children: ReactNode;
  footer: ReactNode;
  width?: string;
  /** 'clear': the page stays visible (a live canvas preview), still blocked; 'end': beside the canvas. */
  backdrop?: 'dim' | 'clear';
  align?: 'center' | 'end';
};

const focusables = (dialog: HTMLElement): HTMLElement[] =>
  [
    ...dialog.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => !el.hasAttribute('disabled'));

/** Modal dialog (docs/03 §7): labelled, focus moves in and returns on close, Escape cancels, Tab stays inside. */
export function Modal({
  title,
  onCancel,
  children,
  footer,
  width = 'w-[420px]',
  backdrop = 'dim',
  align = 'center',
}: Props) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current!;
    (node.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(node)[0])?.focus();
    // When the control in use goes away or is switched off, the dialog takes the focus. On the page behind it, the
    // keys would reach the editor, and Escape would no longer cancel.
    const keepFocus = new MutationObserver(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.matches(':disabled')) node.focus();
    });
    keepFocus.observe(node, { subtree: true, childList: true, attributeFilter: ['disabled'] });
    return () => {
      keepFocus.disconnect();
      previous?.focus?.();
    };
  }, []);

  // A React handler, not a listener on the element: that one would stop the event before React sees it, and the
  // key handlers of everything inside the dialog would never run.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation(); // editor shortcuts stay off while a dialog is open
    if (e.key === 'Escape') onCancel();
    else if (e.key === 'Tab') {
      const items = focusables(e.currentTarget);
      const [from, to] = e.shiftKey ? [items[0], items.at(-1)] : [items.at(-1), items[0]];
      const active = document.activeElement;
      if (active !== from && active !== e.currentTarget) return;
      e.preventDefault();
      to?.focus();
    }
  };

  return (
    <div
      // A press beside the dialog leaves the focus where it is.
      onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      className={`fixed inset-0 z-50 flex ${align === 'end' ? 'items-start justify-end p-12' : 'items-center justify-center'} ${backdrop === 'dim' ? 'bg-black/50' : ''}`}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1} // takes the focus on a press on plain text
        onKeyDown={onKeyDown}
        className={`bg-ui-panel border-ui-border flex max-h-[90vh] ${width} flex-col rounded-lg border shadow-2xl`}
      >
        <h2 id={titleId} className="border-ui-border border-b px-4 py-3 text-sm font-semibold">
          {title}
        </h2>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">{children}</div>
        <div className="border-ui-border flex justify-end gap-2 border-t px-4 py-3">{footer}</div>
      </div>
    </div>
  );
}
