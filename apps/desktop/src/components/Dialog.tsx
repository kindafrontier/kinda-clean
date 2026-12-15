import { ReactNode, useEffect, useRef } from "react";
export function Dialog({
  title,
  children,
  busy,
  cancel,
}: {
  title: string;
  children: ReactNode;
  busy: boolean;
  cancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    // A scrollable review list can become the first focusable element.
    node
      .querySelector<HTMLElement>("[data-initial-focus]:enabled")
      ?.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
